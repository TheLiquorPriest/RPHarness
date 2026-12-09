// The rescue (release 3.2.2's means, section 2.3): where a request would not fit its model, or its
// provider refused it as too long, the largest answers it holds are turned into their door's lines,
// the largest first and of two of a size the newer, before anything is summarized; each comes back
// whole by its name; a refusal again turns one more; with no window known, the most the refusal
// names stands for it, else one goes at each refusal. Its line names where the whole already stands,
// with the whole's size, and never writes over it; after a restart the request holds the same line.
// The door and the rescue hold for every kind of agent: a job's, a fork, a standing session's piece.
// Every text is invented.
import { afterEach, expect, test } from "bun:test";
import type { RunScope } from "../../src/contract";
import { promptTokens } from "../../src/model/tokens";
import type { Answer, Reply } from "../../src/testing/rig";
import { all, answered, call, keptAt, lead, LEDGER, LEDGER_PATH, PLACE, REPLY, shelf, TOO_LONG, TOO_LONG_BARE } from "./door-support";
import { CHAT, type RecordedRequest, request, type Stage, stage, USER, WatchedSink } from "./support";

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
    const tokens = promptTokens(req.messages, 3.2);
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
    const tokens = promptTokens(req.messages, 3.2);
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

test("a durable thread holds an answer laid whole under a large window, its window keeping nothing of it; its window then smaller than that answer, the next message goes through with the answer as its line, which names the file the read was kept in, with no refusal played and nothing kept anew", async () => {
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
  // An answer that stands in the work as it came is the work's: the window, kept again for what it let go, keeps no entry of it.
  const kept = await Array.fromAsync(new Bun.Glob("**/cache/window/*.json").scan({ cwd: s.dir, absolute: true }));
  const texts = await Promise.all(kept.map((path) => Bun.file(path).text()));
  expect(texts.some((text) => text.includes(`"call:r-2"`))).toBe(true);
  for (const text of texts) expect(text).not.toContain(`"call:r-1"`);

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
