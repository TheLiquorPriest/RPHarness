// The owner's hold and his letting go answer once the store keeps them (task 4.89, the reader's N2 and
// N6, N11): a pause of a job's run, a letting go of it, and a letting go of a standing session's hold,
// each followed at once by a kill, stand after the restart as he pressed them, and what waits names
// them so; a job he paused that a close leaves is named held; and a job that ends lets go of his
// pause of it, whatever its end. The process killed is this file run again (`HOLDS_CHILD`).
// Every text is invented.
import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TraceRecord } from "../../src/contract";
import type { RecordedRequest } from "../../src/testing/rig";
import { CHAT, type HostToolFixture, stage, stageAt, USER } from "../harness/support";

const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [lamp_check]\n---\nFixture keeper: you look after the lamp.\n";
const WARDEN = "---\nname: warden\ndescription: Fixture warden.\nmodel: default\nstanding: true\ntools: []\n---\nFixture warden: you keep the gate.\n";
const FILES = { ".agents/keeper.md": KEEPER, ".agents/warden.md": WARDEN };
const SCOPE = { user: USER, chat: CHAT, session: "s1" };

type Shape = "pause" | "let-go" | "session";

/** The keeper calls the lamp check once, then answers. */
const answers = Array(10).fill((r: RecordedRequest) => (r.messages.some((m) => m.role === "toolResult") ? { pieces: [{ text: "Fixture: the lamp is lit." }] } : { pieces: [{ call: "lamp_check", args: {}, id: "l-1" }] }));

function of(key: string, kind: TraceRecord["event"]["kind"]): (record: TraceRecord) => boolean {
  return (record) => record.event.kind === kind && (record.agent?.key === key || record.agent?.definition === key);
}

if (process.env.HOLDS_CHILD !== undefined) {
  // The process that is killed the moment the owner's press is answered.
  const shape = process.env.HOLDS_SHAPE as Shape;
  const killed = (): never => {
    process.kill(process.pid, "SIGKILL");
    throw new Error("Killed.");
  };
  let pausedRun: string | undefined;
  const lamp: HostToolFixture = {
    tier: "read",
    description: "Fixture: checks the lamp.",
    run: async () => {
      // The owner pauses the job's run while its tool runs: it holds before its next request.
      pausedRun = s.harness.live.running(USER).find((one) => one.what === "job")?.run;
      if (pausedRun === undefined || !(await s.harness.live.pause(USER, pausedRun))) throw new Error("The job could not be paused.");
      if (shape === "pause") killed();
      return { content: [{ type: "text", text: "Fixture: checked." }] };
    },
  };
  const s = await stageAt(process.env.HOLDS_CHILD, { durable: true, files: FILES, tools: { lamp_check: lamp }, answers });
  if (shape === "session") {
    await s.harness.live.tell(USER, CHAT, "@warden", "Fixture note: the gate is shut.", { wake: false });
    if (!(await s.harness.live.pauseSession(USER, CHAT, "warden"))) throw new Error("The warden could not be held.");
    if (!(await s.harness.live.letGoSession(USER, CHAT, "warden"))) throw new Error("The warden could not be let go.");
    killed();
  }
  await s.harness.jobs.start(SCOPE, { agent: "keeper", brief: "Fixture: check the lamp." });
  await s.trace.seen((record) => record.event.kind === "paused");
  if (!(await s.harness.live.letGo(USER, pausedRun!))) throw new Error("The job could not be let go.");
  killed();
} else {
  async function killed(shape: Shape): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "rph-holds-"));
    const child = Bun.spawn([process.execPath, import.meta.path], { env: { ...process.env, HOLDS_CHILD: dir, HOLDS_SHAPE: shape }, stdout: "inherit", stderr: "inherit" });
    const late = setTimeout(() => child.kill(9), 20_000);
    expect(await child.exited).toBe(137);
    clearTimeout(late);
    return dir;
  }

  const lamp: HostToolFixture = { tier: "read", description: "Fixture: checks the lamp.", run: async () => ({ content: [{ type: "text", text: "Fixture: checked." }] }) };

  test("the owner's pause of a job's run, answered and then cut off at once by a kill, still holds the job after the restart: it makes no request until he lets it go", async () => {
    const s = await stageAt(await killed("pause"), { durable: true, files: FILES, tools: { lamp_check: lamp }, answers });
    try {
      await s.harness.jobs.list({ user: USER });
      const run = (await s.harness.jobs.list({ user: USER })).jobs[0]!.id;
      // The job goes on, and its run holds at its gate before its next request: what waits shows it then.
      await s.trace.seen((record) => record.event.kind === "paused");
      expect(await s.harness.live.waiting(USER, CHAT)).toEqual([expect.objectContaining({ what: "job", wait: { on: "hold", reason: "paused" } })]);
      expect(s.model.requests).toHaveLength(0);
      expect(await s.harness.live.letGo(USER, run)).toBe(true);
      await s.trace.seen(() => s.trace.of("job").some((record) => record.event.job.state === "done"));
      expect(await s.env.store.list({ user: USER }, "holds/")).toEqual([]);
    } finally {
      await s.close();
    }
  });

  test("the owner's letting go of a job's run, answered and then cut off at once by a kill, stands after the restart: the job goes on and ends without his letting it go again", async () => {
    const s = await stageAt(await killed("let-go"), { durable: true, files: FILES, tools: { lamp_check: lamp }, answers });
    try {
      // What waits names it to be taken up, not held: his letting go was written there too.
      expect(await s.harness.live.waiting(USER, CHAT)).toEqual([expect.objectContaining({ what: "job", wait: { on: "taken-up" } })]);
      await s.harness.jobs.list({ user: USER });
      await s.trace.seen(() => s.trace.of("job").some((record) => record.event.job.state === "done"));
      expect((await s.harness.jobs.list({ user: USER })).jobs[0]).toMatchObject({ state: "done", report: "Fixture: the lamp is lit." });
      expect(await s.env.store.list({ user: USER }, "holds/")).toEqual([]);
    } finally {
      await s.close();
    }
  });

  test("the owner's letting go of a standing session's hold, answered and then cut off at once by a kill, stands after the restart: his words to it are answered", async () => {
    const s = await stageAt(await killed("session"), { durable: true, files: FILES, tools: { lamp_check: lamp }, answers: [{ pieces: [{ text: "Fixture warden: the gate stays shut." }] }] });
    try {
      await s.harness.live.tell(USER, CHAT, "@warden", "Fixture words: is the gate shut?");
      await s.trace.seen(of("warden", "agent_ended"));
      expect(s.model.requests).toHaveLength(1);
      expect(await s.env.store.list({ user: USER }, "holds/")).toEqual([]);
    } finally {
      await s.close();
    }
  });

  test("a job the owner paused that ends cancelled lets go of his pause kept in the store", async () => {
    let s: Awaited<ReturnType<typeof stage>> | undefined;
    const pausing: HostToolFixture = {
      tier: "read",
      description: "Fixture: checks the lamp.",
      run: async () => {
        const run = s!.harness.live.running(USER).find((one) => one.what === "job")?.run;
        if (run === undefined || !(await s!.harness.live.pause(USER, run))) throw new Error("The job could not be paused.");
        return { content: [{ type: "text", text: "Fixture: checked." }] };
      },
    };
    s = await stage({ durable: true, files: FILES, tools: { lamp_check: pausing }, answers });
    const job = await s.harness.jobs.start(SCOPE, { agent: "keeper", brief: "Fixture: check the lamp." });
    if (!("id" in job)) throw new Error("The job did not start.");
    await s.trace.seen((record) => record.event.kind === "paused");
    expect(await s.env.store.list({ user: USER }, "holds/")).toHaveLength(1);
    await s.harness.jobs.cancel(USER, job.id);
    await s.trace.seen(() => s!.trace.of("job").some((record) => record.event.job.state === "cancelled"));
    await s.harness.close();
    expect(await s.env.store.list({ user: USER }, "holds/")).toEqual([]);
  });

  test("a job the owner paused that RPH's close leaves is named held by his pause in what waits after the restart, before the job is gone on with", async () => {
    let s: Awaited<ReturnType<typeof stage>> | undefined;
    const pausing: HostToolFixture = {
      tier: "read",
      description: "Fixture: checks the lamp.",
      run: async () => {
        const run = s!.harness.live.running(USER).find((one) => one.what === "job")?.run;
        if (run === undefined || !(await s!.harness.live.pause(USER, run))) throw new Error("The job could not be paused.");
        return { content: [{ type: "text", text: "Fixture: checked." }] };
      },
    };
    s = await stage({ durable: true, files: FILES, tools: { lamp_check: pausing }, answers });
    await s.harness.jobs.start(SCOPE, { agent: "keeper", brief: "Fixture: check the lamp." });
    await s.trace.seen((record) => record.event.kind === "paused");
    await s.restart(true);
    expect(await s.harness.live.waiting(USER, CHAT)).toEqual([expect.objectContaining({ what: "job", wait: { on: "hold", reason: "paused" } })]);
  });
}
