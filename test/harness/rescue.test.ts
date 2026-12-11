// The rescue (release 3.2.2's means, section 2.3): where a request would not fit its model, or its
// provider refused it as too long, the largest answers it holds are turned into their door's lines,
// the largest first and of two of a size the newer, before anything is summarized; each comes back
// whole by its name; a refusal again turns one more; with no window known, the most the refusal
// names stands for it, else one goes at each refusal. Its line names where the whole already stands,
// with the whole's size, and never writes over it; after a restart the request holds the same line.
// The door and the rescue hold for every kind of agent: a job's, a fork, a standing session's piece.
// Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { RunScope } from "../../src/contract";
import { DEFAULT_SETTINGS } from "../../src/harness/settings";
import { Seat } from "../../src/durable/seat";
import { buildSessionLog, isStoredSessionDoc, SESSION_DOC } from "../../src/durable/session-record";
import { WINDOW } from "../../src/durable/edits";
import { entriesOf } from "../../src/durable/view";
import type { KeptWindow } from "../../src/loop/window";
import { Ratios } from "../../src/model/ratio";
import { promptTokens } from "../../src/model/tokens";
import type { Answer, Reply } from "../../src/testing/rig";
import { all, answered, call, keptAt, lead, LEDGER, LEDGER_PATH, PLACE, REPLY, shelf, TOO_LONG, TOO_LONG_BARE } from "./door-support";
import { CHARACTER, CHAT, type RecordedRequest, request, type Stage, stage, USER, WatchedSink } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

/** The room a request has at the stage's window (64,000) less the shipped reserve (16,384). */
const ROOM = 64_000 - 16_384;
/** Half the ledger: some 3,900 tokens at the setting's ratio. */
const HALF = LEDGER.slice(0, Math.floor(LEDGER.length / 2));

async function chief(answers: Answer[], more: Record<string, string> = {}, tools: readonly string[] = ["file_read"], config?: string): Promise<Stage> {
  return (open = await stage({ ...(config !== undefined ? { config } : {}), files: { ".agents/chief.md": lead(tools), [`${PLACE}ledger.md`]: LEDGER, [`${PLACE}half.md`]: HALF, ...more }, answers }));
}

/**
 * A refusal whose count is such that the request fits once `spared` tokens of it go, and not
 * before: the provider's count of the request scaled from the harness's own, which it makes at the
 * setting's ratio on a connection that has reported nothing.
 */
function refusedAt(spared: number): (req: RecordedRequest) => Reply {
  return (req) => {
    const tokens = promptTokens(req.messages, 3.2, DEFAULT_SETTINGS.tokens.pictureTokens);
    return TOO_LONG(Math.ceil((ROOM * tokens) / (tokens - spared)));
  };
}

test("the rescue's order: of two answers of different sizes where one suffices, the larger goes and the other stays whole; of two of one size, the newer goes", async () => {
  // The ledger is some 7,800 tokens, half of it some 3,900: the request fits once 5,000 go, which the ledger's line spares and half's does not.
  const sizes = await chief([call("file_read", { path: LEDGER_PATH, whole: true }, "r-1"), call("file_read", { path: "persistent-workspace/half.md", whole: true }, "r-2"), refusedAt(5_000), REPLY]);
  expect((await sizes.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  const after = sizes.model.requests[3]!;
  expect(answered(after.messages, "r-1")).toStartWith("[file_read answered ");
  expect(answered(after.messages, "r-2")).toBe(HALF);
  await sizes.close();

  // Two of one size, read one after the other: the request fits once 2,500 go, which either line spares.
  const same = await chief([call("file_read", { path: "persistent-workspace/half.md", whole: true }, "r-1"), call("file_read", { path: "persistent-workspace/half.md", whole: true }, "r-2"), refusedAt(2_500), REPLY]);
  expect((await same.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  const again = same.model.requests[3]!;
  expect(answered(again.messages, "r-1")).toBe(HALF);
  expect(answered(again.messages, "r-2")).toStartWith("[file_read answered ");
});

test("a refusal in other providers' words is counted by the numbers they give: xAI's count, Ollama's how far past; two answers go where one would not do", async () => {
  // The request fits once 9,000 go: more than the ledger's line spares alone, counted at the provider's count.
  const xai = (req: RecordedRequest): Reply => {
    const tokens = promptTokens(req.messages, 3.2, DEFAULT_SETTINGS.tokens.pictureTokens);
    return { pieces: [], end: { error: `This model's maximum prompt length is 64000 but the request contains ${Math.ceil((ROOM * tokens) / (tokens - 9_000))} tokens` } };
  };
  const counted = await chief([call("file_read", { path: LEDGER_PATH, whole: true }, "r-1"), call("file_read", { path: "persistent-workspace/half.md", whole: true }, "r-2"), xai, REPLY]);
  expect((await counted.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  expect(answered(counted.model.requests[3]!.messages, "r-1")).toStartWith("[file_read answered ");
  expect(answered(counted.model.requests[3]!.messages, "r-2")).toStartWith("[file_read answered ");
  await counted.close();

  // Past by 8,000 with a reserve of 1,000: the request fits once 9,000 go, more than one ledger's line spares.
  const past = await chief([call("file_read", { path: LEDGER_PATH, whole: true }, "r-1"), call("file_read", { path: LEDGER_PATH, whole: true }, "r-2"), { pieces: [], end: { error: "prompt too long; exceeded max context length by 8000 tokens" } }, REPLY], {}, ["file_read"], "compaction:\n  reserveTokens: 1000\n");
  expect((await past.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  expect(answered(past.model.requests[3]!.messages, "r-1")).toStartWith("[file_read answered ");
  expect(answered(past.model.requests[3]!.messages, "r-2")).toStartWith("[file_read answered ");
});

test("a refusal as too long in words pi-ai knows and the harness's own words did not (Groq's, llama.cpp's): its largest answer becomes its line and it goes again; refused again past its tries, the work ends named too long", async () => {
  for (const words of ["400: Please reduce the length of the messages or completion.", "the request exceeds the available context size, try increasing it"]) {
    const s = await chief([call("file_read", { path: LEDGER_PATH, whole: true }, "r-1"), call("file_read", { path: "persistent-workspace/half.md", whole: true }, "r-2"), { pieces: [], end: { error: words } }, { pieces: [], end: { error: words } }]);
    const { outcome } = await s.turn(request("t1", { lead: "chief" }));
    expect(answered(s.model.requests[3]!.messages, "r-1")).toStartWith("[file_read answered ");
    expect([words, outcome]).toMatchObject([words, { status: "failed", error: { code: "provider", broke: { failure: "too-long" } } }]);
    await s.close();
    open = undefined;
  }
});

test("a 429 and a 503 in words Pi calls an overflow are sent again smaller, and named too long when its tries are spent", async () => {
  const s = await chief([call("file_read", { path: LEDGER_PATH, whole: true }, "r-1"), call("file_read", { path: "persistent-workspace/half.md", whole: true }, "r-2"), { pieces: [], end: { error: "429: Prompt too long" } }, { pieces: [], end: { error: "503: Prompt too long" } }]);
  const { outcome } = await s.turn(request("t1", { lead: "chief" }));
  expect(answered(s.model.requests[3]!.messages, "r-1")).toStartWith("[file_read answered ");
  expect(outcome).toMatchObject({ status: "failed", error: { code: "provider", broke: { failure: "too-long" } } });
});

test("an overflow whose provider asked for a wait is sent again smaller after that wait, the run told of it", async () => {
  const s = await chief([call("file_read", { path: LEDGER_PATH, whole: true }, "r-1"), call("file_read", { path: "persistent-workspace/half.md", whole: true }, "r-2"), { pieces: [], end: { error: "prompt is too long. Please try again in 6s." } }, REPLY]);
  const turned = s.turn(request("t1", { lead: "chief" }));
  // Told of the wait, or sent again at once.
  await s.trace.seen(() => s.trace.of("call_failed").length > 0 || s.model.requests.length > 3);
  await s.clock.idle();
  expect(s.trace.of("call_failed")).toHaveLength(1);
  // It waits: nothing more is asked of the model until the clock has moved the six seconds.
  expect(s.model.requests).toHaveLength(3);
  s.clock.advance(6_000);
  const { outcome } = await turned;
  expect(outcome.status).toBe("released");
  expect(s.trace.of("call_failed").map((record) => record.event)).toEqual([expect.objectContaining({ failure: "too-long", retried: true, wait: 6_000, asked: 6_000, tries: 1, retries: 1 })]);
  const [refused, again] = [s.model.requests[2]!, s.model.requests[3]!];
  expect(again.at - refused.at).toBeGreaterThanOrEqual(6_000);
  expect(answered(again.messages, "r-1")).toStartWith("[file_read answered ");
});

/** Ratios that keep each call heard, by its characters and tokens. */
class Heard extends Ratios {
  readonly calls: { connection: string; chars: number; tokens: number }[] = [];
  override heard(user: string, connection: string, chars: number, tokens: number, keep: number): void {
    this.calls.push({ connection, chars, tokens });
    super.heard(user, connection, chars, tokens, keep);
  }
}

test("a provider that cut the request to its model's window and stopped at length with nothing written: its largest answer becomes its line and it goes again, on a seat and off one; that call's count is not heard", async () => {
  for (const durable of [true, false]) {
    const heard = new Heard();
    const s = (open = await stage({ durable, ratios: heard, files: { ".agents/chief.md": lead(["file_read"]), [`${PLACE}ledger.md`]: LEDGER }, answers: [call("file_read", { path: LEDGER_PATH, whole: true }, "r-1"), { pieces: [], end: "length", usage: { input: 64_000, output: 0 } }, REPLY] }));
    expect([durable, (await s.turn(request("t1", { lead: "chief" }))).outcome]).toMatchObject([durable, { status: "released", reply: "The crates are counted." }]);
    expect(answered(s.model.requests[1]!.messages, "r-1")).toBe(LEDGER);
    expect(answered(s.model.requests[2]!.messages, "r-1")).toStartWith("[file_read answered ");
    expect(heard.calls.map((one) => one.tokens)).not.toContain(64_000);
    // Counted by its own estimate, not from the cut call's count, the request then fits: nothing is summarized.
    expect(s.trace.of("compacted")).toEqual([]);
    await s.close();
    open = undefined;
  }
});

test("a provider that read the request past the model's window and answered: the answer stands, nothing is sent again, and the call's end says so", async () => {
  const s = (open = await stage({ files: { ".agents/chief.md": lead(["file_read"]) }, answers: [{ ...REPLY, usage: { input: 70_000, output: 20 } }] }));
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome).toMatchObject({ status: "released", reply: "The crates are counted." });
  expect(s.model.requests).toHaveLength(1);
  expect(s.trace.of("call_ended").map((record) => record.event.pastWindow)).toEqual([true]);
});

test("an answer cut to fit whose whole could not be kept is kept in the session as such, for a rescue in a later turn to leave as it is", async () => {
  const HUGE = Array.from({ length: 20 }, (_, n) => shelf(n + 1)).join("\n\n").repeat(5);
  const s = (open = await stage({
    durable: true,
    config: "results:\n  clipChars: 30000\n",
    files: { ".agents/chief.md": lead(["survey"]) },
    // Nothing can be written where a cut answer's whole is kept.
    filesPort: (inner) => ({ ...inner, write: async (scope, path, op, by) => (path.includes("cache/results/") ? { status: "refused" as const, path, reason: "mounted" as const, writable: [] } : inner.write(scope, path, op, by)) }),
    tools: { survey: { tier: "external", reading: true, description: "Fixture survey of the harbor.", run: async () => ({ content: [{ type: "text", text: HUGE }] }) } },
    answers: [call("survey", { whole: true }, "x-1"), REPLY],
  }));
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  await s.harness.close();
  const seat = await Seat.open({ file: join(s.dir, "files", "chats", CHARACTER, CHAT, "rph.sqlite"), restartLimit: 5, progressMs: 100, persistWithinMs: 1000, readOnly: true, report: () => undefined });
  try {
    const snap = await seat.harness.snapshot(SESSION_DOC, "s1", BACKGROUND_CONTEXT);
    const log = await buildSessionLog(seat, isStoredSessionDoc(snap) ? snap : undefined, []);
    const entry = log.result("x-1");
    expect(entry).toMatchObject({ notKept: true });
    expect(entry?.file).toBeUndefined();
  } finally {
    await seat.close();
  }
});

test("back by name: after a rescue, window brings the answer back by its name, and the next request holds it whole again", async () => {
  const s = await chief([call("file_read", { path: LEDGER_PATH, whole: true }, "r-1"), TOO_LONG(70_000), call("window", { bring_back: ["call:r-1"] }, "w-1"), REPLY], {}, ["file_read", "window"]);
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  const [, , rescued, back] = s.model.requests;
  expect(answered(rescued!.messages, "r-1")).toStartWith("[file_read answered ");
  expect(all(rescued!)).toContain("Each comes back whole by its name (window with bring_back).");
  expect(answered(back!.messages, "r-1")).toBe(LEDGER);
});

test("refused again: a refusal that names no count turns one answer at a time, one more at each refusal (two tries after a refusal set), the newer of two of a size first", async () => {
  const s = await chief([call("file_read", { path: LEDGER_PATH, whole: true }, "r-1"), call("file_read", { path: LEDGER_PATH, whole: true }, "r-2"), TOO_LONG_BARE, TOO_LONG_BARE, REPLY], {}, ["file_read"], "compaction:\n  overflowTries: 2\n");
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  const [, , , once, twice] = s.model.requests;
  expect(answered(once!.messages, "r-2")).toStartWith("[file_read answered ");
  expect(answered(once!.messages, "r-1")).toBe(LEDGER);
  expect(answered(twice!.messages, "r-1")).toStartWith("[file_read answered ");
  expect(s.trace.of("compacted")).toEqual([]);
});

test("a durable thread holds an answer laid whole under a large window, its window keeping nothing of it but the size it was counted at; its window then smaller than that answer, the next message goes through with the answer as its line, which names the file the read was kept in, with no refusal played and nothing kept anew", async () => {
  const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [file_read, window]\n---\nFixture keeper: you answer the user about the harbor.\n";
  const THREAD: RunScope = { user: USER, chat: CHAT, session: "talk-small" };
  const s = (open = await stage({
    durable: true,
    files: { ".agents/keeper.md": KEEPER, [`${PLACE}ledger.md`]: LEDGER },
    answers: [call("file_read", { path: LEDGER_PATH, whole: true }, "r-1"), call("file_read", { path: LEDGER_PATH, start: 1, end: 2 }, "r-2"), call("window", { let_go: [{ name: "call:r-2" }] }, "w-1"), { pieces: [{ text: "Twelve shelves." }] }, { pieces: [{ text: "Rope and tar on every shelf." }] }],
  }));
  const first = new WatchedSink();
  await s.harness.talk!(THREAD, "keeper", "Fixture: read the ledger.", first);
  expect(answered(s.model.requests[1]!.messages, "r-1")).toBe(LEDGER);
  // An answer that stands in the work as it came is the work's: the window, kept again for what it let go, keeps no entry of it, only the size it was counted at. Each state it kept is in its conversation's record, read once nothing holds the chat's database.
  await s.restart(true);
  const [file] = [...new Bun.Glob("files/chats/*/*/rph.sqlite").scanSync({ cwd: s.dir, absolute: true })];
  const seat = await Seat.open({ file: file!, restartLimit: 5, progressMs: 100, persistWithinMs: 1000, readOnly: true, report: () => undefined });
  const windows: KeptWindow[] = [];
  try {
    const conversation = await seat.find(`talk:${THREAD.session}:keeper`, seat.own);
    const handle = conversation === undefined ? undefined : await seat.harness.conversation(conversation, seat.own);
    for (const entry of handle === undefined ? [] : await entriesOf(handle, seat.own)) {
      const data = entry.data;
      if (entry.kind === WINDOW && typeof data === "object" && data !== null && !Array.isArray(data) && typeof data["kept"] === "object") windows.push(data["kept"] as unknown as KeptWindow);
    }
  } finally {
    await seat.close();
  }
  expect(windows.some((window) => window.things.some((thing) => thing.name === "call:r-2"))).toBe(true);
  for (const window of windows) expect(window.things.map((thing) => thing.name)).not.toContain("call:r-1");

  // Its room is now some 6,000 tokens: less than the ledger alone.
  await Bun.write(`${s.dir}/files/config.yml`, "compaction:\n  reserveTokens: 58000\n");
  const next = new WatchedSink();
  await s.harness.talk!(THREAD, "keeper", "Fixture: what is on the shelves?", next);
  expect(next.text).toBe("Rope and tar on every shelf.");
  const again = s.model.requests[4]!;
  const line = answered(again.messages, "r-1");
  expect(line).toStartWith(`[file_read answered ${Math.ceil(LEDGER.length / 3.2)} tokens (${LEDGER.length} characters)`);
  // Turned at a later message, by a run of its own: the line names the read as the session keeps it, saved whole when it was made, and keeps nothing new.
  expect(keptAt(line)).toMatch(/\/queries\/[^/]*r-1\.file_read\.md$/);
  const whole = await s.host.files.read(THREAD, keptAt(line));
  expect(whole.status === "read" ? whole.text : "").toBe(LEDGER);
  expect(await Array.fromAsync(new Bun.Glob("**/*.rescued*").scan({ cwd: s.dir }))).toEqual([]);
  expect(all(again)).not.toContain("Fixture ledger shelf 3, line 7");
  expect(s.trace.of("compacted")).toEqual([]);
});

test("an answer cut to fit at one message, turned into its line at a later one: the line names the file its cut kept it whole in, with the whole's size, and keeps nothing new", async () => {
  const HUGE = Array.from({ length: 20 }, (_, n) => shelf(n + 1)).join("\n\n").repeat(5);
  const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [survey]\n---\nFixture keeper: you answer the user about the harbor.\n";
  const THREAD: RunScope = { user: USER, chat: CHAT, session: "talk-cut" };
  const s = (open = await stage({
    durable: true,
    config: "results:\n  clipChars: 30000\n",
    files: { ".agents/keeper.md": KEEPER },
    tools: { survey: { tier: "external", reading: true, description: "Fixture survey of the harbor.", run: async () => ({ content: [{ type: "text", text: HUGE }] }) } },
    answers: [call("survey", { whole: true }, "x-1"), { pieces: [{ text: "Twelve shelves." }] }, { pieces: [{ text: "Rope and tar." }] }],
  }));
  await s.harness.talk!(THREAD, "keeper", "Fixture: survey the harbor.", new WatchedSink());
  const cut = answered(s.model.requests[1]!.messages, "x-1");
  expect(cut).toMatch(/\[30000 of \d+ characters shown; \d+ left out\. The whole answer is in (\S+)\.\]$/);
  const path = /The whole answer is in (\S+)\.\]$/.exec(cut)?.[1];

  await Bun.write(`${s.dir}/files/config.yml`, "results:\n  clipChars: 30000\ncompaction:\n  reserveTokens: 58000\n");
  await s.harness.talk!(THREAD, "keeper", "Fixture: what is on the shelves?", new WatchedSink());
  const line = answered(s.model.requests[2]!.messages, "x-1");
  expect(line).toStartWith(`[survey answered ${Math.ceil(HUGE.length / 3.2)} tokens (${HUGE.length} characters)`);
  expect(keptAt(line)).toBe(path!);
  expect(await Array.fromAsync(new Bun.Glob("**/*.rescued*").scan({ cwd: s.dir }))).toEqual([]);
});

test("the rescue never writes over a whole: an answer cut to fit, then turned into its line, names the file that holds it whole and gives the whole's size, and that file still holds it whole", async () => {
  // Some 235,000 characters: more than the request has room for, so the answer asked whole is cut where it would not fit; cut so, the request is still past its room, and the rescue turns it into its line before the next call.
  const HUGE = Array.from({ length: 20 }, (_, n) => shelf(n + 1)).join("\n\n").repeat(5);
  const s = (open = await stage({
    files: { ".agents/chief.md": lead(["survey"]) },
    tools: { survey: { tier: "external", reading: true, description: "Fixture survey of the harbor.", run: async () => ({ content: [{ type: "text", text: HUGE }] }) } },
    answers: [call("survey", { whole: true }, "x-1"), REPLY],
  }));
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  expect(s.trace.of("window").map((record) => record.event.action)).toEqual(["rescued"]);
  const scope = request("t1").scope;
  const path = `${(await s.host.files.places(scope)).turn}cache/results/x-1.md`;

  const line = answered(s.model.requests[1]!.messages, "x-1");
  expect(line).toStartWith(`[survey answered ${Math.ceil(HUGE.length / 3.2)} tokens (${HUGE.length} characters)`);
  expect(keptAt(line)).toBe(path);
  // The rescue's line never asks for the call again: that would bring back what did not fit.
  expect(line).not.toContain("again with whole true");
  const whole = await s.host.files.read(scope, path);
  expect(whole.status === "read" ? whole.text.startsWith(HUGE) : false).toBe(true);
});

test("a model that lists no window: a refusal as too long is answered by the rescue, the most it names standing for the window; where it names none, one answer goes at each refusal; the summary only after", async () => {
  const named = (open = await stage({
    contextWindow: null,
    files: { ".agents/chief.md": lead(["file_read"]), [`${PLACE}ledger.md`]: LEDGER },
    answers: [call("file_read", { path: LEDGER_PATH, whole: true }, "r-1"), TOO_LONG(70_000), REPLY],
  }));
  expect((await named.turn(request("t1", { lead: "chief" }))).outcome).toMatchObject({ status: "released" });
  expect(answered(named.model.requests[2]!.messages, "r-1")).toStartWith("[file_read answered ");
  expect(named.trace.of("compacted")).toEqual([]);
  await named.close();

  const bare = (open = await stage({
    contextWindow: null,
    files: { ".agents/chief.md": lead(["file_read"]), [`${PLACE}ledger.md`]: LEDGER },
    answers: [call("file_read", { path: LEDGER_PATH, whole: true }, "r-1"), TOO_LONG_BARE, REPLY],
  }));
  expect((await bare.turn(request("t1", { lead: "chief" }))).outcome).toMatchObject({ status: "released" });
  expect(answered(bare.model.requests[2]!.messages, "r-1")).toStartWith("[file_read answered ");
  expect(bare.trace.of("compacted")).toEqual([]);
});

test("after a restart the request holds the rescued answer's line byte for byte, with its path and its outline", async () => {
  const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [file_read]\n---\nFixture keeper: you answer the user about the harbor.\n";
  const THREAD: RunScope = { user: USER, chat: CHAT, session: "talk-restart" };
  const s = (open = await stage({
    durable: true,
    files: { ".agents/keeper.md": KEEPER, [`${PLACE}ledger.md`]: LEDGER },
    answers: [call("file_read", { path: LEDGER_PATH, whole: true }, "r-1"), { pieces: [{ text: "Twelve shelves." }] }, TOO_LONG(70_000), { pieces: [{ text: "Rope and tar." }] }, { pieces: [{ text: "Still rope and tar." }] }],
  }));
  await s.harness.talk!(THREAD, "keeper", "Fixture: read the ledger.", new WatchedSink());
  await s.harness.talk!(THREAD, "keeper", "Fixture: what is on the shelves?", new WatchedSink());
  const line = answered(s.model.requests[3]!.messages, "r-1");
  expect(line).toStartWith("[file_read answered ");

  const again = await s.restart(true);
  await again.talk!(THREAD, "keeper", "Fixture: and now?", new WatchedSink());
  expect(answered(s.model.requests[4]!.messages, "r-1")).toBe(line);
});

// Invented words in the shape of a provider's; no wait between tries and no plain try again of a refusal, so one refusal fails the job.
const REFUSED: Answer = { pieces: [{ thinking: "Fixture thought." }], end: { error: "This request was blocked as it seems to violate the provider's Terms of Service. Fixture words.", stop: "refusal" } };

test("a job gone on with after it failed holds the rescued answer's line byte for byte: on a seat, and on a session file that keeps the answer whole", async () => {
  const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [file_read]\n---\nFixture keeper: you answer the user about the harbor.\n";
  for (const durable of [true, false]) {
    const s = (open = await stage({
      durable,
      config: "calls:\n  retryWaitSeconds: 0\n  refusalRetries: 0\n",
      files: { ".agents/keeper.md": KEEPER, [`${PLACE}ledger.md`]: LEDGER },
      answers: [call("file_read", { path: LEDGER_PATH, whole: true }, "r-1"), TOO_LONG(70_000), REFUSED, { pieces: [{ text: "Fixture: rope and tar." }] }],
    }));
    const ended = (state: string) => s.trace.seen(() => s.trace.of("job").some((record) => record.event.job.state === state));
    const job = await s.harness.jobs.start(request("t1").scope, { agent: "keeper", brief: "Fixture brief: read the ledger." });
    if ("refused" in job) throw new Error(`The job was refused: ${job.refused}`);
    await ended("failed");
    const line = answered(s.model.requests[2]!.messages, "r-1");
    expect(line).toStartWith("[file_read answered ");

    const resumed = await s.harness.jobs.resume(USER, job.id, {});
    if ("refused" in resumed) throw new Error(`The job was not gone on with: ${resumed.refused}`);
    await ended("done");
    expect(answered(s.model.requests[3]!.messages, "r-1")).toBe(line);
    await s.close();
    open = undefined;
  }
});

const READER_LEAD = (name: string, extra = "") => `---\nname: ${name}\ndescription: Fixture ${name}.\nmodel: default\ntools: [file_read]\n${extra}---\nFixture ${name}: you read the harbor's ledger.\n`;
/** A read past the door, the same asked whole, a refusal, then the agent's own words: what each kind of agent is played. */
const READS: Answer[] = [call("file_read", { path: LEDGER_PATH }, "d-1"), call("file_read", { path: LEDGER_PATH, whole: true }, "d-2"), TOO_LONG(70_000), { pieces: [{ text: "Fixture: rope and tar." }] }];

/** What the agent read and how it went on, by its requests: the first answer a line, the second whole, then the second a line after the refusal. */
function doorAndRescue(requests: readonly RecordedRequest[]): void {
  const [, read, refused, after] = requests;
  expect(answered(read!.messages, "d-1")).toStartWith("[file_read answered ");
  expect(answered(refused!.messages, "d-2")).toBe(LEDGER);
  expect(answered(after!.messages, "d-2")).toStartWith("[file_read answered ");
}

test("a job's agent: its answer past the door is its line, and a refusal as too long turns its largest answer into its line", async () => {
  const s = (open = await stage({ files: { ".agents/keeper.md": READER_LEAD("keeper"), [`${PLACE}ledger.md`]: LEDGER }, answers: READS }));
  const job = await s.harness.jobs.start(request("t1").scope, { agent: "keeper", brief: "Fixture brief: read the ledger." });
  if ("refused" in job) throw new Error(`The job was refused: ${job.refused}`);
  await s.trace.seen(() => s.trace.of("job").some((record) => record.event.job.state === "done"));
  doorAndRescue(s.model.requests);
});

test("a fork, on a seat and with none: its answer past the door is its line, and a refusal as too long turns its largest answer into its line", async () => {
  for (const durable of [true, false]) {
    const s = (open = await stage({
      durable,
      files: { ".agents/chief.md": lead(["file_read", "task"]), [`${PLACE}ledger.md`]: LEDGER },
      answers: [call("task", { pieces: [{ brief: "Fixture: read the ledger.", fork: true, name: "again" }] }, "t-1"), ...READS, REPLY],
    }));
    expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
    doorAndRescue(s.model.requests.slice(1, 5).map((req, at) => ({ ...req, index: at })));
    await s.close();
    open = undefined;
  }
});

test("a standing session's piece: its answer past the door is its line, and a refusal as too long turns its largest answer into its line", async () => {
  // A turn's lead wakes the watch, which stands, and does not wait on it; each model call is the watch's or the lead's by its system prompt.
  const watch: RecordedRequest[] = [];
  let chief = 0;
  const s = (open = await stage({
    durable: true,
    files: { ".agents/chief.md": lead(["say"]), ".agents/watch.md": READER_LEAD("watch", "standing: true\n"), [`${PLACE}ledger.md`]: LEDGER },
    answers: Array(8).fill((req: RecordedRequest) => {
      const system = req.messages.filter((message) => message.role === "system").map((message) => JSON.stringify(message)).join("\n");
      if (system.includes("Fixture watch:")) {
        watch.push(req);
        return READS[watch.length - 1] as Reply;
      }
      chief += 1;
      return chief === 1 ? call("say", { to: "@watch", text: "Fixture words: read the ledger." }, "s-1") : REPLY;
    }),
  }));
  await s.turn(request("t1", { lead: "chief" }));
  await s.trace.seen(() => s.trace.of("agent_ended").some((record) => record.agent?.key === "watch"));
  doorAndRescue(watch);
});

/** What a provider that cut the request to the model's window leaves: a stop at its length with nothing written. */
const CUT: Answer = { pieces: [], end: "length", usage: { input: 64_000, output: 0 } };
const CUT_KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [file_read]\n---\nFixture keeper: you answer the user about the harbor.\n";

/** Answers of the work that hold nothing: none is an answer of the work's. */
function emptyAnswers(messages: readonly unknown[]): unknown[] {
  return messages.filter((message) => (message as { role?: string }).role === "assistant" && ((message as { content?: unknown[] }).content ?? []).length === 0);
}

test("a request cut to fit whose tries are spent ends the work failed, too long, as such a refusal does; gone on with, the work holds nothing of the cut answer, on a seat and off one", async () => {
  for (const durable of [true, false]) {
    const s = (open = await stage({
      durable,
      config: "compaction:\n  overflowTries: 0\n",
      files: { ".agents/keeper.md": CUT_KEEPER, [`${PLACE}ledger.md`]: LEDGER },
      answers: [call("file_read", { path: LEDGER_PATH, whole: true }, "r-1"), CUT, { pieces: [{ text: "Fixture: rope and tar." }] }],
    }));
    const ended = (state: string) => s.trace.seen(() => s.trace.of("job").some((record) => record.event.job.state === state));
    const job = await s.harness.jobs.start(request("t1").scope, { agent: "keeper", brief: "Fixture brief: read the ledger." });
    if ("refused" in job) throw new Error(`The job was refused: ${job.refused}`);
    await ended("failed");
    expect([durable, s.trace.of("call_failed").map((record) => record.event)]).toEqual([durable, [expect.objectContaining({ failure: "too-long", retried: false })]]);
    expect(s.trace.of("call_ended").map((record) => record.event.cutToFit)).toEqual([undefined, true]);

    const resumed = await s.harness.jobs.resume(USER, job.id, {});
    if ("refused" in resumed) throw new Error(`The job was not gone on with: ${resumed.refused}`);
    await ended("done");
    expect(s.model.requests).toHaveLength(3);
    expect(emptyAnswers(s.model.requests[2]!.messages)).toEqual([]);
    await s.close();
    open = undefined;
  }
});

test("a talk on a seat whose request was cut to fit and not sent again: after a restart, its next message goes on from work that holds nothing of the cut answer", async () => {
  const THREAD: RunScope = { user: USER, chat: CHAT, session: "talk-cut" };
  const s = (open = await stage({
    durable: true,
    config: "compaction:\n  overflowTries: 0\n",
    files: { ".agents/keeper.md": CUT_KEEPER, [`${PLACE}ledger.md`]: LEDGER },
    answers: [call("file_read", { path: LEDGER_PATH, whole: true }, "r-1"), CUT, { pieces: [{ text: "Fixture: rope and tar." }] }],
  }));
  await s.harness.talk!(THREAD, "keeper", "Fixture: read the ledger.", new WatchedSink());
  expect(s.trace.of("call_ended").map((record) => record.event.cutToFit)).toEqual([undefined, true]);
  const again = await s.restart(true);
  const next = new WatchedSink();
  await again.talk!(THREAD, "keeper", "Fixture: what is on the shelves?", next);
  expect(next.text).toBe("Fixture: rope and tar.");
  expect(emptyAnswers(s.model.requests[2]!.messages)).toEqual([]);
});

test("the player is told at every resend that a request is sent again smaller, with the wait where one is made first, and never that a call failed", async () => {
  const ASKED = { pieces: [], end: { error: "prompt is too long. Please try again in 6s." } };
  for (const [answer, ending] of [[CUT, "again."], [ASKED, "again in 6 seconds."]] as const) {
    const s = await chief([call("file_read", { path: LEDGER_PATH, whole: true }, "r-1"), answer, REPLY]);
    const turned = s.turn(request("t1", { lead: "chief" }));
    await s.trace.seen(() => s.trace.of("call_failed").length > 0);
    await s.clock.idle();
    s.clock.advance(6_000);
    const { outcome, sink } = await turned;
    expect([ending, outcome.status]).toEqual([ending, "released"]);
    const lines = sink.lines.map((line) => line.line);
    expect(lines.filter((line) => line.startsWith("A request of "))).toEqual([expect.stringMatching(/^A request of .+ was longer than its model takes\. Making room in it and sending it /)]);
    expect(lines.filter((line) => line.startsWith("A request of "))[0]).toEndWith(`sending it ${ending}`);
    expect(lines.filter((line) => line.startsWith("A call to the model failed"))).toEqual([]);
    await s.close();
    open = undefined;
  }
});

test("on a seat, an answer that stopped at its length with its words, from a provider that reports no usage, stays in the work: live, and after a restart", async () => {
  const THREAD: RunScope = { user: USER, chat: CHAT, session: "talk-unreported" };
  const WORDS = "Fixture: forty crates of rope, and the tar is";
  const s = (open = await stage({
    durable: true,
    files: { ".agents/keeper.md": CUT_KEEPER },
    answers: [{ pieces: [{ text: WORDS }], end: "length", usage: { input: 0, output: 0 } }, { pieces: [{ text: "Fixture: stacked by the gate." }] }, { pieces: [{ text: "Fixture: none moved." }] }],
  }));
  await s.harness.talk!(THREAD, "keeper", "Fixture: count the crates.", new WatchedSink());
  await s.harness.talk!(THREAD, "keeper", "Fixture: and the tar?", new WatchedSink());
  expect(all(s.model.requests[1]!)).toContain(WORDS);
  const again = await s.restart(true);
  await again.talk!(THREAD, "keeper", "Fixture: and now?", new WatchedSink());
  expect(all(s.model.requests[2]!)).toContain(WORDS);
});

// Two pictures of one pixel each, of different colours: a picture's file is read back as a picture only where its bytes are one.
const HARBOUR = { type: "image" as const, data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", mimeType: "image/png" };
const TIDE = { type: "image" as const, data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", mimeType: "image/png" };
const CAPTION = "Fixture chart caption: the tide at the bar. ".repeat(12).slice(0, 480);
/** A refusal as too long by a count `scale` times the harness's of the request. */
const refusedBy = (scale: number) => (req: RecordedRequest): Reply => TOO_LONG(Math.ceil(promptTokens(req.messages, 3.2, 1372) * scale));
/** The files a door's line says an answer's pictures are kept in, in order. */
const picturesIn = (line: string): string[] => (/Each is kept in a file of its own: ([^\]]+?)\. /.exec(line)?.[1] ?? "").split(" ").filter((path) => path !== "");

for (const [shape, content, door] of [
  ["text and pictures", [{ type: "text" as const, text: CAPTION }, HARBOUR, TIDE], 3000],
  ["pictures alone", [HARBOUR, TIDE], 2800],
] as const) {
  test(`a saved read's answer of ${shape} within the door, refused as too long by a count that puts it past the door, is turned into its line, which names the size the rescue weighed, its pictures and the file each is kept in; file_read with one brings that picture back`, async () => {
    const s = (open = await stage({
      config: `results:\n  doorTokens: ${door}\n`,
      tools: { chart: { tier: "read", description: "Fixture: gives a chart.", run: async () => ({ content: [...content] }) } },
      files: { ".agents/chief.md": lead(["chart", "file_read"]) },
      answers: [call("chart", {}, "c-1"), refusedBy(1.05), (req: RecordedRequest) => call("file_read", { path: picturesIn(answered(req.messages, "c-1"))[1] ?? "" }, "r-1"), REPLY],
    }));
    expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
    // Laid whole first: its text and its two pictures, under the door by this count.
    expect(promptTokens([s.model.requests[1]!.messages.find((message) => message.role === "toolResult")!], 3.2, 1372)).toBeLessThan(door);
    // Sent again as its line, which names its size as the refusal counted it, its pictures, and where each is kept.
    const again = answered(s.model.requests[2]!.messages, "c-1");
    const text = content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
    expect(again).toMatch(new RegExp(`^\\[chart answered \\d+ tokens \\(${text.length} characters, pictures: 2\\)`));
    expect(Number(/answered (\d+) tokens/.exec(again)?.[1])).toBeGreaterThan(door);
    const kept = picturesIn(again);
    const whole = keptAt(again);
    expect(kept).toEqual([`${whole.replace(/\.md$/, "")}.picture-1.png`, `${whole.replace(/\.md$/, "")}.picture-2.png`]);
    expect(again).toContain("file_read with a picture's path brings that picture back.");
    // Each file holds its picture's bytes, and the whole its text.
    const scope = request("t1").scope;
    for (const [n, picture] of [HARBOUR, TIDE].entries()) {
      const bytes = await s.host.files.readBytes(scope, kept[n]!);
      expect(bytes.status === "bytes" ? Buffer.from(bytes.data).toString("base64") : bytes.status).toBe(picture.data);
    }
    const read = await s.host.files.read(scope, whole);
    expect(read.status === "read" ? read.text : read.status).toBe(text);
    // file_read with the second picture's path brings that picture back.
    const back = s.model.requests[3]!.messages.find((message) => message.role === "toolResult" && message.toolCallId === "r-1");
    expect(back?.role === "toolResult" ? back.content : undefined).toEqual([TIDE]);
  });
}

test("an answer whose pictures cannot be kept in files of their own is not let go by the rescue, which lets the next answer go in its place", async () => {
  // Each picture is one the model takes, so it reaches the rescue as it came; a folder stands where the first would be kept, so it cannot be written there.
  const PICTURES = [HARBOUR, TIDE];
  // Some 2,860 tokens of text: under the door, past it by the refusal's count, and smaller than the chart.
  const NOTES = "Fixture tide notes: the bar is dry at the ebb. ".repeat(196);
  const s = (open = await stage({
    config: "results:\n  doorTokens: 3000\n",
    tools: {
      chart: { tier: "read", description: "Fixture: gives a chart.", run: async () => ({ content: [{ type: "text", text: CAPTION }, ...PICTURES] }) },
      notes: { tier: "read", description: "Fixture: gives the tide notes.", run: async () => ({ content: [{ type: "text", text: NOTES }] }) },
    },
    files: { ".agents/chief.md": lead(["chart", "notes"]) },
    answers: [call("chart", {}, "c-1"), call("notes", {}, "n-1"), refusedBy(1.05), REPLY],
  }));
  await mkdir(join(s.dir, "files", "chats", CHARACTER, CHAT, "sessions", "s1", "turns", "t1", "queries", "chief-id-2.c-1.chart.picture-1.png"), { recursive: true });
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  const sent = s.model.requests[3]!.messages;
  // The chart stays whole, its pictures with it; the notes are turned into their line.
  const chart = sent.find((message) => message.role === "toolResult" && message.toolCallId === "c-1");
  expect(chart?.role === "toolResult" ? chart.content : undefined).toEqual([{ type: "text", text: CAPTION }, ...PICTURES]);
  expect(answered(sent, "n-1")).toStartWith("[notes answered ");
  expect(s.logged.some((line) => line.message === "An answer's picture could not be kept beside its whole; the answer is not let go.")).toBe(true);
});
