// RPH 4.45 — The lead may stand; a turn ends at its reply; work owed; turn-tag and job-cause
// controls, owner-words onward cause, and bounded per-turn memory. Every name and text is invented.
import { expect, test } from "bun:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { AssistantMessage, Message, ToolResultMessage } from "@earendil-works/pi-ai";
import type { ConversationId, EntryId, TaskId } from "@earendil-works/pi-durable";
import type { JobView } from "../../src/contract";
import { editsOf, type LaidRequest } from "../../src/durable/edits";
import { JOBS } from "../../src/durable/jobs";
import { isParkedListenCheckpoint } from "../../src/durable/said";
import { Seat } from "../../src/durable/seat";
import { DEFAULT_SETTINGS } from "../../src/harness/settings";
import { type Answer, gate, type RecordedRequest, rigModels } from "../../src/testing/rig";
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

// ---------------------------------------------------------------- (f) 1.2.2.4.09 — Generation anchor batching, waiter settlement, halt race, stopTurn & stopSession draining

function treeLine(parents: Record<string, string | null>, discarded: ReadonlySet<string> = new Set()) {
  return async (scope: { turn?: string }, turns: readonly string[]): Promise<(number | null)[]> => {
    const tip = scope.turn;
    if (tip === undefined || discarded.has(tip)) return turns.map(() => null);
    const chain: string[] = [];
    let cur: string | null | undefined = tip;
    while (cur !== null && cur !== undefined) {
      if (discarded.has(cur)) return turns.map(() => null);
      chain.unshift(cur);
      cur = parents[cur];
    }
    const place = new Map(chain.map((t, idx) => [t, idx]));
    return turns.map((t) => place.get(t) ?? null);
  };
}

test("4.09 (a): queued older-turn T1 passive item on standing lead + child turn T2 wakeLead runs T2 on-path without omitting T2", async () => {
  const asked: RecordedRequest[] = [];
  const line = treeLine({ t1: null, t2: "t1" });
  const s = await stage({
    durable: true,
    around: (env) => ({ ...env, chat: { ...env.chat, line } }),
    files: {
      ".agents/author.md": standingDef("author", { given: "prompt:*, briefing", tools: "" }),
    },
    answers: byName(
      ["author"] as const,
      {
        author: [reply("Reply on turn one."), reply("Reply on turn two with T1 notice.")],
      },
      asked,
    ),
  });

  const t1 = await s.turn(request("t1", { lead: "author" }));
  expect(t1.outcome).toMatchObject({ status: "released", reply: "Reply on turn one." });
  await s.trace.seen((r) => r.event.kind === "turn_settled" && r.event.turn === "t1");

  // Leave an unplaced passive rph.said item under older turn T1 in the standing lead's inbox.
  expect(await s.harness.live.tell(USER, CHAT, "@author", "Passive notice from T1.", { wake: false, turn: "t1" })).toBe("inbox");

  // Child turn T2 wakes the standing lead; Pi Durable batches [item_T1, item_T2] FIFO.
  // Anchor must pick T2 (newest lead waiter), so both T1 and T2 are on-path and T2 releases cleanly.
  const t2 = await s.turn(request("t2", { lead: "author", parent: "t1" }));
  expect(t2.outcome).toMatchObject({ status: "released", reply: "Reply on turn two with T1 notice." });
  await s.trace.seen((r) => r.event.kind === "turn_settled" && r.event.turn === "t2");

  const authorReqs = asked.filter((r) => whose(r).includes("Fixture author:"));
  expect(authorReqs).toHaveLength(2);
  expect(all(authorReqs[1]!)).toContain("Passive notice from T1.");
});

test("4.09 (b): queued older-turn T1 item on @gm + child turn T2 say(wait: true) runs on-path, and truly discarded off-path items settle wakeLead and say(wait: true) promptly", async () => {
  const asked: RecordedRequest[] = [];
  const line = treeLine({ t1: null, t2: "t1", t_off: null }, new Set(["t_off"]));
  const s = await stage({
    durable: true,
    around: (env) => ({ ...env, chat: { ...env.chat, line } }),
    files: {
      ".agents/author.md": standingDef("author", { given: "prompt:*, briefing", tools: "" }),
      ".agents/chief.md": plainDef("chief", { tools: "say" }),
      ".agents/gm.md": standingDef("gm", { tools: "" }),
    },
    answers: byName(
      ["author", "chief", "gm"] as const,
      {
        author: [words("Never called on discarded turn.")],
        chief: [
          reply("Chief turn one."),
          call("say", { to: "@gm", text: "Rule on child turn T2.", wait: true }, "say-gm-t2"),
          reply("Chief got GM answer on T2."),
          call("say", { to: "@gm", text: "Off-path question for GM.", wait: true }, "say-gm-off"),
          reply("Chief recovered after off-path stop."),
        ],
        gm: [words("GM ruling for T2 with T1 context.")],
      },
      asked,
    ),
  });

  // Establish turn T1 and leave an unplaced passive item under T1 in @gm's inbox.
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  expect(await s.harness.live.tell(USER, CHAT, "@gm", "Background T1 ledger note.", { wake: false, turn: "t1" })).toBe("inbox");

  // Child turn T2 calls say({ to: "@gm", wait: true }); Pi batches [item_T1, item_T2] FIFO.
  const t2 = await s.turn(request("t2", { lead: "chief", parent: "t1" }));
  expect(t2.outcome).toMatchObject({ status: "released", reply: "Chief got GM answer on T2." });
  const gmReqs = asked.filter((r) => whose(r).includes("Fixture gm:"));
  expect(gmReqs).toHaveLength(1);
  expect(all(gmReqs[0]!)).toContain("Background T1 ledger note.");
  expect(all(gmReqs[0]!)).toContain("Rule on child turn T2.");
  const chiefAfterGm = asked.filter((r) => whose(r).includes("Fixture chief:")).at(-1)!;
  expect(all(chiefAfterGm)).toContain("GM ruling for T2 with T1 context.");

  // Discarded off-path turn on standing lead resolves wakeLead promptly as stopped (no hang, 0 calls).
  const offLead = await s.turn(request("t_off", { lead: "author" }));
  expect(offLead.outcome.status).toBe("stopped");
  expect(asked.filter((r) => whose(r).includes("Fixture author:"))).toHaveLength(0);

  // Discarded off-path say(wait: true) to @gm settles parked waiter promptly (no hang, 0 extra GM calls).
  const offChief = await s.turn(request("t_off", { lead: "chief" }));
  expect(offChief.outcome).toMatchObject({ status: "released", reply: "Chief recovered after off-path stop." });
  expect(asked.filter((r) => whose(r).includes("Fixture gm:"))).toHaveLength(1);
});

test("4.09 (c): full stopTurn halts turn-spawned offscreen job and disarms queued rph.said waking waves (while only: 'owed' spares offscreen jobs), and #playStandingLead exits immediately on halt", async () => {
  const offscreenGate = gate();
  const keeperGate = gate();
  const busyAuthorGate = gate();
  const asked: RecordedRequest[] = [];
  const s = await stage({
    durable: true,
    files: {
      ".agents/author.md": standingDef("author", { given: "prompt:*, briefing", tools: "say, job_start" }),
      ".agents/scout.md": plainDef("scout", { tools: "" }),
      ".agents/keeper.md": standingDef("keeper", { tools: "" }),
    },
    answers: byName(
      ["author", "scout", "keeper"] as const,
      {
        author: [
          call("job_start", { agent: "scout", brief: "Scout the northern cove.", for: "offscreen" }, "job-off"),
          call("say", { to: "@keeper", text: "Wave 1: hold the lighthouse.", wait: false }, "wave-1"),
          call("say", { to: "@keeper", text: "Wave 2: queued follow-up.", wait: false }, "wave-2"),
          call("say", { to: "@keeper", text: "Wave 3: second queued follow-up.", wait: false }, "wave-3"),
          reply("Turn one released while offscreen job and keeper waves run."),
          { pieces: [{ hold: busyAuthorGate }, { text: "Owner busy stretch finished." }] },
          words("Never reached on halted turn two."),
        ],
        scout: [{ pieces: [{ hold: offscreenGate }, { text: "Scout never finishes." }] }],
        keeper: [
          { pieces: [{ hold: keeperGate }, { text: "Wave 1 never finishes." }] },
          words("Wave 2 must never start."),
          words("Wave 3 must never start."),
        ],
      },
      asked,
    ),
  });

  // 1. Run t1: spawns an offscreen job + 3 waking waves to @keeper, then releases reply.
  const t1 = await s.turn(request("t1", { lead: "author" }));
  expect(t1.outcome).toMatchObject({ status: "released", reply: "Turn one released while offscreen job and keeper waves run." });
  await calling(s, "keeper", 1);
  await s.trace.seen((r) => r.event.kind === "call_started" && r.agent?.definition === "scout");
  const offscreenJob = (await s.harness.jobs.list({ user: USER, chat: CHAT })).jobs.find((j) => j.agent === "scout" && j.scope.turn === "t1");
  expect(offscreenJob).toBeDefined();
  expect(offscreenJob!.owed).not.toBe(true);

  // Stopping only owed work must leave the offscreen job running.
  await s.harness.live.stopTurn(USER, CHAT, "t1", { only: "owed" });
  expect((await s.harness.jobs.get(USER, offscreenJob!.id))?.state).toBe("running");

  // Full stopTurn halts the offscreen job AND stops @keeper + disarms waves 2 and 3.
  expect(await s.harness.live.stopTurn(USER, CHAT, "t1")).toBe(true);
  offscreenGate.open();
  keeperGate.open();
  const endedOffscreen = await jobOver(s, offscreenJob!.id);
  expect(endedOffscreen.state).toBe("cancelled");
  await s.trace.seen((r) => r.event.kind === "agent_ended" && r.agent?.key === "keeper" && r.event.status === "stopped");
  await s.clock.idle();
  // Zero follow-up stretches ran on @keeper after stopTurn, and @author was NOT woken by a said_failed notice!
  expect(asked.filter((r) => whose(r).includes("Fixture keeper:"))).toHaveLength(1);
  expect((await s.harness.sessions.stretches(USER, CHAT, "t1")).filter((st) => st.key === "keeper")).toHaveLength(1);
  await until(s, async () => (await s.harness.sessions.standing(USER, CHAT)).find((v) => v.key === "author")?.state === "idle");
  expect(asked.filter((r) => whose(r).includes("Fixture author:"))).toHaveLength(5);

  // 2. #playStandingLead halt race: make @author busy on an owner stretch, start t2 so wakeLead queues behind it,
  // then abort t2 while busyAuthorGate is still closed -> t2 must exit immediately as "stopped" without hanging!
  expect(await s.harness.live.tell(USER, CHAT, "@author", "Hold author busy.")).toBe("woken");
  await calling(s, "author", 6);
  const stopT2 = new AbortController();
  const t2Promise = s.turn(request("t2", { lead: "author", parent: "t1" }), new WatchedSink(s.clock), stopT2.signal);
  await until(s, async () => ((await s.harness.sessions.standing(USER, CHAT)).find((v) => v.key === "author")?.waiting.words ?? 0) >= 1);
  stopT2.abort();
  const t2 = await t2Promise;
  expect(t2.outcome.status).toBe("stopped");
  expect(busyAuthorGate.isOpen).toBe(false);

  // Release busyAuthorGate so the owner stretch finishes cleanly without running t2.
  busyAuthorGate.open();
  await until(s, async () => (await s.harness.sessions.standing(USER, CHAT)).find((v) => v.key === "author")?.state === "idle");
  expect(asked.filter((r) => whose(r).includes("Fixture author:"))).toHaveLength(6);
});

test("4.09 (d): stopSession aborts an active stretch, drains queued waking waves with zero follow-up stretches, and settles parked say(wait: true) callers", async () => {
  const k1 = gate();
  const asked: RecordedRequest[] = [];
  const s = await stage({
    durable: true,
    files: {
      ".agents/chief.md": plainDef("chief", { tools: "say" }),
      ".agents/keeper.md": standingDef("keeper", { tools: "" }),
    },
    answers: byName(
      ["chief", "keeper"] as const,
      {
        chief: [
          call("say", { to: "@keeper", text: "Third wave waited by chief.", wait: true }, "say-wait-k"),
          reply("Chief woke cleanly after keeper stop."),
        ],
        keeper: [
          { pieces: [{ hold: k1 }, { text: "First watch never finishes." }] },
          words("Queued wave must never run."),
        ],
      },
      asked,
    ),
  });

  // Start stretch 1 on @keeper and hold it in flight.
  expect(await s.harness.live.tell(USER, CHAT, "@keeper", "First watch.")).toBe("woken");
  await calling(s, "keeper", 1);

  // Queue a second waking wave (live.tell) AND a third waited waking wave (chief calling say(wait: true)).
  expect(await s.harness.live.tell(USER, CHAT, "@keeper", "Second wave queued.")).toBe("inbox");
  const chiefTurn = s.turn(request("t1", { lead: "chief" }));
  await s.trace.seen((r) => r.event.kind === "spoke" && r.event.to === "keeper");
  await until(s, async () => ((await s.harness.sessions.standing(USER, CHAT)).find((v) => v.key === "keeper")?.waiting.words ?? 0) >= 2);

  // Pressing Stop on @keeper must abort stretch 1, disarm both queued waves, and wake chief's parked say(wait: true)!
  expect(await s.harness.live.stopSession(USER, CHAT, "keeper")).toBe(true);
  k1.open();
  await s.trace.seen((r) => r.event.kind === "agent_ended" && r.agent?.key === "keeper" && r.event.status === "stopped");
  const chiefRes = await chiefTurn;
  expect(chiefRes.outcome).toMatchObject({ status: "released", reply: "Chief woke cleanly after keeper stop." });
  await s.clock.idle();

  // Zero follow-up stretches ran on @keeper, and chief received the stopped answer rather than wave 2!
  expect(asked.filter((r) => whose(r).includes("Fixture keeper:"))).toHaveLength(1);
  const chiefReqs = asked.filter((r) => whose(r).includes("Fixture chief:"));
  expect(all(chiefReqs.at(-1)!)).not.toContain("Queued wave must never run.");
  const keeperView = (await s.harness.sessions.standing(USER, CHAT)).find((v) => v.key === "keeper");
  expect(keeperView).toMatchObject({ key: "keeper", state: "idle", stretches: 1, last: { status: "stopped" } });
});

// ---------------------------------------------------------------- 1.2.2.4.10 regressions

test("4.10 (a): post-restart Jobs.#recover does not deadlock when a resumed standing job's given view calls jobs.list(), cleans up a pre-aborted rph.job as interrupted, and closes promptly", async () => {
  const dirGate = gate();
  const scoutGate = gate();
  const asked: RecordedRequest[] = [];
  let stageRef: Stage | undefined;
  let listedFromGiven = 0;

  const s = await stage({
    durable: true,
    files: {
      ".agents/director.md": standingDef("director", { given: "file:persistent-workspace/due.md", tools: "" }),
      ".agents/scout.md": plainDef("scout", { tools: "" }),
      "chats/wren-hale/lighthouse/persistent-workspace/due.md": "Fixture due list.",
    },
    filesPort: (inner) => ({
      ...inner,
      read: async (scope, path, options) => {
        if (path === "persistent-workspace/due.md" && stageRef !== undefined) {
          await stageRef.harness.jobs.list({ user: USER, chat: CHAT });
          listedFromGiven += 1;
        }
        return inner.read(scope, path, options);
      },
    }),
    answers: byName(
      ["director", "scout"] as const,
      {
        director: [
          { pieces: [{ hold: dirGate }, { text: "Director before restart." }] },
          words("Director finished after restart."),
        ],
        scout: [
          { pieces: [{ hold: scoutGate }, { text: "Scout never finishes." }] },
        ],
      },
      asked,
    ),
  });
  stageRef = s;

  // Start standing owed job on @director and plain job on scout; hold both in flight.
  const dirJob = await s.harness.jobs.owe(request("t1").scope, { agent: "director", brief: "Review due items." });
  if ("refused" in dirJob) throw new Error(`Refused: ${dirJob.refused}`);
  const scoutJob = await s.harness.jobs.start(request("t1").scope, { agent: "scout", brief: "Scout the cove." });
  if ("refused" in scoutJob) throw new Error(`Refused: ${scoutJob.refused}`);
  await calling(s, "director", 1);
  await s.trace.seen((r) => r.event.kind === "call_started" && r.agent?.definition === "scout");

  // Close the harness cleanly (leaving both jobs running in SQLite), then simulate `stopTurn`
  // aborting scout's owned `pi.generation` right before shutdown while leaving `rph.job` live.
  await s.harness.close();
  const dbPath = await s.env.durable!.file({ user: USER, chat: CHAT, session: scoutJob.scope.session });
  const seat = await Seat.open({
    file: dbPath,
    restartLimit: 5,
    progressMs: 100,
    persistWithinMs: 1000,
    synchronous: "normal",
    clock: s.clock,
    report: () => undefined,
    models: () => rigModels([s.model]),
  });
  try {
    const kept = await seat.harness.snapshot(JOBS, scoutJob.id, BACKGROUND_CONTEXT);
    expect(kept).toBeDefined();
    const inspection = await seat.harness.inspect(BACKGROUND_CONTEXT);
    const scoutGen = inspection.tasks.find(
      (t) => t.record.conversationId === (kept!.conversation as ConversationId) && t.record.kind === "pi.generation",
    );
    expect(scoutGen).toBeDefined();
    await seat.harness.abortTask(scoutGen!.record.id as TaskId, BACKGROUND_CONTEXT);
    await seat.harness.waitForTask(scoutGen!.record.id as TaskId, BACKGROUND_CONTEXT);
  } finally {
    // Also verifies `closeAnchors` prevents `Seat.close()` from hanging on an unregistered `rph.job`.
    await seat.close();
  }

  // Reopen the harness and trigger `jobs.list()`: must NOT deadlock even when `director`'s `given`
  // view calls `jobs.list()`, `director` finishes cleanly, and `scout` marks `"interrupted"`.
  await s.restart(true);
  dirGate.open();
  scoutGate.open();
  const listed = await s.harness.jobs.list({ user: USER, chat: CHAT });
  expect(listed.jobs.some((j) => j.id === dirJob.id)).toBe(true);
  await until(s, async () => (await s.harness.jobs.get(USER, dirJob.id))?.state === "done");
  expect(await s.harness.jobs.get(USER, dirJob.id)).toMatchObject({ state: "done", report: "Director finished after restart." });
  expect(await s.harness.jobs.get(USER, scoutJob.id)).toMatchObject({ state: "interrupted", stoppedBy: { by: "engine", reason: "restart" } });
  expect(listedFromGiven).toBeGreaterThanOrEqual(2);
  await s.harness.close();
});

test("4.10 (b): out-of-order parallel toolResults across restart and contiguous let_go + thinkingCrosses: false edits resume with 0 record-vs-work mismatches", async () => {
  // Part 1: Direct `editsOf` invariant — a contiguous span covering an earlier `rph.said` piece
  // let-go and an adjacent `pi.assistant` thinking strip keeps each message on its own entry.
  const u1: Message = { role: "user", content: "Piece 1 input.", timestamp: 1 };
  const a1: AssistantMessage = {
    role: "assistant",
    content: [{ type: "text", text: "Piece 1 answer." }],
    api: "faux",
    provider: "faux",
    model: "faux-1",
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "stop",
    timestamp: 2,
  };
  const a2WithThinking: AssistantMessage = {
    role: "assistant",
    content: [
      { type: "thinking", thinking: "Deep thought." },
      { type: "toolCall", id: "tc-next", name: "fast_read", arguments: {} },
    ],
    api: "faux",
    provider: "faux",
    model: "faux-1",
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "toolUse",
    timestamp: 3,
  };
  const a2Stripped: AssistantMessage = {
    ...a2WithThinking,
    content: [{ type: "toolCall", id: "tc-next", name: "fast_read", arguments: {} }],
  };
  const tr2: ToolResultMessage = {
    role: "toolResult",
    toolCallId: "tc-next",
    toolName: "fast_read",
    content: [{ type: "text", text: "Read ok." }],
    isError: false,
    timestamp: 4,
  };
  const letGoStub: Message = { role: "user", content: "[Let go: piece:t1]", timestamp: 5 };
  const e1 = 10 as EntryId;
  const e2 = 11 as EntryId;
  const e3 = 20 as EntryId;
  const e4 = 21 as EntryId;
  const laidMock: LaidRequest = {
    messages: [u1, a1, a2WithThinking, tr2],
    sources: [
      { entry: e1, message: u1 },
      { entry: e2, message: a1 },
      { entry: e3, message: a2WithThinking },
      { entry: e4, message: tr2 },
    ],
  };
  const viewMock = {
    entries: [{ id: e1 }, { id: e2 }, { id: e3 }, { id: e4 }] as never,
    contributions: [[u1], [a1], [a2WithThinking], [tr2]],
  };
  const placed = editsOf(viewMock, laidMock, [{ from: 0, to: 3, messages: [letGoStub, a2Stripped] }]);
  expect(placed.edits).toEqual([
    { target: e1, action: "replace", messages: [letGoStub] },
    { target: e2, action: "omit" },
    { target: e3, action: "replace", messages: [a2Stripped] },
  ]);

  // Part 2: End-to-end standing sessions — (i) out-of-order parallel toolResults (`call_01` commits
  // before `call_00`, cut across restart + new stretch on tip) and (ii) `thinkingCrosses: false`
  // with `window(let_go)` across restart both complete with 0 `record differs from the agent's work` errors.
  const slowDone = Promise.withResolvers<void>();
  const asked: RecordedRequest[] = [];
  const tools: Record<string, HostToolFixture> = {
    slow_read: {
      tier: "read",
      parallel: true,
      description: "Fixture slow parallel read.",
      run: async () => {
        await slowDone.promise;
        return { content: [{ type: "text", text: "Slow result." }] };
      },
    },
    fast_read: {
      tier: "read",
      parallel: true,
      description: "Fixture fast parallel read.",
      run: async () => ({ content: [{ type: "text", text: "Fast result." }] }),
    },
  };
  const s = await stage({
    durable: true,
    tools,
    files: {
      ".agents/clerk.md": standingDef("clerk", { tools: "slow_read, fast_read" }),
      ".agents/keeper.md":
        "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\nstanding: true\nsizes:\n  thinkingCrosses: false\ntools: [window, fast_read]\n---\nFixture keeper: you keep the log.\n",
    },
    answers: byName(
      ["clerk", "keeper"] as const,
      {
        clerk: [
          {
            pieces: [
              { call: "slow_read", args: {} as never, id: "call_00" },
              { call: "fast_read", args: {} as never, id: "call_01" },
            ],
          },
          words("Clerk second stretch finished cleanly."),
        ],
        keeper: [
          { pieces: [{ thinking: "Keeper piece 1 thought." }, { text: "Keeper piece 1 done." }] },
          { pieces: [{ thinking: "Keeper piece 2 thought." }, { call: "fast_read", args: {} as never, id: "k-read-1" }] },
          words("Keeper piece 2 finished."),
          call("window", { action: "let_go", name: "piece:t1" }, "k-let-go"),
          words("Keeper piece 3 after let_go."),
          words("Keeper piece 4 after restart."),
        ],
      },
      asked,
    ),
  });

  // (i) Start @clerk with parallel [call_00 (slow), call_01 (fast)]. Wait for call_01 to finish
  // while call_00 is still blocked, then restart so call_00's interrupted result lands after base.last.
  expect(await s.harness.live.tell(USER, CHAT, "@clerk", "Check both ledgers.", { turn: "t1" })).toBe("woken");
  await s.trace.seen((r) => r.event.kind === "tool_ended" && r.event.callId === "call_01");
  await s.clock.idle();
  await s.restart(true);
  slowDone.resolve();
  expect(await s.harness.live.tell(USER, CHAT, "@clerk", "Continue after restart.", { turn: "t2" })).toBe("woken");
  await until(s, () => asked.filter((r) => whose(r).includes("Fixture clerk:")).length >= 2);
  await until(s, async () => (await s.harness.sessions.standing(USER, CHAT)).find((v) => v.key === "clerk")?.state === "idle");
  const clerkReqs = asked.filter((r) => whose(r).includes("Fixture clerk:"));
  expect(clerkReqs.length).toBeGreaterThanOrEqual(2);
  expect(all(clerkReqs.at(-1)!)).toContain("Fast result.");
  expect(all(clerkReqs.at(-1)!)).toContain("Continue after restart.");

  // (ii) Run @keeper across 3 pieces with thinkingCrosses: false + window(let_go), then restart and run piece 4.
  const keeperCount = (): number => asked.filter((r) => whose(r).includes("Fixture keeper:")).length;
  expect(await s.harness.live.tell(USER, CHAT, "@keeper", "Piece one.", { turn: "t1" })).toBe("woken");
  await until(s, () => keeperCount() >= 1);
  await until(s, async () => (await s.harness.sessions.standing(USER, CHAT)).find((v) => v.key === "keeper")?.state === "idle");
  expect(await s.harness.live.tell(USER, CHAT, "@keeper", "Piece two.", { turn: "t2" })).toBe("woken");
  await until(s, () => keeperCount() >= 3);
  await until(s, async () => (await s.harness.sessions.standing(USER, CHAT)).find((v) => v.key === "keeper")?.state === "idle");
  expect(await s.harness.live.tell(USER, CHAT, "@keeper", "Piece three.", { turn: "t3" })).toBe("woken");
  await until(s, () => keeperCount() >= 5);
  await until(s, async () => (await s.harness.sessions.standing(USER, CHAT)).find((v) => v.key === "keeper")?.state === "idle");
  await s.restart(true);
  expect(await s.harness.live.tell(USER, CHAT, "@keeper", "Piece four after restart.", { turn: "t4" })).toBe("woken");
  await until(s, () => keeperCount() >= 6);
  await until(s, async () => (await s.harness.sessions.standing(USER, CHAT)).find((v) => v.key === "keeper")?.state === "idle");

  // Zero `record differs from the agent's work` errors across both sessions!
  expect(s.logged.filter((entry) => JSON.stringify(entry).includes("differs from the agent's work"))).toEqual([]);
  const keeperReqs = asked.filter((r) => whose(r).includes("Fixture keeper:"));
  expect(all(keeperReqs.at(-1)!)).toContain("Piece four after restart.");
});

test("4.10 (c): stopTurn delivers helper_failed and said_failed passively (wake: false) with 0 post-stop stretches spawned", async () => {
  const scoutGate = gate();
  const keeperGate = gate();
  const asked: RecordedRequest[] = [];
  const s = await stage({
    durable: true,
    files: {
      ".agents/author.md": standingDef("author", { given: "prompt:*, briefing", tools: "say" }),
      ".agents/director.md": standingDef("director", { tools: "say" }),
      ".agents/keeper.md": standingDef("keeper", { tools: "delegate" }),
      ".agents/scout.md": plainDef("scout", { tools: "" }),
    },
    answers: byName(
      ["author", "director", "keeper", "scout"] as const,
      {
        author: [
          call("say", { to: "@director", text: "Coordinate the watch.", wait: false }, "say-dir"),
          reply("Turn one released."),
        ],
        director: [
          call("say", { to: "@keeper", text: "Send a scout to the cove.", wait: false }, "say-keep"),
          words("Director handed off to keeper."),
          words("Director reads passive stop notice later."),
        ],
        keeper: [
          call("delegate", { agent: "scout", brief: "Watch the cove.", wait: false }, "del-scout"),
          { pieces: [{ hold: keeperGate }, { text: "Keeper never finishes." }] },
          words("Keeper reads passive helper stop notice later."),
        ],
        scout: [
          { pieces: [{ hold: scoutGate }, { text: "Scout never finishes." }] },
        ],
      },
      asked,
    ),
  });

  const t1 = await s.turn(request("t1", { lead: "author" }));
  expect(t1.outcome).toMatchObject({ status: "released", reply: "Turn one released." });
  // Wait for @director to finish and rest, @keeper to start its async helper and reach call 2, and scout to be in flight.
  await until(s, async () => (await s.harness.sessions.standing(USER, CHAT)).find((v) => v.key === "director")?.state === "idle");
  await until(s, () => asked.filter((r) => whose(r).includes("Fixture keeper:")).length >= 2);
  await s.trace.seen((r) => r.event.kind === "call_started" && r.agent?.definition === "scout");

  // Stop turn t1: aborts @keeper and its async helper scout; neither said_failed nor helper_failed may wake resting sessions!
  expect(await s.harness.live.stopTurn(USER, CHAT, "t1")).toBe(true);
  scoutGate.open();
  keeperGate.open();
  await s.trace.seen((r) => r.event.kind === "agent_ended" && r.agent?.key === "keeper" && r.event.status === "stopped");
  await s.clock.idle();
  await until(s, async () => {
    const views = await s.harness.sessions.standing(USER, CHAT);
    return views.find((v) => v.key === "keeper")?.state === "idle" && views.find((v) => v.key === "director")?.state === "idle";
  });

  // 0 post-stop stretches spawned on @director or @keeper!
  expect(asked.filter((r) => whose(r).includes("Fixture director:"))).toHaveLength(2);
  expect(asked.filter((r) => whose(r).includes("Fixture keeper:"))).toHaveLength(2);
  expect(asked.filter((r) => whose(r).includes("Fixture author:"))).toHaveLength(2);
});

test("4.10 (d): post-turn non-waiting say to a resting standing lead lands passively in inbox with 0 ghost stretches and is read at the next wakeLead turn", async () => {
  const keeperGate = gate();
  const asked: RecordedRequest[] = [];
  const s = await stage({
    durable: true,
    files: {
      ".agents/author.md": standingDef("author", { given: "prompt:*, briefing", tools: "say" }),
      ".agents/keeper.md": standingDef("keeper", { tools: "say" }),
    },
    answers: byName(
      ["author", "keeper"] as const,
      {
        author: [
          call("say", { to: "@keeper", text: "Log the tide after reply.", wait: false }, "say-k"),
          reply("Turn one reply released."),
          reply("Turn two reply after reading passive receipt."),
        ],
        keeper: [
          { pieces: [{ hold: keeperGate }, { call: "say", args: { to: "@author", text: "Recorded.", wait: false } as never, id: "say-back" }] },
          words("Keeper finished closing line."),
        ],
      },
      asked,
    ),
  });

  // Turn 1 releases and @author comes to rest while @keeper is still held behind keeperGate.
  const t1 = await s.turn(request("t1", { lead: "author" }));
  expect(t1.outcome).toMatchObject({ status: "released", reply: "Turn one reply released." });
  await until(s, async () => (await s.harness.sessions.standing(USER, CHAT)).find((v) => v.key === "author")?.state === "idle");
  await calling(s, "keeper", 1);

  // Release @keeper: it calls say({ to: "@author", text: "Recorded.", wait: false }) after turnEnded.
  keeperGate.open();
  await until(s, async () => (await s.harness.sessions.standing(USER, CHAT)).find((v) => v.key === "keeper")?.state === "idle");
  await s.clock.idle();

  // Zero ghost stretches on @author! Its call count is still 2 (from Turn 1 alone) and state is idle.
  expect(asked.filter((r) => whose(r).includes("Fixture author:"))).toHaveLength(2);
  const authorResting = (await s.harness.sessions.standing(USER, CHAT)).find((v) => v.key === "author");
  expect(authorResting).toMatchObject({ key: "author", state: "idle", stretches: 1 });

  // At Turn 2's wakeLead, @author reads "Recorded." passively from its inbox alongside Turn 2!
  const t2 = await s.turn(request("t2", { lead: "author", parent: "t1" }));
  expect(t2.outcome).toMatchObject({ status: "released", reply: "Turn two reply after reading passive receipt." });
  const authorReqs = asked.filter((r) => whose(r).includes("Fixture author:"));
  expect(authorReqs).toHaveLength(3);
  expect(all(authorReqs[2]!)).toContain("Recorded.");
});

// ---------------------------------------------------------------- 4.11 Swipe fork SAID_REPORTER, parked listen deadlock, standing-lead close & resume

test("4.11 (a): SAID_REPORTER reads settled.conversationId after a swipe forks @gm onto a new conversation so the full multi-kilobyte answer reaches @author", async () => {
  const bigRuling = `RULING_START: ${"Friday ledger verified in full detail across all harbor posts. ".repeat(70)}RULING_END`;
  expect(bigRuling.length).toBeGreaterThan(3600);
  const asked: RecordedRequest[] = [];
  const s = await stage({
    durable: true,
    files: {
      ".agents/author.md": standingDef("author", { given: "prompt:*, briefing", tools: "say" }),
      ".agents/gm.md": standingDef("gm", { tools: "" }),
    },
    answers: byName(
      ["author", "gm"] as const,
      {
        author: [
          call("say", { to: "@gm", text: "Check Thursday's order.", wait: true }, "say-t1"),
          reply("Turn one reply."),
          call("say", { to: "@gm", text: "Rule on Friday's order.", wait: true }, "say-t2"),
          reply("Swipe reply with full GM ruling."),
        ],
        gm: [
          words("Thursday ruling: lantern lit."),
          words(bigRuling),
        ],
      },
      asked,
    ),
  });

  // Turn 1 runs @author and @gm so @gm has an ended tip stretch on its initial conversation.
  const t1 = await s.turn(request("t1", { lead: "author" }));
  expect(t1.outcome).toMatchObject({ status: "released", reply: "Turn one reply." });
  await until(s, async () => {
    const views = await s.harness.sessions.standing(USER, CHAT);
    return views.find((v) => v.key === "author")?.state === "idle" && views.find((v) => v.key === "gm")?.state === "idle";
  });

  // Swipe Turn 1 (parent: null): @gm wakes on t2, forks off its pre-swipe conversation onto a new conversation, and replies with bigRuling.
  await s.harness.turnLeft(request("t1").scope);
  const t2 = await s.turn(request("t2", { lead: "author", parent: null }));
  expect(t2.outcome).toMatchObject({ status: "released", reply: "Swipe reply with full GM ruling." });

  // @author's second call on t2 (call index 3 overall) must receive @gm's COMPLETE multi-kilobyte ruling, never an empty "@gm answered:".
  const authorReqs = asked.filter((r) => whose(r).includes("Fixture author:"));
  expect(authorReqs).toHaveLength(4);
  const swipeAfterSay = all(authorReqs[3]!);
  expect(swipeAfterSay).toContain("RULING_START:");
  expect(swipeAfterSay).toContain("RULING_END");
  expect(swipeAfterSay).toContain(bigRuling);
});

test("4.11 (b): Pi Durable parked listen() tracks resting state and notifies peers so author listen({ from: ['@gm'] }) + co-writer listen({}) never deadlock", async () => {
  const coGate = gate();
  const asked: RecordedRequest[] = [];
  const s = await stage({
    durable: true,
    files: {
      ".agents/author.md": standingDef("author", { given: "prompt:*, briefing", tools: "say, listen" }),
      ".agents/gm.md": standingDef("gm", { tools: "say" }),
      ".agents/co-writer.md": standingDef("co-writer", { tools: "listen" }),
    },
    answers: byName(
      ["author", "gm", "co-writer"] as const,
      {
        author: [
          call("say", { to: "@gm", text: "Assess the scene and brief co-writer.", wait: true }, "say-gm"),
          call("listen", { from: ["@gm"] }, "author-listen"),
          reply("Triangle completed without deadlock."),
        ],
        gm: [
          call("say", { to: "@co-writer", text: "Draft side notes when ready.", wait: false }, "gm-to-co"),
          words("GM assessment complete."),
        ],
        "co-writer": [
          { pieces: [{ hold: coGate }, { call: "listen", args: {} as never, id: "co-listen" }] },
          words("Co-writer finished after listen_none."),
        ],
      },
      asked,
    ),
  });

  const t1Promise = s.turn(request("t1", { lead: "author" }));
  // Wait until @co-writer is in flight behind coGate AND @author has parked in Pi Durable listen({ from: ["@gm"] }).
  await calling(s, "co-writer", 1);
  await until(s, async () => {
    const views = await s.harness.sessions.standing(USER, CHAT);
    return views.find((v) => v.key === "author")?.state === "listening";
  });

  // Release @co-writer: it calls listen({}), sees @author is resting in parked listen, returns listen_none, finishes, and wakes @author!
  coGate.open();
  const t1 = await t1Promise;
  expect(t1.outcome).toMatchObject({ status: "released", reply: "Triangle completed without deadlock." });
  await until(s, async () => {
    const views = await s.harness.sessions.standing(USER, CHAT);
    return views.find((v) => v.key === "author")?.state === "idle" && views.find((v) => v.key === "co-writer")?.state === "idle";
  });
  expect(asked.filter((r) => whose(r).includes("Fixture author:"))).toHaveLength(3);
  expect(asked.filter((r) => whose(r).includes("Fixture co-writer:"))).toHaveLength(2);
});

test("4.11 (c): standing-lead open turn closes cleanly with 0 'Session is closed' errors, persists halted + parked: true, and resumes @gm and @author without replaying call 1", async () => {
  const gmGate = gate();
  const asked: RecordedRequest[] = [];
  const s = await stage({
    durable: true,
    files: {
      ".agents/author.md": standingDef("author", { given: "prompt:*, briefing", tools: "say" }),
      ".agents/gm.md": standingDef("gm", { tools: "" }),
    },
    answers: byName(
      ["author", "gm"] as const,
      {
        author: [
          call("say", { to: "@gm", text: "Check the harbor tide.", wait: true }, "say-gm-1"),
          reply("Harbor reply after resume: High tide at 19:00."),
        ],
        gm: [
          { pieces: [{ hold: gmGate }, { text: "GM cut off before finish." }] },
          words("High tide at 19:00."),
        ],
      },
      asked,
    ),
  });

  const t1Req = request("t1", { lead: "author" });
  const t1Promise = s.turn(t1Req);
  // Wait until @author has finished call 1 and parked in say(wait: true), and @gm is in flight behind gmGate.
  await calling(s, "gm", 1);
  await s.clock.idle();
  expect(asked.filter((r) => whose(r).includes("Fixture author:"))).toHaveLength(1);

  // Orderly harness close leaves both @author and @gm parked with 0 "Session is closed" error logs.
  await s.harness.close();
  const t1Closed = await t1Promise;
  expect(t1Closed.outcome).toMatchObject({ status: "failed", error: { code: "closed" } });
  expect(s.logged.filter((entry) => entry.level === "error" && JSON.stringify(entry).includes("Session is closed"))).toEqual([]);

  // Reopen the harness: Harness.resumable reports cause: "restart" and parked: true for the standing-lead turn!
  await s.restart(true);
  gmGate.open();
  const resumable = await s.harness.resumable(t1Req.scope);
  expect(resumable).toMatchObject({ scope: t1Req.scope, cause: "restart", parked: true });

  // Resume the turn via TurnRequest.resume: @gm finishes, @author receives the ruling without replaying call 1, and the turn releases!
  const t1Resumed = await s.turn({ ...t1Req, resume: {} });
  expect(t1Resumed.outcome).toMatchObject({ status: "released", reply: "Harbor reply after resume: High tide at 19:00." });

  // @author made only 2 calls total (call 1 before close, call 2 after resume — call 1 was NOT replayed!) and received @gm's answer.
  const authorReqs = asked.filter((r) => whose(r).includes("Fixture author:"));
  expect(authorReqs).toHaveLength(2);
  expect(all(authorReqs[1]!)).toContain("High tide at 19:00.");
  expect(await s.harness.resumable(t1Req.scope)).toBeUndefined();
});

test("4.15 (a): concurrent parked listen() across author (from) and co-writer (until helper) while a third peer and helper work produces zero HEARD_SIGNAL ping-pong", async () => {
  const gmGate = gate();
  const scoutGate = gate();
  const asked: RecordedRequest[] = [];
  let notifyCalls = 0;
  let liveSeat: Seat | undefined;
  const origNotifyHeard = Seat.prototype.notifyHeard;
  Seat.prototype.notifyHeard = function (options) {
    liveSeat = this;
    notifyCalls += 1;
    return origNotifyHeard.call(this, options);
  };

  try {
    const s = await stage({
      durable: true,
      files: {
        ".agents/author.md": standingDef("author", { given: "prompt:*, briefing", tools: "say, listen" }),
        ".agents/co-writer.md": standingDef("co-writer", { tools: "delegate, listen" }),
        ".agents/gm.md": standingDef("gm", { tools: "" }),
        ".agents/scout.md": plainDef("scout", { tools: "" }),
      },
      answers: byName(
        ["author", "co-writer", "gm", "scout"] as const,
        {
          author: [
            {
              pieces: [
                { call: "say", args: { to: "@co-writer", text: "Draft beat with scout.", wait: false } as never, id: "say-co" },
                { call: "say", args: { to: "@gm", text: "Rule on the storm.", wait: false } as never, id: "say-gm" },
              ],
            },
            call("listen", { from: ["@co-writer", "@gm"] }, "author-listen-1"),
            call("listen", { from: ["@co-writer", "@gm"] }, "author-listen-2"),
            reply("Both co-writer and gm notes incorporated."),
          ],
          "co-writer": [
            call("delegate", { agent: "scout", brief: "Survey the harbor.", wait: false }, "del-scout"),
            call("listen", { until: ["scout-1"] }, "co-listen-helper"),
            words("Co-writer beat ready."),
          ],
          gm: [{ pieces: [{ hold: gmGate }, { text: "Storm clears at dusk." }] }],
          scout: [{ pieces: [{ hold: scoutGate }, { text: "Harbor channel is clear." }] }],
        },
        asked,
      ),
    });

    const t1Promise = s.turn(request("t1", { lead: "author" }));
    // Wait until @gm and scout are both in flight AND both @author and @co-writer are parked in listen().
    await calling(s, "gm", 1);
    await s.trace.seen((r) => r.event.kind === "call_started" && r.agent?.definition === "scout");
    await until(s, async () => {
      const views = await s.harness.sessions.standing(USER, CHAT);
      return views.find((v) => v.key === "author")?.state === "listening" && views.find((v) => v.key === "co-writer")?.state === "listening";
    });
    await Bun.sleep(20);
    const notifyBeforeHold = notifyCalls;

    // Hold for 80ms while both @author and @co-writer are concurrently parked and @gm + scout are still working.
    await Bun.sleep(80);
    const notifyDuringHold = notifyCalls - notifyBeforeHold;
    expect(notifyDuringHold).toBe(0);
    expect(liveSeat).toBeDefined();

    // Inspect sleeping parked listen checkpoints directly on the seat: zero seq runaway (seq <= 2).
    const inspection = await liveSeat!.harness.inspect(BACKGROUND_CONTEXT);
    const sleepingListens = inspection.tasks
      .filter((t) => t.record.kind === "pi.tool" && t.record.state.status === "sleeping")
      .map((t) => (t.record.state.checkpoint as { phase?: unknown; checkpoint?: unknown } | undefined)?.checkpoint)
      .filter(isParkedListenCheckpoint);
    expect(sleepingListens).toHaveLength(2);
    for (const cp of sleepingListens) {
      expect(cp.seq).toBeLessThanOrEqual(2);
    }

    // Release scout first -> wakes @co-writer -> @co-writer finishes and speaks back to @author.
    scoutGate.open();
    await until(s, async () => (await s.harness.sessions.standing(USER, CHAT)).find((v) => v.key === "co-writer")?.state === "idle");

    // Release @gm -> finishes and speaks back to @author -> turn releases cleanly.
    gmGate.open();
    const t1 = await t1Promise;
    expect(t1.outcome).toMatchObject({ status: "released", reply: "Both co-writer and gm notes incorporated." });
    await until(s, async () => {
      const views = await s.harness.sessions.standing(USER, CHAT);
      return views.every((v) => v.state === "idle");
    });

    const coReqs = asked.filter((r) => whose(r).includes("Fixture co-writer:"));
    expect(coReqs).toHaveLength(3);
    expect(all(coReqs[2]!)).toContain("Harbor channel is clear.");
    const authorReqs = asked.filter((r) => whose(r).includes("Fixture author:"));
    expect(authorReqs).toHaveLength(4);
    expect(all(authorReqs[3]!)).toContain("Co-writer beat ready.");
    expect(all(authorReqs[3]!)).toContain("Storm clears at dusk.");
  } finally {
    Seat.prototype.notifyHeard = origNotifyHeard;
  }
});

test("4.15 (b): concurrent open listen() across two peers while a third peer works produces zero ping-pong, and two-peer mutual open listen() still breaks cleanly", async () => {
  const gmGate = gate();
  const asked: RecordedRequest[] = [];
  let notifyCalls = 0;
  let liveSeat: Seat | undefined;
  const origNotifyHeard = Seat.prototype.notifyHeard;
  Seat.prototype.notifyHeard = function (options) {
    liveSeat = this;
    notifyCalls += 1;
    return origNotifyHeard.call(this, options);
  };

  try {
    const s = await stage({
      durable: true,
      files: {
        ".agents/author.md": standingDef("author", { given: "prompt:*, briefing", tools: "say, listen" }),
        ".agents/co-writer.md": standingDef("co-writer", { tools: "listen" }),
        ".agents/gm.md": standingDef("gm", { tools: "" }),
      },
      answers: byName(
        ["author", "co-writer", "gm"] as const,
        {
          author: [
            {
              pieces: [
                { call: "say", args: { to: "@co-writer", text: "Stand by for notes.", wait: false } as never, id: "say-co" },
                { call: "say", args: { to: "@gm", text: "Check the harbor clock.", wait: false } as never, id: "say-gm" },
              ],
            },
            call("listen", { from: ["@co-writer", "@gm"] }, "author-open-listen"),
            reply("Clock checked without ping-pong."),
          ],
          "co-writer": [
            call("listen", {}, "co-open-listen"),
            words("Co-writer settled cleanly."),
          ],
          gm: [{ pieces: [{ hold: gmGate }, { text: "Harbor clock reads six." }] }],
        },
        asked,
      ),
    });

    const t1Promise = s.turn(request("t1", { lead: "author" }));
    await calling(s, "gm", 1);
    await until(s, async () => {
      const views = await s.harness.sessions.standing(USER, CHAT);
      return views.find((v) => v.key === "author")?.state === "listening" && views.find((v) => v.key === "co-writer")?.state === "listening";
    });
    await Bun.sleep(20);
    const notifyBeforeHold = notifyCalls;

    // Hold for 80ms while BOTH @author and @co-writer are in open listen() and @gm is mid-call.
    await Bun.sleep(80);
    expect(notifyCalls - notifyBeforeHold).toBe(0);
    expect(liveSeat).toBeDefined();

    const inspection = await liveSeat!.harness.inspect(BACKGROUND_CONTEXT);
    const sleepingListens = inspection.tasks
      .filter((t) => t.record.kind === "pi.tool" && t.record.state.status === "sleeping")
      .map((t) => (t.record.state.checkpoint as { phase?: unknown; checkpoint?: unknown } | undefined)?.checkpoint)
      .filter(isParkedListenCheckpoint);
    expect(sleepingListens).toHaveLength(2);
    for (const cp of sleepingListens) {
      expect(cp.seq).toBeLessThanOrEqual(2);
    }

    // Release @gm: @gm finishes, waking @author (who hears @gm and replies) and @co-writer (who sees no active peers and returns listen_none).
    gmGate.open();
    const t1 = await t1Promise;
    expect(t1.outcome).toMatchObject({ status: "released", reply: "Clock checked without ping-pong." });
    await until(s, async () => {
      const views = await s.harness.sessions.standing(USER, CHAT);
      return views.every((v) => v.state === "idle");
    });

    const authorReqs = asked.filter((r) => whose(r).includes("Fixture author:"));
    expect(authorReqs).toHaveLength(3);
    expect(all(authorReqs[2]!)).toContain("Harbor clock reads six.");
    expect(asked.filter((r) => whose(r).includes("Fixture co-writer:"))).toHaveLength(2);
  } finally {
    Seat.prototype.notifyHeard = origNotifyHeard;
  }
});

test("4.16: standing-session task helper routes @self locally via #reach, auto-downgrades say(@parent, wait: true), and exits helper-only / ancestor listen(until) without hanging", async () => {
  const sub1Gate = gate();
  const asked: RecordedRequest[] = [];
  const counts = { author: 0, coWriter: 0, helper1: 0, helper2: 0, helper3: 0 };

  const pickAnswer = (r: RecordedRequest): Answer => {
    asked.push(r);
    const system = whose(r);
    const firstUser = r.messages.find((m) => m.role === "user");
    const brief = firstUser === undefined ? "" : all({ ...r, messages: [firstUser] });
    if (system.includes("Fixture author:")) {
      const idx = counts.author++;
      if (idx === 0) return call("say", { to: "@co-writer", text: "Draft with helpers.", wait: true }, "say-co");
      if (idx === 1) return reply("Co-writer finished with helpers.");
      throw new Error(`Unexpected author call ${idx + 1}`);
    }
    if (brief.includes("Async sub")) {
      const idx = counts.helper3++;
      if (idx === 0) return { pieces: [{ hold: sub1Gate }, { text: "Async sub1 answer." }] };
      throw new Error(`Unexpected helper3 call ${idx + 1}`);
    }
    if (brief.includes("Sub-piece")) {
      const idx = counts.helper2++;
      if (idx === 0) return words("Sub-piece local answer.");
      throw new Error(`Unexpected helper2 call ${idx + 1}`);
    }
    if (brief.includes("Helper-1 task")) {
      const idx = counts.helper1++;
      if (idx === 0) return call("task", { pieces: [{ agent: "@co-writer", brief: "Sub-piece" }] }, "sub-sync");
      if (idx === 1) return call("say", { to: "@co-writer", text: "Side note from helper-1.", wait: true }, "say-parent");
      if (idx === 2) return call("task", { wait: false, pieces: [{ brief: "Async sub", name: "sub1" }] }, "sub-async");
      if (idx === 3) return call("listen", { until: ["sub1"] }, "listen-sub1");
      if (idx === 4) return call("listen", { until: ["sub1"] }, "listen-sub1-done");
      if (idx === 5) return call("listen", { until: ["@co-writer"] }, "listen-ancestor");
      if (idx === 6) return call("listen", {}, "listen-open");
      if (idx === 7) return words("Helper-1 all done.");
      throw new Error(`Unexpected helper1 call ${idx + 1}`);
    }
    const idx = counts.coWriter++;
    if (idx === 0) return call("task", { pieces: [{ brief: "Helper-1 task" }] }, "co-task-1");
    if (idx === 1) return words("Co-writer done.");
    throw new Error(`Unexpected co-writer call ${idx + 1}`);
  };
  const routeAnswer: Answer = (r) => {
    const picked = pickAnswer(r);
    return typeof picked === "function" ? picked(r) : picked;
  };

  const s = await stage({
    durable: true,
    files: {
      ".agents/author.md": standingDef("author", { given: "prompt:*, briefing", tools: "say, listen" }),
      ".agents/co-writer.md": standingDef("co-writer", { tools: "task, delegate, say, listen" }),
    },
    answers: Array(32).fill(routeAnswer),
  });

  const t1Promise = s.turn(request("t1", { lead: "author" }));
  // Wait until sub1 (co-writer-3) is in flight AND helper-1 has called listen({ until: ["sub1"] }).
  await s.trace.seen((r) => r.event.kind === "call_started" && r.agent?.id === "co-writer-3");
  await s.trace.seen((r) => r.event.kind === "tool_started" && r.agent?.id === "co-writer-1" && r.event.tool === "listen");
  await Bun.sleep(25);
  // Release sub1 -> helper-1's listen({ until: ["sub1"] }) wakes immediately even though @author and @co-writer are still open!
  sub1Gate.open();

  const t1 = await t1Promise;
  expect(t1.outcome).toMatchObject({ status: "released", reply: "Co-writer finished with helpers." });
  await until(s, async () => {
    const views = await s.harness.sessions.standing(USER, CHAT);
    return views.every((v) => v.state === "idle");
  });

  // co-writer-2 was spawned as a local task helper (NEVER routed to @co-writer's inbox).
  const startedHelpers = s.trace.of("agent_started").filter((r) => r.event.operation === "task");
  expect(startedHelpers.map((r) => r.agent?.id)).toEqual(["co-writer-1", "co-writer-2", "co-writer-3"]);
  // say(to: "@co-writer", wait: true) from helper-1 downgraded wait & wake to false without deadlocking or spawning a second @co-writer stretch.
  const helperSpoke = s.trace.of("spoke").find((r) => r.agent?.id === "co-writer-1" && r.event.to === "co-writer");
  expect(helperSpoke?.event).toMatchObject({ to: "co-writer", wait: false, wake: false });
  expect(counts.coWriter).toBe(2);
  expect(counts.helper1).toBe(8);
  expect(counts.helper2).toBe(1);
  expect(counts.helper3).toBe(1);

  // Verify helper-1 received sub-piece's local answer and sub1's async answer via listen({ until: ["sub1"] }).
  const helper1Reqs = asked.filter((r) => {
    const firstUser = r.messages.find((m) => m.role === "user");
    return firstUser !== undefined && all({ ...r, messages: [firstUser] }).includes("Helper-1 task");
  });
  expect(all(helper1Reqs[1]!)).toContain("Sub-piece local answer.");
  expect(all(helper1Reqs[4]!)).toContain("Async sub1 answer.");
});
