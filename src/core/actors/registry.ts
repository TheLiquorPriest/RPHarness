// CONTRACT §§5.2,8.2. Pi Durable owns each conversation's AgentDoc and
// rewindable configuration. Actor identity, sampling and the session roster
// share its transaction so Pi AI sees the same choices after a restart.
import type { Models } from "@earendil-works/pi-ai";
import { AgentDoc, configure, defineDoc, type AgentChange, type Conversation,
  type ConversationId, type EntryId, type Harness, type JsonObject, type Tx } from "@earendil-works/pi-durable";
import type { Context } from "@earendil-works/chord/context";
import type { ActorLimits, ActorSampling, ActorToolsSpec, Effort } from "rp-harness/contracts";
import { Actors, ActorState, configureSeat, isActorToolMap } from "./state.ts";
export { Actors, ActorState } from "./state.ts";

const rewind = { version: 1, scope: "conversation", history: "rewindable", fork: "asOf",
  checkpointWhen: () => true } as const;
export const Todo = defineDoc<JsonObject>({
  ...rewind, kind: "rph.todo", initial: () => ({ work: null, items: [] }),
});
export const Workflow = defineDoc<JsonObject>({
  ...rewind, kind: "rph.workflow", initial: () => ({ work: null, chosen: null, loaded: [], skills: [] }),
});
export type Actor = {
  id: string; name?: string; standing?: boolean; agent?: AgentChange;
  role?: string | null; thinkingLevel?: Effort | null;
  sampling?: ActorSampling | null; limits?: ActorLimits | null; tools?: ActorToolsSpec | null;
};

const CORE_EXT_NAMES = ["rph.context", "rph.retry", "rph.core", "rph.seat.tools", "rph.actor.runtime"] as const;

async function ensureConversationDocs(tx: Tx, conversationId: ConversationId) {
  // A saved Pi allowlist predating the core would otherwise select Pi's
  // default summary prose. Preserve tool choices while retaining the hooks.
  const agent = await tx.doc(AgentDoc, conversationId);
  if (Array.isArray(agent.extensions)) {
    for (const name of CORE_EXT_NAMES) if (!agent.extensions.includes(name)) agent.extensions.push(name);
  } else if (agent.extensions?.remove?.some(name => (CORE_EXT_NAMES as readonly string[]).includes(name))) {
    agent.extensions.remove = agent.extensions.remove.filter(name => !(CORE_EXT_NAMES as readonly string[]).includes(name));
  }
  await tx.doc(Todo, conversationId);
  await tx.doc(Workflow, conversationId);
}

/**
 * Conversation-safe root binding for both single-session databases and carried-forward
 * multi-conversation legacy seats. Preserves any existing actor identity on `conversationId`
 * (zero `actor_mismatch`) and never overwrites a sibling conversation's `"actor:lead"` slot.
 */
export async function ensureRootActor(tx: Tx, conversationId: ConversationId, actor: Actor, models?: Models): Promise<string> {
  const actors = await tx.doc(Actors);
  const state = await tx.doc(ActorState, conversationId);
  if (state.id) {
    const existingKey = "actor:" + state.id;
    const listed = actors.byId[existingKey];
    await registerActor(tx, conversationId, { ...actor, id: state.id },
      !listed || listed.conversationId === conversationId, false, models);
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

export async function registerActor(tx: Tx, conversationId: ConversationId, actor: Actor, listed = true,
  rebind = false, models?: Models) {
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
  state.name = actor.name ?? (state.id ? state.name : actor.id);
  state.id = actor.id;
  state.standing = actor.standing ?? state.standing ?? false;
  if (actor.role === null) delete state.role;
  else if (actor.role !== undefined) state.role = actor.role;
  if (actor.sampling === null) delete state.sampling;
  else if (actor.sampling !== undefined) state.sampling = actor.sampling;
  const hadTurnLimit = state.limits?.maxTurns !== undefined;
  if (actor.limits === null) delete state.limits;
  else if (actor.limits !== undefined) state.limits = actor.limits;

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
    } else {
      state.tools = actor.tools;
      const tools = actor.tools;
      if (isActorToolMap(tools)) agent.tools = { remove: Object.keys(tools).filter(name => tools[name] === "off") };
      else agent.tools = Array.isArray(tools) ? [...tools] : { remove: [...tools.remove] };
    }
  }
  await ensureConversationDocs(tx, conversationId);
}

export function createActorRegistry(harness: Harness, root: Conversation, models?: Models) {
  async function ensure(actor: Actor, ctx: Context) {
    const id = await harness.commit(async tx => {
      const existing = (await tx.doc(Actors)).byId["actor:" + actor.id];
      if (existing) {
        await registerActor(tx, existing.conversationId as ConversationId, actor, true, false, models);
        return existing.conversationId as ConversationId;
      }
      const id = actor.id === "lead" ? root.id : (await tx.createConversation({ ownership: { kind: "ownerless" } })).id;
      if (id !== root.id) {
        const model = (await tx.doc(AgentDoc, root.id)).model;
        if (model) await configure(tx, id, { model });
      }
      await registerActor(tx, id, actor, true, false, models);
      return id;
    }, ctx);
    return (await harness.conversation(id, ctx))!;
  }
  async function find(id: string, ctx: Context) {
    const actor = (await harness.snapshot(Actors, ctx))?.byId["actor:" + id];
    return actor && harness.conversation(actor.conversationId as ConversationId, ctx);
  }
  async function ensureRoot(actor: Actor, ctx: Context) {
    return harness.commit(tx => ensureRootActor(tx, root.id, actor, models), ctx);
  }
  return { ensure, ensureRoot, find,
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
        init: (tx, id) => registerActor(tx, id, actor ?? { id: "branch:" + id }, !!actor, rebind, models) }, ctx);
    },
  };
}
export type ActorRegistry = ReturnType<typeof createActorRegistry>;
