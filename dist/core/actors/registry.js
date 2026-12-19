// PLAN §3. Actor identity is bound to one Pi conversation. Pi owns the agent
// and forks its rewindable documents at the selected entry, without replay.
import { AgentDoc, configure, defineDoc } from "@earendil-works/pi-durable";
const current = { version: 1, scope: "conversation", history: "latest", fork: "initial",
    checkpointWhen: () => true };
const rewind = { ...current, history: "rewindable", fork: "asOf" };
export const Actors = defineDoc({
    kind: "rph.actors", version: 1, scope: "session", initial: () => ({ byId: {} }), checkpointWhen: () => true,
});
export const ActorState = defineDoc({
    ...current, kind: "rph.actor.state", initial: () => ({ id: "", name: "", standing: false, stretch: 0 }),
});
export const Todo = defineDoc({
    ...rewind, kind: "rph.todo", initial: () => ({ work: null, items: [] }),
});
export const Workflow = defineDoc({
    ...rewind, kind: "rph.workflow", initial: () => ({ work: null, chosen: null, loaded: [], skills: [] }),
});
const CORE_EXT_NAMES = ["rph.context", "rph.retry", "rph.core"];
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
export async function ensureRootActor(tx, conversationId, actor) {
    const actors = await tx.doc(Actors);
    const state = await tx.doc(ActorState, conversationId);
    if (state.id) {
        const existingKey = "actor:" + state.id;
        const listed = actors.byId[existingKey];
        if (!listed) {
            actors.byId[existingKey] = { id: state.id, name: state.name || state.id, conversationId };
        }
        if (actor.agent)
            await configure(tx, conversationId, actor.agent);
        await ensureConversationDocs(tx, conversationId);
        return state.id;
    }
    const primaryKey = "actor:" + actor.id;
    const primary = actors.byId[primaryKey];
    if (!primary || primary.conversationId === conversationId) {
        await registerActor(tx, conversationId, actor, true);
        return actor.id;
    }
    // Another conversation already holds `actor.id` (e.g. `"lead"` on a shared legacy DB).
    // Bind this conversation under a conversation-scoped actor ID without clobbering siblings.
    const scopedId = `${actor.id}:${conversationId}`;
    await registerActor(tx, conversationId, {
        ...actor,
        id: scopedId,
        name: actor.name ?? actor.id,
    }, true);
    return scopedId;
}
export async function registerActor(tx, conversationId, actor, listed = true, rebind = false) {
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
    if (!existing || rebind) {
        state.id = actor.id;
        state.name = actor.name ?? (state.name || actor.id);
        state.standing = actor.standing ?? state.standing ?? false;
        if (actors)
            actors.byId[key] = { id: state.id, name: state.name, conversationId };
        if (actor.agent)
            await configure(tx, conversationId, actor.agent);
    }
    else {
        if (actor.name !== undefined) {
            state.name = actor.name;
            if (actors)
                actors.byId[key] = { id: state.id, name: state.name, conversationId };
        }
        if (actor.standing !== undefined)
            state.standing = actor.standing;
        if (actor.agent)
            await configure(tx, conversationId, actor.agent);
    }
    await ensureConversationDocs(tx, conversationId);
}
export function createActorRegistry(harness, root) {
    async function ensure(actor, ctx) {
        const id = await harness.commit(async (tx) => {
            const existing = (await tx.doc(Actors)).byId["actor:" + actor.id];
            if (existing) {
                await registerActor(tx, existing.conversationId, actor, true);
                return existing.conversationId;
            }
            const id = actor.id === "lead" ? root.id : (await tx.createConversation({ ownership: { kind: "ownerless" } })).id;
            if (id !== root.id) {
                const model = (await tx.doc(AgentDoc, root.id)).model;
                if (model)
                    await configure(tx, id, { model });
            }
            await registerActor(tx, id, actor);
            return id;
        }, ctx);
        return (await harness.conversation(id, ctx));
    }
    async function find(id, ctx) {
        const actor = (await harness.snapshot(Actors, ctx))?.byId["actor:" + id];
        return actor && harness.conversation(actor.conversationId, ctx);
    }
    async function ensureRoot(actor, ctx) {
        return harness.commit(tx => ensureRootActor(tx, root.id, actor), ctx);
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
                init: (tx, id) => registerActor(tx, id, actor ?? { id: "branch:" + id }, !!actor, rebind) }, ctx);
        },
    };
}
//# sourceMappingURL=registry.js.map