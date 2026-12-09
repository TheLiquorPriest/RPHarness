// An answer from OpenRouter that stopped with nothing in it, its upstream's own reason not a clean
// stop, is the failed call it is: sorted `other`, made again as the settings say, its native reason
// carried as the failure's stop reason. One that stopped empty for a clean reason ends as it is.
// Every text is invented.

import { afterEach, expect, test } from "bun:test";
import type { AssistantMessage, Message, SimpleStreamOptions } from "@earendil-works/pi-ai";
import { factsOn } from "../../src/model/failure";
// Loaded before the clock is moved: pi-ai loads its API at the first call, and the rig takes a call still loading for one that is waiting on a timer.
import "@earendil-works/pi-ai/api/openai-completions";
import type { ConnectionInput } from "../../src/contract";
import type { LayerEvent, LayerOptions } from "../../src/model";
import type { Rig } from "./support";
import { call, chatStream, chunk, eventStream, rig, USER } from "./support";

const ASK: Message[] = [{ role: "user", content: "Is the ferry in?", timestamp: 1 }];
const ROUTER: ConnectionInput = { name: "Router", provider: "openrouter", auth: "key", model: "deepseek/deepseek-v4-flash" };
const ROUTER_KEY = "sk-or-v1-0123456789abcdefghijklmn";

let r: Rig | undefined;
afterEach(async () => {
  await r?.done();
  r = undefined;
});

/** OpenRouter's last chunk: a `stop`, with its upstream's own reason. */
function stopped(native: string): Record<string, unknown> {
  return { id: "chatcmpl-1", object: "chat.completion.chunk", created: 1, model: "served-model", choices: [{ index: 0, delta: {}, finish_reason: "stop", native_finish_reason: native }] };
}

/** Each request's answer in turn, the last for every request after; the answer the call ends with, every request made, and what the call's run was told. */
async function answers(streams: string[]): Promise<{ answer: AssistantMessage; sent: number; heard: LayerEvent[] }> {
  let n = 0;
  const made = rig({ script: () => eventStream(streams[Math.min(n++, streams.length - 1)]!) });
  r = made;
  const saved = await made.layer.api.save(USER, ROUTER, ROUTER_KEY);
  const agent = await made.layer.agentModel({ user: USER, connectionId: saved.id, model: null, effort: "off" });
  const heard: LayerEvent[] = [];
  const options: SimpleStreamOptions & LayerOptions = { heard: (event) => heard.push(event) };
  const answer = await made.clock.settle(call(agent, ASK, options));
  return { answer, sent: made.sent.length, heard: heard.filter((event) => event.kind !== "cache" && event.kind !== "priced") };
}

const ANSWER = chatStream([chunk({ role: "assistant", content: "It came in at noon." }), chunk({}, "stop")]);

test("an empty stop whose native reason is not a clean stop is made again, and the next answer is the call's", async () => {
  const { answer, sent } = await answers([chatStream([chunk({ role: "assistant" }), stopped("OTHER")]), ANSWER]);
  expect(sent).toBe(2);
  expect(answer.stopReason).toBe("stop");
  expect(answer.content).toEqual([{ type: "text", text: "It came in at noon." }]);
});

test("one that thought first ends the call as a failure its run sorts and makes again, its native reason the failure's stop reason", async () => {
  const { answer, sent, heard } = await answers([chatStream([chunk({ role: "assistant", reasoning: "Weighing the tide tables." }), stopped("insufficient_system_resource")]), ANSWER]);
  expect(sent).toBe(1);
  expect(answer.stopReason).toBe("error");
  expect(answer.rawStopReason).toBe("stop.insufficient_system_resource");
  expect(heard).toEqual([]);
  expect(factsOn(answer)).toEqual({ status: 200, stop: "stop.insufficient_system_resource" });
});

test("an empty stop whose native reason is a clean stop ends as it is, once", async () => {
  const { answer, sent, heard } = await answers([chatStream([chunk({ role: "assistant" }), stopped("end_turn")]), ANSWER]);
  expect(sent).toBe(1);
  expect(answer.stopReason).toBe("stop");
  expect(answer.content.filter((block) => block.type === "text" && block.text !== "")).toEqual([]);
  expect(heard).toEqual([]);
});
