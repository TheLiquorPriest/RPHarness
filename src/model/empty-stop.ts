// An answer that stopped with nothing in it, which its upstream's own reason calls a failure. OpenRouter
// reports any upstream finish reason it has no failure of its own for as a `stop`, and names the
// upstream's in `native_finish_reason`, which pi-ai keeps as the answer's `rawStopReason`
// (`stop.<native reason>`). An answer that stopped so with no text and no tool call (thinking does
// not count: a provider's failure often comes after its reasoning streamed) and a native reason that
// is not a clean stop is a failed call: the product sorts it as one (`failure.ts`, `other`) and makes
// it again as the user's settings say, its native reason carried as the failure's stop reason.
//
// pi-ai 1.7.0 judged so itself; 1.8.0 errs only on `MALFORMED_RESPONSE` and lets every other empty
// stop end the work in silence. Which native reasons are clean is the product's policy over pi-ai's
// data, kept here alone. It is judged in the connection's stream, where every call passes, a
// conversation's or not: Pi's hook after a response returns nothing, so nothing after the stream could
// change what Pi does next with the answer.
import type { AssistantMessage } from "@earendil-works/pi-ai";

/**
 * Native reasons that are a clean stop, lowercase (upstreams differ in case): pi-ai 1.7.0's list of
 * OpenRouter's, without Gemini's `OTHER` and DeepSeek's `insufficient_system_resource`, which their
 * providers document as failures. A reason missing here costs an empty answer a few tries; a failure
 * missing would end the work in silence.
 */
const CLEAN_STOPS: Readonly<Record<string, true>> = { stop: true, end_turn: true, stop_sequence: true, eos: true, complete: true, completed: true, pause_turn: true, compaction: true, end_of_stream: true };

/** The answer, as the failed call it is, where it stopped empty for a native reason that is not a clean stop (see the head of this file); none for any other. */
export function emptyStopFailure(answer: AssistantMessage): AssistantMessage | undefined {
  if (answer.api !== "openai-completions" || answer.stopReason !== "stop") return undefined;
  const native = answer.rawStopReason?.startsWith("stop.") === true ? answer.rawStopReason.slice("stop.".length) : undefined;
  if (native === undefined || native === "" || Object.hasOwn(CLEAN_STOPS, native.toLowerCase())) return undefined;
  if (answer.content.some((block) => block.type === "toolCall" || (block.type === "text" && block.text.trim() !== ""))) return undefined;
  const { errorMessage: _none, ...rest } = answer;
  return { ...rest, content: [...answer.content], stopReason: "error" };
}
