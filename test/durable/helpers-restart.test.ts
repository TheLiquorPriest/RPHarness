// Durable restart tests for Commit 5 (4.89): awaited helpers (`delegate`, multi-piece `task`
// including a `fork: true` piece, `agent_message` to a started sub-agent member, and a reading-tool
// `reader`) run as real Pi Durable child conversations whose caller tool call sleeps on
// `SubmissionSettled`. Each case kills the process mid-helper with SIGKILL (this file spawned with
// `HELPERS_CHILD` and `HELPERS_CASE`), reopens the database in a fresh process, resumes the turn,
// and asserts that the parked parent tool call wakes with the exact expected answer without
// re-running completed helpers and without leaking any Pi internal diagnostic strings to any model.
// Every name and text is invented.
import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { InboxDoc, type TaskId } from "@earendil-works/pi-durable";
import { HELPER_REPORTER } from "../../src/durable/helpers";
import { Seat } from "../../src/durable/seat";
import { Activity, SeatActivity } from "../../src/durable/activity";
import type { RecoveryResult } from "../../src/durable/recovery";
import type { TraceRecord } from "../../src/contract";
import { type Answer, type RecordedRequest, type Reply } from "../../src/testing/rig";
import { CHARACTER, CHAT, type HostToolFixture, request, type Stage, stageAt, textOf } from "../harness/support";
import { all, whose } from "../standing/support";

const CHIEF = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [delegate, task, agent_message, file_read, lamp_check]\n---\nFixture chief: you run the turn.\n";
const SCRIBE = "---\nname: scribe\ndescription: Fixture scribe.\nmodel: default\ntools: [ask_author, lamp_check]\n---\nFixture scribe: read what you are handed.\n";
const READER = "---\nname: reader\ndescription: Fixture reader.\nmodel: default\ntools: [lamp_check]\n---\nFixture reader: answer the question about what you were handed.\n";
const LAMP_NOTE = "Fixture log: the north lamp was lit at dusk by Keeper Wren.\n";
const FILES = {
  ".agents/chief.md": CHIEF,
  ".agents/scribe.md": SCRIBE,
  ".agents/reader.md": READER,
  [`chats/${CHARACTER}/${CHAT}/persistent-workspace/lamp.md`]: LAMP_NOTE,
};
const CONFIG = "tools:\n  reader: reader\n";

const REPLY = "<reply>Fixture reply: the lamp is lit.</reply>";
const DELEGATE_BEFORE = "Fixture scribe: checking the wick before restart.";
const DELEGATE_DONE = "Fixture scribe: the wick is sound.";
const TASK_A = "Fixture scribe: the log is read.";
const FORK_BEFORE = "Fixture fork: checking the chart before restart.";
const FORK_DONE = "Fixture fork: the chart matches the log.";
const MSG_QUESTION = "Fixture question: should I log the fog bell too?";
const MSG_BEFORE = "Fixture scribe: checking the bell before restart.";
const MSG_DONE = "Fixture scribe: the fog bell is logged.";
const READER_BEFORE = "Fixture reader: verifying the dusk entry before restart.";
const READER_DONE = "Fixture reader: Keeper Wren lit the north lamp at dusk.";
const LIT = "Fixture: the lamp is lit.";

const FORBIDDEN_PI_TEXT = [
  "<harness>",
  "Tool result unavailable:",
  "Updated system prompt section",
  "Removed system prompt section",
  "was interrupted and may have partially run",
  "was parked: its caller ended with a restart",
];

type Whom = "chief" | "scribe" | "reader";
type Case = "delegate" | "task-fork" | "agent-message" | "reader";

function who(r: RecordedRequest): Whom {
  const system = whose(r);
  if (system.includes("Fixture scribe:")) return "scribe";
  if (system.includes("Fixture reader:")) return "reader";
  return "chief";
}

function resultOf(r: RecordedRequest, id: string): string {
  return r.messages
    .filter((message) => message.role === "toolResult" && message.toolCallId === id)
    .map((message) => textOf(message))
    .join("\n");
}

function assertNoPiLeak(requests: readonly RecordedRequest[]): void {
  for (const req of requests) {
    const body = all(req);
    for (const forbidden of FORBIDDEN_PI_TEXT) {
      expect(body).not.toContain(forbidden);
    }
  }
}

const HANGS: HostToolFixture = { tier: "read", description: "Fixture: checks the lamp.", run: () => new Promise(() => undefined) };
const CHECKS: HostToolFixture = { tier: "read", description: "Fixture: checks the lamp.", run: async () => ({ content: [{ type: "text", text: LIT }] }) };

function calling(definition: string, tool: string): (record: TraceRecord) => boolean {
  return (record) => record.event.kind === "tool_started" && record.event.tool === tool && record.agent?.definition === definition;
}

async function child(name: Case, dir: string): Promise<void> {
  const counts: Record<Whom, number> = { chief: 0, scribe: 0, reader: 0 };
  const answer: Answer = (r): Reply => {
    const whom = who(r);
    const n = (counts[whom] += 1);
    switch (name) {
      case "delegate":
        if (whom === "scribe") return { pieces: [{ text: DELEGATE_BEFORE }, { call: "lamp_check", args: {}, id: "l-del" }] };
        return { pieces: [{ call: "delegate", args: { agent: "scribe", brief: "Fixture brief: check the wick." }, id: "d-1" }] };
      case "task-fork":
        if (whom === "scribe") return { pieces: [{ text: TASK_A }] };
        // `chief` itself runs once to invoke `task`, then its `fork: true` piece shares `chief`'s system prompt and sees the fork brief.
        if (all(r).includes("Fixture brief: check the chart.")) {
          return { pieces: [{ text: FORK_BEFORE }, { call: "lamp_check", args: {}, id: "l-fork" }] };
        }
        return {
          pieces: [
            {
              call: "task",
              args: {
                pieces: [
                  { agent: "scribe", brief: "Fixture brief: read the log.", name: "log" },
                  { fork: true, brief: "Fixture brief: check the chart.", name: "chart" },
                ],
              },
              id: "k-1",
            },
          ],
        };
      case "agent-message":
        if (whom === "scribe") {
          if (n === 1) return { pieces: [{ call: "ask_author", args: { question: MSG_QUESTION, searched: "Fixture: the bell tower." }, id: "a-1" }] };
          return { pieces: [{ text: MSG_BEFORE }, { call: "lamp_check", args: {}, id: "l-msg" }] };
        }
        if (n === 1) return { pieces: [{ call: "delegate", args: { agent: "scribe", brief: "Fixture brief: log the lamps." }, id: "d-1" }] };
        return { pieces: [{ call: "agent_message", args: { agent: "scribe-1", message: "Fixture follow-up: yes, log the fog bell." }, id: "m-1" }] };
      case "reader":
        if (whom === "reader") return { pieces: [{ text: READER_BEFORE }, { call: "lamp_check", args: {}, id: "l-read" }] };
        return { pieces: [{ call: "file_read", args: { path: "persistent-workspace/lamp.md", question: "Fixture question: who lit the north lamp and when?" }, id: "r-1" }] };
    }
  };
  const s = await stageAt(dir, { durable: true, config: CONFIG, files: FILES, tools: { lamp_check: HANGS }, answers: Array(16).fill(answer) });
  const ready = (): void => void process.stdout.write("ready\n");
  void s.turn(request("t1", { lead: "chief" }));
  switch (name) {
    case "delegate":
      await s.trace.seen(calling("scribe", "lamp_check"));
      return ready();
    case "task-fork":
      await s.trace.seen((record) => record.event.kind === "agent_ended" && record.agent?.definition === "scribe");
      await s.trace.seen((record) => record.event.kind === "tool_started" && record.event.tool === "lamp_check" && record.agent?.definition === "chief" && record.agent.parent !== undefined);
      return ready();
    case "agent-message":
      await s.trace.seen((record) => record.event.kind === "tool_started" && record.event.tool === "agent_message");
      await s.trace.seen(calling("scribe", "lamp_check"));
      return ready();
    case "reader":
      await s.trace.seen(calling("reader", "lamp_check"));
      return ready();
  }
}

if (process.env.HELPERS_CHILD !== undefined) {
  await child(process.env.HELPERS_CASE as Case, process.env.HELPERS_CHILD);
} else {
  test("only the owned sleeper with a proved settlement wakes, and the same task number in another store stays asleep", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rph-helper-proof-"));
    const ledger = new Activity("fixture", () => "ready");
    const scope = { host: "fixture", user: "reader", principal: "reader", generation: "1",
      grant: { space: "fixture", id: "grant", kind: "grant", rev: "1", digest: "d" } };
    const results: RecoveryResult[] = [];
    let access: "held" | "owned" | "unknown" = "held";
    const open = (file: string, readOnly = false) => Seat.open({
      file: join(dir, file), readOnly, restartLimit: 5, progressMs: 100, persistWithinMs: 100,
      activity: new SeatActivity(ledger, scope.user), report() {},
      recovery: { check: () => access, report: (_, result) => results.push(result) },
    });
    const seed = async (file: string, saved: boolean) => {
      const seat = await open(file);
      try {
        const callerConversation = await seat.conversation("starter", seat.own);
        const caller = (await seat.harness.conversation(callerConversation, seat.own))!;
        const slept = Promise.withResolvers<TaskId>();
        const watch = seat.harness.observeCommits({
          advance: ({ changes }) => {
            for (const change of changes) if (change.type === "task" && change.value.kind === "rph.helper" &&
              change.value.state.status === "sleeping") slept.resolve(change.value.id);
          }, end() {},
        });
        const { reporter, child } = await caller.commit(async tx => {
          const reporter = await tx.createTask(HELPER_REPORTER, {
            callerConversation, callerKey: "starter", caller: { id: "starter", definition: "starter" },
            session: "s", turn: "t", callId: "lantern", tool: "task", parent: { agent: "starter", run: "r", call: "lantern" },
            agent: { id: "scribe", definition: "scribe" }, helperSession: "h", level: 1, kept: false, task: "fixture",
            operation: "task", signalKey: "helper:0", requestId: "fixture", answerLine: "", failedTemplate: "", wakeStarter: false,
          }, { ownership: { kind: "conversation" }, background: true, abandonOnRestart: false });
          const child = await tx.createConversation({ ownership: { kind: "task", taskId: reporter } });
          return { reporter, child };
        }, seat.own);
        seat.harness.resume();
        expect(await slept.promise).toBe(reporter);
        watch.detach();
        if (saved) {
          await seat.harness.commit(async tx => {
            const answer = await tx.appendEntry(child.id, { kind: "pi.assistant", model: [fauxAssistantMessage("Fixture lamp lit.")] });
            await tx.createSubmission({ conversationId: child.id, type: "continue", status: "done", answer: answer.id, requestId: "fixture" });
          }, seat.own);
        } else {
          await seat.give(child.id, { role: "user", content: "Fixture", timestamp: 1 }, seat.own);
        }
        expect(ledger.snapshot(scope).state).toBe("idle");
        return { callerConversation, reporter };
      } finally { await seat.close(); }
    };
    try {
      await expect(open("missing.sqlite", true)).rejects.toThrow();
      expect(ledger.snapshot(scope).state).toBe("idle");
      const a = await seed("one.sqlite", true);
      const b = await seed("two.sqlite", false);
      expect(a.reporter).toBe(b.reporter);
      for (const readOnly of [true, false]) {
        const seat = await open("one.sqlite", readOnly);
        try {
          expect((await seat.harness.getTask(a.reporter, seat.own))?.state.status).toBe("sleeping");
          expect(ledger.snapshot(scope).state).toBe("idle");
          expect(results).toEqual(readOnly ? [] : ["held"]);
        } finally { await seat.close(); }
      }
      access = "owned";
      for (let i = 0; i < 2; i++) {
        const seat = await open("one.sqlite");
        try {
          expect((await seat.harness.waitForTask(a.reporter, seat.own)).state.outcome.status).toBe("completed");
          const inbox = await seat.harness.snapshot(InboxDoc, a.callerConversation, seat.own);
          expect(inbox?.items).toHaveLength(1);
          expect(JSON.stringify(inbox?.items)).toContain("Fixture lamp lit.");
        } finally { await seat.close(); }
      }
      expect(results).toEqual(["held", "saved"]);
      const other = await open("two.sqlite");
      try {
        expect(results.at(-1)).toBe("pending");
        expect((await other.harness.getTask(b.reporter, other.own))?.state.status).toBe("sleeping");
      } finally { await other.close(); }
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  async function crashed(name: Case): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), `rph-helpers-${name}-`));
    const proc = Bun.spawn([process.execPath, import.meta.path], {
      env: { ...process.env, HELPERS_CHILD: dir, HELPERS_CASE: name },
      stdout: "pipe",
      stderr: "inherit",
    });
    const reader = proc.stdout.getReader();
    let heard = "";
    while (!heard.includes("ready")) {
      const { value, done } = await reader.read();
      if (done) break;
      heard += new TextDecoder().decode(value);
    }
    proc.kill(9);
    await proc.exited;
    expect(heard).toContain("ready");
    return dir;
  }

  async function after(name: Case, answers: (whom: Whom, n: number, r: RecordedRequest) => Reply): Promise<{ s: Stage; asked: Record<Whom, RecordedRequest[]> }> {
    const dir = await crashed(name);
    const asked: Record<Whom, RecordedRequest[]> = { chief: [], scribe: [], reader: [] };
    const answer: Answer = (r): Reply => {
      const whom = who(r);
      asked[whom].push(r);
      return answers(whom, asked[whom].length, r);
    };
    const s = await stageAt(dir, { durable: true, config: CONFIG, files: FILES, tools: { lamp_check: CHECKS }, answers: Array(16).fill(answer) });
    return { s, asked };
  }

  test("delegate killed mid-helper wakes the parked parent call across a restart with the helper's answer and zero Pi leaks", async () => {
    const { s, asked } = await after("delegate", (whom) => ({ pieces: [{ text: whom === "scribe" ? DELEGATE_DONE : REPLY }] }));
    try {
      const { outcome } = await s.turn(request("t1", { lead: "chief", resume: {} }));
      expect(outcome.status).toBe("released");
      expect(asked.scribe).toHaveLength(1);
      // The scribe resumed from its own work before the kill (not started from scratch).
      expect(all(asked.scribe[0]!)).toContain(DELEGATE_BEFORE);
      expect(asked.chief).toHaveLength(1);
      expect(resultOf(asked.chief[0]!, "d-1")).toContain(DELEGATE_DONE);
      assertNoPiLeak([...asked.scribe, ...asked.chief]);
    } finally {
      await s.close();
    }
  });

  test("multi-piece task with a fork piece killed mid-fork wakes the parked parent call without re-running the completed piece", async () => {
    const { s, asked } = await after("task-fork", (whom, _n, r) => {
      if (whom === "chief" && all(r).includes("Fixture brief: check the chart.") && !all(r).includes(FORK_DONE)) {
        return { pieces: [{ text: FORK_DONE }] };
      }
      return { pieces: [{ text: REPLY }] };
    });
    try {
      const { outcome } = await s.turn(request("t1", { lead: "chief", resume: {} }));
      expect(outcome.status).toBe("released");
      // The completed scribe piece must never run again after restart.
      expect(asked.scribe).toHaveLength(0);
      // One request for the resumed fork piece, then one request for the woken lead.
      expect(asked.chief).toHaveLength(2);
      expect(all(asked.chief[0]!)).toContain(FORK_BEFORE);
      const taskResult = resultOf(asked.chief[1]!, "k-1");
      expect(taskResult).toContain(TASK_A);
      expect(taskResult).toContain(FORK_DONE);
      assertNoPiLeak(asked.chief);
    } finally {
      await s.close();
    }
  });

  test("agent_message to a started sub-agent member killed mid-continuation wakes the parked parent call across a restart", async () => {
    const { s, asked } = await after("agent-message", (whom) => ({ pieces: [{ text: whom === "scribe" ? MSG_DONE : REPLY }] }));
    try {
      const { outcome } = await s.turn(request("t1", { lead: "chief", resume: {} }));
      expect(outcome.status).toBe("released");
      expect(asked.scribe).toHaveLength(1);
      // The scribe kept both its prior delegate stretch and the continuation message before the kill.
      expect(all(asked.scribe[0]!)).toContain("Fixture follow-up: yes, log the fog bell.");
      expect(all(asked.scribe[0]!)).toContain(MSG_BEFORE);
      expect(asked.chief).toHaveLength(1);
      expect(resultOf(asked.chief[0]!, "m-1")).toContain(MSG_DONE);
      assertNoPiLeak([...asked.scribe, ...asked.chief]);
    } finally {
      await s.close();
    }
  });

  test("reading-tool reader (file_read with question) killed mid-reader wakes the parked parent call across a restart", async () => {
    const { s, asked } = await after("reader", (whom) => ({ pieces: [{ text: whom === "reader" ? READER_DONE : REPLY }] }));
    try {
      const { outcome } = await s.turn(request("t1", { lead: "chief", resume: {} }));
      expect(outcome.status).toBe("released");
      expect(asked.reader).toHaveLength(1);
      expect(all(asked.reader[0]!)).toContain(READER_BEFORE);
      expect(asked.chief).toHaveLength(1);
      expect(resultOf(asked.chief[0]!, "r-1")).toContain(READER_DONE);
      assertNoPiLeak([...asked.reader, ...asked.chief]);
    } finally {
      await s.close();
    }
  });
}
