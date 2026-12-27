// CONTRACT §§4.1,5.2,8.2,8.4,8.7. Project Pi Durable's AgentDoc and Pi AI's supported
// effort into the named roster in the same transaction as the configuration.
import type { Models } from "@earendil-works/pi-ai";
import { clampThinkingLevel } from "@earendil-works/pi-ai/models";
import { AgentDoc, configure, defineDoc, ProviderDoc, type AgentChange, type ConversationId, type ModelRef, type Tx } from "@earendil-works/pi-durable";
import type { ActorSummary, ActorToolsSpec } from "rp-harness/contracts";
import { isAcpModel } from "../../models/provider.ts";

export const Actors = defineDoc<{ byId: Record<string, ActorSummary> }>({
  kind: "rph.actors", version: 1, scope: "session", initial: () => ({ byId: {} }), checkpointWhen: () => true,
});
type ActorRecord = Omit<ActorSummary, "conversationId" | "standing"> & {
  standing: boolean; stretch: number; tools?: ActorToolsSpec;
  parentActorId?: string;
  standingPaused?: boolean;
  configGeneration: number;
  restoreDefault?: Pick<ActorSummary, "model" | "thinkingLevel" | "sampling"> & {
    generation: number; submissionId?: number;
  };
};
export const ActorState = defineDoc<ActorRecord>({
  version: 1, scope: "conversation", history: "latest", fork: "initial", checkpointWhen: () => true,
  kind: "rph.actor.state", initial: () => ({ id: "", name: "", standing: false, stretch: 0, configGeneration: 0 }),
});

export function isActorToolMap(tools?: ActorToolsSpec): tools is Record<string, "on" | "off" | "deferred"> {
  return !!tools && !Array.isArray(tools) && !Array.isArray(tools.remove);
}

export function actorSummary(state: ActorRecord, conversationId: ConversationId) {
  const { id, role, name, standing, model, thinkingLevel, sampling, limits } = state;
  return { id, name, conversationId, standing, configGeneration: state.configGeneration ?? 0,
    ...(state.standingPaused !== undefined && { standingPaused: state.standingPaused }),
    ...(role && { role }), ...(model && { model }), ...(thinkingLevel && { thinkingLevel }),
    ...(sampling && { sampling }), ...(limits && { limits }) };
}

// Only registration may add a roster entry. Configuring a helper or a
// conversation replaced by a fork must never promote it to a named seat.
export async function configureSeat(models: Models | undefined, tx: Tx, id: ConversationId,
  change?: AgentChange, listed?: boolean, forceGeneration = false) {
  const agent = await tx.doc(AgentDoc, id);
  const provider = agent.model?.provider, modelId = agent.model?.modelId, effort = agent.thinkingLevel;
  if (change) await configure(tx, id, change);
  const model = agent.model && models?.getModel(agent.model.provider, agent.model.modelId);
  // ACP validates effort against the live peer at dispatch (§11.2).
  if (model && !isAcpModel(model) && agent.thinkingLevel !== undefined) {
    const level = clampThinkingLevel(model, agent.thinkingLevel);
    if (level !== agent.thinkingLevel) await configure(tx, id, { thinkingLevel: level });
  }
  const state = await tx.doc(ActorState, id);
  state.configGeneration ??= 0;
  if (forceGeneration || provider !== agent.model?.provider || modelId !== agent.model?.modelId ||
      effort !== agent.thinkingLevel) state.configGeneration++;
  if (!state.id) return model;
  if (agent.model) state.model = { ...agent.model };
  else delete state.model;
  if (agent.thinkingLevel) state.thinkingLevel = agent.thinkingLevel;
  else delete state.thinkingLevel;
  if (listed !== false) {
    const { byId } = await tx.doc(Actors);
    const key = "actor:" + state.id;
    if (listed || byId[key]?.conversationId === id) byId[key] = actorSummary(state, id);
  }
  return model;
}

// A provider fallback belongs to the same temporary choice. Carry forward
// only a still-current restoration so an intervening durable choice wins.
export async function configureFallback(models: Models, tx: Tx, id: ConversationId, model: ModelRef) {
  const state = await tx.doc(ActorState, id);
  const saved = state.restoreDefault;
  const carry = saved && saved.generation === state.configGeneration;
  await configureSeat(models, tx, id, { model });
  if (carry) saved.generation = state.configGeneration;
  (await tx.doc(ProviderDoc, id)).sessionId = ProviderDoc.definition.initial().sessionId;
}

// An explicit, run-only swap keeps the original default across successive
// changes. A later durable configuration always wins over a deferred restore.
export async function restoreSeatDefault(tx: Tx, id: ConversationId, failedInputs?: ReadonlySet<number>) {
  const state = await tx.doc(ActorState, id);
  const saved = state.restoreDefault;
  if (!saved || (failedInputs && saved.submissionId !== undefined && !failedInputs.has(saved.submissionId))) return;
  if (saved.generation === state.configGeneration) {
    if (saved.sampling) state.sampling = { ...saved.sampling };
    else delete state.sampling;
    await configureSeat(undefined, tx, id, {
      model: saved.model ? { ...saved.model } : null, thinkingLevel: saved.thinkingLevel ?? null,
    }, undefined, true);
    (await tx.doc(ProviderDoc, id)).sessionId = ProviderDoc.definition.initial().sessionId;
  }
  delete state.restoreDefault;
}
