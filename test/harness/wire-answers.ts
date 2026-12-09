// A provider's answer as each API streams it, for the request tests that play scripted answers over
// the model layer's own fetch: a tool call or text, in Anthropic's Messages, a chat-completions
// server's, OpenAI's Responses and Google's Gemini. A call made at the server's `n`th request takes
// the id `idOf` gives it, so a later step can name it (`call:<id>`). `wire.test.ts` keeps its own
// copy of these, made before this file.
import type { JsonObject } from "../../src/contract";
import { anthropicStream, anthropicTurn, chatStream, chunk } from "../model/support";

/** One answer: a tool call, or text. */
export type Step = { call: string; args: JsonObject } | { text: string };

/** The way a request's address speaks. */
export type Api = "anthropic" | "chat" | "responses" | "gemini";

/** The API a request's address speaks. */
export function apiOf(url: string): Api {
  if (url.includes("/messages")) return "anthropic";
  if (url.endsWith("/responses")) return "responses";
  if (url.includes(":streamGenerateContent")) return "gemini";
  return "chat";
}

/** The id of the call made in the answer to the server's `n`th request (from 1), as pi-ai names it (a Responses call by its call's id and its item's). */
export function idOf(api: Api, n: number): string {
  return api === "anthropic" ? `toolu_${n}` : api === "responses" ? `call_${n}|fc_${n}` : `call_${n}`;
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
