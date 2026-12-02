// A lore entry inside a part of the prompt the lead let go (B24): where the host gives no text the
// prompt carries and the entry's text as read is not in the prompt as it stands, its window finds no
// place for it; it is as the slice that holds the most of its lines is. The lead lets one of two lore
// slices go with a note, and `prompt:kind(lore)` handed to a sub-agent holds each entry of that slice
// as its line with the lead's note, never its text. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Message } from "@earendil-works/pi-ai";
import { PROMPT, request, type Stage, stage, textOf, WatchedSink } from "../harness/support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

/** The bell's entry as read, and as the prompt carries it, its name filled in: no line of the second stands in the prompt as read. */
const BELL = "The drowned bell lies under the harbour.\nIt rings in storms, {{char}} says.";
const BELL_SHOWN = "The drowned bell lies under the harbour.\nIt rings in storms, Wren says.";
const GULL = "The gulls nest on the north ledge of Gannet Rock.";
const NOTE = "Fixture note: harbour lore, not needed now.";
const CHIEF = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [window, delegate, prompt]\ngiven: [prompt:*, briefing]\n---\nFixture chief: you run the turn.\n";
const SCOUT = "---\nname: scout\ndescription: Fixture scout.\nmodel: default\ntools: []\ngiven: [prompt:kind(lore)]\n---\nFixture scout: you count what you are given.\n";

function all(req: { messages: readonly Message[] }): string {
  return req.messages.map((message) => textOf(message)).join("\n");
}

test("an entry its window found no place for, in a lore slice the lead let go among others, is handed to a sub-agent as its line with the lead's note", async () => {
  const call = (name: string, id: string, args: Record<string, unknown> = {}) => ({ call: name, args: args as never, id });
  const s = (open = await stage({
    files: { ".agents/chief.md": CHIEF, ".agents/scout.md": SCOUT },
    answers: [
      { pieces: [call("window", "w1", { let_go: [{ name: "prompt:message[2]", note: NOTE }] })] },
      { pieces: [call("delegate", "d1", { agent: "scout", brief: "Count the bells." })] },
      { pieces: [{ text: "One bell." }] },
      { pieces: [{ text: "<reply>One bell.</reply>" }] },
    ],
  }));
  const folder = join(s.dir, "host", "lore");
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "bell.json"), JSON.stringify({ id: "bell", source: "harbour-book", title: "The drowned bell", keys: ["bell"], text: BELL }));
  await writeFile(join(folder, "gull.json"), JSON.stringify({ id: "gull", source: "harbour-book", title: "The gulls' ledge", keys: ["gull"], text: GULL }));
  // Two lore parts: the bell's and the gulls' entries in the first, which the lead lets go; other lore in the second, which it keeps.
  const prompt = [...PROMPT.slice(0, 2), { role: "system" as const, content: `${BELL_SHOWN}\n\n${GULL}`, kind: "lore" as const }, { role: "system" as const, content: "Fixture other lore: the tide tables.", kind: "lore" as const }, ...PROMPT.slice(2)];
  const req = request("t1", { lead: "chief" });
  await s.host.givePrompt(req.scope, { messages: prompt, activated: [{ id: "bell", source: "harbour-book", title: "The drowned bell" }, { id: "gull", source: "harbour-book", title: "The gulls' ledge" }] });
  expect((await s.harness.answer({ ...req, prompt }, new WatchedSink(s.clock), new AbortController().signal)).status).toBe("released");

  const handed = all(s.model.requests[2]!);
  expect(handed).not.toContain("It rings in storms");
  expect(handed).not.toContain(GULL);
  expect(handed).toMatch(new RegExp(`\\[bell\\] The drowned bell \\(harbour-book\\), \\d+ tokens, let go by the lead\\. .* The lead's note - ${NOTE}`));
  expect(handed).toMatch(new RegExp(`\\[gull\\] The gulls' ledge \\(harbour-book\\), \\d+ tokens, let go by the lead\\. .* The lead's note - ${NOTE}`));
});
