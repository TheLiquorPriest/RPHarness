// The owner's controls over jobs (§13.5, §12, R-31; C-5): jobs switched off, all jobs held, one job
// that waits held, a job that asks at the point its start named, an interrupted job started again,
// and the limits of his own start standing in place of the settings'. Each is his own press, kept
// in the host's store or the job's record so a restart keeps it. Everything here is invented.
import { afterEach, describe, expect, test } from "bun:test";
import type { JobView } from "../../src/contract";
import { type Answer, gate, memoryJobs, scriptedModel, type Reply } from "../../src/testing/rig";
import { request, type Stage, stage, textOf, USER } from "../harness/support";
import { jobOf, userHarness } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const LEAD = "---\nname: lead\ndescription: Fixture lead.\nmodel: default\ntools: [job_start]\ngiven:\n  - briefing\n---\nFixture lead: you run the turn.\n";
const KEEPER = "---\nname: keeper\ndescription: Fixture keeper of the tower's records.\nmodel: default\ntools: [todo]\n---\nFixture keeper: you count what you are asked to count.\n";
const FILES = { ".agents/keeper.md": KEEPER, ".agents/lead.md": LEAD };
const BRIEF = "Count the bells in the tower.";
const OTHER_BRIEF = "Count the lamps on the quay.";
const MORE = { call: "todo", args: { items: [{ text: "count the rest" }] } };

/** A call that sends 900 tokens and writes 200: 1,100 together. */
const BIG = (...more: Reply["pieces"][number][]): Reply => ({ pieces: [{ text: "Counted three so far." }, ...more], usage: { input: 900, output: 200 } });

/** Every call's answer, by whose call it is: each of `keepers`' briefs has its own list, in order, and every other call is the lead's. */
function routed(lead: Reply[], keepers: Record<string, Reply[]>): Answer[] {
  const lists = new Map(Object.entries(keepers));
  const route: Answer = (req) => {
    const user = req.messages.filter((message) => message.role === "user").map(textOf).join("\n");
    const own = [...lists].find(([brief]) => user.includes(brief))?.[1] ?? lead;
    const next = own.shift();
    if (next === undefined) throw new Error("The fixture has no answer left for this call.");
    return next;
  };
  const count = lead.length + Object.values(keepers).reduce((total, list) => total + list.length, 0);
  return Array.from({ length: count }, () => route);
}

/** What the host was told of each job, in order. */
function toldJobs(s: Stage): JobView[] {
  return s.told.flatMap((told) => (told.kind === "job" ? [told.payload as JobView] : []));
}

/** Resolves once `count` jobs have been traced in `state`. */
function jobIn(s: Stage, state: JobView["state"], count = 1): Promise<void> {
  return s.trace.seen(() => s.trace.of("job").filter((record) => record.event.job.state === state).length >= count);
}

/** The answer a call got, as the model read it in a later request. */
function answerTo(s: Stage, callId: string): string {
  for (const req of s.model.requests) {
    const found = req.messages.find((message) => message.role === "toolResult" && message.toolCallId === callId);
    if (found !== undefined) return textOf(found);
  }
  return "";
}

describe("selected job members", () => {
  for (const durable of [false, true]) test(`a held selection survives restart and stays private (${durable ? "SQLite" : "memory"})`, async () => {
    const records = memoryJobs();
    const s = (open = await stage({
      durable,
      files: FILES,
      answers: [BIG(MORE), BIG()],
      around: (env) => durable ? env : { ...env, store: { ...env.store, jobs: records } },
    }));
    const { jobs } = s.harness;
    await jobs.setSwitches(USER, { held: true });
    const scope = request("t1").scope;
    const memberIds = ["wren-id", "finch-id"];
    const group = [...memberIds];
    const pending = jobs.start(scope, { agent: "keeper", brief: BRIEF, memberIds: group, limits: { askAt: 1_000 } });
    group.splice(0, group.length, "other-id");
    const job = jobOf(await pending);
    expect(job).toMatchObject({ state: "queued", memberIds });
    job.memberIds!.pop();
    job.scope.user = "other-user";
    const read = await jobs.get(USER, job.id);
    expect(read?.memberIds).toEqual(memberIds);
    read!.memberIds!.reverse();
    const page = await jobs.list({ user: USER, chat: scope.chat });
    expect(page.jobs[0]?.memberIds).toEqual(memberIds);
    page.jobs[0]!.memberIds!.length = 0;
    expect((await jobs.list({ user: USER, chat: "other-chat" })).jobs).toEqual([]);
    if (durable) await expect(jobs.get("other-user", job.id)).rejects.toThrow("folder host serves");
    else expect(await jobs.get("other-user", job.id)).toBeUndefined();
    const held = jobOf(await jobs.hold(USER, job.id));
    expect(held.memberIds).toEqual(memberIds);
    held.memberIds!.push("other-id");
    expect(toldJobs(s).length).toBeGreaterThan(0);
    expect(toldJobs(s).every((event) => !("memberIds" in event))).toBe(true);
    toldJobs(s).at(-1)!.memberIds = group;

    const reopened = (await s.restart(durable)).jobs;
    expect(await reopened.get(USER, job.id)).toMatchObject({ state: "held", memberIds });
    expect(await reopened.letGo(USER, job.id)).toMatchObject({ state: "queued", memberIds });
    await reopened.setSwitches(USER, { held: false });
    await s.trace.seen((record) => record.run === job.id && record.event.kind === "paused");
    const current = durable ? (await s.restart(true)).jobs : reopened;
    expect(await current.get(USER, job.id)).toMatchObject({ state: "asking", memberIds });
    const answered = jobOf(await current.answer(USER, job.id, { go: "on" }));
    expect(answered.memberIds).toEqual(memberIds);
    answered.memberIds!.pop();
    await jobIn(s, "done");
    expect(await current.get(USER, job.id)).toMatchObject({ state: "done", memberIds });
    expect(s.trace.of("job").every(({ event }) => !("memberIds" in event.job))).toBe(true);
  });

  test("job_start cannot supply a host selection", async () => {
    const s = (open = await stage({
      files: FILES,
      answers: routed([{ pieces: [{ call: "job_start", args: { agent: "keeper", brief: BRIEF, memberIds: ["spoof-id"] }, id: "start-1" }] }, { pieces: [{ text: "<reply>No job, then.</reply>" }] }], {}),
    }));
    await s.harness.jobs.setSwitches(USER, { held: true });
    expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
    expect(answerTo(s, "start-1")).not.toBe("");
    const { jobs } = await s.harness.jobs.list({ user: USER });
    expect(jobs).toHaveLength(1);
    expect(jobs.every((job) => !("memberIds" in job))).toBe(true);
  });

  test("empty and unknown stay distinct for chatless jobs and malformed selections never start", async () => {
    const s = (open = await stage({ files: FILES, answers: [] }));
    const { jobs } = s.harness;
    await jobs.setSwitches(USER, { held: true });
    const ask = { agent: "keeper", brief: BRIEF };
    for (const memberIds of [null, "id", [42], [""], [" "], ["id", "id"], Array(1)]) {
      await expect(jobs.start({ user: USER }, { ...ask, memberIds: memberIds as string[] })).rejects.toThrow(TypeError);
    }
    expect((await jobs.list({ user: USER })).jobs).toEqual([]);
    const empty = jobOf(await jobs.start({ user: USER }, { ...ask, memberIds: [] }));
    const unknown = jobOf(await jobs.start({ user: USER }, ask));
    const reopened = (await s.restart(true)).jobs;
    expect((await reopened.get(USER, empty.id))?.memberIds).toEqual([]);
    expect(await reopened.get(USER, unknown.id)).not.toHaveProperty("memberIds");
    expect((await reopened.list({ user: USER, chat: request("t1").scope.chat })).jobs).toEqual([]);
  });
});

describe("jobs the owner switches off or holds", () => {
  test("jobs off: job_start answers that none may start, so does his own start, and the switch holds across a restart", async () => {
    const s = (open = await stage({
      files: FILES,
      answers: routed([{ pieces: [{ call: "job_start", args: { agent: "keeper", brief: BRIEF }, id: "start-1" }] }, { pieces: [{ text: "<reply>No job, then.</reply>" }] }], {}),
    }));
    expect(await s.harness.jobs!.switches(USER)).toEqual({ off: false, held: false });
    expect(await s.harness.jobs!.setSwitches(USER, { off: true })).toEqual({ off: true, held: false });

    expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
    expect(answerTo(s, "start-1")).toBe("No job was started: the player has switched jobs off.");
    expect(await s.harness.jobs!.start(request("t1").scope, { agent: "keeper", brief: BRIEF })).toEqual({ refused: "off" });
    expect(toldJobs(s)).toEqual([]);

    // A second harness over the same store keeps the switch, and lets it go on his word.
    await s.harness.close();
    const { harness } = userHarness(s, {});
    try {
      expect(await harness.jobs!.switches(USER)).toEqual({ off: true, held: false });
      expect(await harness.jobs!.start(request("t1").scope, { agent: "keeper", brief: BRIEF })).toEqual({ refused: "off" });
      expect(await harness.jobs!.setSwitches(USER, { off: false })).toEqual({ off: false, held: false });
      expect(await harness.jobs!.switches(USER)).toEqual({ off: false, held: false });
    } finally {
      await harness.close();
    }
  });

  test("held: a running job makes no further call until let go, none starts meanwhile, and both then go on", async () => {
    const first = gate();
    const s = (open = await stage({
      files: FILES,
      answers: routed([], { [BRIEF]: [{ pieces: [{ hold: first }, { text: "Counted three so far." }, MORE] }, { pieces: [{ text: "Counted seven." }] }], [OTHER_BRIEF]: [{ pieces: [{ text: "Counted nine." }] }] }),
    }));
    const running = jobOf(await s.harness.jobs!.start(request("t1").scope, { agent: "keeper", brief: BRIEF }));
    await s.trace.seen((record) => record.run === running.id && record.event.kind === "call_started");

    expect(await s.harness.jobs!.setSwitches(USER, { held: true })).toEqual({ off: false, held: true });
    expect(s.harness.live.running(USER).map((view) => view.held)).toEqual([true]);
    // Started while all are held, a job waits.
    const waiting = jobOf(await s.harness.jobs!.start(request("t1").scope, { agent: "keeper", brief: OTHER_BRIEF }));
    expect(waiting.state).toBe("queued");

    first.open();
    await s.trace.seen((record) => record.run === running.id && record.event.kind === "paused");
    expect(s.model.requests).toHaveLength(1);
    expect((await s.harness.jobs!.get(USER, running.id))?.state).toBe("running");
    expect((await s.harness.jobs!.get(USER, waiting.id))?.state).toBe("queued");

    await s.harness.jobs!.setSwitches(USER, { held: false });
    await jobIn(s, "done", 2);
    expect(await s.harness.jobs!.get(USER, running.id)).toMatchObject({ state: "done", report: "Counted seven." });
    expect(await s.harness.jobs!.get(USER, waiting.id)).toMatchObject({ state: "done", report: "Counted nine." });
  });

  test("held: a job started while all are held waits through a restart, and runs when he lets them go", async () => {
    const s = (open = await stage({ files: FILES, answers: [] }));
    await s.harness.jobs!.setSwitches(USER, { held: true });
    const waiting = jobOf(await s.harness.jobs!.start(request("t1").scope, { agent: "keeper", brief: BRIEF }));
    expect(waiting.state).toBe("queued");
    await s.harness.close();

    const { harness } = userHarness(s, { "": scriptedModel([{ pieces: [{ text: "Counted seven." }] }], { clock: s.clock }) });
    try {
      expect(await harness.jobs!.switches(USER)).toEqual({ off: false, held: true });
      // Found again at his first call, it keeps its place and does not run.
      expect((await harness.jobs!.list({ user: USER })).jobs.map((job) => [job.id, job.state])).toEqual([[waiting.id, "queued"]]);
      expect(toldJobs(s).some((job) => job.state === "running")).toBe(false);

      await harness.jobs!.setSwitches(USER, { held: false });
      await jobIn(s, "done");
      expect(await harness.jobs!.get(USER, waiting.id)).toMatchObject({ state: "done", report: "Counted seven." });
    } finally {
      await harness.close();
    }
  });

  test("a job's time limit does not run while the owner holds it", async () => {
    const first = gate();
    const s = (open = await stage({
      config: "jobs:\n  run:\n    seconds: 10\n",
      files: FILES,
      answers: [{ pieces: [{ hold: first }, { text: "Counted three so far." }, MORE] }, { pieces: [{ wait: 60_000 }, { text: "Counted seven." }] }],
    }));
    const job = jobOf(await s.harness.jobs!.start(request("t1").scope, { agent: "keeper", brief: BRIEF }));
    await s.trace.seen((record) => record.run === job.id && record.event.kind === "call_started");

    await s.harness.live.pause(USER, job.id);
    s.clock.advance(120_000);
    first.open();
    await s.trace.seen((record) => record.run === job.id && record.event.kind === "paused");
    expect((await s.harness.jobs!.get(USER, job.id))?.state).toBe("running");

    // Let go, it has its ten seconds still; its second call needs sixty.
    await s.harness.live.letGo(USER, job.id);
    await s.trace.seen((record) => record.run === job.id && record.event.kind === "call_started" && record.event.call === 2);
    s.clock.advance(9_000);
    expect((await s.harness.jobs!.get(USER, job.id))?.state).toBe("running");
    s.clock.advance(2_000);
    await jobIn(s, "done");
    expect(toldJobs(s).at(-1)).toMatchObject({ state: "done", report: "Counted three so far.", limit: { limit: "time", per: "job", max: 10_000, value: 10_000 } });
  });
});

describe("a job that waits, held", () => {
  test("it keeps its place and does not start until let go; a job that is not waiting cannot be held", async () => {
    const first = gate();
    const s = (open = await stage({
      config: "jobs:\n  atOnce: 1\n",
      files: FILES,
      answers: routed([], { [BRIEF]: [{ pieces: [{ hold: first }, { text: "Counted seven." }] }], [OTHER_BRIEF]: [{ pieces: [{ text: "Counted nine." }] }] }),
    }));
    const running = jobOf(await s.harness.jobs!.start(request("t1").scope, { agent: "keeper", brief: BRIEF }));
    const waiting = jobOf(await s.harness.jobs!.start(request("t1").scope, { agent: "keeper", brief: OTHER_BRIEF }));
    expect([running.state, waiting.state]).toEqual(["running", "queued"]);

    expect(await s.harness.jobs!.hold(USER, running.id)).toEqual({ refused: "state", id: running.id, state: "running", applies: ["queued"] });
    expect(await s.harness.jobs!.hold(USER, "no-such-job")).toEqual({ refused: "no-job", id: "no-such-job" });
    expect(await s.harness.jobs!.hold(USER, waiting.id)).toMatchObject({ id: waiting.id, state: "held" });
    expect(await s.harness.jobs!.letGo(USER, running.id)).toEqual({ refused: "state", id: running.id, state: "running", applies: ["held"] });

    // The place is free, and it is held: it does not take it.
    first.open();
    await jobIn(s, "done");
    await s.clock.idle();
    expect((await s.harness.jobs!.get(USER, waiting.id))?.state).toBe("held");
    expect(s.model.requests).toHaveLength(1);

    expect(await s.harness.jobs!.letGo(USER, waiting.id)).toMatchObject({ id: waiting.id, state: expect.stringMatching(/^(queued|running)$/) });
    await jobIn(s, "done", 2);
    expect(await s.harness.jobs!.get(USER, waiting.id)).toMatchObject({ state: "done", report: "Counted nine." });
  });

  test("a job held while it waits is held again after a restart (the job at work is kept as interrupted: durable.resumeJobs off)", async () => {
    const first = gate();
    const s = (open = await stage({ config: "jobs:\n  atOnce: 1\ndurable:\n  resumeJobs: false\n", files: FILES, answers: routed([], { [BRIEF]: [{ pieces: [{ hold: first }, { text: "Never written." }] }] }) }));
    jobOf(await s.harness.jobs!.start(request("t1").scope, { agent: "keeper", brief: BRIEF }));
    const waiting = jobOf(await s.harness.jobs!.start(request("t1").scope, { agent: "keeper", brief: OTHER_BRIEF }));
    await s.harness.jobs!.hold(USER, waiting.id);
    await s.harness.close();
    first.open();

    const { harness } = userHarness(s, { "": scriptedModel([{ pieces: [{ text: "Counted nine." }] }], { clock: s.clock }) });
    try {
      expect((await harness.jobs!.get(USER, waiting.id))?.state).toBe("held");
      await s.clock.idle();
      expect((await harness.jobs!.get(USER, waiting.id))?.state).toBe("held");
      await harness.jobs!.letGo(USER, waiting.id);
      await jobIn(s, "done");
      expect(await harness.jobs!.get(USER, waiting.id)).toMatchObject({ state: "done", report: "Counted nine." });
    } finally {
      await harness.close();
    }
  });
});

describe("releasing a job as the harness closes", () => {
  // Hold another user's recovery open so the close has begun but has not yet parked this user's jobs.
  async function closingStage(answers: Answer[]) {
    const reading = gate();
    const finish = gate();
    const s = (open = await stage({
      durable: true,
      files: FILES,
      answers,
      around: (env) => ({
        ...env,
        store: {
          ...env.store,
          get: async (scope, key) => {
            if (scope.user !== "other-reader") return env.store.get(scope, key);
            reading.open();
            await finish.opened;
            return undefined;
          },
          jobs: { ...env.store.jobs, list: (scope, query) => scope.user === "other-reader" ? Promise.resolve({ jobs: [] }) : env.store.jobs.list(scope, query) },
        },
      }),
    }));
    const closing = async <T>(press: () => Promise<T>, early = false) => {
      const recovery = s.harness.jobs.switches("other-reader");
      await reading.opened;
      const pressed = early ? press() : undefined;
      const close = s.harness.close();
      try {
        return await (pressed ?? press());
      } finally {
        finish.open();
        await Promise.all([recovery, close]);
      }
    };
    return { s, closing };
  }

  for (const hold of ["switch", "waiting", "cause"] as const) {
    for (const early of [false, true]) test(`a ${hold} release ${early ? "in flight at" : "after"} close leaves the queue for restart`, async () => {
      const { s, closing } = await closingStage([]);
      const { jobs, live } = s.harness;
      await jobs.setSwitches(USER, { held: true });
      const job = jobOf(await jobs.start(request("t1").scope, { agent: "keeper", brief: BRIEF }));
      if (hold === "waiting") await jobs.hold(USER, job.id);
      if (hold === "cause") expect(await live.pauseJob(USER, job.id)).toBe(true);
      if (hold !== "switch") await jobs.setSwitches(USER, { held: false });
      if (hold === "switch") {
        const press = closing(() => jobs.setSwitches(USER, { held: false }), early);
        if (early) expect(await press).toMatchObject({ held: false });
        else await expect(press).rejects.toMatchObject({ code: "harness_closed", entry: "jobs.setSwitches" });
      }
      if (hold === "waiting") {
        const press = closing(() => jobs.letGo(USER, job.id), early);
        if (early) expect(await press).toMatchObject({ state: "held" });
        else await expect(press).rejects.toMatchObject({ code: "harness_closed", entry: "jobs.letGo" });
      }
      if (hold === "cause") expect(await closing(() => live.letGoJob(USER, job.id), early)).toBe(early);
      expect(toldJobs(s).some((view) => view.state === "running")).toBe(false);
      expect(s.model.requests).toHaveLength(0);

      const model = scriptedModel([{ pieces: [{ text: "Counted seven." }] }], { clock: s.clock });
      const { harness } = userHarness(s, { "": model });
      try {
        const waiting = await harness.jobs.get(USER, job.id);
        // A switch write or cause release already accepted takes effect here. A letGo still
        // awaiting the job's state at close had not released it, even if the press came first.
        if (hold === "cause" && !early) {
          await s.trace.seen((r) => r.run === job.id && r.event.kind === "paused");
          expect(model.requests).toHaveLength(0);
          expect(await harness.live.letGoJob(USER, job.id)).toBe(true);
        } else if (hold === "waiting") {
          expect(waiting?.state).toBe("held");
          await harness.jobs.letGo(USER, job.id);
        } else if (hold === "switch" && !early) {
          expect(waiting?.state).toBe("queued");
          expect(await harness.jobs.switches(USER)).toMatchObject({ held: true });
          await harness.jobs.setSwitches(USER, { held: false });
        }
        await jobIn(s, "done");
        expect(await harness.jobs.get(USER, job.id)).toMatchObject({ state: "done", report: "Counted seven." });
        expect(model.requests).toHaveLength(1);
      } finally {
        await harness.close();
      }
    });
  }

  async function finishesOnRestart(s: Stage, id: string, connection?: string) {
    const model = scriptedModel([{ pieces: [{ text: "Counted seven." }] }], { clock: s.clock });
    const { harness } = userHarness(s, { [connection ?? ""]: model });
    try {
      await harness.jobs.list({ user: USER });
      await jobIn(s, "done");
      const ended = await harness.jobs.get(USER, id);
      if (connection === undefined) expect(ended).toMatchObject({ state: "done", report: "Counted seven." });
      else {
        expect(ended).toMatchObject({ state: "done", check: { connection } });
        expect(await harness.jobs.tagChecks(USER)).toMatchObject([{ job: id, connection, tried: 1 }]);
      }
      expect(model.requests).toHaveLength(1);
    } finally {
      await harness.close();
    }
  }

  test("an answer just before close lets the asking job go on only after restart", async () => {
    const { s, closing } = await closingStage([BIG(MORE)]);
    const { jobs, live } = s.harness;
    const job = jobOf(await jobs.start(request("t1").scope, { agent: "keeper", brief: BRIEF, limits: { askAt: 1_000 } }));
    await s.trace.seen((r) => r.run === job.id && r.event.kind === "paused");
    expect(await jobs.get(USER, job.id)).toMatchObject({ state: "asking", asks: { at: 1_000, tokens: 1_100 } });
    await closing(async () => {
      expect(await jobs.answer(USER, job.id, { go: "on" })).toMatchObject({ id: job.id, state: "running" });
      // The other user's recovery is still open. The answer lifted the question, not the close.
      expect(live.running(USER).map((view) => view.held)).toEqual([true]);
    }, true);
    expect(s.model.requests).toHaveLength(1);
    await finishesOnRestart(s, job.id);
  });

  const standing = KEEPER.replace("model: default", "model: default\nstanding: true");
  test.each(["start", "owe", "tagCheck", "job_start", "say"])("close waits for %s still pruning and its queued write, leaving the job for restart", async (entry) => {
    const pruning = gate();
    const pruned = gate();
    const writing = gate();
    const write = gate();
    const order: string[] = [];
    const owed = entry === "owe" || entry === "say";
    const agent = entry === "say" || entry === "job_start";
    const ask = { agent: "keeper", brief: BRIEF };
    const s = (open = await stage({
      durable: true,
      files: {
        ".agents/lead.md": entry === "say" ? LEAD.replace("job_start", "say") : LEAD,
        ".agents/keeper.md": owed ? standing : KEEPER,
        ".prompts/tag-check.md": "---\ndescription: Fixture turns of a tag check.\nformat: lines\n---\nask: Fixture ask: keep the tags.\nfirst: Fixture turn: the boat is late.\n",
      },
      config: "reply:\n  check:\n    turns: 1\n",
      answers: agent ? [{ pieces: [{ call: entry, args: owed ? { to: "@keeper", text: BRIEF, for: "owed", wait: true } : ask, id: "start-1" }] }] : [],
      around: (env) => ({
        ...env,
        store: {
          ...env.store,
          jobs: {
            ...env.store.jobs,
            prune: async (scope, before) => {
              pruning.open();
              await pruned.opened;
              return env.store.jobs.prune(scope, before);
            },
            set: async (scope, job) => {
              writing.open();
              await write.opened;
              await env.store.jobs.set(scope, job);
              order.push(job.state);
            },
          },
        },
      }),
    }));
    const req = request("t1", { lead: "lead" });
    const { jobs } = s.harness;
    const connection = entry === "tagCheck" ? (await s.harness.models.save(USER, { name: "Anthropic", provider: "anthropic", auth: "key", model: "claude-sonnet-4-6" }, "sk-ant-api03-fixture-0123456789abcdef")).id : undefined;
    const turn = agent ? s.turn(req) : undefined;
    const start = agent ? undefined : connection !== undefined ? jobs.tagCheck(USER, connection) : owed ? jobs.owe(req.scope, ask) : jobs.start(req.scope, ask);
    await pruning.opened;
    const close = s.harness.close().then(() => order.push("closed"));
    try {
      await s.clock.idle();
      expect(order).toEqual([]);
      pruned.open();
      await writing.opened;
      await s.clock.idle();
      expect(order).toEqual([]);
    } finally {
      pruned.open();
      write.open();
      await close;
    }
    await turn;
    const kept = await s.env.store.jobs.list({ user: USER }, {});
    expect(kept.jobs).toHaveLength(1);
    const job = kept.jobs[0]!;
    expect(job.state).toBe("queued");
    expect(job.owed === true).toBe(owed);
    expect(job.startedBy === "user").toBe(!agent);
    if (start !== undefined) expect(jobOf(await start)).toMatchObject({ id: job.id, state: "queued" });
    expect(order).toEqual(["queued", "closed"]);
    expect(s.harness.kept().find((row) => row.name === "Jobs held in memory")?.count).toBe(0);
    expect(s.model.requests).toHaveLength(agent ? 1 : 0);
    await finishesOnRestart(s, job.id, connection);
  });

  test.each(["again", "carryOn", "resume"])("close includes a %s press still reading the job, even when another start fails", async (entry) => {
    const read = gate();
    const fail = gate();
    const failure = new Error("Fixture: could not read the earlier job.");
    const order: string[] = [];
    const s = (open = await stage({
      durable: true,
      files: { ".agents/keeper.md": standing },
      answers: [],
      around: (env) => ({
        ...env,
        store: {
          ...env.store,
          jobs: {
            ...env.store.jobs,
            get: async (scope, id) => {
              if (id === "broken") {
                await fail.opened;
                throw failure;
              }
              await read.opened;
              return env.store.jobs.get(scope, id);
            },
            set: async (scope, job) => {
              await env.store.jobs.set(scope, job);
              order.push(job.state);
            },
          },
        },
      }),
    }));
    const earlier: JobView = {
      id: "earlier", agent: "keeper", brief: BRIEF, key: "keeper",
      scope: { user: USER, chat: "lighthouse", session: "job-session-kept" },
      startedBy: "user", started: s.clock.now(),
      usage: { calls: 1, input: 10, cacheRead: 0, cacheWrite: 0, output: 5 },
      ...(entry === "carryOn" ? { state: "done", limit: { limit: "calls", per: "job", max: 1, value: 1 } } : { state: "interrupted" }),
    };
    await s.env.store.jobs.set({ user: USER }, earlier);
    const { jobs } = s.harness;
    await jobs.list({ user: USER });
    const broken = jobs.again(USER, "broken").catch((error: unknown) => error);
    const press = entry === "again" ? jobs.again(USER, earlier.id) : entry === "carryOn" ? jobs.carryOn(USER, earlier.id, { calls: 2 }) : jobs.resume(USER, earlier.id);
    const close = s.harness.close().then(() => order.push("closed"));
    try {
      await expect(jobs.owe(request("t1").scope, { agent: "keeper", brief: BRIEF })).rejects.toMatchObject({ code: "harness_closed", entry: "jobs.owe" });
      await expect(jobs.tagCheck(USER, "absent")).rejects.toMatchObject({ code: "harness_closed", entry: "jobs.tagCheck" });
      fail.open();
      expect(await broken).toBe(failure);
      await s.clock.idle();
      expect(order).toEqual([]);
    } finally {
      fail.open();
      read.open();
      await close;
    }
    const job = jobOf(await press);
    expect(job.state).toBe("queued");
    if (entry === "again") expect(job.repeats).toBe(earlier.id);
    else expect(job.id).toBe(earlier.id);
    expect(order).toEqual(["queued", "closed"]);
    expect(s.harness.kept().find((row) => row.name === "Jobs held in memory")?.count).toBe(0);
    expect(s.model.requests).toHaveLength(0);
    await finishesOnRestart(s, job.id);
  });

  test("a queued job stays readable during close and refuses new changes even through a saved method", async () => {
    const { s, closing } = await closingStage([]);
    const { jobs } = s.harness;
    await jobs.setSwitches(USER, { held: true });
    const job = jobOf(await jobs.start(request("t1").scope, { agent: "keeper", brief: BRIEF }));
    const cancel = jobs.cancel;
    await closing(async () => {
      await expect(cancel(USER, job.id)).rejects.toMatchObject({ code: "harness_closed", entry: "jobs.cancel" });
      await expect(jobs.hold(USER, job.id)).rejects.toMatchObject({ code: "harness_closed", entry: "jobs.hold" });
      await expect(jobs.answer(USER, job.id, { go: "on" })).rejects.toMatchObject({ code: "harness_closed", entry: "jobs.answer" });
      expect(await s.harness.live.pauseJob(USER, job.id)).toBe(false);
      expect(await jobs.switches(USER)).toMatchObject({ held: true });
      expect(await jobs.get(USER, job.id)).toMatchObject({ state: "queued" });
    });
    expect(await jobs.get(USER, job.id)).toMatchObject({ state: "queued" });
    expect(s.model.requests).toHaveLength(0);
  });

  for (const early of [false, true]) {
    test(`a paused job released ${early ? "just before" : "during"} close makes its next call only after restart`, async () => {
      const first = gate();
      const { s, closing } = await closingStage([{ pieces: [{ hold: first }, { text: "Counted three." }, MORE] }]);
      const { jobs, live } = s.harness;
      const job = jobOf(await jobs.start(request("t1").scope, { agent: "keeper", brief: BRIEF }));
      await s.trace.seen((r) => r.event.kind === "call_started");
      expect(await live.pause(USER, job.id)).toBe(true);
      first.open();
      await s.trace.seen((r) => r.event.kind === "paused");
      expect(await closing(() => live.letGo(USER, job.id), early)).toBe(early);
      expect(s.model.requests).toHaveLength(1);

      const model = scriptedModel([{ pieces: [{ text: "Counted seven." }] }], { clock: s.clock });
      const { harness } = userHarness(s, { "": model });
      try {
        await harness.jobs.list({ user: USER });
        if (!early) {
          await s.trace.seen(() => s.trace.of("paused").length === 2);
          expect(model.requests).toHaveLength(0);
          expect(await harness.live.letGo(USER, job.id)).toBe(true);
        }
        await jobIn(s, "done");
        expect(await harness.jobs.get(USER, job.id)).toMatchObject({ state: "done", report: "Counted seven." });
        expect(model.requests).toHaveLength(1);
      } finally {
        await harness.close();
      }
    });
  }
});

describe("a job that asks at a point", () => {
  test("a job with an ask point of 1,000 that passes it is asking, not done; going on resumes the same session", async () => {
    const s = (open = await stage({ files: FILES, answers: [BIG(MORE), { pieces: [{ text: "Counted seven." }], usage: { input: 50, output: 10 } }] }));
    const job = jobOf(await s.harness.jobs!.start(request("t1").scope, { agent: "keeper", brief: BRIEF, limits: { askAt: 1_000 } }));
    await jobIn(s, "asking");
    await s.trace.seen((record) => record.run === job.id && record.event.kind === "paused");

    // Held, not ended; the host was told, with the count; no second call was made.
    expect(await s.harness.jobs!.get(USER, job.id)).toMatchObject({ state: "asking", asks: { at: 1_000, tokens: 1_100 }, report: "Counted three so far." });
    expect(toldJobs(s).at(-1)).toMatchObject({ id: job.id, state: "asking", asks: { at: 1_000, tokens: 1_100 } });
    expect(s.harness.live.running(USER).map((view) => view.held)).toEqual([true]);
    expect(s.model.requests).toHaveLength(1);
    // The answer applies to a job that asks, and to nothing else.
    expect(await s.harness.jobs!.answer(USER, job.id, { go: "on", askAt: 0 })).toEqual({ refused: "limit", limit: "askAt", value: 0 });

    expect(await s.harness.jobs!.answer(USER, job.id, { go: "on" })).toMatchObject({ id: job.id, state: "running" });
    await jobIn(s, "done");
    expect(await s.harness.jobs!.get(USER, job.id)).toMatchObject({ state: "done", report: "Counted seven." });
    expect((await s.harness.jobs!.get(USER, job.id))?.asks).toBeUndefined();
    // The same session: its second request carries what the first did.
    expect(s.model.requests).toHaveLength(2);
    expect(s.model.requests[1]!.messages.some((message) => textOf(message).includes("Counted three so far."))).toBe(true);
    expect(await s.harness.jobs!.answer(USER, job.id, { go: "end" })).toEqual({ refused: "state", id: job.id, state: "done", applies: ["asking"] });
  });

  test("ending it gives done with its report, and a new ask point asks again further on", async () => {
    const s = (open = await stage({
      files: FILES,
      answers: [BIG(MORE), { pieces: [{ text: "Counted five so far." }, MORE], usage: { input: 300, output: 10 } }, { pieces: [{ text: "Counted seven." }], usage: { input: 10, output: 10 } }],
    }));
    const job = jobOf(await s.harness.jobs!.start(request("t1").scope, { agent: "keeper", brief: BRIEF, limits: { askAt: 1_000 } }));
    await jobIn(s, "asking");

    // Gone on with another point: it asks again once it has spent past it.
    expect(await s.harness.jobs!.answer(USER, job.id, { go: "on", askAt: 1_200 })).toMatchObject({ state: "running", limits: { askAt: 1_200 } });
    await jobIn(s, "asking", 2);
    expect(await s.harness.jobs!.get(USER, job.id)).toMatchObject({ state: "asking", asks: { at: 1_200, tokens: 1_410 }, report: "Counted five so far." });

    // Ended, it has the report it had written.
    expect(await s.harness.jobs!.answer(USER, job.id, { go: "end" })).toMatchObject({ id: job.id, state: "done", report: "Counted five so far." });
    expect((await s.harness.jobs!.get(USER, job.id))?.asks).toBeUndefined();
    expect(s.model.requests).toHaveLength(2);
    expect(s.harness.live.running(USER)).toEqual([]);
  });
});

describe("a job started again", () => {
  test("an interrupted job started again runs the same brief with the same limits and names the first", async () => {
    const stuck = gate();
    const s = (open = await stage({ files: FILES, answers: [{ pieces: [{ hold: stuck }, { text: "Never written." }] }] }));
    const first = jobOf(await s.harness.jobs!.start(request("t1").scope, { agent: "keeper", brief: BRIEF, limits: { calls: 3 } }));
    await s.trace.seen((record) => record.run === first.id && record.event.kind === "call_started");
    await s.harness.jobs!.list({ user: USER });

    const { harness } = userHarness(s, { "": scriptedModel([{ pieces: [{ text: "Counted seven." }] }], { clock: s.clock }) });
    try {
      // What a restart cut off is found interrupted, and he starts it again.
      expect((await harness.jobs!.get(USER, first.id))?.state).toBe("interrupted");
      const again = jobOf(await harness.jobs!.again(USER, first.id));
      expect(again).toMatchObject({ agent: "keeper", brief: BRIEF, limits: { calls: 3 }, repeats: first.id, startedBy: "user", scope: { user: USER, chat: first.scope.chat } });
      expect(again.id).not.toBe(first.id);
      expect(again.scope.turn).toBeUndefined();
      await jobIn(s, "done");
      expect(await harness.jobs!.get(USER, again.id)).toMatchObject({ state: "done", report: "Counted seven.", repeats: first.id });

      // The first is as it was; one that is done, running or unknown cannot be started again.
      expect((await harness.jobs!.get(USER, first.id))?.state).toBe("interrupted");
      expect(await harness.jobs!.again(USER, again.id)).toEqual({ refused: "state", id: again.id, state: "done", applies: ["interrupted", "failed", "cancelled"] });
      expect(await harness.jobs!.again(USER, "no-such-job")).toEqual({ refused: "no-job", id: "no-such-job" });
    } finally {
      stuck.open();
      await harness.close();
    }
  });

  test("a cancelled job can be started again, and not while jobs are switched off", async () => {
    const stuck = gate();
    const s = (open = await stage({ files: FILES, answers: [{ pieces: [{ hold: stuck }, { text: "Never written." }] }, { pieces: [{ text: "Counted seven." }] }] }));
    const first = jobOf(await s.harness.jobs!.start(request("t1").scope, { agent: "keeper", brief: BRIEF }));
    await s.trace.seen((record) => record.run === first.id && record.event.kind === "call_started");
    // The call reaches the model through pi-ai's models a few turns after it starts: the cancel comes once the model has it.
    await s.model.received(1);
    await s.harness.jobs!.cancel(USER, first.id);
    stuck.open();
    expect((await s.harness.jobs!.get(USER, first.id))?.state).toBe("cancelled");

    await s.harness.jobs!.setSwitches(USER, { off: true });
    expect(await s.harness.jobs!.again(USER, first.id)).toEqual({ refused: "off" });
    await s.harness.jobs!.setSwitches(USER, { off: false });
    const again = jobOf(await s.harness.jobs!.again(USER, first.id));
    expect(again.repeats).toBe(first.id);
    await jobIn(s, "done");
    expect(await s.harness.jobs!.get(USER, again.id)).toMatchObject({ state: "done", report: "Counted seven." });
  });

  test("a start that names whom its agent plays: the agent plays that character, the job keeps it, and a start again plays it too", async () => {
    const stuck = gate();
    const s = (open = await stage({ files: FILES, answers: [{ pieces: [{ hold: stuck }, { text: "Never written." }] }, { pieces: [{ text: "Counted seven." }] }] }));
    const first = jobOf(await s.harness.jobs!.start(request("t1").scope, { agent: "keeper", brief: BRIEF, plays: "Wren", memberIds: ["wren-id"] }));
    expect(first.plays).toBe("Wren");
    await s.trace.seen((record) => record.run === first.id && record.event.kind === "call_started");
    expect(s.trace.records.find((record) => record.run === first.id && record.event.kind === "agent_started")?.agent?.plays).toBe("Wren");
    await s.harness.jobs!.cancel(USER, first.id);
    stuck.open();
    const again = jobOf(await s.harness.jobs!.again(USER, first.id));
    expect(again.plays).toBe("Wren");
    expect(again.memberIds).toEqual(["wren-id"]);
    await jobIn(s, "done");
    expect(s.trace.records.find((record) => record.run === again.id && record.event.kind === "agent_started")?.agent?.plays).toBe("Wren");
  });
});

describe("the limits of the owner's own start", () => {
  const KEPT: JobView = {
    id: "kept-by-agent",
    agent: "keeper",
    brief: BRIEF,
    state: "queued",
    scope: { user: USER, chat: "lighthouse", session: "job-session-kept", turn: "t1" },
    startedBy: { id: "agent-1", definition: "lead" },
    started: 100,
    usage: { calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
    limits: { calls: 5, time: 3_600 },
  };

  test("a job the owner starts with 5 calls and an hour runs past jobs.run's 1 call and 5 seconds; a job an agent started is held to them", async () => {
    const s = (open = await stage({
      config: "jobs:\n  run:\n    calls: 1\n    seconds: 5\n",
      files: FILES,
      answers: [
        // The owner's own start: three calls, the second waits ten seconds of the clock.
        { pieces: [{ text: "Counted three so far." }, MORE] },
        { pieces: [{ wait: 10_000 }, { text: "Counted five so far." }, MORE] },
        { pieces: [{ text: "Counted seven." }] },
        // The job an agent started, found queued by a restart: held to the setting's one call.
        { pieces: [{ text: "Counted nine so far." }, MORE] },
      ],
    }));
    const owners = jobOf(await s.harness.jobs!.start(request("t1").scope, { agent: "keeper", brief: BRIEF, limits: { calls: 5, time: 3_600 } }));
    await s.trace.seen((record) => record.run === owners.id && record.event.kind === "call_started" && record.event.call === 2);
    await s.model.received(2);
    s.clock.advance(10_000);
    await jobIn(s, "done");
    expect(await s.harness.jobs!.get(USER, owners.id)).toMatchObject({ state: "done", report: "Counted seven.", usage: { calls: 3 } });
    expect((await s.harness.jobs!.get(USER, owners.id))?.limit).toBeUndefined();

    // A start by an agent that carries limits of its own is made only tighter by them, never looser.
    await s.env.store.jobs.set({ user: USER }, KEPT);
    const { harness } = userHarness(s, { "": scriptedModel([{ pieces: [{ text: "Counted nine so far." }, MORE] }, { pieces: [{ text: "Never written." }] }], { clock: s.clock }) });
    try {
      await harness.jobs!.list({ user: USER });
      await jobIn(s, "done", 2);
      expect(await harness.jobs!.get(USER, KEPT.id)).toMatchObject({ state: "done", report: "Counted nine so far.", limit: { limit: "calls", per: "job", max: 1, value: 1 } });
    } finally {
      await harness.close();
    }
  });

  test("a limit that is not a whole number above 0 is refused with the limit and its value, and starts nothing", async () => {
    const s = (open = await stage({ files: FILES, answers: [] }));
    expect(await s.harness.jobs!.start(request("t1").scope, { agent: "keeper", brief: BRIEF, limits: { calls: 5, askAt: 1.5 } })).toEqual({ refused: "limit", limit: "askAt", value: 1.5 });
    expect(await s.harness.jobs!.start(request("t1").scope, { agent: "keeper", brief: BRIEF, limits: { time: 0 } })).toEqual({ refused: "limit", limit: "time", value: 0 });
    expect(await s.harness.jobs!.start(request("t1").scope, { agent: "nobody", brief: BRIEF })).toEqual({ refused: "agent", agent: "nobody" });
    expect(toldJobs(s)).toEqual([]);
  });
});
