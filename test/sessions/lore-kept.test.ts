// The lore that activated, kept across a session's turns (series 1.2's plan, its section 6.2). At a
// turn's start RPH keeps each activated entry's text in the session's cache under its id, named by
// its text's hash: an entry whose text stands is not written again, and a changed text writes one
// file; the briefing lists what the cache keeps that the turn's prompt does not hold, each with its
// size. A lead that lets an entry go keeps the rest: `prompt:kind(lore)` handed to a sub-agent holds
// the other entry whole and the one let go as its line, `lore[id]` asked by name gives it whole all
// the same, and the prompt tool's map says of each entry which, with its size. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Message } from "@earendil-works/pi-ai";
import type { PromptMessage, TurnOutcome, TurnRequest } from "../../src/contract";
import { DEFAULT_SETTINGS } from "../../src/harness/settings";
import { keptLoreFile } from "../../src/helpers";
import { tokensOf } from "../../src/tools/pull";
import { PROMPT, request, type Stage, stage, textOf, WatchedSink } from "../harness/support";
import { entries, played as answered, S1, turn } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const BELL = "The drowned bell lies under the harbour; it rings in storms, and the old keepers counted the rings.";
const BELL_GIST = "A bell under the harbour that rings in storms.";
const GULL = "The gulls nest on the north ledge of Gannet Rock, out of reach of the spray.";
const GULL_MOVED = "The gulls have left the north ledge since the storm; they nest on the lamp gallery now.";
const SIZES = { partTokens: DEFAULT_SETTINGS.partTokens, charsPerToken: DEFAULT_SETTINGS.tokens.charsPerToken };
const CACHE = "sessions/s1/cache/";

/** Plays a turn whose prompt activated the bell's entry and the gulls', the gulls' with `gull` as its text; with `gull` null, the bell's alone. */
async function played(s: Stage, req: TurnRequest, gull: string | null = GULL): Promise<TurnOutcome> {
  const folder = join(s.dir, "host", "lore");
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "bell.json"), JSON.stringify({ id: "bell", source: "harbour-book", title: "The drowned bell", keys: ["bell"], text: BELL, gist: BELL_GIST }));
  if (gull !== null) await writeFile(join(folder, "gull.json"), JSON.stringify({ id: "gull", source: "harbour-book", title: "The gulls' ledge", keys: ["gull"], text: gull }));
  const prompt: PromptMessage[] = [...PROMPT.slice(0, 2), { role: "system", content: `Fixture lore:\n${BELL}${gull !== null ? `\n\n${gull}` : ""}` }, ...PROMPT.slice(2)];
  await s.host.givePrompt(req.scope, {
    messages: prompt,
    activated: [{ id: "bell", source: "harbour-book", title: "The drowned bell" }, ...(gull !== null ? [{ id: "gull", source: "harbour-book", title: "The gulls' ledge" }] : [])],
  });
  return s.harness.answer({ ...req, prompt }, new WatchedSink(s.clock), new AbortController().signal);
}

function all(request: { messages: readonly Message[] }): string {
  return request.messages.map((message) => textOf(message)).join("\n");
}

function answerTo(request: { messages: readonly Message[] }, id: string): string {
  const found = request.messages.find((message) => message.role === "toolResult" && message.toolCallId === id);
  return found === undefined ? "" : textOf(found);
}

test("two turns of one session with the same two entries: the first keeps each in the session's cache, the second writes nothing new; a changed text writes one file; the briefing lists what the cache keeps that the turn's prompt does not hold, with its size", async () => {
  const writes: string[] = [];
  // The session file is read off its `.jsonl`: the session in memory and its file, as before build 2.
  const s = (open = await stage({
    durable: false,
    answers: [answered(1), answered(2), answered(3), answered(4)],
    filesPort: (inner) => ({
      layers: (scope) => inner.layers(scope),
      readBytes: (scope, path, span) => inner.readBytes(scope, path, span),
      places: (scope) => inner.places(scope),
      find: (scope, query) => inner.find(scope, query),
      read: (scope, path, range) => inner.read(scope, path, range),
      write: (scope, path, op, by) => {
        if (path.startsWith(`${CACHE}lore-`)) writes.push(path);
        return inner.write(scope, path, op, by);
      },
    }),
  }));
  // The files the session file's entries of the cache name for lore, in the order kept.
  const lore = async () => (await entries(s)).flatMap((line) => (line.type === "cached" && "key" in line && "file" in line && typeof line.key === "string" && typeof line.file === "string" && line.key.startsWith("lore/") ? [line.file] : []));
  const bell = keptLoreFile("bell", BELL);
  const gull = keptLoreFile("gull", GULL);

  expect((await played(s, turn("t1"))).status).toBe("released");
  expect(writes.sort()).toEqual([`${CACHE}${bell}`, `${CACHE}${gull}`].sort());
  expect((await lore()).sort()).toEqual([bell, gull].sort());
  expect(await s.env.files.read(S1, `${CACHE}${bell}`)).toMatchObject({ status: "read", text: BELL });

  expect((await played(s, turn("t2", { parent: "t1" }))).status).toBe("released");
  // Nothing new is written, and no entry of the cache is added.
  expect(writes).toHaveLength(2);
  expect(await lore()).toHaveLength(2);
  // The turn starts from the host's prompt as it came: both entries whole.
  const second = all(s.model.requests[1]!);
  expect(second).toContain(BELL);
  expect(second).toContain(GULL);
  // The briefing lists none of them: both stand in this turn's prompt, where the prompt map names them.
  expect(second).not.toContain("- Lore entry [");

  expect((await played(s, turn("t3", { parent: "t2" }), GULL_MOVED)).status).toBe("released");
  // The changed text is one file more; the bell's stands.
  const moved = keptLoreFile("gull", GULL_MOVED);
  expect(writes.slice(2)).toEqual([`${CACHE}${moved}`]);
  expect((await lore()).slice(2)).toEqual([moved]);

  // A turn whose prompt holds the bell alone: the briefing lists the gulls' entry as the session keeps it now, with its size and where it is, and not the bell's.
  expect((await played(s, turn("t4", { parent: "t3" }), null)).status).toBe("released");
  expect(writes).toHaveLength(3);
  const fourth = all(s.model.requests[3]!);
  expect(fourth).toContain(`- Lore entry [gull] The gulls' ledge, whole, ${tokensOf(GULL_MOVED.length, SIZES)} tokens: ${CACHE}${moved}`);
  expect(fourth).not.toContain("- Lore entry [bell]");
  expect(fourth).toContain("## What this session has kept that this turn's prompt does not hold");
});

const CHIEF = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [window, delegate, prompt]\ngiven: [prompt:*, briefing]\n---\nFixture chief: you run the turn.\n";
const SCOUT = "---\nname: scout\ndescription: Fixture scout.\nmodel: default\ntools: []\ngiven: [prompt:kind(lore)]\n---\nFixture scout: you count what you are given.\n";

test("a lead lets one entry go: prompt:kind(lore) handed to a sub-agent holds the other whole and the first as its line, lore[id] by name gives it whole, and the prompt's map says which entry is kept and which let go, each with its size", async () => {
  const call = (name: string, id: string, args: Record<string, unknown> = {}) => ({ call: name, args: args as never, id });
  const s = (open = await stage({
    files: { ".agents/chief.md": CHIEF, ".agents/scout.md": SCOUT },
    answers: [
      { pieces: [call("window", "w1", { let_go: [{ name: "lore:bell" }] })] },
      { pieces: [call("delegate", "d1", { agent: "scout", brief: "Count the bells." }), call("prompt", "p1"), call("prompt", "p2", { names: ["lore[bell]", "kind(lore)"] })] },
      { pieces: [{ text: "One bell." }] },
      { pieces: [{ text: "<reply>One bell under the harbour.</reply>" }] },
    ],
  }));

  expect((await played(s, request("t1", { lead: "chief" }))).status).toBe("released");
  const [, second, scout, last] = s.model.requests;
  const bellTokens = tokensOf(BELL.length, SIZES);
  const line = `[bell] The drowned bell (harbour-book), ${bellTokens} tokens, let go by the lead. lore_read {"ids": ["bell"]} reads it whole. The lore's index says of it - ${BELL_GIST}`;

  // In the lead's own window the entry is its line, which names both calls that bring it back and its index line.
  expect(all(second!)).not.toContain(BELL);
  expect(all(second!)).toMatch(new RegExp(`\\[Let go: lore:bell, \\d+ tokens, The drowned bell\\. window \\{"bring_back": \\["lore:bell"\\]\\} brings it back whole, and lore_read \\{"ids": \\["bell"\\]\\} reads it\\. The lore's index says of it - ${BELL_GIST}\\]`));
  // The sub-agent handed prompt:kind(lore) holds the gulls' entry whole and the bell's as its line.
  const handed = all(scout!);
  expect(handed).toContain(GULL);
  expect(handed).toContain(line);
  expect(handed).not.toContain(BELL);
  // The map says which entry the lead keeps whole and which it let go, each with its size.
  const map = answerTo(last!, "p1");
  expect(map).toContain(`lore[bell] - The drowned bell (harbour-book), ${bellTokens} tokens, let go by the lead`);
  expect(map).toContain(`lore[gull] - The gulls' ledge (harbour-book), ${tokensOf(GULL.length, SIZES)} tokens, kept whole by the lead`);
  // Asked for by name, the entry is whole; under kind(lore), its line.
  const named = answerTo(last!, "p2");
  expect(named).toContain(`[bell] The drowned bell (harbour-book)\n${BELL}`);
  expect(named).toContain(line);
  expect(named).toContain(GULL);
});
