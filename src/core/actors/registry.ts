// PLAN §3. Actor identity is bound to one Pi conversation. Pi owns the agent
// and forks its rewindable documents at the selected entry, without replay.
import { AgentDoc, configure, defineDoc, type AgentChange, type Conversation,
  type ConversationId, type EntryId, type Harness, type JsonObject, type Tx } from "@earendil-works/pi-durable";
import type { Context } from "@earendil-works/chord/context";
import type { ActorSummary } from "rp-harness/contracts";

const current = { version: 1, scope: "conversation", history: "latest", fork: "initial",
  checkpointWhen: () => true } as const;
const rewind = { ...current, history: "rewindable", fork: "asOf" } as const;
export const Actors = defineDoc<{ byId: Record<string, ActorSummary> }>({
  kind: "rph.actors", version: 1, scope: "session", initial: () => ({ byId: {} }), checkpointWhen: () => true,
});
export const ActorState = defineDoc<{ id: string; name: string; standing: boolean; stretch: number }>({
  ...current, kind: "rph.actor.state", initial: () => ({ id: "", name: "", standing: false, stretch: 0 }),
});
export const Todo = defineDoc<JsonObject>({
  ...rewind, kind: "rph.todo", initial: () => ({ work: null, items: [] }),
});
export const Workflow = defineDoc<JsonObject>({
  ...rewind, kind: "rph.workflow", initial: () => ({ work: null, chosen: null, loaded: [], skills: [] }),
});
export type Actor = { id: string; name?: string; standing?: boolean; agent?: AgentChange };

export async function registerActor(tx: Tx, conversationId: ConversationId, actor: Actor, listed = true, rebind = false) {
  if (!actor.id || actor.id.includes("/") || actor.id.includes("+")) throw new Error("actor_id");
  // Named actors are the room roster. Historical branches and task-owned
  // helpers stay addressable via Pi ancestry and TaskGraph without growing
  // the roster (or rewriting it on each fork).
  const actors = listed ? await tx.doc(Actors) : undefined;
  const key = "actor:" + actor.id;
  const existing = actors?.byId[key];
  if (existing && existing.conversationId !== conversationId && !rebind) throw new Error("actor_exists");
  const state = await tx.doc(ActorState, conversationId);
  if (state.id && state.id !== actor.id && !rebind) throw new Error("actor_mismatch");
  if (!existing || rebind) {
    state.id = actor.id;
    state.name = actor.name ?? (state.name || actor.id);
    state.standing = actor.standing ?? state.standing ?? false;
    if (actors) actors.byId[key] = { id: state.id, name: state.name, conversationId };
    if (actor.agent) await configure(tx, conversationId, actor.agent);
  } else {
    if (actor.name !== undefined) {
      state.name = actor.name;
      if (actors) actors.byId[key] = { id: state.id, name: state.name, conversationId };
    }
    if (actor.standing !== undefined) state.standing = actor.standing;
    if (actor.agent) await configure(tx, conversationId, actor.agent);
  }
  // A saved Pi allowlist predating the core would otherwise select Pi's
  // default summary prose. Preserve tool choices while retaining the hooks.
  const agent = await tx.doc(AgentDoc, conversationId);
  const names = ["rph.context", "rph.retry", "rph.core"];
  if (Array.isArray(agent.extensions)) {
    for (const name of names) if (!agent.extensions.includes(name)) agent.extensions.push(name);
  } else if (agent.extensions?.remove?.some(name => names.includes(name))) {
    agent.extensions.remove = agent.extensions.remove.filter(name => !names.includes(name));
  }
  await tx.doc(Todo, conversationId);
  await tx.doc(Workflow, conversationId);
}

export function createActorRegistry(harness: Harness, root: Conversation) {
  async function ensure(actor: Actor, ctx: Context) {
    const id = await harness.commit(async tx => {
      const existing = (await tx.doc(Actors)).byId["actor:" + actor.id];
      if (existing) {
        await registerActor(tx, existing.conversationId as ConversationId, actor, true);
        return existing.conversationId as ConversationId;
      }
      const id = actor.id === "lead" ? root.id : (await tx.createConversation({ ownership: { kind: "ownerless" } })).id;
      if (id !== root.id) {
        const model = (await tx.doc(AgentDoc, root.id)).model;
        if (model) await configure(tx, id, { model });
      }
      await registerActor(tx, id, actor);
      return id;
    }, ctx);
    return (await harness.conversation(id, ctx))!;
  }
  async function find(id: string, ctx: Context) {
    const actor = (await harness.snapshot(Actors, ctx))?.byId["actor:" + id];
    return actor && harness.conversation(actor.conversationId as ConversationId, ctx);
  }
  return { ensure, find,
    async stretch(actorId: string, ctx: Context) {
      const actor = await find(actorId, ctx);
      if (!actor) throw new Error("actor_missing");
      return actor.commit(async tx => {
        const state = await tx.doc(ActorState, actor.id);
        if (!state.standing) throw new Error("actor_not_standing");
        return tx.appendEntry(actor.id, { kind: "rph.stretch", data: { actorId, stretch: ++state.stretch } });
      }, ctx);
    },
    async fork(parent: Conversation, at: EntryId, ctx: Context, actor?: Actor, rebind = false) {
      return parent.fork(at, { ownership: { kind: "ownerless" },
        init: (tx, id) => registerActor(tx, id, actor ?? { id: "branch:" + id }, !!actor, rebind) }, ctx);
    },
  };
}
export type ActorRegistry = ReturnType<typeof createActorRegistry>;
