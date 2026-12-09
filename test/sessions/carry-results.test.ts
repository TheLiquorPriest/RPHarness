// How much of a call's answer a session carries into its later turns (plan 3.2 §5.3), through the
// harness on the scripted rig: an answer longer than `sessions.carriedResultTokens` is carried by
// its head, with how much that is of how much and the file that holds it whole; with the setting at
// none each answer is carried whole, as before; a failed call's answer and a call's reports are
// carried whole whatever the setting. An answer its own tool kept (`ToolResult.kept`) names that
// file, and the harness keeps no second copy of it. Everything is invented.
import { afterEach, expect, test } from "bun:test";
import type { Message } from "@earendil-works/pi-ai";
import type { TurnRequest } from "../../src/contract";
import { promptChars } from "../../src/model/tokens";
import { CHAT, PROMPT, type RecordedRequest, request, said, type Stage, stage, textOf, USER } from "../harness/support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const LOG = "chats/wren-hale/lighthouse/persistent-workspace/log.md";
const LAST_PROMPT = String(PROMPT.at(-1)!.content);
const SCOPE = { user: USER, chat: CHAT, session: "s1", turn: "t1" };

/** Sixty lines, each telling its number: about 4,600 characters, several times what a session carries of one answer as shipped. */
const LINES = Array.from({ length: 60 }, (_, i) => `Fixture night ${i + 1}: the keeper trims the wick and writes the hour in the log.`);
const LONG = LINES.join("\n");
/** What the shipped setting carries of one answer: 300 tokens at 3.2 characters. */
const CARRIED_CHARS = 960;

function turn(id: string, extra: Partial<TurnRequest> = {}): TurnRequest {
  return request(id, { lead: "lead", carry: "continuing", ...extra });
}

/** What a request carried from the session: the message between the assembled prompt and the briefing. */
function carried(req: RecordedRequest | undefined): string {
  const texts = (req?.messages ?? []).map((message) => textOf(message));
  return texts.slice(texts.lastIndexOf(LAST_PROMPT) + 1, -1).join("\n");
}

/** The cut a carried block names: how much is shown of how much, and the file. */
function cutOf(text: string): { shown: number; length: number; file: string | undefined } | undefined {
  const found = /\[(\d+) of (\d+) characters carried\.(?: The whole answer is in (\S+)\.)?\]/.exec(text);
  return found === null ? undefined : { shown: Number(found[1]), length: Number(found[2]), file: found[3] };
}

/** Two turns: the first reads the long log, the second only replies, so its request carries the first. */
async function readThenReply(config?: string): Promise<{ s: Stage; second: string }> {
  const s = (open = await stage({
    files: { [LOG]: `${LONG}\n` },
    ...(config !== undefined ? { config } : {}),
    answers: [{ pieces: [{ text: "<intent>Read the log.</intent>" }, { call: "file_read", args: { path: "persistent-workspace/log.md" } }] }, { pieces: [{ text: "<reply>Reply one.</reply>" }] }, { pieces: [{ text: "<reply>Reply two.</reply>" }] }],
  }));
  expect((await s.turn(turn("t1"))).outcome.status).toBe("released");
  expect((await s.turn(turn("t2", { parent: "t1" }))).outcome.status).toBe("released");
  return { s, second: carried(s.model.requests[2]) };
}

test("a long answer is carried by its head, with how much that is of how much and the file that holds it whole", async () => {
  const { s, second } = await readThenReply();

  // The head: the first lines, within what the setting carries; the last line is not carried.
  expect(second).toContain(LINES[0]!);
  expect(second).not.toContain(LINES[59]!);
  const cut = cutOf(second);
  expect(cut).toEqual({ shown: expect.any(Number), length: LONG.length, file: expect.stringContaining("queries/") });
  expect(cut!.shown).toBeLessThanOrEqual(CARRIED_CHARS);
  expect(cut!.shown).toBeGreaterThan(CARRIED_CHARS - 100);
  expect(second).toContain(LONG.slice(0, cut!.shown));

  // The file it names holds the answer whole, where an agent reads it by that path.
  const kept = await s.host.files.read(SCOPE, cut!.file!);
  expect(kept.status === "read" ? kept.text.trimEnd() : kept.status).toBe(LONG);
  // The arguments are carried whole.
  expect(second).toContain('{"path":"persistent-workspace/log.md"}');
});

test("with the setting at none, each answer is carried whole and nothing is said of a cut", async () => {
  const { second } = await readThenReply("sessions:\n  carriedResultTokens: ~\n");
  expect(second).toContain(LONG);
  expect(cutOf(second)).toBeUndefined();
});

test("a failed call's answer and a call's reports are carried whole, however long", async () => {
  const failure = `Fixture failure: ${"the tide table could not be read. ".repeat(60)}`.trim();
  const report = `Fixture report: ${"the sums do not balance. ".repeat(60)}`.trim();
  // The drafted Author holds the host's tools by name.
  const s = (open = await stage({
    drafted: true,
    tools: {
      world_query: { tier: "read", description: "Fixture: fails.", run: async () => ({ content: [{ type: "text", text: failure }], error: true }) },
      world_apply: { tier: "write", lane: "engine", description: "Fixture: records, and reports.", run: async () => ({ content: [{ type: "text", text: "Recorded." }], reports: [report] }) },
    },
    answers: [{ pieces: [{ call: "world_query", args: {} }, { call: "world_apply", args: {} }] }, { pieces: [{ text: "<reply>Reply one.</reply>" }] }, { pieces: [{ text: "<reply>Reply two.</reply>" }] }],
  }));
  expect((await s.turn(request("t1", { carry: "continuing" }))).outcome.status).toBe("released");
  expect((await s.turn(request("t2", { carry: "continuing", parent: "t1" }))).outcome.status).toBe("released");

  const second = carried(s.model.requests[2]);
  expect(second).toContain(failure);
  expect(second).toContain(report);
  expect(cutOf(second)).toBeUndefined();
});

test("an answer its own tool kept names that file, where it is carried and where it is cut to fit, and the harness keeps no copy of its own", async () => {
  const HOST_FILE = "persistent-workspace/kept-by-the-host.md";
  const s = (open = await stage({
    drafted: true,
    // The owner's own ceiling on an answer, so that this one is cut where the model reads it.
    config: "results:\n  clipChars: 400\n",
    tools: { world_apply: { tier: "write", lane: "engine", description: "Fixture: records, and keeps its whole answer.", run: async () => ({ ...said(LONG), kept: HOST_FILE }) } },
    answers: [{ pieces: [{ call: "world_apply", args: {} }] }, { pieces: [{ text: "<reply>Reply one.</reply>" }] }, { pieces: [{ text: "<reply>Reply two.</reply>" }] }],
  }));
  expect((await s.turn(request("t1", { carry: "continuing" }))).outcome.status).toBe("released");
  expect((await s.turn(request("t2", { carry: "continuing", parent: "t1" }))).outcome.status).toBe("released");

  // Where the model read it cut, the line under it names the host's file.
  const read = textOf(s.model.requests[1]!.messages.at(-1)!);
  expect(read).toContain(HOST_FILE);
  expect(read).not.toContain("cache/results/");
  // The next turn carries what the model read, and names the same file.
  expect(carried(s.model.requests[2])).toContain(HOST_FILE);
  // The harness wrote no whole of its own for it.
  const own = await s.host.files.find(SCOPE, { by: "glob", pattern: "**/cache/results/*" });
  expect(own.status === "found" ? own.hits.map((hit) => hit.path) : own.status).toEqual([]);
});

test("a long answer no file holds is carried whole: nothing is cut with nowhere to read the rest", async () => {
  const s = (open = await stage({
    drafted: true,
    // A tool that writes: its answer is saved in no file, and it names none of its own.
    tools: { world_apply: { tier: "write", lane: "engine", description: "Fixture: records, and says at length what it recorded.", run: async () => said(LONG) } },
    answers: [{ pieces: [{ call: "world_apply", args: {} }] }, { pieces: [{ text: "<reply>Reply one.</reply>" }] }, { pieces: [{ text: "<reply>Reply two.</reply>" }] }],
  }));
  expect((await s.turn(request("t1", { carry: "continuing" }))).outcome.status).toBe("released");
  expect((await s.turn(request("t2", { carry: "continuing", parent: "t1" }))).outcome.status).toBe("released");

  const second = carried(s.model.requests[2]);
  expect(second).toContain(LONG);
  expect(cutOf(second)).toBeUndefined();
});

test("the preview of what the next turn carries cuts an answer at the lead's ratio, as the turn does", async () => {
  // The lead's connection is heard at one character a token: its turns carry 300 characters of an answer, not 960.
  const heard = (text: string) => (req: RecordedRequest) => ({ pieces: [{ text }], usage: { input: promptChars(req.messages as Message[]).chars, output: 5 } });
  const s = (open = await stage({
    files: { [LOG]: `${LONG}\n` },
    answers: [{ pieces: [{ text: "<intent>Read the log.</intent>" }, { call: "file_read", args: { path: "persistent-workspace/log.md" } }] }, heard("<reply>Reply one.</reply>"), heard("<reply>Reply two.</reply>")],
  }));
  expect((await s.turn(turn("t1"))).outcome.status).toBe("released");
  const preview = await s.harness.sessions.carried({ user: USER, chat: CHAT, session: "s1" }, "continuing");
  expect((await s.turn(turn("t2", { parent: "t1" }))).outcome.status).toBe("released");
  const cut = cutOf(carried(s.model.requests[2]));
  expect(cut!.shown).toBeLessThanOrEqual(300);
  expect(cutOf(preview)).toEqual(cut);
});
