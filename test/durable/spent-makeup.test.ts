// Process kill spend make-up across restarts (task 4.87 Last Piece Part 2):
// - Cut call leaving no stored piece counts as call_failed (restarted), zero tokens, zero cost, harness estimate in Usage.estimated only.
// - Cut call with stored partial piece keeps Pi's recorded counts with harness estimate beside them in Usage.estimated.
// - Already-ended calls before a cut call are counted once in RunUsage, day book, jobs/spent/<job>, and turn spent marks, and are re-emitted under the dead run id ONLY when missing from the day book.
// - Sequential call numbering continues from the highest stored call on taken-up jobs, and dead runs of turns/standing stretches are recorded under their own dead run ids.
import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { JsonObject, Scope, Usage } from "../../src/contract";
import { readJobSpent } from "../../src/jobs/run";
import { FakeClock, gate } from "../../src/testing/rig";
import { CHAT, type RecordedRequest, request, stageAt, USER, WatchedSink } from "../harness/support";
import { createFolderHost } from "../../src/hosts/folder";
import { SessionBook } from "../../src/sessions/book";
import { sessionDatabase } from "../../src/durable/sessions";
import { Seats } from "../../src/durable/seats";
import { DEFAULT_SETTINGS } from "../../src/harness/settings";

const PRICE = { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 };
const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [lamp_check]\n---\nFixture keeper: check the lamp.\n";
const CALL_LAMP = { pieces: [{ call: "lamp_check", args: {}, id: "l-1" }], usage: { input: 1_000, output: 100 } };
const CFG_FAST_PROGRESS = "durable:\n  progressMs: 10\n  persistWithinMs: 20\n  resumeJobs: true\n";

type Mode =
  | "job-no-piece"
  | "job-partial"
  | "turn-no-piece"
  | "turn-partial"
  | "stretch-no-piece";

if (process.env.MAKEUP_CHILD !== undefined) {
  const dir = process.env.MAKEUP_CHILD;
  const mode = process.env.MAKEUP_MODE as Mode;
  const okTool = {
    tier: "read" as const,
    description: "Fixture: checks lamp.",
    run: async () => ({ content: [{ type: "text" as const, text: "Fixture: wick dry." }] }),
  };

  let callIndex = 0;
  const secondAnswer = async (_r: RecordedRequest) => {
    callIndex += 1;
    if (callIndex === 1) return CALL_LAMP;
    if (mode === "job-partial" || mode === "turn-partial") {
      // Stream a partial piece, wait past persistWithinMs so Pi commits live.generation.message, then ask to be killed.
      const stuck = gate();
      setTimeout(() => process.stdout.write("ready\n"), 80);
      return { pieces: [{ text: "Fixture: halfway through the answer." }, { hold: stuck }], usage: { input: 0, output: 0 } };
    }
    process.stdout.write("ready\n");
    return new Promise<never>(() => undefined);
  };

  if (mode === "stretch-no-piece") {
    const WATCHER = "---\nname: watcher\ndescription: Fixture watcher.\nmodel: default\nstanding: true\ntools: [lamp_check]\n---\nFixture watcher: watch the lamp.\n";
    const s = await stageAt(dir, {
      durable: true,
      cost: PRICE,
      config: CFG_FAST_PROGRESS,
      files: { ".agents/keeper.md": KEEPER, ".agents/watcher.md": WATCHER },
      tools: { lamp_check: okTool },
      answers: [secondAnswer, secondAnswer],
    });
    const scope = request("t1").scope;
    await s.harness.sessions.open(scope);
    await s.harness.live.tell(USER, CHAT, "@watcher", "Fixture: watch the lamp.", { wake: true });
  } else {
    const useWallClock = mode === "job-partial" || mode === "turn-partial";
    const s = await stageAt(dir, {
      durable: true,
      cost: PRICE,
      config: CFG_FAST_PROGRESS,
      ...(useWallClock ? { around: (env) => ({ ...env, clock: { now: () => env.clock.now(), setTimeout: (cb, ms) => setTimeout(cb, ms), clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) } }) } : {}),
      files: { ".agents/keeper.md": KEEPER },
      tools: { lamp_check: okTool },
      answers: [secondAnswer, secondAnswer],
    });
    if (mode.startsWith("job-")) {
      void s.harness.jobs.start(request("t1").scope, { agent: "keeper", brief: "Fixture: check the lamp." });
    } else {
      void s.turn(request("t1", { lead: "keeper" }), new WatchedSink());
    }
  }
} else {
  async function spawnAndKill(mode: Mode): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "rph-makeup-"));
    const child = Bun.spawn([process.execPath, import.meta.path], {
      env: { ...process.env, MAKEUP_CHILD: dir, MAKEUP_MODE: mode },
      stdout: "pipe",
      stderr: "inherit",
    });
    const reader = child.stdout.getReader();
    let heard = "";
    while (!heard.includes("ready")) {
      const { value, done } = await reader.read();
      if (done) break;
      heard += new TextDecoder().decode(value);
    }
    child.kill(9);
    await child.exited;
    expect(heard).toContain("ready");
    return dir;
  }

  function usageKey(u: Usage): JsonObject {
    return {
      calls: u.calls,
      input: u.input,
      cacheRead: u.cacheRead,
      cacheWrite: u.cacheWrite,
      output: u.output,
      estimated: u.estimated ?? null,
      costTotal: u.cost !== undefined ? Number(u.cost.total.toFixed(8)) : null,
      unpriced: u.cost?.unpriced ?? 0,
    };
  }

  test("job SIGKILL after call 1 before call 2 stores any piece, resumed: sequential call 3, zero billed tokens/cost for cut call, estimated set, zero double-count across JobSpent, RunUsage, and day", async () => {
    const dir = await spawnAndKill("job-no-piece");
    try {
      const s = await stageAt(dir, {
        durable: true,
        cost: PRICE,
        config: "durable:\n  resumeJobs: true\n",
        files: { ".agents/keeper.md": KEEPER },
        tools: { lamp_check: { tier: "read", description: "Fixture: checks lamp.", run: async () => ({ content: [{ type: "text", text: "Fixture: ok." }] }) } },
        answers: [{ pieces: [{ text: "Fixture: lamp done." }], usage: { input: 1_200, output: 150 } }],
      });
      try {
        const listed = await s.harness.jobs.list({ user: USER });
        expect(listed.jobs).toHaveLength(1);
        const jobId = listed.jobs[0]!.id;
        await s.trace.seen((r) => r.event.kind === "job" && r.event.job.id === jobId && r.event.job.state === "done");
        const job = (await s.harness.jobs.get(USER, jobId))!;
        expect(job.state).toBe("done");

        // Call 1 = 1000 in, 100 out ($0.0012); Call 2 = cut before piece (0 tokens, 0 cost, estimated input > 0, output: 0); Call 3 = 1200 in, 150 out ($0.0015).
        const runUsage = (await s.harness.usage.run(USER, jobId))!;
        const dayUsage = await s.harness.usage.day(USER);
        const jobSpent = (await readJobSpent(s.host.store, USER, jobId))!;
        expect(runUsage).toBeDefined();
        expect(jobSpent).toBeDefined();

        expect(usageKey(job.usage)).toEqual({
          calls: 3,
          input: 2_200,
          cacheRead: 0,
          cacheWrite: 0,
          output: 250,
          estimated: { calls: 1, input: expect.any(Number), output: 0 },
          costTotal: 0.0027,
          unpriced: 1,
        });
        expect(job.usage.estimated!.input).toBeGreaterThan(0);
        expect(usageKey(runUsage.total)).toEqual(usageKey(job.usage));
        expect(usageKey(dayUsage)).toEqual(usageKey(job.usage));
        expect(usageKey(jobSpent.usage)).toEqual(usageKey(job.usage));

        // Call numbers on resumed call continue sequentially as call 3; cut call emitted call_failed (restarted) at call 2; call 1 was NOT re-emitted.
        const startedCalls = s.trace.of("call_started").map((r) => [r.run, r.event.call]);
        const failed = s.trace.of("call_failed").map((r) => [r.run, r.event.call, r.event.failure, r.event.at, r.event.retried]);
        const reEmittedEnded = s.trace.of("call_ended").map((r) => [r.run, r.event.call]);
        expect(startedCalls).toEqual([[jobId, 3]]);
        expect(failed).toEqual([[jobId, 2, "restarted", "before", true]]);
        expect(reEmittedEnded).toEqual([[jobId, 3]]);
      } finally {
        await s.harness.close();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("job SIGKILL after call 1 before call 2 stores any piece, endJob (resumeJobs off): JobView, jobs/spent, RunUsage, and day agree with zero cost for cut call", async () => {
    const dir = await spawnAndKill("job-no-piece");
    try {
      const s = await stageAt(dir, {
        durable: true,
        cost: PRICE,
        config: "durable:\n  resumeJobs: false\n",
        files: { ".agents/keeper.md": KEEPER },
        answers: [],
      });
      try {
        const [job] = (await s.harness.jobs.list({ user: USER })).jobs;
        expect(job?.state).toBe("interrupted");
        const jobId = job!.id;
        const runUsage = (await s.harness.usage.run(USER, jobId))!;
        const dayUsage = await s.harness.usage.day(USER);
        const jobSpent = (await readJobSpent(s.host.store, USER, jobId))!;

        expect(usageKey(job!.usage)).toEqual({
          calls: 2,
          input: 1_000,
          cacheRead: 0,
          cacheWrite: 0,
          output: 100,
          estimated: { calls: 1, input: expect.any(Number), output: 0 },
          costTotal: 0.0012,
          unpriced: 1,
        });
        expect(job!.usage.estimated!.input).toBeGreaterThan(0);
        expect(usageKey(runUsage.total)).toEqual(usageKey(job!.usage));
        expect(usageKey(dayUsage)).toEqual(usageKey(job!.usage));
        expect(usageKey(jobSpent.usage)).toEqual(usageKey(job!.usage));
        expect(s.trace.of("call_failed").map((r) => [r.run, r.event.call, r.event.failure, r.event.retried])).toEqual([[jobId, 2, "restarted", false]]);
        expect(s.trace.of("call_ended")).toEqual([]);
      } finally {
        await s.harness.close();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("job SIGKILL mid call 2 WITH stored partial stream piece: partial keeps Pi counts + harness estimate beside them, resumed call 3 continues sequentially", async () => {
    const dir = await spawnAndKill("job-partial");
    try {
      const s = await stageAt(dir, {
        durable: true,
        cost: PRICE,
        config: "durable:\n  resumeJobs: true\n",
        files: { ".agents/keeper.md": KEEPER },
        answers: [{ pieces: [{ text: "Fixture: finished after partial." }], usage: { input: 1_400, output: 100 } }],
      });
      try {
        const [listed] = (await s.harness.jobs.list({ user: USER })).jobs;
        const jobId = listed!.id;
        await s.trace.seen((r) => r.event.kind === "job" && r.event.job.id === jobId && r.event.job.state === "done");
        const job = (await s.harness.jobs.get(USER, jobId))!;
        const runUsage = (await s.harness.usage.run(USER, jobId))!;
        const dayUsage = await s.harness.usage.day(USER);
        const jobSpent = (await readJobSpent(s.host.store, USER, jobId))!;

        expect(usageKey(job.usage)).toEqual({
          calls: 3,
          input: 2_400,
          cacheRead: 0,
          cacheWrite: 0,
          output: 200,
          estimated: { calls: 1, input: expect.any(Number), output: expect.any(Number) },
          costTotal: 0.0028,
          unpriced: 0,
        });
        expect(job.usage.estimated!.input).toBeGreaterThan(0);
        expect(job.usage.estimated!.output).toBeGreaterThan(0);
        expect(usageKey(runUsage.total)).toEqual(usageKey(job.usage));
        expect(usageKey(dayUsage)).toEqual(usageKey(job.usage));
        expect(usageKey(jobSpent.usage)).toEqual(usageKey(job.usage));
        expect(s.trace.of("call_started").map((r) => [r.run, r.event.call])).toEqual([[jobId, 3]]);
        expect(s.trace.of("call_failed").map((r) => [r.run, r.event.call, r.event.failure, r.event.at, r.event.retried])).toEqual([[jobId, 2, "restarted", "text", true]]);
      } finally {
        await s.harness.close();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("turn SIGKILL after call 1 mid call 2 (no piece), resumed: dead run RunUsage, day book, and turn spent mark agree with zero double-counting", async () => {
    const dir = await spawnAndKill("turn-no-piece");
    try {
      const s = await stageAt(dir, {
        durable: true,
        cost: PRICE,
        files: { ".agents/keeper.md": KEEPER },
        answers: [{ pieces: [{ text: "<reply>Fixture: lamp relit.</reply>" }], usage: { input: 900, output: 80 } }],
      });
      let deadRun = "";
      try {
        const waiting = await s.harness.live.waiting(USER, CHAT);
        expect(waiting).toHaveLength(1);
        deadRun = waiting[0]!.run;
        const { outcome } = await s.turn(request("t1", { lead: "keeper", resume: {} }));
        expect(outcome.status).toBe("released");

        // Dead run keeps its own RunUsage (Call 1 + cut Call 2).
        const deadUsage = (await s.harness.usage.run(USER, deadRun))!;
        expect(usageKey(deadUsage.total)).toEqual({
          calls: 2,
          input: 1_000,
          cacheRead: 0,
          cacheWrite: 0,
          output: 100,
          estimated: { calls: 1, input: expect.any(Number), output: 0 },
          costTotal: 0.0012,
          unpriced: 1,
        });
        // Resumed turn day book = Call 1 + cut Call 2 + resumed Call 1 (900 in, 80 out -> $0.00106).
        const day = await s.harness.usage.day(USER);
        expect(day.calls).toBe(3);
        expect(day.input).toBe(1_900);
        expect(day.output).toBe(180);
        expect(day.estimated?.calls).toBe(1);
        expect(day.estimated?.output).toBe(0);
        expect(day.cost?.total).toBeCloseTo(0.00226, 8);
        // Call 1 was already in day book, so it was NOT re-emitted; only the resumed call ended on trace.
        expect(s.trace.of("call_ended").every((r) => r.run !== deadRun)).toBe(true);
        expect(s.trace.of("call_failed").map((r) => [r.event.failure, r.event.retried])).toEqual([["restarted", true]]);
      } finally {
        await s.harness.close();
      }
      // Verify turn spent mark in session database agrees with day book and names deadRun.
      const host = await createFolderHost({ dir, user: USER, clock: new FakeClock(), durable: true });
      const silent = { info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined };
      const seats = new Seats(host.durable, silent, DEFAULT_SETTINGS.durable);
      const book = new SessionBook({ files: host.files, log: silent, ids: () => "id", now: () => 0, database: sessionDatabase(seats, host.durable!, host.store, () => seats.latest) });
      try {
        const spent = await book.with(request("t1").scope, (file) => file.log.spent("t1"));
        expect(spent).toBeDefined();
        expect(spent!.runs).toContain(deadRun);
        expect(spent!.usage.calls).toBe(3);
        expect(spent!.usage.input).toBe(1_900);
        expect(spent!.usage.output).toBe(180);
        expect(spent!.usage.estimated?.calls).toBe(1);
        expect(spent!.usage.cost?.total).toBeCloseTo(0.00226, 8);
      } finally {
        await seats.close();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("turn SIGKILL mid call 2 (with partial) ended by new turn t2: t1 spent mark, deadRun RunUsage, and day book agree with zero double-counting", async () => {
    const dir = await spawnAndKill("turn-partial");
    try {
      const s = await stageAt(dir, {
        durable: true,
        cost: PRICE,
        files: { ".agents/keeper.md": KEEPER },
        answers: [{ pieces: [{ text: "<reply>Fixture: fresh turn.</reply>" }], usage: { input: 300, output: 30 } }],
      });
      let deadRun = "";
      try {
        const waiting = await s.harness.live.waiting(USER, CHAT);
        deadRun = waiting[0]!.run;
        const { outcome } = await s.turn(request("t2", { lead: "keeper", parent: "t1" }));
        expect(outcome.status).toBe("released");

        const deadUsage = (await s.harness.usage.run(USER, deadRun))!;
        expect(deadUsage.total.calls).toBe(2);
        expect(deadUsage.total.input).toBe(1_000);
        expect(deadUsage.total.output).toBe(100);
        expect(deadUsage.total.estimated?.calls).toBe(1);
        expect(deadUsage.total.estimated?.input).toBeGreaterThan(0);
        expect(deadUsage.total.estimated?.output).toBeGreaterThan(0);

        const day = await s.harness.usage.day(USER);
        expect(day.calls).toBe(3);
        expect(day.input).toBe(1_300);
        expect(day.output).toBe(130);
        expect(s.trace.of("call_failed").map((r) => [r.run, r.event.call, r.event.failure, r.event.at, r.event.retried])).toEqual([[deadRun, 2, "restarted", "text", false]]);
      } finally {
        await s.harness.close();
      }
      const host = await createFolderHost({ dir, user: USER, clock: new FakeClock(), durable: true });
      const silent = { info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined };
      const seats = new Seats(host.durable, silent, DEFAULT_SETTINGS.durable);
      const book = new SessionBook({ files: host.files, log: silent, ids: () => "id", now: () => 0, database: sessionDatabase(seats, host.durable!, host.store, () => seats.latest) });
      try {
        const spentT1 = await book.with(request("t1").scope, (file) => file.log.spent("t1"));
        expect(spentT1).toBeDefined();
        expect(spentT1!.runs).toEqual([deadRun]);
        expect(spentT1!.usage.calls).toBe(2);
        expect(spentT1!.usage.input).toBe(1_000);
        expect(spentT1!.usage.output).toBe(100);
        expect(spentT1!.usage.estimated?.calls).toBe(1);
        expect(spentT1!.usage.cost?.total).toBeCloseTo(0.0012, 8);
      } finally {
        await seats.close();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("standing stretch SIGKILL after call 1 mid call 2: stretch settled cut, dead run RunUsage and day agree with zero double-counting", async () => {
    const dir = await spawnAndKill("stretch-no-piece");
    try {
      const WATCHER = "---\nname: watcher\ndescription: Fixture watcher.\nmodel: default\nstanding: true\ntools: [lamp_check]\n---\nFixture watcher: watch the lamp.\n";
      const s = await stageAt(dir, {
        durable: true,
        cost: PRICE,
        files: { ".agents/keeper.md": KEEPER, ".agents/watcher.md": WATCHER },
        answers: [{ pieces: [{ text: "Fixture: settled." }], usage: { input: 200, output: 20 } }],
      });
      try {
        await s.harness.live.tell(USER, CHAT, "@watcher", "Fixture: check again.", { wake: true });
        await s.trace.seen((r) => r.event.kind === "call_ended");
        const day = await s.harness.usage.day(USER);
        // Dead stretch: Call 1 (1000 in, 100 out) + cut Call 2 (estimated); plus new stretch Call 1 (200 in, 20 out).
        expect(day.calls).toBe(3);
        expect(day.input).toBe(1_200);
        expect(day.output).toBe(120);
        expect(day.estimated?.calls).toBe(1);
        expect(s.trace.of("call_failed").map((r) => [r.event.failure, r.event.retried])).toEqual([["restarted", false]]);
      } finally {
        await s.harness.close();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("already-ended call missing from day book at crash is re-emitted under the dead run id ONLY if missing, and counted once in RunUsage and day", async () => {
    const dir = await spawnAndKill("job-no-piece");
    try {
      // Remove persisted day hour and job/spent records before restart to simulate a crash before either flushed Call 1.
      const host = await createFolderHost({ dir, user: USER, clock: new FakeClock(), durable: true });
      for (const prefix of ["usage/hours/", "jobs/spent/"]) {
        const keys = await host.store.list({ user: USER }, prefix);
        for (const k of keys) await host.store.delete({ user: USER }, k);
      }

      const s = await stageAt(dir, {
        durable: true,
        cost: PRICE,
        config: "durable:\n  resumeJobs: false\n",
        files: { ".agents/keeper.md": KEEPER },
        answers: [],
      });
      try {
        const [job] = (await s.harness.jobs.list({ user: USER })).jobs;
        const jobId = job!.id;
        expect(s.trace.of("call_ended").map((r) => [r.run, r.event.call, r.event.usage.input, r.event.usage.output])).toEqual([[jobId, 1, 1_000, 100]]);
        expect(s.trace.of("call_failed").map((r) => [r.run, r.event.call, r.event.failure, r.event.retried])).toEqual([[jobId, 2, "restarted", false]]);
        const day = await s.harness.usage.day(USER);
        expect(day.calls).toBe(2);
        expect(day.input).toBe(1_000);
        expect(day.output).toBe(100);
        expect(day.cost?.total).toBeCloseTo(0.0012, 8);
      } finally {
        await s.harness.close();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
}
