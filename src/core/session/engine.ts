// PLAN §§2–3, CONTRACT §11.1. One registry per session, bound before scheduling. Pi owns
// generation, compaction, recovery, cancellation, and child task lifetimes.
import type { Context } from "@earendil-works/chord/context";
import { createRegistry, defineExtension, section, type Conversation, type Extension, type Harness,
  type HarnessOptions, type HarnessSettings, type Registry } from "@earendil-works/pi-durable";
import { createContextExtension, type ContextOptions, type AttachmentLimits } from "../../context/index.ts";
import { createGuidanceResolver, renderTemplate, type GuidanceResolver, type Selector } from "../../guidance/index.ts";
import { createRetryExtension, createRphModels, type RetryPolicy, type RphModels } from "../../models/index.ts";
import { activeToolSection } from "../../prompts/zones/tools.ts";
import { AcpApprovalExtension } from "../../protocols/acp-client/bridge.ts";
import { ActorState, createActorRegistry, type Actor } from "../actors/registry.ts";
import { createDelegationManager, DelegationTask } from "../delegation/manager.ts";
import { SeatTurnTask } from "../../multiplex/adapter/turns.ts";
import { openMultiplex, type Multiplex, type MuxOptions } from "../../multiplex/adapter/index.ts";
import { createRoomEngine, RoomDelivery, Rooms, type RoomEngine } from "../rooms/engine.ts";

export type CoreDependencies = Pick<ContextOptions, "compactionModel" | "promptMap"> & {
  guidance?: GuidanceResolver;
  models?: RphModels;
  retry?: RetryPolicy;
  attachments?: AttachmentLimits;
  settings?: HarnessSettings;
  actors?: Actor[];
  extensions?: Extension[];
  registry?: Registry;
};

export type CoreSession = {
  harness: Harness;
  root: Conversation;
  rootActorId: string;
  models: RphModels;
  guidance: GuidanceResolver;
  actors: Multiplex["actors"];
  rooms: RoomEngine;
  delegation: ReturnType<typeof createDelegationManager>;
  mux: Multiplex;
};

export function createCoreSessionExtensions(deps: CoreDependencies = {}): {
  options: HarnessOptions;
  bind(harness: Harness, root: Conversation, ctx: Context, storage?: MuxOptions): Promise<CoreSession>;
  registry: Registry;
  models: RphModels;
  guidance: GuidanceResolver;
  close(): void;
} {
  const models = deps.models ?? createRphModels();
  const guidance = deps.guidance ?? createGuidanceResolver();
  const registry = deps.registry ?? createRegistry();
  let current: Harness | undefined;
  const getHarness = () => {
    if (!current) throw new Error("session_unbound");
    return current;
  };
  const context = createContextExtension({ guidance, getHarness, compactionModel: deps.compactionModel,
    promptMap: deps.promptMap });
  const retry = createRetryExtension(getHarness, deps.retry);
  const core = defineExtension({ name: "rph.core", tasks: [RoomDelivery, DelegationTask, SeatTurnTask], sections: [
    activeToolSection,
    section("rph.actor", async ({ read, conversationId }, ctx) => {
      const actor = await read.snapshot(ActorState, conversationId, ctx);
      if (!actor?.id) return;
      const selector: Selector = { agent: actor.role ?? actor.id };
      const meta = await guidance.resolve("agent.yml", selector);
      if (meta?.disabled) return;
      for (const key of ["tier", "lane", "profile"] as const) {
        const value = meta?.header[key];
        if (typeof value === "string") selector[key] = value;
      }
      const config = await guidance.resolve("config.yml", selector);
      const definition = await guidance.resolve("PROMPT.md", selector);
      if (definition && !definition.disabled) {
        return renderTemplate(definition.body, { ...definition.header, actor, config: config?.header }).trim() || undefined;
      }
      const parts: string[] = [];
      for (const file of ["identity.md", "system-prompt.md"] as const) {
        const doc = await guidance.resolve(file, selector);
        if (!doc || doc.disabled) continue;
        const rendered = renderTemplate(doc.body, { ...doc.header, actor, config: config?.header }).trim();
        if (rendered) parts.push(rendered);
      }
      return parts.length > 0 ? parts.join("\n\n") : undefined;
    }, { tag: false }),
  ] });
  const builtins = [context, retry, core, AcpApprovalExtension];
  for (const extension of [...builtins, ...deps.extensions ?? []]) registry.install(extension);
  const options: HarnessOptions = { models, registry, settings: () => ({
    ...deps.settings, compaction: models.calibration.policy(deps.settings?.compaction),
    ...(deps.settings?.extensions ? { extensions: [...builtins, ...deps.settings.extensions] } : {}),
  }) };
  async function bind(harness: Harness, root: Conversation, ctx: Context, storage?: MuxOptions) {
    current = harness;
    const actors = createActorRegistry(harness, root, models);
    const rootActorId = await actors.ensureRoot(deps.actors?.find(actor => actor.id === "lead") ?? { id: "lead" }, ctx);
    for (const actor of deps.actors ?? []) if (actor.id !== "lead") await actors.ensure(actor, ctx);
    await harness.commit(async tx => { await tx.doc(Rooms); }, ctx);
    const mux = await openMultiplex(harness, actors, root.id, rootActorId, ctx, storage);
    const rooms = createRoomEngine(harness, mux.actors, mux, guidance, deps.attachments);
    await rooms.initialize(ctx);
    const delegation = createDelegationManager(harness);
    return { harness, root, rootActorId, models, guidance, actors: mux.actors, rooms, delegation, mux };
  }
  return { options, bind, registry, models, guidance, close: () => { if (!deps.guidance) guidance.close(); } };
}
