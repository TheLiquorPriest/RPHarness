// A job carried on (§13.5): one that stopped at its own limit is given more by the owner and goes on
// from its own session where it stood, its earlier call and answer read back, told it was given more.
// A job that failed or was cancelled is gone on with the same way, at the owner's word, on the
// connection, model and effort he names, back to the point he names: nothing it finished runs again,
// and its agent is told what cut it off. Everything here is invented.
import { afterEach, expect, test } from "bun:test";
import type { Answer } from "../../src/testing/rig";
import { gate, request, said, type Stage, stage, textOf, USER } from "../harness/support";
import { jobOf } from "./support";

const WHOLE = process.env.RPH_TEST_DURABLE !== "0";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const KEEPER = "---\nname: keeper\ndescription: Fixture keeper of the tower's records.\nmodel: default\ntools: [todo]\n---\nFixture keeper: you count what you are asked to count.\n";

test("a job stopped at its call limit, given more calls, carries on from its last call", async () => {
  const s = (open = await stage({
    files: { ".agents/keeper.md": KEEPER },
    answers: [{ pieces: [{ call: "todo", args: { items: [{ text: "count the bells", done: false }] }, id: "c-1" }] }, { pieces: [{ text: "Seven bells." }] }],
  }));
  const ended = (count: number) => s.trace.seen(() => s.trace.of("job").filter((record) => record.event.job.state === "done").length >= count);

  const job = jobOf(await s.harness.jobs.start(request("t1").scope, { agent: "keeper", brief: "Count the bells.", limits: { calls: 1 } }));
  await ended(1);
  const stopped = await s.harness.jobs.get(USER, job.id);
  expect(stopped?.limit?.limit).toBe("calls");

  const carried = jobOf(await s.harness.jobs.carryOn(USER, job.id, { calls: 2 }));
  expect(carried.id).toBe(job.id);
  await ended(2);

  const done = await s.harness.jobs.get(USER, job.id);
  expect(done).toMatchObject({ state: "done", report: "Seven bells.", more: { calls: 2 } });
  expect(done?.limit).toBeUndefined();
  // Its second call read back its first, and what came back to it, then the line it goes on under.
  const second = s.model.requests[1]!.messages;
  expect(second.some((message) => message.role === "toolResult" && message.toolCallId === "c-1")).toBe(true);
  expect(second.at(-1)?.role).toBe("user");
  expect(textOf(second.at(-1)!)).not.toBe("");
});

// Invented words in the shape of a provider's; no wait between tries and no plain try again of a refusal, so one refusal fails the job.
const REFUSED: Answer = { pieces: [{ thinking: "Fixture thought." }], end: { error: "This request was blocked as it seems to violate the provider's Terms of Service. Fixture words.", stop: "refusal" } };
const CONFIG = "calls:\n  retryWaitSeconds: 0\n  refusalRetries: 0\n";

/** Waits for the job's `count`-th time to end in `state`. */
function ended(s: Stage, state: string, count = 1): Promise<void> {
  return s.trace.seen(() => s.trace.of("job").filter((record) => record.event.job.state === state).length >= count);
}

test("a job that failed is offered with its points, and goes on at another effort from where it stood: its finished call is not made again", async () => {
  const s = (open = await stage({
    config: CONFIG,
    files: { ".agents/keeper.md": KEEPER },
    answers: [{ pieces: [{ call: "todo", args: { items: [{ text: "count the bells", done: false }] }, id: "c-1" }] }, REFUSED, { pieces: [{ text: "Seven bells." }] }],
  }));
  const job = jobOf(await s.harness.jobs.start(request("t1").scope, { agent: "keeper", brief: "Count the bells." }));
  await ended(s, "failed");

  expect(await s.harness.jobs.resumable(USER, job.id)).toEqual({ points: [{ call: 1, at: expect.any(Number), tools: ["todo"] }], whole: WHOLE });
  expect(await s.harness.jobs.resume(USER, job.id, { from: 9 })).toEqual({ refused: "point", id: job.id, call: 9 });
  expect(await s.harness.jobs.resume(USER, job.id, { connection: "kit-no-such-connection" })).toEqual({ refused: "connection", connection: "kit-no-such-connection" });

  expect(jobOf(await s.harness.jobs.resume(USER, job.id, { effort: "low" })).id).toBe(job.id);
  await ended(s, "done");
  expect(await s.harness.jobs.get(USER, job.id)).toMatchObject({ state: "done", report: "Seven bells." });
  const again = s.model.requests[2]!.messages;
  expect(again.some((message) => message.role === "toolResult" && message.toolCallId === "c-1")).toBe(true);
  const line = textOf(again.at(-1)!);
  expect(line).toStartWith("Your work on this job was cut off and now goes on from where it stood.");
  expect(line).toContain("It was cut off when a model call failed after its tries.");
  expect(line).toContain(", at effort low.");
  expect(s.trace.of("resumed").map((record) => record.event).filter((event) => "run" in event)).toEqual([{ kind: "resumed", run: "job", agents: [expect.any(String)], after: "failed", changed: { connection: expect.any(String), effort: "low" }, ...(WHOLE ? {} : { whole: false }) }]);
  // Done, it is gone on with no more.
  expect(await s.harness.jobs.resume(USER, job.id)).toMatchObject({ refused: "state", state: "done", applies: ["interrupted", "failed", "cancelled"] });
  expect(await s.harness.jobs.resumable(USER, job.id)).toMatchObject({ refused: "state" });
});

test("a job cancelled while a call was under way goes on with that call answered as cut off, and is told the player cancelled it", async () => {
  const held = gate();
  const s = (open = await stage({
    files: { ".agents/keeper.md": KEEPER.replace("tools: [todo]", "tools: [world_query]") },
    tools: { world_query: { tier: "read", lane: "engine", description: "Fixture: reads the tower's records.", run: async () => (await held.opened, said("never")) } },
    answers: [{ pieces: [{ call: "world_query", args: {}, id: "c-1" }] }, { pieces: [{ text: "Seven bells." }] }],
  }));
  const job = jobOf(await s.harness.jobs.start(request("t1").scope, { agent: "keeper", brief: "Count the bells." }));
  await s.trace.seen((record) => record.event.kind === "tool_started");
  await s.harness.jobs.cancel(USER, job.id);
  await ended(s, "cancelled");

  jobOf(await s.harness.jobs.resume(USER, job.id));
  await ended(s, "done");
  const again = s.model.requests[1]!.messages;
  expect(again.some((message) => message.role === "toolResult" && message.toolCallId === "c-1" && message.isError)).toBe(true);
  const line = textOf(again.at(-1)!);
  expect(line).toContain("It was cut off when the player cancelled it.");
  expect(line).toContain("A call that was under way when the work was cut off is answered as cut off");
  held.open();
});
