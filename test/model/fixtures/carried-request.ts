// One call on a connection whose model is `claude-sonnet-4-5`, which pi-ai 1.7.0 lists and 1.8.0 no
// longer does, through the model layer: thinking asked, a tool offered, a picture in the question, the
// long cache lifetime asked and no room asked, so that the request shows the model's longest reply,
// how its tools are declared, whether it takes pictures and what it asks of the cache. The body its
// provider is sent, as JSON. `make-carried-request.ts` keeps it as pi-ai 1.7.0 sends it;
// `carried.test.ts` sends it again on the pinned pi-ai. Every text is invented.
import type { Message, SimpleStreamOptions, Tool } from "@earendil-works/pi-ai";
import { PI_AI_VERSION } from "@earendil-works/pi-ai";
import type { ConnectionInput } from "../../../src/contract";
import type { LayerOptions } from "../../../src/model";
import { anthropicStream, anthropicTurn, bodyOf, call, eventStream, rig, USER } from "../support";

export const DROPPED = "claude-sonnet-4-5";
const KEY = "sk-ant-api03-Ferry0123456789abcdefTide";
const LOOKUP: Tool = { name: "lookup", description: "Looks a harbour thing up.", parameters: { type: "object", properties: { what: { type: "string" } }, required: ["what"] } };
const ASK: Message[] = [
  { role: "system", content: "You narrate a harbour town.", toolsAdded: [LOOKUP], timestamp: 1 },
  { role: "user", content: [{ type: "text", text: "What is on this chart?" }, { type: "image", data: "aGFyYm91cg==", mimeType: "image/png" }], timestamp: 1 },
];

/** The connection the call is made on, the model named by `model`. */
export function connectionOn(model: string): ConnectionInput {
  return { name: "Claude", provider: "anthropic", auth: "key", model };
}

/** The body the call on `model` sent its provider, and the pi-ai that sent it. */
export async function carriedRequest(model = DROPPED): Promise<{ piAi: string; body: Record<string, unknown> }> {
  const made = rig({ script: () => eventStream(anthropicStream(anthropicTurn({ text: "A reef, marked twice." }))) });
  try {
    const saved = await made.layer.api.save(USER, connectionOn(model), KEY);
    const agent = await made.layer.agentModel({ user: USER, connectionId: saved.id, model: null, effort: "high" });
    const options: SimpleStreamOptions & LayerOptions = { cacheRetention: "long", ...(agent.thinkingLevel !== "off" ? { reasoning: agent.thinkingLevel } : {}) };
    const answer = await call(agent, ASK, options);
    if (answer.errorMessage !== undefined) throw new Error(answer.errorMessage);
    return { piAi: PI_AI_VERSION, body: bodyOf(made.sent[0]) };
  } finally {
    await made.done();
  }
}
