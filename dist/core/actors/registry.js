import { AgentDoc, configure, defineDoc } from "@earendil-works/pi-durable";
import { Actors, ActorState, configureSeat, isActorToolMap } from "./state.js";
export { Actors, ActorState } from "./state.js";
const rewind = { version: 1, scope: "conversation", history: "rewindable", fork: "asOf",
    checkpointWhen: () => true };
export const Todo = defineDoc({
    ...rewind, kind: "rph.todo", initial: () => ({ work: null, items: [] }),
});
export const Workflow = defineDoc({
    ...rewind, kind: "rph.workflow", initial: () => ({ work: null, chosen: null, loaded: [], skills: [] }),
});
const CORE_EXT_NAMES = ["rph.context", "rph.retry", "rph.core", "rph.seat.tools", "rph.actor.runtime"];
async function ensureConversationDocs(tx, conversationId) {
    // A saved Pi allowlist predating the core would otherwise select Pi's
    // default summary prose. Preserve tool choices while retaining the hooks.
    const agent = await tx.doc(AgentDoc, conversationId);
    if (Array.isArray(agent.extensions)) {
        for (const name of CORE_EXT_NAMES)
            if (!agent.extensions.includes(name))
                agent.extensions.push(name);
    }
    else if (agent.extensions?.remove?.some(name => CORE_EXT_NAMES.includes(name))) {
        agent.extensions.remove = agent.extensions.remove.filter(name => !CORE_EXT_NAMES.includes(name));
    }
    await tx.doc(Todo, conversationId);
    await tx.doc(Workflow, conversationId);
}
/**
 * Conversation-safe root binding for both single-session databases and carried-forward
 * multi-conversation legacy seats. Preserves any existing actor identity on `conversationId`
 * (zero `actor_mismatch`) and never overwrites a sibling conversation's `"actor:lead"` slot.
 */
export async function ensureRootActor(tx, conversationId, actor, models) {
    const actors = await tx.doc(Actors);
    const state = await tx.doc(ActorState, conversationId);
    if (state.id) {
        const existingKey = "actor:" + state.id;
        const listed = actors.byId[existingKey];
        await registerActor(tx, conversationId, { ...actor, id: state.id }, !listed || listed.conversationId === conversationId, false, models);
        return state.id;
    }
    const primaryKey = "actor:" + actor.id;
    const primary = actors.byId[primaryKey];
    if (!primary || primary.conversationId === conversationId) {
        await registerActor(tx, conversationId, actor, true, false, models);
        return actor.id;
    }
    // Another conversation already holds `actor.id` (e.g. `"lead"` on a shared legacy DB).
    // Bind this conversation under a conversation-scoped actor ID without clobbering siblings.
    const scopedId = `${actor.id}:${conversationId}`;
    await registerActor(tx, conversationId, {
        ...actor,
        id: scopedId,
        name: actor.name ?? actor.id,
    }, true, false, models);
    return scopedId;
}
export async function registerActor(tx, conversationId, actor, listed = true, rebind = false, models) {
    if (!actor.id || actor.id.includes("/") || actor.id.includes("+"))
        throw new Error("actor_id");
    // Named actors are the room roster. Historical branches and task-owned
    // helpers stay addressable via Pi ancestry and TaskGraph without growing
    // the roster (or rewriting it on each fork).
    const actors = listed ? await tx.doc(Actors) : undefined;
    const key = "actor:" + actor.id;
    const existing = actors?.byId[key];
    if (existing && existing.conversationId !== conversationId && !rebind)
        throw new Error("actor_exists");
    const state = await tx.doc(ActorState, conversationId);
    if (state.id && state.id !== actor.id && !rebind)
        throw new Error("actor_mismatch");
    state.name = actor.name ?? (state.id ? state.name : actor.id);
    state.id = actor.id;
    state.standing = actor.standing ?? state.standing ?? false;
    if (actor.role === null)
        delete state.role;
    else if (actor.role !== undefined)
        state.role = actor.role;
    if (actor.sampling === null)
        delete state.sampling;
    else if (actor.sampling !== undefined)
        state.sampling = actor.sampling;
    const hadTurnLimit = state.limits?.maxTurns !== undefined;
    if (actor.limits === null)
        delete state.limits;
    else if (actor.limits !== undefined)
        state.limits = actor.limits;
    const replaceTurns = actor.limits === null || actor.limits?.maxTurns !== undefined ||
        (actor.limits !== undefined && hadTurnLimit);
    await configureSeat(models, tx, conversationId, {
        ...actor.agent,
        ...(actor.thinkingLevel !== undefined && { thinkingLevel: actor.thinkingLevel }),
        ...(replaceTurns && { maxTurns: actor.limits?.maxTurns ?? null }),
    }, listed);
    // Pi's configure takes tool registrations, while the host supplies names.
    // Project exclusions onto Pi's enabled set as well as the invocation guard.
    if (actor.tools !== undefined) {
        const agent = await tx.doc(AgentDoc, conversationId);
        if (actor.tools === null) {
            delete state.tools;
            delete agent.tools;
        }
        else {
            state.tools = actor.tools;
            const tools = actor.tools;
            if (isActorToolMap(tools))
                agent.tools = { remove: Object.keys(tools).filter(name => tools[name] === "off") };
            else
                agent.tools = Array.isArray(tools) ? [...tools] : { remove: [...tools.remove] };
        }
    }
    await ensureConversationDocs(tx, conversationId);
}
export function createActorRegistry(harness, root, models) {
    async function ensure(actor, ctx) {
        const id = await harness.commit(async (tx) => {
            const existing = (await tx.doc(Actors)).byId["actor:" + actor.id];
            if (existing) {
                await registerActor(tx, existing.conversationId, actor, true, false, models);
                return existing.conversationId;
            }
            const id = actor.id === "lead" ? root.id : (await tx.createConversation({ ownership: { kind: "ownerless" } })).id;
            if (id !== root.id) {
                const model = (await tx.doc(AgentDoc, root.id)).model;
                if (model)
                    await configure(tx, id, { model });
            }
            await registerActor(tx, id, actor, true, false, models);
            return id;
        }, ctx);
        return (await harness.conversation(id, ctx));
    }
    async function find(id, ctx) {
        const actor = (await harness.snapshot(Actors, ctx))?.byId["actor:" + id];
        return actor && harness.conversation(actor.conversationId, ctx);
    }
    async function ensureRoot(actor, ctx) {
        return harness.commit(tx => ensureRootActor(tx, root.id, actor, models), ctx);
    }
    return { ensure, ensureRoot, find,
        async stretch(actorId, ctx) {
            const actor = await find(actorId, ctx);
            if (!actor)
                throw new Error("actor_missing");
            return actor.commit(async (tx) => {
                const state = await tx.doc(ActorState, actor.id);
                if (!state.standing)
                    throw new Error("actor_not_standing");
                return tx.appendEntry(actor.id, { kind: "rph.stretch", data: { actorId, stretch: ++state.stretch } });
            }, ctx);
        },
        async fork(parent, at, ctx, actor, rebind = false) {
            return parent.fork(at, { ownership: { kind: "ownerless" },
                init: (tx, id) => registerActor(tx, id, actor ?? { id: "branch:" + id }, !!actor, rebind, models) }, ctx);
        },
    };
}
//# sourceMappingURL=registry.js.map