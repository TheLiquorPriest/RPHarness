// A call that waits on the owner's word, to a tool its agent loaded by a search, across a close of
// RPH (task 4.89 with 4.84): a turn's, a talk's and a standing session's piece's. The close leaves the
// run parked with its call waiting; after the start, another session of the chat opens a seat first;
// then the run is taken up whole, the question told again under its id, and on his yes the tool runs
// once, its agent reading the tool's own answer, never a call stopped before it finished. Every name
// and text is invented.
import { expect, test } from "bun:test";
import type { ApprovalAsk, ApprovalsPort, JsonValue, RunScope } from "../../src/contract";
import type { RecordedRequest, Reply } from "../../src/testing/rig";
import { CHAT, request, said, type Stage, stage, textOf, USER, WatchedSink } from "../harness/support";

const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [tool_search]\n---\nFixture keeper: you keep the ledgers.\n";
const WATCH = "---\nname: watch\ndescription: Fixture watch.\nmodel: default\nstanding: true\ntools: [tool_search]\n---\nFixture keeper: you keep the ledgers.\n";
const PORTER = "---\nname: porter\ndescription: Fixture porter.\nmodel: default\ntools: []\n---\nFixture porter: you carry the bags.\n";
const LOADS = { api: "openai-completions" as const, compat: { supportsMidConvoSystemMessages: true, supportsMidConvoToolAdditions: true } };
const THREAD: RunScope = { user: USER, chat: CHAT, session: "talk-1" };
const OPENED = "Fixture: the ledger is open for Mira.";

/** The calls a request's messages answered, by id, with what each read. */
function answered(r: RecordedRequest): Map<string, string> {
  const out = new Map<string, string>();
  for (const message of r.messages) if (message.role === "toolResult") out.set(message.toolCallId, textOf(message));
  return out;
}

/** The keeper's work: a search, the loaded tool's call that waits on the owner's word, then its answer; the porter of another session answers at once. */
function route(r: RecordedRequest): Reply {
  if (r.messages.some((message) => textOf(message).includes("Fixture porter"))) return { pieces: [{ text: "<reply>Fixture: the bags are carried.</reply>" }] };
  const done = answered(r);
  if (done.has("own-1")) return { pieces: [{ text: "<reply>Fixture: the ledger is open.</reply>" }] };
  if (done.has("search-1")) return { pieces: [{ call: "ledger_open", args: { holder: "Mira" }, id: "own-1" }] };
  return { pieces: [{ call: "tool_search", args: { words: "ledger" }, id: "search-1" }] };
}

async function staged(): Promise<{ s: Stage; told: ApprovalAsk[]; ran: JsonValue[] }> {
  const told: ApprovalAsk[] = [];
  const ran: JsonValue[] = [];
  const approvals: ApprovalsPort = {
    permission: async (_scope, lane) => (lane === "engine" ? "confirm" : "auto"),
    asked: async (_scope, ask) => void told.push(ask),
    settled: async () => undefined,
  };
  const s = await stage({
    durable: true,
    speaks: LOADS,
    approvals,
    files: { ".agents/keeper.md": KEEPER, ".agents/watch.md": WATCH, ".agents/porter.md": PORTER },
    tools: { ledger_open: { tier: "write", lane: "engine", family: "money", description: "Fixture: opens a ledger for a holder.", parameters: { properties: { holder: { type: "string" } }, required: ["holder"] }, run: async (args) => (ran.push(args), said(OPENED)) } },
    answers: Array(12).fill(route),
  });
  return { s, told, ran };
}

/** Waits in real time until `holds`. */
async function until(holds: () => boolean): Promise<void> {
  for (let waited = 0; waited < 2_000 && !holds(); waited++) await Bun.sleep(5);
  expect(holds()).toBe(true);
}

/** What the keeper read of its call own-1, in the last request that holds its answer. */
function readOfCall(s: Stage): string | undefined {
  for (const r of [...s.model.requests].reverse()) {
    const read = answered(r).get("own-1");
    if (read !== undefined) return read;
  }
  return undefined;
}

for (const what of ["turn", "talk", "piece"] as const) {
  test(`a ${what}'s call to a tool loaded by a search, waiting on the owner's word across a close, with another session of the chat opening a seat first after the start: taken up whole, it is told again under its id, and on his yes the tool runs once and its agent reads its answer`, async () => {
    const { s, told, ran } = await staged();
    try {
      if (what === "turn") void s.turn(request("t1", { lead: "keeper" }));
      else if (what === "talk") void s.harness.talk!(THREAD, "keeper", "Fixture: open Mira's ledger.", new WatchedSink());
      else expect(await s.harness.live.tell(USER, CHAT, "@watch", "Fixture words: open Mira's ledger.")).toBe("woken");
      await until(() => told.length === 1);
      const [asked] = told as [ApprovalAsk];
      expect(asked).toMatchObject({ callId: "own-1", tool: "ledger_open" });
      await s.restart(true);
      expect(ran).toEqual([]);
      // Another session of the chat opens its seat first.
      expect((await s.turn({ ...request("t9", { lead: "porter" }), scope: { ...request("t9").scope, session: "s9" } })).outcome.status).toBe("released");
      // The run is taken up whole: the question is told again under its id.
      let going: Promise<unknown>;
      if (what === "turn") going = s.turn(request("t1", { lead: "keeper", resume: {} }));
      else if (what === "talk") going = s.harness.talk!(THREAD, "keeper", "Fixture: is it open?", new WatchedSink());
      else going = s.harness.live.tell(USER, CHAT, "@watch", "Fixture words: is it open?");
      await until(() => told.length === 2);
      expect(told[1]!.id).toBe(asked.id);
      expect(await s.harness.approvals.answer(USER, asked.id, { go: true })).toEqual({ answered: true });
      await going;
      await until(() => readOfCall(s) !== undefined);
      expect(ran).toEqual([{ holder: "Mira" }]);
      expect(readOfCall(s)).toBe(OPENED);
    } finally {
      await s.close();
    }
  }, 30_000);
}
