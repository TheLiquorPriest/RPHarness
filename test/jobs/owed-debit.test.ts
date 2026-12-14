// An owed start (§13.5, D92) between the Pi Durable invocation memo and the folder host's
// job record. The memo names the job; only the committed start pays for it; only the job is
// a receipt for its work. The crash process never closes the harness. Everything is invented.
import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { JsonValue } from "../../src/contract";
import { type Gate, gate, type Reply } from "../../src/testing/rig";
import { request, type Stage, type StageOptions, stage, stageAt, textOf, USER } from "../harness/support";
import { jobOf } from "./support";

const scope = request("t1").scope;
const line = "fixture-line";
const ask: Reply = { pieces: [{ call: "say", id: "start-one", args: { to: "@keeper", text: "Count seven.", for: "owed", wait: true } }] };
const finish: Reply = { pieces: [{ text: "Seven lamps." }] };
const hour = "usage/hours/1970-01-01T00";

function options(answers: Reply[], capped: boolean): StageOptions {
  return {
    durable: true,
    files: {
      ".agents/parent.md": `---\nname: parent\ndescription: Fixture parent.\nmodel: ${line}\ntools: [say]\n---\nFixture parent.\n`,
      ".agents/keeper.md": `---\nname: keeper\ndescription: Fixture keeper.\nmodel: ${line}\nstanding: true\ntools: [todo]\n---\nFixture keeper.\n`,
    },
    config: `${capped ? "jobs:\n  perDay: 2\n" : ""}connections:\n  ${line}:\n    jobs: { atOnce: 4${capped ? ", perDay: 2" : ""} }\n`,
    answers,
  };
}

function starts(doc: JsonValue | undefined) {
  return doc && typeof doc === "object" && !Array.isArray(doc) && Array.isArray(doc["starts"]) ? doc["starts"] : [];
}

async function begin(s: Stage, restart: Gate | undefined) {
  const { id } = jobOf(await s.harness.jobs.start(scope, { agent: "parent", brief: "Have the lamps counted." }));
  if (restart) {
    await s.model.received(1);
    await s.restart(true);
    restart.open();
    await s.harness.jobs.list({ user: USER });
  }
  return id;
}

function done(s: Stage, id: string) {
  return s.trace.seen(({ event }) => event.kind === "job" && event.job.id === id && event.job.state === "done");
}

function results(s: Stage) {
  return s.model.requests.flatMap((req) => req.messages.flatMap((m) => m.role === "toolResult" && m.toolCallId === "start-one" ? [m] : []));
}

async function counts(s: Stage, count: number) {
  expect((await s.harness.jobs.dayCount(scope)).count).toBe(count);
  expect((await s.harness.jobs.dayCount(scope, line)).count).toBe(count);
}

if (process.env.OWED_CRASH_DIR !== undefined) {
  const cut = process.env.OWED_CUT;
  const restart = process.env.OWED_AGAIN === "1" ? gate() : undefined;
  const debited = gate();
  let prunes = 0;
  const s = await stageAt(process.env.OWED_CRASH_DIR, {
    ...options([...(restart ? [{ pieces: [{ hold: restart }] }] : []), ask], process.env.OWED_CAP === "1"),
    around: (env) => ({
      ...env,
      store: {
        ...env.store,
        update: async (user, key, change) => {
          const kept = await env.store.update(user, key, change);
          if (key === hour && starts(kept).length === 2) {
            if (cut === "debit") process.exit(73);
            debited.open();
          }
          return kept;
        },
        jobs: {
          ...env.store.jobs,
          prune: async (user, before) => {
            const n = await env.store.jobs.prune(user, before);
            if (++prunes === 2 && cut === "prune") {
              await debited.opened;
              process.exit(73);
            }
            return n;
          },
          set: async (user, job) => {
            await env.store.jobs.set(user, job);
            if (cut === "stored" && job.agent === "keeper" && job.state === "queued") process.exit(73);
          },
        },
      },
    }),
  });
  await begin(s, restart);
} else for (const mode of ["fresh", "recovered"]) {
  for (const cut of ["prune", "debit", "stored"]) {
    for (const capped of cut === "prune" ? [false, true] : [true]) {
      test(`${mode} parent: exit before ${cut} returns, ${capped ? "perDay 2" : "default limits"}: one paid child and one answer`, async () => {
        const dir = await mkdtemp(join(tmpdir(), "rph-owed-"));
        let s: Stage | undefined;
        try {
          const child = Bun.spawn([process.execPath, import.meta.path], {
            env: { ...process.env, OWED_CRASH_DIR: dir, OWED_CUT: cut, OWED_AGAIN: mode === "recovered" ? "1" : "0", OWED_CAP: capped ? "1" : "0" },
            stderr: "inherit",
          });
          expect(await child.exited).toBe(73);
          s = await stageAt(dir, options([finish, finish], capped));
          const before = (await s.env.store.jobs.list(scope, {})).jobs;
          const parent = before.find((j) => j.agent === "parent")!;
          const paid = starts(await s.env.store.get(scope, hour));
          expect(before).toHaveLength(cut === "stored" ? 2 : 1);
          if (cut === "stored") expect(before.find((j) => j.owed)?.state).toBe("queued");
          await s.harness.jobs.list({ user: USER });
          await done(s, parent.id);
          const { jobs } = await s.harness.jobs.list({ user: USER });
          expect(jobs).toHaveLength(2);
          const keeper = jobs.find((j) => j.owed)!;
          expect(keeper).toMatchObject({ state: "done", report: "Seven lamps." });
          if (cut === "stored") expect(keeper.id).toBe(before.find((j) => j.owed)!.id);
          const entry = { at: 0, all: 1, connections: { [line]: 1 } };
          expect(paid).toEqual([entry, { ...entry, job: keeper.id }]);
          expect(results(s).map((m) => m.isError)).toEqual([false]);
          expect(textOf(results(s)[0]!)).toContain(keeper.report!);
          await counts(s, 2);
          await s.restart(true);
          expect((await s.harness.jobs.list({ user: USER })).jobs).toEqual(jobs);
          expect(starts(await s.env.store.get(scope, hour))).toEqual(paid);
          await counts(s, 2);
          expect(s.model.requests).toHaveLength(2);
        } finally {
          if (s) await s.close();
          else await rm(dir, { recursive: true, force: true });
        }
      });
    }
  }

  test.each(["held", "rejected", "ack lost"])(`${mode} parent: a debit %s before queue submission`, async (cut) => {
    const restart = mode === "recovered" ? gate() : undefined;
    const entered = gate();
    const proceed = gate();
    const order: string[] = [];
    let s: Stage;
    s = await stage({
      ...options([...(restart ? [{ pieces: [{ hold: restart }] }] : []), ask, finish, finish], true),
      around: (env) => ({
        ...env,
        store: {
          ...env.store,
          update: async (user, key, change) => {
            if (key !== hour || entered.isOpen || !s.trace.of("spoke").some(({ event }) => event.callId === "start-one")) return env.store.update(user, key, change);
            entered.open();
            await proceed.opened;
            const kept = await env.store.update(user, key, (current) => {
              const next = change(current);
              if (starts(current).length !== 1 || starts(next).length !== 2) throw new Error("The fixture held the wrong update.");
              if (cut === "rejected") {
                order.push("reject");
                throw new Error("Fixture store refuses the start.");
              }
              return next;
            });
            order.push("commit");
            if (cut === "ack lost") throw new Error("Fixture store lost the acknowledgement.");
            return kept;
          },
          jobs: {
            ...env.store.jobs,
            prune: (user, before) => {
              if (entered.isOpen) order.push("prune");
              return env.store.jobs.prune(user, before);
            },
            set: (user, job) => {
              if (job.agent === "keeper" && job.state === "queued") order.push("submit");
              return env.store.jobs.set(user, job);
            },
          },
        },
      }),
    });
    const id = await begin(s, restart);
    await entered.opened;
    try {
      expect(starts(await s.env.store.get(scope, hour))).toHaveLength(1);
      expect((await s.env.store.jobs.list(scope, {})).jobs.map((j) => j.id)).toEqual([id]);
      expect(order).toEqual([]);
    } finally {
      proceed.open();
    }
    await done(s, id);
    expect(order).toEqual(cut === "held" ? ["commit", "prune", "submit"] : cut === "rejected" ? ["reject"] : ["commit"]);
    expect(results(s).map((m) => m.isError)).toEqual([cut !== "held"]);
    const n = cut === "rejected" ? 1 : 2;
    await counts(s, n);
    await s.restart(true);
    expect((await s.harness.jobs.list({ user: USER })).jobs).toHaveLength(cut === "held" ? 2 : 1);
    await counts(s, n);
  });
}
