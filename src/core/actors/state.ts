// CONTRACT §§4.1,5.2,8.2. Project Pi Durable's AgentDoc and Pi AI's supported
// effort into the named roster in the same transaction as the configuration.
import type { Models } from "@earendil-works/pi-ai";
import { clampThinkingLevel } from "@earendil-works/pi-ai/models";
import { AgentDoc, configure, defineDoc, type AgentChange, type ConversationId, type Tx } from "@earendil-works/pi-durable";
import type { ActorSummary, ActorToolsSpec } from "rp-harness/contracts";

export const Actors = defineDoc<{ byId: Record<string, ActorSummary> }>({
  kind: "rph.actors", version: 1, scope: "session", initial: () => ({ byId: {} }), checkpointWhen: () => true,
});
type ActorRecord = Omit<ActorSummary, "conversationId" | "standing"> & {
  standing: boolean; stretch: number; tools?: ActorToolsSpec;
};
export const ActorState = defineDoc<ActorRecord>({
  version: 1, scope: "conversation", history: "latest", fork: "initial", checkpointWhen: () => true,
  kind: "rph.actor.state", initial: () => ({ id: "", name: "", standing: false, stretch: 0 }),
});

export function isActorToolMap(tools?: ActorToolsSpec): tools is Record<string, "on" | "off" | "deferred"> {
  return !!tools && !Array.isArray(tools) && !Array.isArray(tools.remove);
}

export function actorSummary(state: ActorRecord, conversationId: ConversationId) {
  const { id, role, name, standing, model, thinkingLevel, sampling, limits } = state;
  return { id, name, conversationId, standing,
    ...(role && { role }), ...(model && { model }), ...(thinkingLevel && { thinkingLevel }),
    ...(sampling && { sampling }), ...(limits && { limits }) };
}

// Only registration may add a roster entry. Configuring a helper or a
// conversation replaced by a fork must never promote it to a named seat.
export async function configureSeat(models: Models | undefined, tx: Tx, id: ConversationId,
  change?: AgentChange, listed?: boolean) {
  if (change) await configure(tx, id, change);
  const agent = await tx.doc(AgentDoc, id);
  const model = agent.model && models?.getModel(agent.model.provider, agent.model.modelId);
  if (model && agent.thinkingLevel !== undefined) {
    const level = clampThinkingLevel(model, agent.thinkingLevel);
    if (level !== agent.thinkingLevel) await configure(tx, id, { thinkingLevel: level });
  }
  const state = await tx.doc(ActorState, id);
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
