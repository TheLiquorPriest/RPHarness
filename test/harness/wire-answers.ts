// A provider's answer as each API streams it, for the request tests that play scripted answers over
// the model layer's own fetch: a tool call or text, in Anthropic's Messages, a chat-completions
// server's, OpenAI's Responses and Google's Gemini; and Bedrock's Converse, whose answer is an event
// stream of binary frames, for a server of the test's that the AWS SDK's own handler reaches. A call made at the server's `n`th request takes
// the id `idOf` gives it, so a later step can name it (`call:<id>`). `wire.test.ts` keeps its own
// copy of these, made before this file.
import type { JsonObject } from "../../src/contract";
import { anthropicStream, anthropicTurn, chatStream, chunk } from "../model/support";

/** One answer: a tool call, or text. */
export type Step = { call: string; args: JsonObject } | { text: string };

/** The way a request's address speaks. */
export type Api = "anthropic" | "chat" | "responses" | "gemini" | "bedrock";

/** The API a request's address speaks. */
export function apiOf(url: string): Api {
  if (url.includes("/converse-stream")) return "bedrock";
  if (url.includes("/messages")) return "anthropic";
  if (url.endsWith("/responses")) return "responses";
  if (url.includes(":streamGenerateContent")) return "gemini";
  return "chat";
}

/** The id of the call made in the answer to the server's `n`th request (from 1), as pi-ai names it (a Responses call by its call's id and its item's). */
export function idOf(api: Api, n: number): string {
  return api === "anthropic" ? `toolu_${n}` : api === "responses" ? `call_${n}|fc_${n}` : api === "bedrock" ? `tooluse_${n}` : `call_${n}`;
}

function anthropicAnswer(step: Step, n: number): string {
  return anthropicStream(anthropicTurn("call" in step ? { tool: { id: idOf("anthropic", n), name: step.call, input: step.args } } : { text: step.text }));
}

function chatAnswer(step: Step, n: number): string {
  if ("text" in step) return chatStream([chunk({ role: "assistant", content: step.text }), chunk({}, "stop")]);
  return chatStream([chunk({ role: "assistant", tool_calls: [{ index: 0, id: idOf("chat", n), type: "function", function: { name: step.call, arguments: JSON.stringify(step.args) } }] }), chunk({}, "tool_calls")]);
}

function responsesAnswer(step: Step, n: number): string {
  const events: JsonObject[] = [{ type: "response.created", response: { id: `resp_${n}`, object: "response", status: "in_progress", output: [] } }];
  if ("text" in step) {
    const item = { type: "message", id: `msg_${n}`, role: "assistant", status: "completed", content: [{ type: "output_text", text: step.text, annotations: [] }] };
    events.push(
      { type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", content: [] } },
      { type: "response.output_text.delta", output_index: 0, content_index: 0, item_id: `msg_${n}`, delta: step.text },
      { type: "response.output_item.done", output_index: 0, item },
    );
  } else {
    const item = { type: "function_call", id: `fc_${n}`, call_id: `call_${n}`, name: step.call, arguments: JSON.stringify(step.args), status: "completed" };
    events.push({ type: "response.output_item.added", output_index: 0, item: { ...item, arguments: "", status: "in_progress" } }, { type: "response.function_call_arguments.done", output_index: 0, item_id: `fc_${n}`, arguments: item.arguments }, { type: "response.output_item.done", output_index: 0, item });
  }
  events.push({ type: "response.completed", response: { id: `resp_${n}`, object: "response", status: "completed", output: [], usage: { input_tokens: 10, output_tokens: 3, total_tokens: 13 } } });
  return events.map((event) => `event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`).join("");
}

function geminiAnswer(step: Step, n: number): string {
  const part = "text" in step ? { text: step.text } : { functionCall: { id: idOf("gemini", n), name: step.call, args: step.args } };
  return `data: ${JSON.stringify({ candidates: [{ content: { role: "model", parts: [part] }, finishReason: "STOP", index: 0 }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 3, totalTokenCount: 13 } })}\r\n\r\n`;
}

/** The answer to the server's `n`th request, in the form its address speaks. */
export function streamed(api: Api, step: Step, n: number): string {
  if (api === "anthropic") return anthropicAnswer(step, n);
  if (api === "responses") return responsesAnswer(step, n);
  if (api === "gemini") return geminiAnswer(step, n);
  return chatAnswer(step, n);
}

/** One frame of an event stream (`application/vnd.amazon.eventstream`): its length, its headers' length and their check, the headers (each a string), the event's JSON and the frame's check. */
function frame(type: string, event: JsonObject): Uint8Array {
  const encoder = new TextEncoder();
  const headers: Uint8Array[] = [];
  for (const [name, value] of [[":event-type", type], [":message-type", "event"], [":content-type", "application/json"]] as const) {
    const n = encoder.encode(name);
    const v = encoder.encode(value);
    const header = new Uint8Array(1 + n.length + 1 + 2 + v.length);
    header[0] = n.length;
    header.set(n, 1);
    header[1 + n.length] = 7;
    new DataView(header.buffer).setUint16(2 + n.length, v.length);
    header.set(v, 4 + n.length);
    headers.push(header);
  }
  const head = new Uint8Array(headers.reduce((sum, header) => sum + header.length, 0));
  let at = 0;
  for (const header of headers) {
    head.set(header, at);
    at += header.length;
  }
  const payload = encoder.encode(JSON.stringify(event));
  const total = 12 + head.length + payload.length + 4;
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint32(0, total);
  view.setUint32(4, head.length);
  view.setUint32(8, Bun.hash.crc32(out.subarray(0, 8)));
  out.set(head, 12);
  out.set(payload, 12 + head.length);
  view.setUint32(total - 4, Bun.hash.crc32(out.subarray(0, total - 4)));
  return out;
}

/** The answer to a Bedrock server's `n`th request: its frames, text or one tool call, then its stop and its usage. */
export function bedrockStreamed(step: Step, n: number): Uint8Array {
  const frames = [frame("messageStart", { role: "assistant" })];
  if ("text" in step) frames.push(frame("contentBlockDelta", { contentBlockIndex: 0, delta: { text: step.text } }));
  else {
    frames.push(frame("contentBlockStart", { contentBlockIndex: 0, start: { toolUse: { toolUseId: idOf("bedrock", n), name: step.call } } }));
    frames.push(frame("contentBlockDelta", { contentBlockIndex: 0, delta: { toolUse: { input: JSON.stringify(step.args) } } }));
  }
  frames.push(frame("contentBlockStop", { contentBlockIndex: 0 }), frame("messageStop", { stopReason: "text" in step ? "end_turn" : "tool_use" }), frame("metadata", { usage: { inputTokens: 10, outputTokens: 3, totalTokens: 13 }, metrics: { latencyMs: 1 } }));
  const out = new Uint8Array(frames.reduce((sum, one) => sum + one.length, 0));
  let at = 0;
  for (const one of frames) {
    out.set(one, at);
    at += one.length;
  }
  return out;
}

/** The cache points Bedrock takes in one request, for Claude. */
const BEDROCK_POINTS = 4;

/**
 * What Bedrock's Converse refuses of a request's body, by its documented rules, in its own words; undefined where it takes it: a
 * conversation that does not begin with the user's message, two neighbours of one role, a message with no content or a text
 * block that holds nothing, and more cache points than it takes.
 */
export function bedrockRefused(body: string): string | undefined {
  const parsed = JSON.parse(body) as { system?: unknown[]; toolConfig?: { tools?: unknown[] }; messages?: { role: string; content: unknown[] }[] };
  const messages = parsed.messages ?? [];
  if (messages[0]?.role !== "user") return "A conversation must start with a user message. Try again with a conversation that starts with a user message.";
  for (const [at, message] of messages.entries()) {
    if (at > 0 && messages[at - 1]!.role === message.role) return "A conversation must alternate between user and assistant roles. Make sure the conversation alternates between user and assistant roles and try again.";
    if (message.content.length === 0) return `The content field in the Message object at messages.${at} is empty. Add a ContentBlock object to the content field and try again.`;
    if (message.content.some((block) => typeof block === "object" && block !== null && "text" in block && String((block as { text: unknown }).text).trim() === "")) return `The text field in the ContentBlock object at messages.${at} is blank. Add text to the text field, and try again.`;
  }
  const points = JSON.stringify([parsed.system ?? [], parsed.toolConfig?.tools ?? [], messages]).split('"cachePoint"').length - 1;
  if (points > BEDROCK_POINTS) return `A maximum of ${BEDROCK_POINTS} blocks with cachePoint are allowed, but ${points} were passed.`;
  return undefined;
}

/** Bedrock's answer to a request it refuses: a validation error, as its service sends one. */
export function bedrockRefusal(message: string): { status: number; headers: Record<string, string>; body: string } {
  return { status: 400, headers: { "content-type": "application/json", "x-amzn-errortype": "ValidationException:http://internal.amazon.com/coral/com.amazon.bedrock/" }, body: JSON.stringify({ message }) };
}
