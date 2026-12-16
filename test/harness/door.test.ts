// The door, the count, the rescue and `into` (release 3.2.2's means, sections 2.1 to 2.4): an answer
// past the door reaches the model as one line and its outline, its whole kept at the path the line
// gives, and `whole: true` brings it; a tool the settings lay whole as shipped is laid whole until a
// user sets a door for it; a request refused as too long goes out again with its largest answer as
// its line; a thread whose answer the provider would not take answers at its next message; a read
// with `into` writes its window's part and lays a line; the count follows what the connection's own
// reports show; and a reader handed a source past the door reads a part of it. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { FilesPort, JsonValue, RunScope } from "../../src/contract";
import { localScope } from "../../src";
import { Seat } from "../../src/durable/seat";
import { isStoredSessionDoc, SESSION_DOC } from "../../src/durable/session-record";
import type { KeptWindow } from "../../src/loop/window";
import { contentTokens, promptChars, tokensOf } from "../../src/model/tokens";
import { all, answered, call, CHIEF, keptAt, lead, LEDGER, LEDGER_PATH, PLACE, REPLY, TOO_LONG } from "./door-support";
import { CHARACTER, CHAT, type RecordedRequest, request, type Stage, stage, USER, WatchedSink } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

async function chief(answers: Parameters<typeof stage>[0]["answers"], config?: string, more: Record<string, string> = {}): Promise<Stage> {
  return (open = await stage({ ...(config !== undefined ? { config } : {}), files: { ".agents/chief.md": CHIEF, [`${PLACE}ledger.md`]: LEDGER, ...more }, answers }));
}

test("an answer past the door reaches the model as its line and its outline, its whole kept where the line says; whole: true brings it whole, from the tool or from that path", async () => {
  const s = await chief([
    call("file_read", { path: LEDGER_PATH }, "r-1"),
    call("file_read", { path: LEDGER_PATH, whole: true }, "r-2"),
    (req) => call("file_read", { path: keptAt(answered(req.messages, "r-1")), whole: true }, "r-3"),
    REPLY,
  ]);
  const { outcome } = await s.turn(request("t1", { lead: "chief" }));
  expect(outcome.status).toBe("released");

  const line = answered(s.model.requests[1]!.messages, "r-1");
  expect(line).toStartWith("[file_read answered ");
  expect(line).toContain(`You asked: {"path":"${LEDGER_PATH}"}.`);
  // Its outline: the headings, each with the line it stands at; none of the crates.
  expect(line).toContain("[line 1: # Fixture harbor ledger");
  expect(line).toContain(": ## Shelf 12");
  expect(line).not.toContain("Fixture ledger shelf 3, line 7");
  // The whole is where the line says.
  const whole = await s.host.files.read(request("t1").scope, keptAt(line));
  expect(whole.status === "read" ? whole.text : "").toContain(LEDGER);

  // Asked whole, of the tool or of the kept file, it comes whole.
  expect(answered(s.model.requests[2]!.messages, "r-2")).toContain(LEDGER);
  expect(answered(s.model.requests[3]!.messages, "r-3")).toContain(LEDGER);
  // The two arguments are the reading tool's, each with its line of words.
  const fileRead = s.model.requests[0]!.tools.find((tool) => tool.name === "file_read")!;
  const properties = (fileRead.parameters as { properties: Record<string, { description?: string }> }).properties;
  expect(properties["whole"]?.description).toBe("True for the whole answer, whatever its size.");
  expect(properties["into"]?.description).toStartWith("A window of yours to put the answer in");
});

test("a tool shipped laid whole is laid whole past the door while nothing is set, and takes the door once a user sets a number for it", async () => {
  const SKILL = `---\nname: fixture-ropes\ndescription: Fixture - load it when a rope is tied.\n---\n${LEDGER}\n`;
  const answers = [call("skill_load", { name: "fixture-ropes" }, "k-1"), REPLY];
  const shipped = await chief(answers, undefined, { ".skills/fixture-ropes/SKILL.md": SKILL });
  expect((await shipped.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  expect(answered(shipped.model.requests[1]!.messages, "k-1")).toContain(LEDGER);
  await shipped.close();

  const set = await chief(answers, "results:\n  door:\n    skill_load: 1000\n", { ".skills/fixture-ropes/SKILL.md": SKILL });
  expect((await set.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  const line = answered(set.model.requests[1]!.messages, "k-1");
  expect(line).toStartWith("[skill_load answered ");
  expect(line).toContain("(1000 tokens)");
  expect(line).not.toContain("Fixture ledger shelf 3, line 7");
});

test("a request refused as too long goes out again with its largest answer turned into its line, the agent told so, and goes through", async () => {
  const s = await chief([call("file_read", { path: LEDGER_PATH, whole: true }, "r-1"), TOO_LONG(70_000), REPLY]);
  const { outcome } = await s.turn(request("t1", { lead: "chief" }));
  expect(outcome).toMatchObject({ status: "released", reply: "The crates are counted." });

  const [, refused, again] = s.model.requests;
  expect(answered(refused!.messages, "r-1")).toContain(LEDGER);
  const line = answered(again!.messages, "r-1");
  expect(line).toStartWith("[file_read answered ");
  expect(all(again!)).not.toContain("Fixture ledger shelf 3, line 7");
  expect(all(again!)).toContain("so the largest answers it held were turned into their lines, the largest first: call:r-1.");
  const whole = await s.host.files.read(request("t1").scope, keptAt(line));
  expect(whole.status === "read" ? whole.text : "").toContain(LEDGER);
  expect(s.trace.of("window").map((record) => record.event.action)).toContain("rescued");
  // Turned into its line, nothing else was summarized.
  expect(s.trace.of("compacted")).toEqual([]);
});

test("a refusal the harness's own count did not foresee: a thread whose answer its provider would not take answers at its next message, the answer turned into its line", async () => {
  const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [file_read]\n---\nFixture keeper: you answer the user about the harbor.\n";
  const THREAD: RunScope = { user: USER, chat: CHAT, session: "talk-door" };
  // At a hundred characters to a token the harness counts the whole ledger as far less than its door, and lays it whole; the provider counts otherwise.
  const s = (open = await stage({
    durable: true,
    config: "tokens:\n  charsPerToken: 100\n",
    files: { ".agents/keeper.md": KEEPER, [`${PLACE}ledger.md`]: LEDGER },
    answers: [call("file_read", { path: LEDGER_PATH }, "r-1"), { pieces: [{ text: "Twelve shelves." }] }, TOO_LONG(80_000), { pieces: [{ text: "Rope and tar on every shelf." }] }],
  }));
  const first = new WatchedSink();
  await s.harness.talk!(THREAD, "keeper", "Fixture: read the ledger.", first);
  expect(first.text).toBe("Twelve shelves.");
  expect(answered(s.model.requests[1]!.messages, "r-1")).toContain(LEDGER);

  const next = new WatchedSink();
  await s.harness.talk!(THREAD, "keeper", "Fixture: what is on the shelves?", next);
  expect(next.text).toBe("Rope and tar on every shelf.");
  const again = s.model.requests[3]!;
  expect(answered(again.messages, "r-1")).toStartWith("[file_read answered ");
  expect(all(again)).not.toContain("Fixture ledger shelf 3, line 7");
});

test("a read with into writes its window's part and lays a line; read into the same part again, it takes that part's place", async () => {
  const into = { name: "ledger", part: "shelves" };
  const s = await chief([call("file_read", { path: LEDGER_PATH, into }, "r-1"), call("file_read", { path: LEDGER_PATH, into, start: 1, end: 3 }, "r-2"), REPLY]);
  const { outcome } = await s.turn(request("t1", { lead: "chief" }));
  expect(outcome.status).toBe("released");

  const first = answered(s.model.requests[1]!.messages, "r-1");
  expect(first).toMatch(/^\[file_read's answer, \d+ tokens, is in ledger, its part shelves, a window made for it that lasts this turn\. It is not in your context\.\]$/);
  expect(answered(s.model.requests[2]!.messages, "r-2")).toMatch(/is in ledger, its part shelves, in place of what that part held\./);
  const window = await s.harness.windows.read(request("t1").scope, "ledger");
  const part = window?.parts.find((one) => one.name === "shelves");
  expect(part?.versions.map((version) => version.text.includes(LEDGER))).toEqual([true, false]);
  expect(part?.versions.at(-1)?.text).toContain("# Fixture harbor ledger");
  const scope = localScope(s.env.id, request("t1").scope);
  const head = await s.harness.windows.head!(scope, "ledger");
  if ("unavailable" in head) throw Error(head.unavailable);
  const page = await s.harness.windows.page!(scope, head.name, head.revision, "history", { limit: 1 });
  expect(page.more).toBe(true);
  const row = page.items[0]!;
  if (row.section !== "history") throw Error(row.section);
  const text = await s.harness.evidence!.range(scope, row.detail, "text", { from: 0, to: 100 });
  expect(text.text).toContain("# Fixture harbor ledger");
});

test("the count follows the connection's own reports: a provider that reports a token for each character puts an answer past the door that the setting's ratio would lay whole", async () => {
  /** Seven thousand characters: some 2,200 tokens at the setting's ratio, 7,000 at one character a token. */
  const NOTE = Array.from({ length: 140 }, (_, i) => `Fixture note ${String(i).padStart(3, "0")}: the tide turned at the pier.`).join("\n").slice(0, 7_000);
  const read = (usage: boolean) => (req: RecordedRequest) => ({ ...call("file_read", { path: "persistent-workspace/note.md" }, "r-1"), ...(usage ? { usage: { input: promptChars(req.messages).chars } } : {}) });

  const reported = await chief([read(true), REPLY], undefined, { [`${PLACE}note.md`]: NOTE });
  expect((await reported.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  expect(answered(reported.model.requests[1]!.messages, "r-1")).toStartWith("[file_read answered ");
  await reported.close();

  const silent = await chief([read(false), REPLY], undefined, { [`${PLACE}note.md`]: NOTE });
  expect((await silent.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  expect(answered(silent.model.requests[1]!.messages, "r-1")).toContain(NOTE.slice(0, 200));
});

test("a reader handed a source past the door is laid its line, its outline and its size, and answers from a part it reads, not from the outline", async () => {
  const READER = "---\nname: reader\ndescription: Fixture reader.\nmodel: default\ntools: [file_read, file_find]\n---\nFixture reader: you answer the question you are given from what you are given.\n";
  const question = "What is on shelf 7, line 23?";
  const fact = "Fixture ledger shelf 7, line 23: a crate of rope and tar.";
  const s = await chief(
    [
      call("file_read", { path: LEDGER_PATH, question }, "q-1"),
      (req) => {
        const path = /file_read reads a part of it at (\S+?)\.\]/.exec(all(req))?.[1] ?? "";
        const at = LEDGER.split("\n").indexOf(fact) + 1;
        return call("file_read", { path, start: at, end: at }, "p-1");
      },
      { pieces: [{ text: "A crate of rope and tar." }] },
      REPLY,
    ],
    undefined,
    { ".agents/reader.md": READER },
  );
  const { outcome } = await s.turn(request("t1", { lead: "chief" }));
  expect(outcome.status).toBe("released");

  const [, laid, reading, chiefAgain] = s.model.requests;
  // Its first request holds the source's line, its outline and its size, and not the source.
  expect(all(laid!)).toContain(`${LEDGER_PATH} is `);
  expect(all(laid!)).toContain("## Shelf 7");
  expect(all(laid!)).not.toContain(fact);
  // It read the part that holds the answer, at the path the line gave.
  expect(answered(reading!.messages, "p-1")).toContain(fact);
  expect(answered(chiefAgain!.messages, "q-1")).toContain("A crate of rope and tar.");
});

const HELPER = (tools: readonly string[]) => `---\nname: helper\ndescription: Fixture helper.\nmodel: default\ntools: [${tools.join(", ")}]\n---\nFixture helper: you read what you are asked.\n`;
/** A host tool that reads: it answers `text`, and keeps each call's arguments. */
const survey = (text: string, seen: unknown[] = [], extra: Record<string, JsonValue> = {}) => ({ tier: "read" as const, reading: true as const, description: "Fixture survey of the harbor.", parameters: extra, run: async (args: unknown) => (seen.push(args), { content: [{ type: "text" as const, text }] }) });

test("the line's ways on: file_read where it is held and reaches the whole, each of its arguments named as its schema has it and a question only where there is a reader; again for a reading tool whose caller holds no file_read; done for a tool that does not read; none names a tool or an argument its reader lacks", async () => {
  const heldRead = await chief([call("file_read", { path: LEDGER_PATH }, "r-1"), REPLY]);
  expect((await heldRead.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  const read = answered(heldRead.model.requests[1]!.messages, "r-1");
  expect(read).toContain("file_read with that path reads a part of it (by lines), answers a question of it (question), puts it or a part of it into a window of yours (into), or brings it whole (whole true).]");
  expect(read).not.toContain(" again with whole true");
  expect(read).not.toContain("do not make it again");
  await heldRead.close();

  const noReader = await chief([call("file_read", { path: LEDGER_PATH }, "r-1"), REPLY], "tools:\n  reader: ~\n");
  expect((await noReader.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  expect(answered(noReader.model.requests[1]!.messages, "r-1")).toContain("file_read with that path reads a part of it (by lines), puts it or a part of it into a window of yours (into), or brings it whole (whole true).]");
  await noReader.close();

  const again = (open = await stage({ files: { ".agents/chief.md": lead(["survey"]) }, tools: { survey: survey(LEDGER) }, answers: [call("survey", {}, "x-1"), REPLY] }));
  expect((await again.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  const line = answered(again.model.requests[1]!.messages, "x-1");
  expect(line).toContain("Call survey again with whole true for the whole");
  expect(line).not.toContain("file_read");
  await again.close();

  const done = (open = await stage({ files: { ".agents/chief.md": lead(["tally"]) }, tools: { tally: { tier: "read", description: "Fixture tally of the harbor.", run: async () => ({ content: [{ type: "text", text: LEDGER }] }) } }, answers: [call("tally", {}, "x-1"), REPLY] }));
  expect((await done.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  const carried = answered(done.model.requests[1]!.messages, "x-1");
  expect(carried).toContain("The call was carried out: do not make it again to see its answer.");
  expect(carried).not.toContain(" again with whole true");
  await done.close();

  // Its tool file leaves `whole` out of what its reader is handed: no line names it.
  const left = (open = await stage({ files: { ".agents/chief.md": lead(["survey"]), ".tools/survey.md": "---\nleaves_out: [whole]\n---\nFixture survey of the harbor.\n" }, tools: { survey: survey(LEDGER) }, answers: [call("survey", {}, "x-1"), REPLY] }));
  expect((await left.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  const unnamed = answered(left.model.requests[1]!.messages, "x-1");
  expect(unnamed).toStartWith("[survey answered ");
  expect(unnamed).not.toContain("whole true");
  expect(unnamed).not.toContain("file_read");
});

/** A files port whose agents named reach nothing of the turn's folder, as a host that narrows them would have it. */
const narrowed = (agents: readonly string[]) => (inner: FilesPort): FilesPort => ({
  ...inner,
  places: async (scope, agent) => {
    const places = await inner.places(scope, agent);
    return agent !== undefined && agents.includes(agent.definition) && places.turn !== undefined ? { ...places, unreached: [...(places.unreached ?? []), places.turn] } : places;
  },
});

test("a caller whose file tools do not reach the kept whole: its line names no file_read, and offers its reading tool again with whole; a thing attached to one is kept in its own folder, which its file_read reaches", async () => {
  const s = (open = await stage({ files: { ".agents/chief.md": CHIEF, [`${PLACE}ledger.md`]: LEDGER }, filesPort: narrowed(["chief"]), answers: [call("file_read", { path: LEDGER_PATH }, "r-1"), REPLY] }));
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  const line = answered(s.model.requests[1]!.messages, "r-1");
  expect(line).toStartWith("[file_read answered ");
  expect(line).not.toContain("file_read with that path");
  expect(line).toContain("Call file_read again with whole true for the whole, or with into to put it into a window of yours.");
  await s.close();

  const attachIt = call("delegate", { agent: "helper", brief: "Fixture: count the crates.", attach: [`file:${LEDGER_PATH}`] }, "d-1");
  const own = (open = await stage({ files: { ".agents/chief.md": lead(["delegate"]), ".agents/helper.md": HELPER(["file_read"]), [`${PLACE}ledger.md`]: LEDGER }, filesPort: narrowed(["helper"]), answers: [attachIt, { pieces: [{ text: "Fixture: many." }] }, REPLY] }));
  expect((await own.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  const brief = all(own.model.requests[1]!);
  expect(brief).not.toContain("Fixture ledger shelf 3, line 7");
  const path = /file_read reads a part of it at (\S+?)\.\]/.exec(brief)?.[1];
  const places = await own.host.files.places(request("t1").scope, { id: "helper-1", definition: "helper" });
  expect(path).toStartWith(`${places.own}cache/given/`);
  const whole = await own.host.files.read(request("t1").scope, path!);
  expect(whole.status === "read" ? whole.text : "").toBe(LEDGER);
  // Kept as the harness keeps its own: in no journal of the turn's writes under the agent's name, so dropping its writes leaves it.
  const journals = await Promise.all((await Array.fromAsync(new Bun.Glob("**/writes.jsonl").scan({ cwd: own.dir, absolute: true }))).map((file) => readFileSync(file, "utf8")));
  expect(journals.join("")).not.toContain("cache/given/");
});

test("a turn's writer whose tools.yml holds tool_search and tool_use and sets file_read off: the line of an answer past its door names no file_read, as it reaches none", async () => {
  const s = (open = await stage({
    files: {
      ".agents/chief.md": "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [write_reply, reply_release]\ngiven: [prompt:*]\nwriter: scribe\n---\nFixture chief: you run the turn.\n",
      ".agents/scribe/agent.yml": 'description: "Fixture writer."\n',
      ".agents/scribe/tools.yml": 'tools:\n  tool_search: "held"\n  tool_use: "held"\n  survey: "held"\n  file_read: "off"\n',
      ".agents/scribe/system-prompt.md": "Fixture scribe: you write the reply.\n",
    },
    tools: { survey: survey(LEDGER) },
    answers: [call("write_reply", { brief: "Fixture brief: count the crates." }, "w-1"), call("survey", {}, "x-1"), { pieces: [{ text: "The crates are counted." }] }, call("reply_release", {}, "r-1"), { pieces: [{ text: "Done." }] }],
  }));
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  // The writer's second request is the one that reads its survey's answer.
  const line = answered(s.model.requests[2]!.messages, "x-1");
  expect(line).toStartWith("[survey answered ");
  expect(line).toContain("Call survey again with whole true for the whole");
  expect(line).not.toContain("file_read");
});

test("a lead's session opened before its tools took whole and into: its gate goes by the schema it was declared, acts on neither, and its line names neither", async () => {
  // openingChangedShare: 1 keeps the session on its opening as declared (4.88 otherwise remakes the opening when a schema diff exceeds 25% of a small opening).
  const s = (open = await stage({ durable: true, config: "sessions:\n  openingChangedShare: 1\n", files: { ".agents/chief.md": CHIEF, [`${PLACE}ledger.md`]: LEDGER }, answers: [REPLY, call("file_read", { path: LEDGER_PATH, whole: true }, "r-1"), REPLY] }));
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  // As a build before kept it: file_read declared with neither argument in the stored opening.
  await s.harness.close();
  const seat = await Seat.open({ file: join(s.dir, "files", "chats", CHARACTER, CHAT, "rph.sqlite"), restartLimit: 5, progressMs: 100, persistWithinMs: 1000, report: () => undefined });
  try {
    await seat.harness.commit(async (tx) => {
      const doc = await tx.doc(SESSION_DOC, "s1", null);
      if (!isStoredSessionDoc(doc)) throw new Error("Missing session doc");
      const openings = JSON.parse(JSON.stringify(doc.openings)) as Record<string, { opening: { declared: Record<string, { parameters: { properties: Record<string, unknown> } }> } }>;
      const properties = openings["chief"]!.opening.declared["file_read"]!.parameters.properties;
      delete properties["whole"];
      delete properties["into"];
      doc.openings = openings as unknown as typeof doc.openings;
    }, BACKGROUND_CONTEXT);
  } finally {
    await seat.close();
  }
  await s.restart(true);
  const { outcome } = await s.turn(request("t2", { lead: "chief" }));
  expect(outcome.status).toBe("released");
  const line = answered(s.model.requests.at(-1)!.messages, "r-1");
  expect(line).toStartWith("[file_read answered ");
  expect(line).toContain("file_read with that path reads a part of it (by lines), answers a question of it (question).]");
  expect(line).not.toContain("whole true");
  expect(line).not.toContain("into");
});

test("a host tool declared reading never receives whole or into in its run; a tool not declared takes neither in its schema", async () => {
  const seen: unknown[] = [];
  const s = (open = await stage({
    files: { ".agents/chief.md": lead(["survey", "tally"]) },
    tools: { survey: survey("Fixture: twelve shelves.", seen, { properties: { shelf: { type: "number" } } }), tally: { tier: "read", description: "Fixture tally.", run: async () => ({ content: [{ type: "text", text: "Fixture: one." }] }) } },
    answers: [call("survey", { shelf: 3, whole: true, into: { name: "notes" } }, "x-1"), REPLY],
  }));
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  expect(seen).toEqual([{ shelf: 3 }]);
  const tally = s.model.requests[0]!.tools.find((tool) => tool.name === "tally")!;
  expect(Object.keys((tally.parameters as { properties?: object }).properties ?? {})).toEqual([]);
});

test("how: whole is not whole: true: it does not pass the door", async () => {
  const s = await chief([call("file_read", { path: LEDGER_PATH, how: "whole" }, "r-1"), REPLY]);
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  expect(answered(s.model.requests[1]!.messages, "r-1")).toStartWith("[file_read answered ");
});

test("a thing attached past the door at a sub-agent's start is laid as its line, its whole kept by the harness in the turn's cache/given/; one that holds a window is given it at hand, to bring back whole by its name", async () => {
  const attachIt = call("delegate", { agent: "helper", brief: "Fixture: count the crates.", attach: [`file:${LEDGER_PATH}`] }, "d-1");
  const s = await chief([attachIt, { pieces: [{ text: "Fixture: many." }] }, REPLY], undefined, { ".agents/chief.md": lead(["delegate"]), ".agents/helper.md": HELPER(["file_read"]) });
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  const brief = all(s.model.requests[1]!);
  expect(brief).not.toContain("Fixture ledger shelf 3, line 7");
  expect(brief).toContain("more than is laid before you whole (6000 tokens).");
  const path = /file_read reads a part of it at (\S+?)\.\]/.exec(brief)?.[1];
  expect(path).toStartWith(`${(await s.host.files.places(request("t1").scope)).turn}cache/given/`);
  const whole = await s.host.files.read(request("t1").scope, path!);
  expect(whole.status === "read" ? whole.text : "").toBe(LEDGER);
  await s.close();

  const atHand = await chief([attachIt, { pieces: [{ text: "Fixture: many." }] }, REPLY], undefined, { ".agents/chief.md": lead(["delegate"]), ".agents/helper.md": HELPER(["file_read", "window"]) });
  expect((await atHand.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  const laid = all(atHand.model.requests[1]!);
  expect(laid).not.toContain("Fixture ledger shelf 3, line 7");
  expect(laid).toMatch(/window \{"bring_back": \["[^"]+"\]\} brings it whole\./);
});

test("into: another's window is not written, the line says so and the answer follows through the door; one of its own that is locked is not written either, for want of a reason; a life named is the window's", async () => {
  const notes = { name: "notes" };
  const s = await chief(
    [
      call("delegate", { agent: "helper", brief: "Fixture: make the notes window." }, "d-1"),
      call("window", { make: { name: "notes", life: "turn" } }, "w-1"),
      { pieces: [{ text: "Fixture: made." }] },
      call("file_read", { path: LEDGER_PATH, into: notes }, "r-1"),
      call("window", { make: { name: "tally", life: "turn" }, lock: { name: "tally" } }, "w-2"),
      call("file_read", { path: LEDGER_PATH, into: { name: "tally" } }, "r-2"),
      call("file_read", { path: LEDGER_PATH, into: { name: "tides", life: "scene" } }, "r-3"),
      REPLY,
    ],
    undefined,
    { ".agents/chief.md": lead(["delegate", "file_read", "window"]), ".agents/helper.md": HELPER(["window"]) },
  );
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  const [others, locked, scene] = [answered(s.model.requests.at(-3)!.messages, "r-1"), answered(s.model.requests.at(-2)!.messages, "r-2"), answered(s.model.requests.at(-1)!.messages, "r-3")];
  expect(others).toStartWith("[file_read's answer was not written into notes: it is not a window of your own. It follows here.]");
  expect(others).toContain("[file_read answered ");
  expect(locked).toStartWith("[file_read's answer was not written into tally: it is locked, and a call with into gives no reason for writing past a lock. It follows here.]");
  expect(scene).toMatch(/is in tides, its part file_read, a window made for it that lasts the scene\./);
  expect((await s.harness.windows.read(request("t1").scope, "tides"))?.life).toBe("scene");
});

test("into: each cause it is not written for is said alone, the answer following: a name no window can have, a part no part can have", async () => {
  const s = await chief([
    call("file_read", { path: LEDGER_PATH, start: 1, end: 2, into: { name: "fixture notes!" } }, "r-1"),
    call("file_read", { path: LEDGER_PATH, start: 1, end: 2, into: { name: "ledger", part: "shelf one!" } }, "r-2"),
    REPLY,
  ], undefined, { ".agents/chief.md": lead(["file_read", "window"]) });
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  const [name, part] = [answered(s.model.requests[1]!.messages, "r-1"), answered(s.model.requests[2]!.messages, "r-2")];
  expect(name).toStartWith("[file_read's answer was not written into fixture notes!: that cannot be a window's name. It follows here.]");
  expect(part).toStartWith("[file_read's answer was not written into ledger: shelf one! cannot be a part's name. It follows here.]");
  for (const line of [name, part]) expect(line).toContain("# Fixture harbor ledger");
  expect(await s.harness.windows.read(request("t1").scope, "ledger")).toBeUndefined();
});

test("into in a run with no turn: a window with no life named lasts the scene; one named to last the turn is not made, the line saying so", async () => {
  const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [file_read, window]\n---\nFixture keeper: you answer the user about the harbor.\n";
  const THREAD: RunScope = { user: USER, chat: CHAT, session: "talk-into" };
  const s = (open = await stage({
    durable: true,
    files: { ".agents/keeper.md": KEEPER, [`${PLACE}ledger.md`]: LEDGER },
    answers: [call("file_read", { path: LEDGER_PATH, start: 1, end: 2, into: { name: "tides", life: "turn" } }, "r-1"), call("file_read", { path: LEDGER_PATH, start: 1, end: 2, into: { name: "notes" } }, "r-2"), { pieces: [{ text: "Fixture: noted." }] }],
  }));
  await s.harness.talk!(THREAD, "keeper", "Fixture: note the ledger.", new WatchedSink());
  expect(answered(s.model.requests[1]!.messages, "r-1")).toStartWith("[file_read's answer was not written into tides: there is no turn here for a window to last, so name scene or chat as its life. It follows here.]");
  expect(answered(s.model.requests[2]!.messages, "r-2")).toMatch(/is in notes, its part file_read, a window made for it that lasts the scene\./);
  expect((await s.harness.windows.read(THREAD, "notes"))?.life).toBe("scene");
});

test("an error answer with into is not written into a window: it is laid as any error is", async () => {
  const s = (open = await stage({
    files: { ".agents/chief.md": lead(["survey"]) },
    tools: { survey: { tier: "read", reading: true, description: "Fixture survey.", run: async () => ({ content: [{ type: "text", text: "Fixture: the survey failed." }], error: true }) } },
    answers: [call("survey", { into: { name: "notes" } }, "x-1"), REPLY],
  }));
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  expect(answered(s.model.requests[1]!.messages, "x-1")).toBe("Fixture: the survey failed.");
  expect(await s.harness.windows.read(request("t1").scope, "notes")).toBeUndefined();
});

test("whole and into from a tool that takes its own: the harness acts on neither, and the tool is handed its own", async () => {
  const seen: unknown[] = [];
  const s = (open = await stage({
    files: { ".agents/chief.md": lead(["survey"]) },
    tools: { survey: survey(LEDGER, seen, { properties: { whole: { type: "boolean" }, into: { type: "string" } } }) },
    answers: [call("survey", { whole: true, into: "fixture-bin" }, "x-1"), REPLY],
  }));
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  expect(seen).toEqual([{ whole: true, into: "fixture-bin" }]);
  const line = answered(s.model.requests[1]!.messages, "x-1");
  expect(line).toStartWith("[survey answered ");
  expect(line).toContain(`You asked: {"whole":true,"into":"fixture-bin"}.`);
});

test("an outline's lines are held to results.doorOutlineLineChars; a line with its outline not smaller than the answer is not laid, and the answer goes whole", async () => {
  // Thirty items of 700 characters: some 6,600 tokens, past the door.
  const LIST = JSON.stringify(Array.from({ length: 30 }, (_, n) => `Fixture crate ${n}: ${"rope and tar ".repeat(53)}`.slice(0, 700)));
  const more = { [`${PLACE}list.json`]: LIST };
  const held = await chief([call("file_read", { path: "persistent-workspace/list.json" }, "r-1"), REPLY], undefined, more);
  expect((await held.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  const line = answered(held.model.requests[1]!.messages, "r-1");
  expect(line).toStartWith("[file_read answered ");
  for (const item of line.split("\n").slice(2)) expect(item.length).toBeLessThanOrEqual(120 + "[]".length);
  await held.close();

  const whole = await chief([call("file_read", { path: "persistent-workspace/list.json" }, "r-1"), REPLY], "results:\n  doorOutlineLineChars: ~\n", more);
  expect((await whole.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  expect(answered(whole.model.requests[1]!.messages, "r-1")).toContain(LIST);
});

test("the owner's ceiling and the door together at the shipped door: where the line would pass the ceiling the answer is cut there, its whole kept; under it, the door's line is laid", async () => {
  const cut = await chief([call("file_read", { path: LEDGER_PATH }, "r-1"), REPLY], "results:\n  clipChars: 800\n");
  expect((await cut.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  const clipped = answered(cut.model.requests[1]!.messages, "r-1");
  expect(clipped).toStartWith(LEDGER.slice(0, 200));
  expect(clipped).toMatch(/\[800 of \d+ characters shown; \d+ left out\. The whole answer is in \S+\.\]$/);
  await cut.close();

  const line = await chief([call("file_read", { path: LEDGER_PATH }, "r-1"), REPLY], "results:\n  clipChars: 8000\n");
  expect((await line.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  expect(answered(line.model.requests[1]!.messages, "r-1")).toStartWith("[file_read answered ");
});

test("what a continued sub-agent is given again goes through its door, as at its start: an item past the door that it did not have comes as its line", async () => {
  const GIVEN = "---\nname: helper\ndescription: Fixture helper.\nmodel: default\ntools: [file_read]\ngiven: [file:persistent-workspace/note.md]\npurposes:\n  count: [file:persistent-workspace/note.md, file:persistent-workspace/ledger.md]\n---\nFixture helper: you read what you are asked.\n";
  const s = await chief(
    [
      call("delegate", { agent: "helper", brief: "Fixture: read the note." }, "d-1"),
      { pieces: [{ text: "Fixture: read." }] },
      call("agent_message", { agent: "helper-1", message: "Fixture: now count the crates.", for: "count" }, "m-1"),
      { pieces: [{ text: "Fixture: many." }] },
      REPLY,
    ],
    undefined,
    { ".agents/chief.md": lead(["delegate", "agent_message"]), ".agents/helper.md": GIVEN, [`${PLACE}note.md`]: "Fixture note: count the crates." },
  );
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  const again = all(s.model.requests[3]!);
  expect(again).toContain("Fixture: now count the crates.");
  expect(again).not.toContain("Fixture ledger shelf 3, line 7");
  expect(again).toContain("more than is laid before you whole (6000 tokens).");
});

test("a run with no shared windows offers its reading tools no into: a job of no chat", async () => {
  const s = (open = await stage({ files: { ".agents/keeper.md": "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [file_read]\n---\nFixture keeper.\n" }, answers: [{ pieces: [{ text: "Fixture: done." }] }] }));
  const job = await s.harness.jobs.start({ user: USER }, { agent: "keeper", brief: "Fixture: count the bells." });
  if ("refused" in job) throw new Error(`The job was refused: ${job.refused}`);
  await s.trace.seen(() => s.trace.of("job").some((record) => record.event.job.state === "done"));
  const fileRead = s.model.requests[0]!.tools.find((tool) => tool.name === "file_read")!;
  const properties = Object.keys((fileRead.parameters as { properties: object }).properties);
  expect(properties).toContain("whole");
  expect(properties).not.toContain("into");
});

test("a talk's next message lays what it was handed the same, byte for byte, though the count's ratio moved between: its provider's cache holds", async () => {
  const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [file_read, window]\ngiven: [file:persistent-workspace/ledger.md, at-hand:file:persistent-workspace/note.md]\n---\nFixture keeper: you answer the user about the harbor.\n";
  const THREAD: RunScope = { user: USER, chat: CHAT, session: "talk-laid" };
  const NOTE = Array.from({ length: 40 }, (_, n) => `Fixture note ${n}: the tide turned at the pier.`).join("\n");
  // The first message's report counts a token a character: the ratio moves far from the setting's.
  const s = (open = await stage({
    durable: true,
    files: { ".agents/keeper.md": KEEPER, [`${PLACE}ledger.md`]: LEDGER, [`${PLACE}note.md`]: NOTE },
    answers: [(req) => ({ pieces: [{ text: "Fixture: twelve shelves." }], usage: { input: promptChars(req.messages).chars, output: 5 } }), { pieces: [{ text: "Fixture: rope and tar." }] }],
  }));
  await s.harness.talk!(THREAD, "keeper", "Fixture: how many shelves?", new WatchedSink());
  await s.harness.talk!(THREAD, "keeper", "Fixture: and on them?", new WatchedSink());
  const [first, next] = s.model.requests;
  const fixed = first!.messages.length - 1;
  expect(all(first!)).toContain("more than is laid before you whole (6000 tokens).");
  expect(all(first!)).toMatch(/\[At hand: given:file:persistent-workspace\/note\.md, \d+ tokens/);
  expect(next!.messages.slice(0, fixed)).toEqual(first!.messages.slice(0, fixed));
  expect(next!.tools).toEqual(first!.tools);
});

test("a turn with a lead and a helper that let nothing go keeps no thing in the window of either, only the sizes their answers were counted at, on a seat and off one; the helper's session names in its opening the ratio its item at hand was laid at", async () => {
  const GIVEN = "---\nname: helper\ndescription: Fixture helper.\nmodel: default\ntools: [file_read, window]\ngiven: [at-hand:file:persistent-workspace/note.md]\n---\nFixture helper: you read what you are asked.\n";
  const NOTE = Array.from({ length: 40 }, (_, n) => `Fixture note ${n}: the tide turned at the pier.`).join("\n");
  for (const durable of [true, false]) {
    const s = (open = await stage({
      durable,
      files: { ".agents/chief.md": lead(["delegate"]), ".agents/helper.md": GIVEN, [`${PLACE}note.md`]: NOTE },
      answers: [call("delegate", { agent: "helper", brief: "Fixture: read the note." }, "d-1"), { pieces: [{ text: "Fixture: read." }] }, REPLY],
    }));
    expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
    expect(all(s.model.requests[1]!)).toMatch(/\[At hand: given:file:persistent-workspace\/note\.md, \d+ tokens/);
    const kept = await Array.fromAsync(new Bun.Glob("**/cache/window/**/*.json").scan({ cwd: s.dir, absolute: true }));
    for (const path of kept) expect([durable, ((await Bun.file(path).json()) as KeptWindow).things]).toEqual([durable, []]);
    if (durable) {
      const helperSession = s.trace.of("agent_started").find((record) => record.agent?.definition === "helper")?.event.session;
      expect(helperSession).toBeDefined();
      await s.harness.close();
      const seat = await Seat.open({ file: join(s.dir, "files", "chats", CHARACTER, CHAT, "rph.sqlite"), restartLimit: 5, progressMs: 100, persistWithinMs: 1000, readOnly: true, report: () => undefined });
      try {
        const snap = await seat.harness.snapshot(SESSION_DOC, helperSession!, BACKGROUND_CONTEXT);
        expect(isStoredSessionDoc(snap)).toBe(true);
        expect(isStoredSessionDoc(snap) ? snap.header.agent : undefined).toBe("helper");
        expect(isStoredSessionDoc(snap) ? snap.header.laidAt : undefined).toBe(3.2);
      } finally {
        await seat.close();
      }
    }
    await s.close();
    open = undefined;
  }
});

test("a reading tool reached through tool_use whose own file leaves whole out: the door's line names whole of neither, as tool_search handed each", async () => {
  // file_read, reached through tool_use too, has its own file leave whole out as well: else its line would offer the whole for both.
  const shipped = readFileSync(new URL("../../guidance/.tools/file_read.md", import.meta.url), "utf8");
  const s = (open = await stage({
    files: { ".agents/chief.md": lead(["tool_search", "tool_use"]), ".tools/survey.md": "---\nleaves_out: [whole]\n---\nFixture survey of the harbor.\n", ".tools/file_read.md": shipped.replace("---\n", "---\nleaves_out: [whole]\n") },
    tools: { survey: survey(LEDGER) },
    answers: [call("tool_use", { name: "survey", args: {} }, "u-1"), REPLY],
  }));
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  const line = answered(s.model.requests[1]!.messages, "u-1");
  expect(line).toStartWith("[survey answered ");
  expect(line).toContain("file_read with that path reads a part of it (by lines)");
  expect(line).not.toContain("whole true");
});

test("agent_drop puts back what a helper wrote in its own folder, and leaves there the whole of what it was handed past the door, which RPH keeps and its line points at", async () => {
  const LEAD = "---\nname: chief\ndescription: Fixture lead that can drop what its helpers wrote.\nmodel: default\ntools: [delegate, agent_drop]\ngiven: [prompt:*]\n---\nFixture chief: you run the turn.\n";
  const s = (open = await stage({
    files: { ".agents/chief.md": LEAD, ".agents/helper.md": HELPER(["file_read", "file_write"]), [`${PLACE}ledger.md`]: LEDGER },
    filesPort: narrowed(["helper"]),
    answers: [
      call("delegate", { agent: "helper", brief: "Fixture: count the crates.", attach: [`file:${LEDGER_PATH}`] }, "d-1"),
      (req) => call("file_write", { path: `${/file_read reads a part of it at (\S+?)cache\/given\//.exec(all(req))?.[1] ?? ""}plan.md`, op: "write", text: "Fixture plan: count them twice.\n" }, "w-1"),
      { pieces: [{ text: "Fixture: planned." }] },
      call("agent_drop", { agent: "helper-1" }, "x-1"),
      REPLY,
    ],
  }));
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  const scope = request("t1").scope;
  const own = (await s.host.files.places(scope, { id: "helper-1", definition: "helper" })).own!;
  expect(answered(s.model.requests[2]!.messages, "w-1")).not.toContain("refused");
  // Its own write is the turn's, and goes with what it wrote.
  expect(await s.host.files.read(scope, `${own}plan.md`)).toMatchObject({ status: "missing" });
  // The whole its line pointed at is RPH's, and stays.
  const kept = (await Array.fromAsync(new Bun.Glob("**/cache/given/*").scan({ cwd: s.dir }))).filter((path) => path.includes("helper"));
  expect(kept.length).toBe(1);
  expect(readFileSync(`${s.dir}/${kept[0]}`, "utf8")).toBe(LEDGER);
});

test("an answer of text and pictures past the door by the one count is laid as its door's line, its pictures kept before it, though its text alone is within the door; the line names the size the door weighed and its pictures", async () => {
  // A picture of one pixel: within what the model takes, so the fit leaves it as it came.
  const PICTURE = { type: "image" as const, data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", mimeType: "image/png" };
  const CAPTION = "Fixture chart: the tide at the bar, hour by hour. ".repeat(8);
  const s = (open = await stage({
    config: "results:\n  doorTokens: 200\n",
    tools: { chart: { tier: "read", description: "Fixture: gives a chart.", run: async () => ({ content: [{ type: "text", text: CAPTION }, PICTURE, PICTURE] }) } },
    files: { ".agents/chief.md": lead(["chart"]) },
    answers: [call("chart", {}, "c-1"), REPLY],
  }));
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  // Its text alone is within the door; with its pictures, as the request counts it, it is past it.
  expect(tokensOf(CAPTION, 3.2)).toBeLessThan(200);
  const result = s.model.requests[1]!.messages.find((message) => message.role === "toolResult")!;
  expect(result.role === "toolResult" && result.content.map((part) => part.type)).toEqual(["image", "image", "text"]);
  expect(answered(s.model.requests[1]!.messages, "c-1")).not.toContain(CAPTION.trim());
  // The size the door weighed, pictures and all, and how many there are.
  const weighed = contentTokens([{ type: "text", text: CAPTION }, PICTURE, PICTURE], 3.2, 1372);
  expect(answered(s.model.requests[1]!.messages, "c-1")).toContain(`[chart answered ${weighed} tokens (${CAPTION.length} characters, pictures: 2), more than is laid before you`);
});
