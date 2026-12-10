// What a long session carries, on the seat (build 2): its session's lines kept in its root session's
// database, never a file read off disk here. A session compacts as it does without the seat (the
// rule's call before it, the summary in the older turns' place, the run going on), and the summary
// still stands after the harness is started again over the same storage; a continue goes on from the
// turn it continues; the lore that activated is kept in the session's cache across turns, a changed
// text once more, the briefing listing what this turn's prompt does not hold, after a restart too; and
// an entry the host has the turn start with let go stays a line. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Message } from "@earendil-works/pi-ai";
import type { PromptMessage, TurnOutcome, TurnRequest } from "../../src/contract";
import { DEFAULT_SETTINGS } from "../../src/harness/settings";
import { keptLoreFile } from "../../src/helpers";
import { tokensOf } from "../../src/tools/pull";
import { PROMPT, type Stage, stage, textOf, WatchedSink } from "../harness/support";
import { carried, inOrder, play, played, S1, SAVE, SAVE_RULE, SAVE_TEXT, said, turn } from "../sessions/support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

/** A reserve as large as the scripted model's window less one: every first call is past it. */
const TIGHT = "compaction:\n  reserveTokens: 63999\n  keepTurns: 2\n";
const COMPACTION_WORDS = "Write what this session must still have after the detail is gone";

test("a session on the seat compacts: the rule's call first, then the summary in the older turns' place, and the run goes on; started again, the next turn carries the newest summary", async () => {
  const s = (open = await stage({
    durable: true,
    config: TIGHT,
    files: { [SAVE_RULE]: SAVE },
    answers: [played(1), played(2), played(3), said("Saved."), said("Fixture summary one: the tide was checked."), played(4), said("Saved again."), said("Fixture summary two: the keeper was told."), played(5), said("Saved a third time."), said("Fixture summary three: the boat came."), played(6)],
  }));
  await play(s, ["t1", "t2", "t3", "t4", "t5"]);
  const [, , , save, summary, fourth, , second, fifth] = s.model.requests;
  expect(s.model.requests).toHaveLength(9);
  expect(textOf(save!.messages.at(-1)!)).toContain(SAVE_TEXT);
  expect(inOrder(carried(save!, 2), ["Intent 1.", "Intent 2.", "Intent 3."])).toBe(true);
  expect(textOf(summary!.messages[0]!)).toContain(COMPACTION_WORDS);
  const four = carried(fourth!);
  expect(inOrder(four, ["Fixture summary one: the tide was checked.", "Intent 2.", "Intent 3."])).toBe(true);
  expect(four).not.toContain("Intent 1.");
  expect(inOrder(second!.messages.slice(1).map((message) => textOf(message)).join("\n"), ["Fixture summary one: the tide was checked.", "Intent 2."])).toBe(true);
  const five = carried(fifth!);
  expect(inOrder(five, ["Fixture summary two: the keeper was told.", "Intent 3.", "Intent 4."])).toBe(true);
  for (const gone of ["Fixture summary one", "Intent 2."]) expect(five).not.toContain(gone);
  expect(s.trace.of("compacted").map((record) => [record.event.session, record.event.keptTurns])).toEqual([
    ["s1", 2],
    ["s1", 2],
  ]);

  // Started again over the same storage: the session's lines come from its database, and its next turn compacts from the newest summary.
  await s.restart(true);
  await play(s, ["t6"], "t5");
  const [again, , sixth] = s.model.requests.slice(9);
  expect(textOf(again!.messages.at(-1)!)).toContain(SAVE_TEXT);
  expect(inOrder(carried(again!, 2), ["Fixture summary two: the keeper was told.", "Intent 3.", "Intent 4.", "Intent 5."])).toBe(true);
  const six = carried(sixth!);
  expect(inOrder(six, ["Fixture summary three: the boat came.", "Intent 4.", "Intent 5."])).toBe(true);
  expect(six).not.toContain("Intent 3.");
  expect((await s.harness.sessions.get(S1))?.turns).toBe(6);
});

test("a continue on the seat goes on from the turn it continues, after a restart too: its work stays carried by the continue and by the turn after it, and the closing it made still holds", async () => {
  const s = (open = await stage({
    durable: true,
    answers: [
      said("<intent>Intent one.</intent><reply>Reply one.</reply>"),
      said("<intent>Intent two.</intent><reply>Reply two.</reply>"),
      said("<intent>Intent three.</intent><reply>Reply three.</reply>"),
      said("<intent>Intent three, continued.</intent><reply>More of reply three.</reply>"),
      said("<intent>Intent four.</intent><reply>Reply four.</reply>"),
    ],
  }));
  await play(s, ["t1", "t2", "t3"]);
  expect(await s.harness.sessions.close({ ...S1, turn: "t3" })).toMatchObject({ state: "closed", closedBy: "t3" });

  await s.restart(true);
  expect((await s.turn(turn("t3", { kind: "continue", parent: "t2" }))).outcome.status).toBe("released");
  expect(await s.harness.sessions.get(S1)).toMatchObject({ state: "closed", closedBy: "t3", turns: 3 });
  expect((await s.turn(turn("t4", { parent: "t3" }))).outcome.status).toBe("released");

  const [, , , continued, fourth] = s.model.requests;
  expect(inOrder(carried(continued!), ["Intent one.", "Intent two.", "Intent three."])).toBe(true);
  expect(inOrder(carried(fourth!), ["Intent one.", "Intent two.", "Intent three.", "Intent three, continued."])).toBe(true);
});

const BELL = "The drowned bell lies under the harbour; it rings in storms, and the old keepers counted the rings.";
const GULL = "The gulls nest on the north ledge of Gannet Rock, out of reach of the spray.";
const GULL_MOVED = "The gulls have left the north ledge since the storm; they nest on the lamp gallery now.";
const SIZES = { partTokens: DEFAULT_SETTINGS.partTokens, charsPerToken: DEFAULT_SETTINGS.tokens.charsPerToken };
const CACHE = "sessions/s1/cache/";

/** Plays a turn whose prompt activated the bell's entry and the gulls', the gulls' with `gull` as its text; with `gull` null, the bell's alone. */
async function lorePlayed(s: Stage, req: TurnRequest, gull: string | null = GULL): Promise<TurnOutcome> {
  const folder = join(s.dir, "host", "lore");
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "bell.json"), JSON.stringify({ id: "bell", source: "harbour-book", title: "The drowned bell", keys: ["bell"], text: BELL }));
  if (gull !== null) await writeFile(join(folder, "gull.json"), JSON.stringify({ id: "gull", source: "harbour-book", title: "The gulls' ledge", keys: ["gull"], text: gull }));
  const prompt: PromptMessage[] = [...PROMPT.slice(0, 2), { role: "system", content: `Fixture lore:\n${BELL}${gull !== null ? `\n\n${gull}` : ""}` }, ...PROMPT.slice(2)];
  await s.host.givePrompt(req.scope, { messages: prompt, activated: [{ id: "bell", source: "harbour-book", title: "The drowned bell" }, ...(gull !== null ? [{ id: "gull", source: "harbour-book", title: "The gulls' ledge" }] : [])] });
  return s.harness.answer({ ...req, prompt }, new WatchedSink(s.clock), new AbortController().signal);
}

function all(request: { messages: readonly Message[] }): string {
  return request.messages.map((message) => textOf(message)).join("\n");
}

test("the lore a session on the seat keeps across its turns: written once, a changed text once more, listed where this turn's prompt does not hold it, after a restart too; an entry the turn starts with let go stays its line", async () => {
  const writes: string[] = [];
  const s = (open = await stage({
    durable: true,
    answers: [played(1), played(2), played(3), played(4), played(5)],
    filesPort: (inner) => ({
      layers: (scope) => inner.layers(scope),
      readBytes: (scope, path, span) => inner.readBytes(scope, path, span),
      places: (scope, agent) => inner.places(scope, agent),
      find: (scope, query) => inner.find(scope, query),
      read: (scope, path, range) => inner.read(scope, path, range),
      write: (scope, path, op, by) => {
        if (path.startsWith(`${CACHE}lore-`)) writes.push(path);
        return inner.write(scope, path, op, by);
      },
    }),
  }));
  const bell = keptLoreFile("bell", BELL);
  const gull = keptLoreFile("gull", GULL);

  expect((await lorePlayed(s, turn("t1"))).status).toBe("released");
  expect(writes.sort()).toEqual([`${CACHE}${bell}`, `${CACHE}${gull}`].sort());

  // Started again: what the session's cache keeps is known from its database, so the same texts are not written again.
  await s.restart(true);
  expect((await lorePlayed(s, turn("t2", { parent: "t1" }))).status).toBe("released");
  expect(writes).toHaveLength(2);
  const second = all(s.model.requests[1]!);
  expect(second).toContain(BELL);
  expect(second).toContain(GULL);
  expect(second).not.toContain("- Lore entry [");

  expect((await lorePlayed(s, turn("t3", { parent: "t2" }), GULL_MOVED)).status).toBe("released");
  const moved = keptLoreFile("gull", GULL_MOVED);
  expect(writes.slice(2)).toEqual([`${CACHE}${moved}`]);

  // A turn whose prompt holds the bell alone: the briefing lists the gulls' entry as the session keeps it now.
  expect((await lorePlayed(s, turn("t4", { parent: "t3" }), null)).status).toBe("released");
  expect(writes).toHaveLength(3);
  const fourth = all(s.model.requests[3]!);
  expect(fourth).toContain(`- Lore entry [gull] The gulls' ledge, whole, ${tokensOf(GULL_MOVED.length, SIZES)} tokens: ${CACHE}${moved}`);
  expect(fourth).not.toContain("- Lore entry [bell]");

  // The host has the next turn start with the bell let go, as its setting carries a let-go entry over: the lead's first request holds its line, not its text.
  expect((await lorePlayed(s, turn("t5", { parent: "t4", letGo: ["lore:bell"] }))).status).toBe("released");
  const fifth = all(s.model.requests[4]!);
  expect(fifth).not.toContain(BELL);
  expect(fifth).toContain("lore:bell");
  expect(fifth).toContain(GULL);
});
