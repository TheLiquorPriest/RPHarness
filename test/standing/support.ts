// What the tests of a standing session's pieces of work read of a whole turn on the stage of
// `test/harness/support.ts`: a request's words, whose request it is, what a tool call ended with,
// and the shipped line that says there is nobody to ask. Everything here is invented.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { SHIPPED_GUIDANCE } from "../../src/helpers";
import type { RecordedRequest } from "../../src/testing/rig";
import { type Stage, textOf } from "../harness/support";

/** Every message of a request, as text. */
export function all(r: RecordedRequest): string {
  return r.messages.map((message) => textOf(message)).join("\n");
}

/** Whose request it is: its system message, which opens with its definition's words. */
export function whose(r: RecordedRequest): string {
  return r.messages
    .filter((message) => message.role === "system")
    .map((message) => textOf(message))
    .join("\n");
}

/** What each call of `tool` ended with in the trace, in order: who called it, its text, and the error its details carry. */
export function ended(s: Stage, tool: string): { key: string | undefined; definition: string | undefined; error: string | undefined; text: string }[] {
  return s.trace.of("tool_ended").flatMap((record) => {
    if (record.event.tool !== tool) return [];
    const details = record.event.result.details;
    const error = typeof details === "object" && details !== null && !Array.isArray(details) && typeof details["error"] === "string" ? details["error"] : undefined;
    return [{ key: record.agent?.key, definition: record.agent?.definition, error, text: record.event.result.content.map((part) => (part.type === "text" ? part.text : "")).join("") }];
  });
}

/** The shipped line an agent is answered with when it has nobody to ask (`nobody_to_ask` in `.prompts/delegation.md`). */
export async function nobodyToAsk(): Promise<string> {
  const file = await readFile(join(SHIPPED_GUIDANCE, ".prompts", "delegation.md"), "utf8");
  const line = file.split("\n").find((one) => one.startsWith("nobody_to_ask: "));
  if (line === undefined) throw new Error("The shipped delegation file has no nobody_to_ask line.");
  return line.slice("nobody_to_ask: ".length);
}

/** The shipped inbox's two headings (`.prompts/inbox.md`): the one over the words that woke the session, then the one over what reached it without waking. */
export async function inboxHeadings(): Promise<{ words: string; payloads: string }> {
  const file = await readFile(join(SHIPPED_GUIDANCE, ".prompts", "inbox.md"), "utf8");
  const [words, payloads] = file.split("\n").filter((line) => line.startsWith("## "));
  if (words === undefined || payloads === undefined) throw new Error("The shipped inbox has not its two headings.");
  return { words, payloads };
}
