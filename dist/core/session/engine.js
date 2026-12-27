import { createRegistry, defineExtension, section } from "@earendil-works/pi-durable";
import { createContextExtension } from "../../context/index.js";
import { createGuidanceResolver, renderTemplate } from "../../guidance/index.js";
import { createRetryExtension, createRphModels } from "../../models/index.js";
import { activeToolSection } from "../../prompts/zones/tools.js";
import { AcpApprovalExtension } from "../../protocols/acp-client/bridge.js";
import { ActorState, createActorRegistry } from "../actors/registry.js";
import { createDelegationManager, DelegationTask } from "../delegation/manager.js";
import { SeatTurnTask } from "../../multiplex/adapter/turns.js";
import { openMultiplex } from "../../multiplex/adapter/index.js";
import { createRoomEngine, RoomDelivery, Rooms } from "../rooms/engine.js";
export function createCoreSessionExtensions(deps = {}) {
    const models = deps.models ?? createRphModels();
    const guidance = deps.guidance ?? createGuidanceResolver();
    const registry = deps.registry ?? createRegistry();
    let current;
    const getHarness = () => {
        if (!current)
            throw new Error("session_unbound");
        return current;
    };
    const context = createContextExtension({ guidance, getHarness, compactionModel: deps.compactionModel,
        promptMap: deps.promptMap });
    const retry = createRetryExtension(getHarness, deps.retry);
    const core = defineExtension({ name: "rph.core", tasks: [RoomDelivery, DelegationTask, SeatTurnTask], sections: [
            activeToolSection,
            section("rph.actor", async ({ read, conversationId }, ctx) => {
                const actor = await read.snapshot(ActorState, conversationId, ctx);
                if (!actor?.id)
                    return;
                const selector = { agent: actor.role ?? actor.id };
                const meta = await guidance.resolve("agent.yml", selector);
                if (meta?.disabled)
                    return;
                for (const key of ["tier", "lane", "profile"]) {
                    const value = meta?.header[key];
                    if (typeof value === "string")
                        selector[key] = value;
                }
                const config = await guidance.resolve("config.yml", selector);
                const definition = await guidance.resolve("PROMPT.md", selector);
                if (definition && !definition.disabled) {
                    return renderTemplate(definition.body, { ...definition.header, actor, config: config?.header }).trim() || undefined;
                }
                const parts = [];
                for (const file of ["identity.md", "system-prompt.md"]) {
                    const doc = await guidance.resolve(file, selector);
                    if (!doc || doc.disabled)
                        continue;
                    const rendered = renderTemplate(doc.body, { ...doc.header, actor, config: config?.header }).trim();
                    if (rendered)
                        parts.push(rendered);
                }
                return parts.length > 0 ? parts.join("\n\n") : undefined;
            }, { tag: false }),
        ] });
    const builtins = [context, retry, core, AcpApprovalExtension];
    for (const extension of [...builtins, ...deps.extensions ?? []])
        registry.install(extension);
    const options = { models, registry, settings: () => ({
            ...deps.settings, compaction: models.calibration.policy(deps.settings?.compaction),
            ...(deps.settings?.extensions ? { extensions: [...builtins, ...deps.settings.extensions] } : {}),
        }) };
    async function bind(harness, root, ctx, storage) {
        current = harness;
        const actors = createActorRegistry(harness, root, models);
        const rootActorId = await actors.ensureRoot(deps.actors?.find(actor => actor.id === "lead") ?? { id: "lead" }, ctx);
        for (const actor of deps.actors ?? [])
            if (actor.id !== "lead")
                await actors.ensure(actor, ctx);
        await harness.commit(async (tx) => { await tx.doc(Rooms); }, ctx);
        const mux = await openMultiplex(harness, actors, root.id, rootActorId, ctx, storage);
        const rooms = createRoomEngine(harness, mux.actors, mux, guidance, deps.attachments);
        await rooms.initialize(ctx);
        const delegation = createDelegationManager(harness);
        return { harness, root, rootActorId, models, guidance, actors: mux.actors, rooms, delegation, mux };
    }
    return { options, bind, registry, models, guidance, close: () => { if (!deps.guidance)
            guidance.close(); } };
}
//# sourceMappingURL=engine.js.map