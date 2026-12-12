// What the tests of the door, the rescue and the count share: an invented harbor ledger in the chat's
// own workspace, a lead that reads it, and how a test finds what the model read. Every text is invented.
import type { Message } from "@earendil-works/pi-ai";
import { type RecordedRequest, textOf } from "./support";

export const PLACE = "chats/wren-hale/lighthouse/persistent-workspace/";
export const LEDGER_PATH = "persistent-workspace/ledger.md";
/** A shelf of the ledger: its heading, then forty lines of crates. */
export const shelf = (n: number): string => [`## Shelf ${n}`, ...Array.from({ length: 40 }, (_, i) => `Fixture ledger shelf ${n}, line ${i + 1}: a crate of rope and tar.`)].join("\n");
/** About 25,000 characters: some 7,800 tokens at three characters and a fifth to one, past a door of 6,000. */
export const LEDGER = ["# Fixture harbor ledger", ...Array.from({ length: 12 }, (_, n) => shelf(n + 1))].join("\n\n");
/** A lead that holds `tools`. */
export const lead = (tools: readonly string[]): string => `---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [${tools.join(", ")}]\n---\nFixture chief: you run the turn.\n`;
export const CHIEF = lead(["file_read", "skill_load", "window"]);
export const REPLY = { pieces: [{ text: "<reply>The crates are counted.</reply>" }] };
/** A provider's refusal of a request as too long, with its count of it and its model's most. */
export const TOO_LONG = (tokens: number) => ({ pieces: [], end: { error: `prompt is too long: ${tokens} tokens > 64000 maximum` } });
/** A provider's refusal of a request as too long that names no count and no most. */
export const TOO_LONG_BARE = { pieces: [], end: { error: "prompt is too long" } };

export const call = (name: string, args: Record<string, unknown>, id: string) => ({ pieces: [{ call: name, args: args as never, id }] });

/** The answer a call got, as the model read it on a request. */
export function answered(messages: readonly Message[], id: string): string {
  const result = messages.find((message) => message.role === "toolResult" && message.toolCallId === id);
  return result === undefined ? "" : textOf(result);
}

/** The path a door's line says the whole is kept at. */
export function keptAt(line: string): string {
  const found = /The whole is kept in (\S+?)\.(?: |\])/.exec(line)?.[1];
  if (found === undefined) throw new Error(`No path in: ${line.slice(0, 200)}`);
  return found;
}

/** Every text of a request, one after another. */
export function all(req: RecordedRequest): string {
  return req.messages.map((message) => textOf(message)).join("\n");
}
