// CONTRACT §§3.2,4.1,8.7. Resolve capabilities through Pi AI. Pi Durable's
// AgentDoc and provider identity change together with the seat generation.
import type { Context } from "@earendil-works/chord/context";
import type { Api, Model } from "@earendil-works/pi-ai";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai/models";
import { AgentDoc, LiveDoc, ProviderDoc, type Conversation, type Cursor, type EntryRecord, type Harness } from "@earendil-works/pi-durable";
import type { HotSwapModelInput, HotSwapModelResult } from "rp-harness/contracts";
import { buildContextInventory } from "../context/window/zoom.ts";
import { actorExecution, computeExecutionRev } from "../core/actors/holds.ts";
import type { ActorRegistry } from "../core/actors/registry.ts";
import { Actors, ActorState, configureSeat } from "../core/actors/state.ts";
import type { HostModelBridge } from "../daemon/workers/host-bridge.ts";
import type { RphModels } from "./index.ts";
import { acpThinkingLevels, canonicalModel, isAcpModel } from "./provider.ts";

type Listener = (gen: number) => void;
type Subscription = { listener: Listener; harness?: Harness };
const configListeners = new Map<number, Set<Subscription>>();

// Conversation numbers are local to a session. A session-aware change wakes
// that session and public listeners. A bare, unscoped notification broadcasts.
export function onConfigGenerationChange(conversationId: number, listener: Listener, harness?: Harness): () => void {
  const listeners = configListeners.get(conversationId) ?? new Set<Subscription>();
  const subscription = { listener, harness };
  listeners.add(subscription);
  configListeners.set(conversationId, listeners);
  return () => {
    if (listeners.delete(subscription) && !listeners.size) configListeners.delete(conversationId);
  };
}
export function notifyConfigGenerationChanged(conversationId: number, gen: number, harness?: Harness): void {
  const listeners = configListeners.get(conversationId);
  if (!listeners) return;
  for (const { listener, harness: owner } of [...listeners]) {
    if (harness && owner && owner !== harness) continue;
    try { listener(gen); }
    catch (error) { console.error("config_listener_failed", error instanceof Error ? error.name : "unknown"); }
  }
}

type Dependencies = {
  harness: Harness; models: RphModels; actors: ActorRegistry; hostModels?: HostModelBridge; sessionId: string;
};

async function measure(conversation: Conversation, target: Model<Api>, ctx: Context) {
  // Follow the fork-aware active head, including edits outside the live tail.
  // Release Pi's mutation line between pages and skip all pre-cut history.
  const entries: EntryRecord[] = [];
  let cursor: Cursor | undefined, head: number | undefined;
  do {
    ctx.abortSignal?.throwIfAborted();
    const page = await conversation.entries({ order: "descending" }, 64, cursor, ctx);
    for (const entry of page.items) {
      head ??= entry.head;
      if (head !== undefined && entry.id < head) break;
      entries.push(entry);
    }
    cursor = head !== undefined && (page.items.at(-1)?.id ?? 0) <= head ? undefined : page.next;
  } while (cursor !== undefined);
  const inventory = buildContextInventory(entries.reverse(), { estimate: target.estimate, completeWindow: true });
  const currentTokens = inventory.tokens!;
  const targetContextWindow = target.contextWindow;
  const fitsContextWindow = currentTokens <= targetContextWindow;
  let handleRescueTokensEstimated = 0;
  if (!fitsContextWindow) {
    for (const item of inventory.items) {
      if (!item.inContext || item.omitted || item.attachment === "required_read" ||
          item.attachment === "required_outlined") continue;
      if (item.role === "toolResult" || item.attachment === "reference")
        handleRescueTokensEstimated += item.tokens ?? 0;
    }
  }
  return { currentTokens, targetContextWindow, fitsContextWindow, handleRescueTokensEstimated };
}

export async function executeHotSwapModel({ harness, models, actors, hostModels, sessionId }: Dependencies,
  input: HotSwapModelInput, ctx: Context): Promise<HotSwapModelResult> {
  const { actorId, expectedExecutionRev, thinkingLevel, sampling } = input;
  const conversation = await actors.find(actorId, ctx);
  let configGeneration = 0;
  const failed = (status: "expired" | "target_changed" | "invalid_effort", targetContextWindow = 0): HotSwapModelResult =>
    ({ ok: false, status, configGeneration, prefixCacheResetRequired: true, targetContextWindow,
      currentTokens: 0, fitsContextWindow: false, handleRescueTokensEstimated: 0 });
  if (!conversation) return failed("expired");
  const id = conversation.id;
  const [state, live] = await Promise.all([harness.snapshot(ActorState, id, ctx), harness.snapshot(LiveDoc, id, ctx)]);
  if (state?.id !== actorId) return failed("expired");
  configGeneration = state.configGeneration ?? 0;
  const rev = computeExecutionRev("actor:" + actorId, id, live?.run?.inputs[0] ?? 0, configGeneration);
  if (expectedExecutionRev !== undefined && expectedExecutionRev !== rev) return failed("target_changed");

  const model = canonicalModel(input.model);
  let target = models.getModel(model.provider, model.modelId);
  if (!target && await hostModels?.hydrate(model, ctx, sessionId)) target = models.getModel(model.provider, model.modelId);
  if (!target) return failed("expired");
  const acp = isAcpModel(target);
  const levels = acpThinkingLevels(target) ?? getSupportedThinkingLevels(target);
  const requested = thinkingLevel ?? (acp ? state.thinkingLevel ?? (await harness.snapshot(AgentDoc, id, ctx))?.thinkingLevel : undefined);
  if (requested !== undefined && !levels.includes(requested))
    return failed("invalid_effort", target.contextWindow);
  const sizing = await measure(conversation, target, ctx);
  const result = { ok: true, ...sizing, prefixCacheResetRequired: true } as const;
  if (input.previewOnly) {
    // Hydration and window measurement run off the mutation line. Revalidate
    // without creating documents on a stale or newly forked conversation.
    const [roster, current] = await Promise.all([harness.snapshot(Actors, ctx), harness.snapshot(LiveDoc, id, ctx)]);
    const seat = roster?.byId["actor:" + actorId];
    if (!seat) return failed("expired");
    configGeneration = seat.configGeneration ?? 0;
    if (seat.conversationId !== id || computeExecutionRev("actor:" + actorId, id,
      current?.run?.inputs[0] ?? 0, configGeneration) !== rev) return failed("target_changed");
    return { ...result, status: "preview", configGeneration };
  }

  const committed = await harness.commit<HotSwapModelResult>(async tx => {
    const seat = (await tx.doc(Actors)).byId["actor:" + actorId];
    if (seat?.conversationId !== id) return failed("target_changed");
    const actor = await tx.doc(ActorState, id);
    if (actor.id !== actorId) return failed("expired");
    const current = await actorExecution(tx, actorId, id);
    configGeneration = current.configGeneration;
    if (expectedExecutionRev !== undefined && expectedExecutionRev !== current.executionRev)
      return failed("target_changed");
    const agent = await tx.doc(AgentDoc, id);
    const nextEffort = thinkingLevel ?? agent.thinkingLevel ?? actor.thinkingLevel;
    if (acp && nextEffort !== undefined && !levels.includes(nextEffort))
      return failed("invalid_effort", sizing.targetContextWindow);
    if (input.persistDefault === false) {
      if (actor.restoreDefault?.generation === configGeneration) {
        actor.restoreDefault.generation++;
      } else {
        actor.restoreDefault = {
          generation: configGeneration + 1,
          ...(current.first !== undefined && { submissionId: current.first }),
          ...(agent.model && { model: { ...agent.model } }),
          ...(agent.thinkingLevel && { thinkingLevel: agent.thinkingLevel }),
          ...(actor.sampling && { sampling: { ...actor.sampling } }),
        };
      }
    } else delete actor.restoreDefault;
    if (sampling === null) delete actor.sampling;
    else if (sampling !== undefined) actor.sampling = sampling;
    // An omitted choice keeps the exact stored level. configureSeat normally
    // clamps through Pi, which cannot infer an external peer's selectors.
    await configureSeat(acp || thinkingLevel === undefined ? undefined : models, tx, id,
      { model, ...(nextEffort !== undefined && { thinkingLevel: nextEffort }) }, true, true);
    // A fresh provider session prevents reuse of an incompatible cached prefix.
    (await tx.doc(ProviderDoc, id)).sessionId = ProviderDoc.definition.initial().sessionId;
    return { ...result, status: current.running ? "pending_next_call" : "applied", configGeneration: actor.configGeneration };
  }, ctx);
  if (committed.ok) notifyConfigGenerationChanged(id, committed.configGeneration, harness);
  return committed;
}
