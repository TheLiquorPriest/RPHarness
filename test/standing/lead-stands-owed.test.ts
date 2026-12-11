// RPH 4.45 — The lead may stand; a turn ends at its reply; work owed; turn-tag and job-cause
// controls, owner-words onward cause, and bounded per-turn memory. Every name and text is invented.
import { expect, test } from "bun:test";
import type { JobView } from "../../src/contract";
import { DEFAULT_SETTINGS } from "../../src/harness/settings";
import { type Answer, gate, type RecordedRequest } from "../../src/testing/rig";
import { runsUnderWay } from "../durable/earlier";
import { CHAT, type HostToolFixture, request, type Stage, stage, USER, WatchedSink } from "../harness/support";
import { all, until, whose } from "./support";

const OVER: Partial<Record<JobView["state"], true>> = { done: true, failed: true, cancelled: true, "off-path": true, interrupted: true };
const call = (tool: string, args: Record<string, unknown>, id: string): Answer => ({ pieces: [{ call: tool, args: args as never, id }] });
const words = (text: string): Answer => ({ pieces: [{ text }] });
const reply = (text: string): Answer => words(`<reply>${text}</reply>`);

function standingDef(name: string, options: { tools?: string; given?: string; body?: string } = {}): string {
  const tools = options.tools ?? "";
  const given = options.given !== undefined ? `given: [${options.given}]\n` : "";
  const body = options.body ?? `Fixture ${name}: you keep your post.`;
  return `---\nname: ${name}\ndescription: Fixture ${name}.\nmodel: default\nstanding: true\n${given}tools: [${tools}]\n---\n${body}\n`;
}

function plainDef(name: string, options: { tools?: string; given?: string; body?: string } = {}): string {
  const tools = options.tools ?? "";
  const given = options.given !== undefined ? `given: [${options.given}]\n` : "";
  const body = options.body ?? `Fixture ${name}: you run the work.`;
  return `---\nname: ${name}\ndescription: Fixture ${name}.\nmodel: default\n${given}tools: [${tools}]\n---\n${body}\n`;
}

function byName<Name extends string>(names: readonly Name[], scripts: Partial<Record<Name, Answer[]>>, asked: RecordedRequest[] = []): Answer[] {
  const next: Partial<Record<Name, number>> = {};
  const answer: Answer = (r) => {
    asked.push(r);
    const system = whose(r);
    const name = names.find((n) => system.includes(`Fixture ${n}:`)) ?? names[0]!;
    const at = next[name] ?? 0;
    next[name] = at + 1;
    const script = scripts[name]?.[at];
    if (script === undefined) throw new Error(`Fixture ${name} was asked more than its script holds (call ${at + 1}).`);
    return typeof script === "function" ? script(r) : script;
  };
  return Array(64).fill(answer);
}

function calling(s: Stage, key: string, n = 1): Promise<unknown> {
  return s.trace.seen(() => s.trace.of("call_started").filter((record) => record.agent?.key === key).length >= n);
}

async function jobOver(s: Stage, id: string): Promise<JobView> {
  await s.trace.seen((record) => record.event.kind === "job" && record.event.job.id === id && OVER[record.event.job.state] === true);
  const view = await s.harness.jobs.get(USER, id);
  if (view === undefined) throw new Error(`Job ${id} not found.`);
  return view;
}

// ---------------------------------------------------------------- (a) The lead may stand

test("4.45 (a): a standing lead takes two turns as two pieces of one conversation with prompt, briefing and pins, while a non-standing lead runs in the turn's own run", async () => {
  const asked: RecordedRequest[] = [];
  const s = await stage({
    durable: true,
    config: "stack:\n  pins:\n    - { file: persistent-workspace/pinned-guide.md, agent: author }\n",
    files: {
      ".agents/author.md": standingDef("author", { given: "prompt:*, briefing", tools: "" }),
      ".agents/plain.md": plainDef("plain", { given: "prompt:*, briefing", tools: "" }),
      "chats/wren-hale/lighthouse/persistent-workspace/pinned-guide.md": "Fixture pinned note: brass lantern code 445.\n",
    },
    answers: byName(
      ["author", "plain"] as const,
      {
        author: [
          words("Fixture memory: kept a red ribbon by the door.\n<reply>Standing reply one.</reply>"),
          words("<reply>Standing reply two.</reply>"),
        ],
        plain: [reply("Plain non-standing reply.")],
      },
      asked,
    ),
  });

  const t1 = await s.turn(request("t1", { lead: "author", briefing: [{ name: "scene", text: "Fixture briefing: high tide at Gannet Rock." }] }));
  expect(t1.outcome).toMatchObject({ status: "released", reply: "Standing reply one." });
  const authorReqs = () => asked.filter((r) => whose(r).includes("Fixture author:"));
  expect(authorReqs()).toHaveLength(1);
  // Prompt, briefing, and pinned file were all laid before the standing lead.
  expect(all(authorReqs()[0]!)).toContain("Wren Hale keeps the lighthouse");
  expect(all(authorReqs()[0]!)).toContain("Fixture briefing: high tide at Gannet Rock.");
  expect(all(authorReqs()[0]!)).toContain("Fixture pinned note: brass lantern code 445.");

  const t2 = await s.turn(request("t2", { lead: "author", parent: "t1" }));
  expect(t2.outcome).toMatchObject({ status: "released", reply: "Standing reply two." });
  expect(authorReqs()).toHaveLength(2);
  // Second turn continues from the first turn's assistant work in the same standing conversation.
  expect(all(authorReqs()[1]!)).toContain("Fixture memory: kept a red ribbon by the door.");

  // No `run: "turn"` run_started was emitted for the standing lead turns.
  const turnRuns = s.trace.of("run_started").filter((r) => r.event.run === "turn");
  expect(turnRuns).toHaveLength(0);

  // Non-standing lead still runs in the turn's own run (`run: "turn"`).
  const t3 = await s.turn(request("t3", { lead: "plain", parent: "t2" }));
  expect(t3.outcome).toMatchObject({ status: "released", reply: "Plain non-standing reply." });
  expect(s.trace.of("run_started").filter((r) => r.event.run === "turn")).toHaveLength(1);
});

// ---------------------------------------------------------------- (b) Turn ends at reply release & turn_settled & post-release scratch

test("4.45 (b): Harness.answer resolves at reply_release while a standing lead runs its close; post-release turn-folder & carried scratch writes are kept; turn_settled fires once all tagged pieces end", async () => {
  const closeGate = gate();
  const s = await stage({
    durable: true,
    config: "reply:\n  form: two-step\nsessions:\n  carried: [scratch/notes.md]\n",
    files: {
      ".agents/author.md": standingDef("author", { given: "prompt:*, briefing", tools: "file_write, reply_release" }),
    },
    answers: byName(["author"] as const, {
      author: [
        call("file_write", { path: "sessions/s1/turns/t1/scratch/draft.md", op: "write", text: "Fixture released reply text." }, "w-draft"),
        call("reply_release", { path: "sessions/s1/turns/t1/scratch/draft.md" }, "rel-1"),
        // Close work after release: held behind `closeGate`, then writes turn-folder note + carried scratch/notes.md.
        { pieces: [{ hold: closeGate }, { call: "file_write", args: { path: "sessions/s1/turns/t1/scratch/close-note.md", op: "write", text: "Post-release close note." } as never, id: "w-close" }] },
        call("file_write", { path: "sessions/s1/turns/t1/scratch/notes.md", op: "write", text: "Carried after release: lamp oil half full." }, "w-scratch"),
        words("Close finished."),
        // Turn 2: just release a draft so we can check carried scratch/notes.md in t2's folder.
        call("file_write", { path: "sessions/s1/turns/t2/scratch/draft.md", op: "write", text: "Turn two reply." }, "w-draft-2"),
        call("reply_release", { path: "sessions/s1/turns/t2/scratch/draft.md" }, "rel-2"),
        words("Turn two close."),
      ],
    }),
  });

  // Turn 1 resolves immediately upon reply_release even though the standing lead's close call is still held!
  const { outcome } = await s.turn(request("t1", { lead: "author" }));
  expect(outcome).toMatchObject({ status: "released", released: true, reply: "Fixture released reply text." });

  // While the close call is still held at `closeGate`, `turn_settled` for t1 has NOT fired yet.
  await calling(s, "author", 3);
  expect(s.trace.of("turn_settled").filter((r) => r.event.turn === "t1")).toHaveLength(0);
  expect(s.settled.filter((scope) => scope.turn === "t1")).toHaveLength(0);

  // Release the close gate: lead writes post-release files and finishes.
  closeGate.open();
  await s.trace.seen((r) => r.event.kind === "turn_settled" && r.event.turn === "t1");
  await until(s, async () => s.settled.some((scope) => scope.turn === "t1"));

  // Post-release turn-folder write is kept.
  const closeNote = await s.host.files.read(request("t1").scope, "sessions/s1/turns/t1/scratch/close-note.md");
  expect(closeNote).toMatchObject({ status: "read", text: "Post-release close note." });

  // Carried scratch written *after* release was kept into the session cache and is carried into Turn 2's folder!
  const t2 = await s.turn(request("t2", { lead: "author", parent: "t1" }));
  expect(t2.outcome).toMatchObject({ status: "released", reply: "Turn two reply." });
  await s.trace.seen((r) => r.event.kind === "turn_settled" && r.event.turn === "t2");
  const carriedInT2 = await s.host.files.read(request("t2").scope, "sessions/s1/turns/t2/scratch/notes.md");
  expect(carriedInT2).toMatchObject({ status: "read", text: "Carried after release: lamp oil half full." });
});

// ---------------------------------------------------------------- (c) Work owed & jobs.atOnce default 4 & restart

test("4.45 (c): jobs.atOnce defaults to 4; host jobs.owe and say { for: 'owed' } begin owed pieces (1 per session at a time, spoke has no for), words said while running reach it, and owed work survives a restart", async () => {
  expect(DEFAULT_SETTINGS.jobs.atOnce).toBe(4);

  const g1 = gate();
  const g2 = gate();
  const g3 = gate();
  const g4 = gate();
  const g5 = gate();
  const asked: RecordedRequest[] = [];
  const s = await stage({
    durable: true,
    files: {
      ".agents/s1.md": standingDef("s1", { tools: "" }),
      ".agents/s2.md": standingDef("s2", { tools: "" }),
      ".agents/s3.md": standingDef("s3", { tools: "" }),
      ".agents/s4.md": standingDef("s4", { tools: "" }),
      ".agents/s5.md": standingDef("s5", { tools: "" }),
      ".agents/chief.md": plainDef("chief", { tools: "say" }),
    },
    answers: byName(
      ["s1", "s2", "s3", "s4", "s5", "chief"] as const,
      {
        s1: [{ pieces: [{ hold: g1 }, { text: "s1 owed done." }] }, words("s1 second owed done.")],
        s2: [{ pieces: [{ hold: g2 }, { text: "s2 owed done." }] }],
        s3: [{ pieces: [{ hold: g3 }, { text: "s3 owed done." }] }],
        s4: [{ pieces: [{ hold: g4 }, { text: "s4 owed done." }] }],
        s5: [{ pieces: [{ hold: g5 }, { text: "s5 owed done." }] }],
        chief: [
          call("say", { to: "@s1", text: "Fixture owed via say.", for: "owed", wait: false }, "say-owed"),
          reply("Chief done."),
        ],
      },
      asked,
    ),
  });

  const scope = request("t1").scope;
  // Submit 5 owed pieces across 5 distinct standing sessions under default jobs.atOnce (4): first 4 run, 5th queues!
  const j1 = await s.harness.jobs.owe(scope, { agent: "s1", brief: "Owed 1." });
  const j2 = await s.harness.jobs.owe(scope, { agent: "s2", brief: "Owed 2." });
  const j3 = await s.harness.jobs.owe(scope, { agent: "s3", brief: "Owed 3." });
  const j4 = await s.harness.jobs.owe(scope, { agent: "s4", brief: "Owed 4." });
  const j5 = await s.harness.jobs.owe(scope, { agent: "s5", brief: "Owed 5." });
  if ("refused" in j1 || "refused" in j2 || "refused" in j3 || "refused" in j4 || "refused" in j5) throw new Error("Unexpected refusal");

  expect(j1.owed).toBe(true);
  expect(j1.for).toBe("owed");
  expect(j1.scope.turn).toBe("t1");
  expect([j1.state, j2.state, j3.state, j4.state, j5.state]).toEqual(["running", "running", "running", "running", "queued"]);

  // Listed in jobs.list!
  const listed = await s.harness.jobs.list({ user: USER, chat: CHAT });
  expect(listed.jobs.filter((j) => j.owed === true).length).toBeGreaterThanOrEqual(5);

  // Submitting a second owed piece for the SAME standing session (s1) via `say { for: "owed" }` queues behind s1's running piece, and `spoke` carries no `for` field!
  const turnRes = await s.turn(request("t1", { lead: "chief" }));
  expect(turnRes.outcome.status).toBe("released");
  const spoke = s.trace.of("spoke").find((r) => r.event.to === "s1");
  expect(spoke).toBeDefined();
  expect("for" in spoke!.event).toBe(false);

  const afterSay = await s.harness.jobs.list({ user: USER, chat: CHAT });
  const secondS1 = afterSay.jobs.find((j) => j.owed === true && j.agent === "s1" && j.id !== j1.id);
  expect(secondS1).toBeDefined();
  expect(secondS1!.state).toBe("queued");

  // Open g2 so a slot opens (3 running, < 4), verify j5 runs while secondS1 STILL waits because s1 is still busy (1 piece per session at a time)!
  g2.open();
  await jobOver(s, j2.id);
  await until(s, async () => (await s.harness.jobs.get(USER, j5.id))?.state === "running");
  expect((await s.harness.jobs.get(USER, secondS1!.id))?.state).toBe("queued");

  // Now open g1 -> j1 ends -> secondS1 starts and finishes; open the rest.
  g1.open();
  g3.open();
  g4.open();
  g5.open();
  await Promise.all([jobOver(s, j1.id), jobOver(s, j3.id), jobOver(s, j4.id), jobOver(s, j5.id), jobOver(s, secondS1!.id)]);
  expect((await s.harness.jobs.get(USER, secondS1!.id))?.state).toBe("done");
});

test("4.45 (c): words said to a standing session while its owed piece runs are laid before it, and work owed survives a restart", async () => {
  const step1 = gate();
  const step2 = gate();
  const asked: RecordedRequest[] = [];
  const tools: Record<string, HostToolFixture> = {
    ping: { tier: "read", description: "Fixture ping.", run: async () => ({ content: [{ type: "text", text: "pong" }] }) },
  };
  const s = await stage({
    durable: true,
    tools,
    files: {
      ".agents/scribe.md": standingDef("scribe", { tools: "ping" }),
    },
    answers: byName(
      ["scribe"] as const,
      {
        scribe: [
          { pieces: [{ hold: step1 }, { call: "ping", args: {} as never, id: "p-1" }] },
          { pieces: [{ hold: step2 }, { text: "Scribe cut off before finish." }] },
          words("Scribe finished after restart."),
        ],
      },
      asked,
    ),
  });

  const job = await s.harness.jobs.owe(request("t1").scope, { agent: "scribe", brief: "Record the ledger." });
  if ("refused" in job) throw new Error(`Refused: ${job.refused}`);
  await calling(s, "scribe", 1);

  // Urgent words said while the owed piece runs are laid before its next request!
  expect(await s.harness.live.tell(USER, CHAT, "@scribe", "Fixture urgent addendum: note the tide.", { urgent: true })).toBe("at-work");
  step1.open();
  await until(s, async () => asked.length >= 2);
  expect(all(asked[1]!)).toContain("Fixture urgent addendum: note the tide.");

  // Restart while the owed piece is in flight (call 2 held at step2): after restart, Pi Durable resumes the owed piece and it finishes!
  await s.restart(true);
  step2.open();
  const listed = await s.harness.jobs.list({ user: USER, chat: CHAT });
  const found = listed.jobs.find((j) => j.id === job.id);
  expect(found).toBeDefined();
  expect(found!.owed).toBe(true);
  await until(s, async () => (await s.harness.jobs.get(USER, job.id))?.state === "done");
  const done = await s.harness.jobs.get(USER, job.id);
  expect(done).toMatchObject({ state: "done", report: "Scribe finished after restart." });
  expect(asked.length).toBeGreaterThanOrEqual(3);
  expect(all(asked[2]!)).toContain("pong");
});

// ---------------------------------------------------------------- (d) Stopping work owed, turn-tag & job-cause controls, owner cause

test("4.45 (d): stopping work owed at its next request stops its own stretch and helpers, keeps what it recorded, and leaves woken independent standing sessions to finish", async () => {
  const helperGate = gate();
  const watchGate = gate();
  const asked: RecordedRequest[] = [];
  const tools: Record<string, HostToolFixture> = {
    ping: { tier: "read", description: "Fixture ping.", run: async () => ({ content: [{ type: "text", text: "pong" }] }) },
  };
  const s = await stage({
    durable: true,
    tools,
    files: {
      ".agents/scribe.md": standingDef("scribe", { tools: "file_write, say, delegate" }),
      ".agents/aide.md": plainDef("aide", { tools: "ping" }),
      ".agents/watch.md": standingDef("watch", { tools: "" }),
    },
    answers: byName(
      ["scribe", "aide", "watch"] as const,
      {
        scribe: [
          call("file_write", { path: "persistent-workspace/before-stop.md", op: "write", text: "Recorded before stop." }, "w-1"),
          call("say", { to: "@watch", text: "Fixture watch: take this in.", wait: false }, "say-w"),
          call("delegate", { agent: "aide", brief: "Help check ledger." }, "del-1"),
          words("Never reached because stopped at next request."),
        ],
        aide: [
          { pieces: [{ hold: helperGate }, { call: "ping", args: {} as never, id: "a-ping" }] },
          words("Aide never reaches second call."),
        ],
        watch: [
          { pieces: [{ hold: watchGate }, { text: "Watch finished taking in!" }] },
        ],
      },
      asked,
    ),
  });

  const job = await s.harness.jobs.owe(request("t1").scope, { agent: "scribe", brief: "Work owed with helper and watch." });
  if ("refused" in job) throw new Error(`Refused: ${job.refused}`);

  // Wait until watch is woken AND aide is in its first call.
  await calling(s, "watch", 1);
  await s.trace.seen((r) => r.event.kind === "call_started" && r.agent?.definition === "aide");

  // Tell every owed piece of t1 to stop at its next request!
  const stopping = s.harness.live.stopTurn(USER, CHAT, "t1", { only: "owed", atNextRequest: true });
  helperGate.open();
  expect(await stopping).toBe(true);

  // Scribe's owed job AND its helper aide stopped cleanly before their next requests, and scribe's write stands!
  const endedJob = await s.harness.jobs.get(USER, job.id);
  expect(endedJob?.state).toBe("cancelled");
  expect(asked.filter((r) => whose(r).includes("Fixture aide:"))).toHaveLength(1);
  expect(asked.filter((r) => whose(r).includes("Fixture scribe:"))).toHaveLength(3);
  const kept = await s.host.files.read(request("t1").scope, "persistent-workspace/before-stop.md");
  expect(kept).toMatchObject({ status: "read", text: "Recorded before stop." });

  // Meanwhile, independent standing session @watch was NOT stopped and finishes cleanly when opened!
  watchGate.open();
  await s.trace.seen((r) => r.event.kind === "agent_ended" && r.agent?.key === "watch");
  const watchEnd = s.trace.of("agent_ended").find((r) => r.agent?.key === "watch")!;
  expect(watchEnd.event.status).toBe("done");
});

test("4.45 (d): turn-tag pauseTurn/letGoTurn/stopTurn work after Harness.answer has returned, and job-cause pauseJob/letGoJob hold and release pieces caused by a job", async () => {
  const k1 = gate();
  const k2 = gate();
  const tools: Record<string, HostToolFixture> = {
    ping: { tier: "read", description: "Fixture ping.", run: async () => ({ content: [{ type: "text", text: "pong" }] }) },
  };
  const asked: RecordedRequest[] = [];
  const s = await stage({
    durable: true,
    tools,
    files: {
      ".agents/chief.md": plainDef("chief", { tools: "say" }),
      ".agents/keeper.md": standingDef("keeper", { tools: "ping" }),
      ".agents/runner.md": plainDef("runner", { tools: "say" }),
    },
    answers: byName(
      ["chief", "keeper", "runner"] as const,
      {
        chief: [
          call("say", { to: "@keeper", text: "Tagged t1 work.", wait: false }, "s-t1"),
          reply("Reply t1."),
          call("say", { to: "@keeper", text: "Tagged t2 work.", wait: false }, "s-t2"),
          reply("Reply t2."),
        ],
        keeper: [
          // Turn t1 piece: 2 calls so pauseTurn holds before call 2.
          { pieces: [{ hold: k1 }, { call: "ping", args: {} as never, id: "k-p1" }] },
          words("Keeper t1 done."),
          // Turn t2 piece: stopped by stopTurn after answer() returned.
          { pieces: [{ hold: k2 }, { text: "Keeper t2 never finishes." }] },
          // Job-caused piece: 2 calls so pauseJob holds before call 2.
          call("ping", {}, "k-pj"),
          words("Keeper job piece done."),
        ],
        runner: [
          call("say", { to: "@keeper", text: "Job-caused work.", wait: false }, "s-j"),
          words("Runner job done."),
        ],
      },
      asked,
    ),
  });

  // 1. Turn t1 returns BEFORE keeper finishes.
  const t1 = await s.turn(request("t1", { lead: "chief" }));
  expect(t1.outcome.status).toBe("released");
  await calling(s, "keeper", 1);

  // Pause t1 AFTER Harness.answer has returned -> keeper pauses before call 2!
  expect(await s.harness.live.pauseTurn(USER, CHAT, "t1")).toBe(true);
  k1.open();
  await s.trace.seen((r) => r.event.kind === "paused" && r.agent?.key === "keeper");
  expect(s.trace.of("call_started").filter((r) => r.agent?.key === "keeper")).toHaveLength(1);

  // Let go of t1 -> keeper makes call 2 and finishes!
  expect(await s.harness.live.letGoTurn(USER, CHAT, "t1")).toBe(true);
  await s.trace.seen((r) => r.event.kind === "turn_settled" && r.event.turn === "t1");
  expect(s.trace.of("call_started").filter((r) => r.agent?.key === "keeper")).toHaveLength(2);

  // 2. Turn t2 returns; stopTurn stops keeper's piece of t2 AFTER answer() returned!
  const t2 = await s.turn(request("t2", { lead: "chief", parent: "t1" }));
  expect(t2.outcome.status).toBe("released");
  await calling(s, "keeper", 3);
  expect(await s.harness.live.stopTurn(USER, CHAT, "t2")).toBe(true);
  k2.open();
  await s.trace.seen((r) => r.event.kind === "agent_ended" && r.agent?.key === "keeper" && r.event.status === "stopped");

  // 3. Job-cause pauseJob / letGoJob holds a piece caused by that job before its next call!
  const job = await s.harness.jobs.start(request("t2").scope, { agent: "runner", brief: "Wake keeper." });
  if ("refused" in job) throw new Error(`Refused: ${job.refused}`);
  expect(await s.harness.live.pauseJob(USER, job.id)).toBe(true);
  // Wait for runner/keeper to pause on the job-cause hold, then release.
  await s.trace.seen((r) => r.event.kind === "paused");
  expect(await s.harness.live.letGoJob(USER, job.id)).toBe(true);
  const doneJob = await jobOver(s, job.id);
  expect(doneJob.state).toBe("done");
  expect(s.trace.of("agent_ended").filter((r) => r.agent?.key === "keeper").at(-1)?.event.status).toBe("done");
});

test("4.45 (d): a piece taking owner words beside a turn's words sends onward words under the owner's cause so woken sessions do not stall on a turn that ended at its limit", async () => {
  const busy = gate();
  const leadGate = gate();
  const asked: RecordedRequest[] = [];
  const s = await stage({
    durable: true,
    config: "limits:\n  turn:\n    seconds: 60\n",
    files: {
      ".agents/chief.md": plainDef("chief", { tools: "say" }),
      ".agents/keeper.md": standingDef("keeper", { tools: "say" }),
      ".agents/watch.md": standingDef("watch", { tools: "" }),
    },
    answers: byName(
      ["chief", "keeper", "watch"] as const,
      {
        chief: [
          call("say", { to: "@keeper", text: "Turn words waiting for busy keeper.", wait: false }, "s-1"),
          { pieces: [{ hold: leadGate }, { text: "<reply>Never sent because time ran out.</reply>" }] },
        ],
        keeper: [
          // First piece: busy while t1 runs.
          { pieces: [{ hold: busy }, { text: "First watch done." }] },
          // Second piece: takes BOTH t1's words AND owner's words, then speaks onward to @watch!
          call("say", { to: "@watch", text: "Onward instruction from owner.", wait: false }, "s-onward"),
          words("Keeper onward done."),
        ],
        watch: [words("Watch completed without stalling on t1 limit!")],
      },
      asked,
    ),
  });

  // Make @keeper busy first.
  expect(await s.harness.live.tell(USER, CHAT, "@keeper", "Hold the first watch.")).toBe("woken");
  await calling(s, "keeper", 1);

  // Start t1: chief says to busy @keeper, then waits at leadGate.
  const turn = s.turn(request("t1", { lead: "chief" }), new WatchedSink(s.clock));
  await calling(s, "chief", 2);

  // Owner also speaks to @keeper under t1 beside the lead's words.
  expect(await s.harness.live.tell(USER, CHAT, "@keeper", "Owner instruction beside turn words.", { turn: "t1" })).toBe("inbox");

  // Expire t1's turn time limit!
  s.clock.advance(61_000);
  leadGate.open();
  const { outcome } = await turn;
  expect(outcome.status).toBe("limit");

  // Release @keeper's first piece -> second piece takes BOTH t1's words and owner's words and speaks onward to @watch!
  busy.open();
  await s.trace.seen((r) => r.event.kind === "agent_ended" && r.agent?.key === "watch");
  const watchEnd = s.trace.of("agent_ended").find((r) => r.agent?.key === "watch")!;
  expect(watchEnd.event.status).toBe("done");
  expect(asked.filter((r) => whose(r).includes("Fixture watch:"))).toHaveLength(1);
});

test("4.45 (c): a standing lead calling say { for: 'owed', wait: false } succeeds when @keeper is idle and when @keeper is busy without inheriting the caller tool's CALLS context", async () => {
  const idleGate = gate();
  const busyGate = gate();
  const asked: RecordedRequest[] = [];
  const tools: Record<string, HostToolFixture> = {
    ping: { tier: "read", description: "Fixture ping.", run: async () => ({ content: [{ type: "text", text: "pong" }] }) },
  };
  const s = await stage({
    durable: true,
    tools,
    files: {
      ".agents/author.md": standingDef("author", { given: "prompt:*, briefing", tools: "say" }),
      ".agents/keeper.md": standingDef("keeper", { tools: "ping" }),
    },
    answers: byName(
      ["author", "keeper"] as const,
      {
        author: [
          call("say", { to: "@keeper", for: "owed", text: "Record the harbour toll.", wait: false }, "say-idle"),
          reply("Harbour toll ordered."),
          call("say", { to: "@keeper", for: "owed", text: "Record the night toll.", wait: false }, "say-busy"),
          reply("Night toll ordered."),
        ],
        keeper: [
          // Piece 1 (from idle @keeper via t1's say { for: "owed", wait: false }): holds behind idleGate, calls ping, then finishes.
          { pieces: [{ hold: idleGate }, { call: "ping", args: {} as never, id: "kp-1" }] },
          words("Harbour toll recorded."),
          // Piece 2 (live.tell making @keeper busy before t2).
          { pieces: [{ hold: busyGate }, { text: "Harbour watch complete." }] },
          // Piece 3 (queued onto busy @keeper via t2's say { for: "owed", wait: false }): calls ping, then finishes.
          call("ping", {}, "kp-2"),
          words("Night toll recorded."),
        ],
      },
      asked,
    ),
  });

  // 1. Idle path: standing Author calls say({ to: "@keeper", for: "owed", wait: false }) and releases reply.
  const t1 = await s.turn(request("t1", { lead: "author" }));
  expect(t1.outcome).toMatchObject({ status: "released", reply: "Harbour toll ordered." });

  // Harness.answer resolved at reply release before @keeper's owed piece finished; turn_settled has not fired yet.
  await calling(s, "keeper", 1);
  expect(s.trace.of("turn_settled").filter((r) => r.event.turn === "t1")).toHaveLength(0);
  expect(s.settled.some((scope) => scope.turn === "t1")).toBe(false);

  const jobsT1 = (await s.harness.jobs.list({ user: USER, chat: CHAT })).jobs.filter((j) => j.owed === true && j.scope.turn === "t1");
  expect(jobsT1).toHaveLength(1);
  expect(jobsT1[0]!.state).toBe("running");

  // Open idleGate -> @keeper makes tool call + second scripted model call without "Task <N> invocation has ended", then t1 settles.
  idleGate.open();
  const doneT1 = await jobOver(s, jobsT1[0]!.id);
  expect(doneT1).toMatchObject({ state: "done", report: "Harbour toll recorded." });
  await s.trace.seen((r) => r.event.kind === "turn_settled" && r.event.turn === "t1");
  await until(s, async () => s.settled.some((scope) => scope.turn === "t1"));

  const keeperReqsAfterT1 = asked.filter((r) => whose(r).includes("Fixture keeper:"));
  expect(keeperReqsAfterT1).toHaveLength(2);
  expect(all(keeperReqsAfterT1[0]!)).toContain("Record the harbour toll.");
  expect(all(keeperReqsAfterT1[1]!)).toContain("pong");

  // 2. Busy path: make @keeper busy first, then standing Author calls say({ to: "@keeper", for: "owed", wait: false }).
  expect(await s.harness.live.tell(USER, CHAT, "@keeper", "Hold the harbour watch.")).toBe("woken");
  await calling(s, "keeper", 3);

  const t2 = await s.turn(request("t2", { lead: "author", parent: "t1" }));
  expect(t2.outcome).toMatchObject({ status: "released", reply: "Night toll ordered." });
  expect(s.settled.some((scope) => scope.turn === "t2")).toBe(false);

  const jobsT2 = (await s.harness.jobs.list({ user: USER, chat: CHAT })).jobs.filter((j) => j.owed === true && j.scope.turn === "t2");
  expect(jobsT2).toHaveLength(1);

  // Release @keeper's in-flight stretch -> queued owed piece runs on @keeper's standing conversation and settles t2.
  busyGate.open();
  const doneT2 = await jobOver(s, jobsT2[0]!.id);
  expect(doneT2).toMatchObject({ state: "done", report: "Night toll recorded." });
  await s.trace.seen((r) => r.event.kind === "turn_settled" && r.event.turn === "t2");
  await until(s, async () => s.settled.some((scope) => scope.turn === "t2"));

  const keeperReqsAfterT2 = asked.filter((r) => whose(r).includes("Fixture keeper:"));
  expect(keeperReqsAfterT2).toHaveLength(5);
  expect(all(keeperReqsAfterT2[3]!)).toContain("Record the night toll.");
  expect(all(keeperReqsAfterT2[4]!)).toContain("pong");
  expect(s.trace.of("agent_ended").filter((r) => r.agent?.key === "keeper" && r.event.status === "failed")).toHaveLength(0);
});

// ---------------------------------------------------------------- (e) Resumed standing-job abort & stop propagation across restart

test("4.06: standing job asking across restart ends cleanly on immediate jobs.answer({ go: 'end' }) during resume setup with 0 extra calls and no live task", async () => {
  const asked: RecordedRequest[] = [];
  const tools: Record<string, HostToolFixture> = {
    ping: { tier: "read", description: "Fixture ping.", run: async () => ({ content: [{ type: "text", text: "pong" }] }) },
  };
  const s = await stage({
    durable: true,
    tools,
    files: {
      ".agents/keeper.md": standingDef("keeper", { tools: "ping" }),
    },
    answers: byName(
      ["keeper"] as const,
      {
        keeper: [
          { pieces: [{ call: "ping", args: {} as never, id: "ask-1" }], usage: { input: 80, output: 40 } },
          words("Keeper never runs call 2."),
        ],
      },
      asked,
    ),
  });
  try {
    const started = await s.harness.jobs.start(request("t1").scope, { agent: "keeper", brief: "Audit the beacon log.", limits: { askAt: 100 } });
    if ("refused" in started) throw new Error(`Refused: ${started.refused}`);

    // Wait until Call 1 ends, ping runs, askAt triggers state: "asking", and the agent pauses before Call 2.
    await until(s, async () => (await s.harness.jobs.get(USER, started.id))?.state === "asking");
    await s.trace.seen((r) => r.event.kind === "paused" && r.agent?.key === "keeper");
    expect(asked).toHaveLength(1);

    // Clean close and reopen over the same durable store.
    const after = await s.restart(true);
    const listed = await after.jobs.list({ user: USER, chat: CHAT });
    const found = listed.jobs.find((j) => j.id === started.id);
    expect(found).toBeDefined();
    expect(found!.state).toBe("asking");

    // Immediately end the job while resumeJobStretch / #stretch is still opening/preparing.
    const answered = await after.jobs.answer(USER, started.id, { go: "end" });
    expect("refused" in answered).toBe(false);
    expect(answered).toMatchObject({ state: "done", stoppedBy: { by: "user" } });
    expect((answered as JobView).ended).toBeDefined();
    expect(asked).toHaveLength(1);

    await after.close();
    const [file] = [...new Bun.Glob("**/rph.sqlite").scanSync({ cwd: s.dir, absolute: true })];
    expect(file).toBeDefined();
    expect(runsUnderWay(file!)).toBe(0);
  } finally {
    await s.close();
  }
});

test("4.06: standing job asking across restart ends cleanly on jobs.answer({ go: 'end' }) once parked at the HOLD gate with 0 extra calls and no live task", async () => {
  const asked: RecordedRequest[] = [];
  const tools: Record<string, HostToolFixture> = {
    ping: { tier: "read", description: "Fixture ping.", run: async () => ({ content: [{ type: "text", text: "pong" }] }) },
  };
  const s = await stage({
    durable: true,
    tools,
    files: {
      ".agents/keeper.md": standingDef("keeper", { tools: "ping" }),
    },
    answers: byName(
      ["keeper"] as const,
      {
        keeper: [
          { pieces: [{ call: "ping", args: {} as never, id: "ask-2" }], usage: { input: 80, output: 40 } },
          words("Keeper never runs call 2."),
        ],
      },
      asked,
    ),
  });
  try {
    const started = await s.harness.jobs.start(request("t1").scope, { agent: "keeper", brief: "Audit the harbour log.", limits: { askAt: 100 } });
    if ("refused" in started) throw new Error(`Refused: ${started.refused}`);

    await until(s, async () => (await s.harness.jobs.get(USER, started.id))?.state === "asking");
    await s.trace.seen((r) => r.event.kind === "paused" && r.agent?.key === "keeper");
    expect(asked).toHaveLength(1);

    const pausedBefore = s.trace.of("paused").length;
    const after = await s.restart(true);
    const listed = await after.jobs.list({ user: USER, chat: CHAT });
    const found = listed.jobs.find((j) => j.id === started.id);
    expect(found).toBeDefined();
    expect(found!.state).toBe("asking");

    // Wait until the resumed standing stretch has taken up the parked generation and parked at the HOLD gate.
    await s.trace.seen(() => s.trace.of("paused").length > pausedBefore);
    await s.clock.idle();

    const answered = await after.jobs.answer(USER, started.id, { go: "end" });
    expect("refused" in answered).toBe(false);
    expect(answered).toMatchObject({ state: "done", stoppedBy: { by: "user" } });
    expect((answered as JobView).ended).toBeDefined();
    expect(asked).toHaveLength(1);

    await after.close();
    const [file] = [...new Bun.Glob("**/rph.sqlite").scanSync({ cwd: s.dir, absolute: true })];
    expect(file).toBeDefined();
    expect(runsUnderWay(file!)).toBe(0);
  } finally {
    await s.close();
  }
});
