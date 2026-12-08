// The door, the count, the rescue and `into` (release 3.2.2's means, sections 2.1 to 2.4): an answer
// past the door reaches the model as one line and its outline, its whole kept at the path the line
// gives, and `whole: true` brings it; a tool the settings lay whole as shipped is laid whole until a
// user sets a door for it; a request refused as too long goes out again with its largest answer as
// its line; a thread whose answer the provider would not take answers at its next message; a read
// with `into` writes its window's part and lays a line; the count follows what the connection's own
// reports show; and a reader handed a source past the door reads a part of it. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import type { Message } from "@earendil-works/pi-ai";
import type { RunScope } from "../../src/contract";
import { promptChars } from "../../src/model/tokens";
import { CHAT, type RecordedRequest, request, type Stage, stage, textOf, USER, WatchedSink } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const PLACE = "chats/wren-hale/lighthouse/persistent-workspace/";
const LEDGER_PATH = "persistent-workspace/ledger.md";
/** A shelf of the ledger: its heading, then forty lines of crates. */
const shelf = (n: number): string => [`## Shelf ${n}`, ...Array.from({ length: 40 }, (_, i) => `Fixture ledger shelf ${n}, line ${i + 1}: a crate of rope and tar.`)].join("\n");
/** About 25,000 characters: some 7,800 tokens at three characters and a fifth to one, past a door of 6,000. */
const LEDGER = ["# Fixture harbor ledger", ...Array.from({ length: 12 }, (_, n) => shelf(n + 1))].join("\n\n");
const CHIEF = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [file_read, skill_load]\n---\nFixture chief: you run the turn.\n";
const REPLY = { pieces: [{ text: "<reply>The crates are counted.</reply>" }] };
const TOO_LONG = (tokens: number) => ({ pieces: [], end: { error: `prompt is too long: ${tokens} tokens > 64000 maximum` } });

const call = (name: string, args: Record<string, unknown>, id: string) => ({ pieces: [{ call: name, args: args as never, id }] });

/** The answer a call got, as the model read it on a request. */
function answered(messages: readonly Message[], id: string): string {
  const result = messages.find((message) => message.role === "toolResult" && message.toolCallId === id);
  return result === undefined ? "" : textOf(result);
}

/** The path a door's line says the whole is kept at. */
function keptAt(line: string): string {
  const found = /The whole is kept in (\S+?)\.(?: |\])/.exec(line)?.[1];
  if (found === undefined) throw new Error(`No path in: ${line.slice(0, 200)}`);
  return found;
}

/** Every text of a request, one after another. */
function all(req: RecordedRequest): string {
  return req.messages.map((message) => textOf(message)).join("\n");
}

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

test("a thread whose answer its provider would not take answers at its next message: the answer is turned into its line, and the message goes through", async () => {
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
