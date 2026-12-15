// A job's call of a tool its agent loaded by a search waits on the owner's word; the harness restarts;
// the chat's one seat is opened first by a turn of another session, or by the job itself (task 4.112,
// with 4.84's loaded tools). The call is asked about again under the same id and runs on his yes, as
// the tool it loaded, and no session is offered another's loaded tool. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { JsonObject } from "../../src/contract";
import type { RecordedRequest, Reply } from "../../src/testing/rig";
import { CHAT, request, said, type Stage, stageAt, USER } from "../harness/support";

let open: Stage | undefined;
let dir: string | undefined;
afterEach(async () => {
  await open?.close().catch(() => undefined);
  open = undefined;
  if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  dir = undefined;
});

const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [tool_search]\n---\nFixture keeper: keep the books.\n";
const LOADS = { api: "openai-completions" as const, compat: { supportsMidConvoSystemMessages: true, supportsMidConvoToolAdditions: true } };
const at = (session: string, turn: string) => ({ user: USER, chat: CHAT, session, turn });
const wait = async (until: () => boolean): Promise<void> => {
  for (let n = 0; n < 300 && !until(); n += 1) await Bun.sleep(20);
};

/** The model: each job's agent searches for its tool and calls it; a turn's lead answers; each by what it was asked. */
function route(asked: RecordedRequest): Reply {
  const all = JSON.stringify(asked.messages);
  const results = asked.messages.filter((message) => message.role === "toolResult").length;
  const job = all.includes("Fixture: open the ledger.") ? { words: "ledger", tool: "ledger_open", args: { holder: "Mira" } as JsonObject, id: "own-1" } : all.includes("Fixture: stamp the seal.") ? { words: "seal", tool: "seal_stamp", args: { mark: "Osk" } as JsonObject, id: "own-2" } : undefined;
  if (job === undefined) return results === 0 ? { pieces: [{ call: "ledger_open", args: { holder: "Osk" }, id: "own-s3" }] } : { pieces: [{ text: "<reply>Fixture: hello.</reply>" }] };
  if (results === 0) return { pieces: [{ call: "tool_search", args: { words: job.words }, id: `search-${job.id}` }] };
  if (results === 1) return { pieces: [{ call: job.tool, args: job.args, id: job.id }] };
  return { pieces: [{ text: "Fixture: job done." }] };
}

async function staged(ran: unknown[], asks: { id: string; tool?: string }[]): Promise<Stage> {
  dir = await mkdtemp(join(tmpdir(), "rph-park-tools-"));
  const approvals = { permission: async (_scope: unknown, lane: string) => (lane === "engine" ? "confirm" : "auto"), asked: async (_scope: unknown, ask: { id: string; tool?: string }) => void asks.push(ask), settled: async () => undefined };
  return (open = await stageAt(dir, {
    durable: true,
    speaks: LOADS,
    approvals,
    config: "durable:\n  resumeJobs: true\n",
    files: { ".agents/keeper.md": KEEPER },
    tools: {
      ledger_open: {
        tier: "write", lane: "engine", family: "money", description: "Fixture: opens a ledger.",
        right: "records.world", rightStates: ["merge"],
        parameters: { properties: { holder: { type: "string" } }, required: ["holder"] },
        run: async (args, ctx) => (ran.push({ args, right: ctx.right }), said("Ledger opened.")),
      },
      seal_stamp: { tier: "write", lane: "engine", family: "money", description: "Fixture: stamps a seal.", parameters: { properties: { mark: { type: "string" } }, required: ["mark"] }, run: async (args: unknown) => (ran.push(args), said("Seal stamped.")) },
    },
    answers: Array.from({ length: 30 }, () => route),
  }));
}

/** What each call's result read, by its id. */
function resultsOf(s: Stage): Record<string, string> {
  const out: Record<string, string> = {};
  for (const one of s.model.requests) for (const message of one.messages) if (message.role === "toolResult" && message.toolCallId.startsWith("own-")) out[message.toolCallId] = JSON.stringify(message.content);
  return out;
}

for (const first of ["another session's turn", "the job itself"] as const) {
  test(`a parked call of a tool a job's agent loaded, its seat opened first by ${first} after a restart, is asked again under the same id and runs on the owner's yes`, async () => {
    const ran: unknown[] = [];
    const asks: { id: string }[] = [];
    const s = await staged(ran, asks);
    await s.harness.jobs.start(at("s1", "t1"), { agent: "keeper", brief: "Fixture: open the ledger." });
    await wait(() => asks.length > 0);
    expect(asks).toHaveLength(1);
    await s.clock.idle?.();
    const harness = await s.restart(true);
    if (first === "another session's turn") expect((await s.turn(request("t6", { lead: "keeper", scope: at("s2", "t6") }))).outcome.status).toBe("released");
    // The jobs read after the restart, as a host's page does.
    await harness.jobs.list({ user: USER });
    await wait(() => asks.length > 1);
    expect(asks.map((ask) => ask.id)).toEqual([asks[0]!.id, asks[0]!.id]);
    expect(await harness.approvals?.answer?.(USER, asks[0]!.id, { go: true })).toEqual({ answered: true });
    await wait(() => ran.length > 0);
    await wait(() => resultsOf(s)["own-1"] !== undefined);
    expect(ran).toEqual([{ args: { holder: "Mira" }, right: "yes" }]);
    expect(resultsOf(s)["own-1"]).toContain("Ledger opened.");
    // The other session was offered nothing a search loaded for the job.
    if (first === "another session's turn") expect(resultsOf(s)["own-s3"]).toContain("You hold no tool named ledger_open");
  }, 60_000);
}

test("two jobs of two sessions, each parked on a call of a different tool its agent loaded, after a restart a third session's turn opening the seat first: each is asked again and runs as its own tool, and none is offered another's", async () => {
  const ran: unknown[] = [];
  const asks: { id: string }[] = [];
  const s = await staged(ran, asks);
  await s.harness.jobs.start(at("s1", "t1"), { agent: "keeper", brief: "Fixture: open the ledger." });
  await wait(() => asks.length > 0);
  await s.harness.jobs.start(at("s2", "t2"), { agent: "keeper", brief: "Fixture: stamp the seal." });
  await wait(() => asks.length > 1);
  const ids = asks.map((ask) => ask.id);
  expect(new Set(ids).size).toBe(2);
  await s.clock.idle?.();
  const harness = await s.restart(true);
  expect((await s.turn(request("t6", { lead: "keeper", scope: at("s3", "t6") }))).outcome.status).toBe("released");
  await harness.jobs.list({ user: USER });
  await wait(() => asks.length > 3);
  expect(new Set(asks.slice(2).map((ask) => ask.id))).toEqual(new Set(ids));
  for (const id of ids) expect(await harness.approvals?.answer?.(USER, id, { go: true })).toEqual({ answered: true });
  await wait(() => ran.length > 1);
  await wait(() => resultsOf(s)["own-1"] !== undefined && resultsOf(s)["own-2"] !== undefined);
  expect(ran).toEqual(expect.arrayContaining([{ args: { holder: "Mira" }, right: "yes" }, { mark: "Osk" }]));
  expect(ran).toHaveLength(2);
  expect(resultsOf(s)["own-1"]).toContain("Ledger opened.");
  expect(resultsOf(s)["own-2"]).toContain("Seal stamped.");
  expect(resultsOf(s)["own-s3"]).toContain("You hold no tool named ledger_open");
}, 60_000);
