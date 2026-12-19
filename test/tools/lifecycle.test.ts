// PLAN §§3–4 W4. Invented Pi AI turns exercise Pi Durable's real tool
// intent, canonical daemon signals, task ownership, artifact and window edits.
import { test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import assert from "node:assert/strict";
import { createRegistry, defineSignal, defineTool, type Harness, type TaskId } from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage as reply, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { createHost, type Principal } from "@earendil-works/chord";
import { nodeCompression } from "@earendil-works/chord/compression";
import { SessionKind, SessionContract } from "rp-harness/contracts";
import { ApprovalSignal, QuestionSignal, openSessionWorker } from "../../src/daemon/workers/session-runtime.ts";
import { PendingApprovals, PendingQuestions, approvalDigest, createApprovalGateExtension, createAskUserTool, pendingViews } from "../../src/tools/room/gates.ts";
import { Artifacts } from "../../src/tools/room/workflow.ts";
import { DelegateTask } from "../../src/tools/delegate/tools.ts";
import { call, ctx, done, eventually, messages, output, session } from "./session.ts";

test("approval binds canonical arguments, blocks stale answers and removes cancelled prompts", async () => {
  let count = 0;
  const tool = defineTool({ name: "press", description: "invented", parameters: obj({ id: str() }),
    async execute() { count++; return { output: [{ type: "text", text: "pressed" }] }; } });
  const s = await session({ requiresApproval: call => call.name === "press" }, [{ name: "buttons", tools: [tool] }]);
  try {
    assert.equal(approvalDigest("x", { b: 2, a: { z: 0, y: 1 } }), approvalDigest("x", { a: { y: 1, z: 0 }, b: 2 }));
    const pending = async () => Object.values((await s.harness.snapshot(PendingApprovals, ctx))?.byTask ?? {})[0];
    for (const id of ["stale", "approved", "cancel"]) {
      const sub = await s.start(call("press", { id }), done);
      const p = await eventually(pending);
      assert.equal(p.digest, approvalDigest("press", { id }));
      const task = await eventually(async () => {
        const t = await s.harness.getTask(p.taskId as TaskId, ctx);
        return t?.state.status === "sleeping" ? t : undefined;
      });
      if (id === "cancel") await s.root.abort(ctx);
      else {
        assert.equal(count, 0);
        const digest = id === "stale" ? approvalDigest("press", { id: "another" }) : p.digest;
        assert.equal(await s.harness.signal(task.id, ApprovalSignal, p.key, { approved: true, digest }, ctx), "delivered");
      }
      await sub.wait(ctx);
      await s.root.waitForIdle(ctx);
      assert.equal(count, id === "stale" ? 0 : 1);
      assert.equal(await pending(), undefined);
      if (id === "stale") assert.match(await output(s.root, "press"), /did not match|digest_mismatch/);
    }
  } finally { await s.close(); }
});

test("ask_user parks, resumes from the worker's QuestionSignal and clears its card", async () => {
  const s = await session();
  try {
    const sub = await s.start(call("ask_user", { question: "Which?", choices: ["green", "blue"] }), done);
    const q = await eventually(async () => Object.values((await s.harness.snapshot(PendingQuestions, ctx))?.byTask ?? {})[0]);
    assert.deepEqual(q.choices, ["green", "blue"]);
    assert.equal(await s.harness.signal(q.taskId as TaskId, QuestionSignal, q.key, { answer: "blue" }, ctx), "delivered");
    assert.equal((await sub.wait(ctx)).status, "done");
    assert.deepEqual(JSON.parse(await output(s.root, "ask_user")), { answer: "blue" });
    assert.deepEqual((await s.harness.snapshot(PendingQuestions, ctx))?.byTask, {});
  } finally { await s.close(); }
});

test("a mounted Chord SessionContract follows both cards and answers with the canonical tokens", async () => {
  const dir = await mkdtemp(join(tmpdir(), "w4-worker-"));
  const start = { id: "invented", dbPath: join(dir, "session.sqlite"), dataDir: dir, faux: true };
  const faux = fauxProvider({ tokensPerSecond: 100000 });
  faux.setResponses([call("ask_user", { question: "Pick" }), done]);
  const models = createModels();
  models.setProvider(faux.provider);
  let harness: Harness;
  const worker = await openSessionWorker(start, ctx, {
    options(_, defaults) {
      const registry = createRegistry();
      for (const extension of defaults.registry.snapshot().installed()) registry.install(extension);
      registry.install({ name: "invented.ask", tools: [createAskUserTool()] });
      registry.install(createApprovalGateExtension({ harness: () => harness, requiresApproval: () => true }));
      return { ...defaults, models, registry };
    },
    session(runtime, self) {
      harness = runtime.harness;
      return pendingViews(harness, self);
    },
  });
  const host = createHost<Principal>({ address: SessionKind({ id: start.id }), compression: nodeCompression,
    principal: { kind: "worker", session: start.id }, onError: console.error });
  try {
    const loaded = await host.load([{ name: "rph.worker", facet: worker.facet }], ctx);
    assert.deepEqual(loaded.failed, []);
    const ref = await host.get(SessionContract, { id: start.id }, ctx);
    try {
      assert.deepEqual(ref.pendingApprovals.value, []);
      await ref.submit({ text: "sample" }, ctx);
      const p = await eventually(async () => ref.pendingApprovals.value[0]);
      assert(await ref.answerApproval({ taskId: p.taskId, key: p.key, digest: p.digest, approved: true }, ctx));
      const q = await eventually(async () => ref.pendingQuestions.value[0]);
      assert.equal(p.taskId, q.taskId);
      assert(await ref.answerQuestion({ taskId: q.taskId, key: q.key, answer: "chosen" }, ctx));
      const root = await harness!.root(ctx);
      await root.waitForIdle(ctx);
      assert.equal(JSON.parse(await output(root, "ask_user")).answer, "chosen");
      assert.deepEqual(ref.pendingQuestions.value, []);
      assert.deepEqual(ref.pendingApprovals.value, []);
    } finally { ref.release(); }
  } finally { await host.close(ctx); await worker.close(ctx); await rm(dir, { recursive: true }); }
});

test("SQLite reopen retains a pending question and wakes the original submission", async () => {
  const dir = await mkdtemp(join(tmpdir(), "w4-questions-"));
  const open = async () => session({}, [], await openNodeSqliteStorage(join(dir, "session.sqlite")));
  let s = await open();
  try {
    const sub = await s.start(call("ask_user", { question: "Which?" }));
    const question = await eventually(async () => {
      const q = Object.values((await s.harness.snapshot(PendingQuestions, ctx))?.byTask ?? {})[0];
      return q && (await s.harness.getTask(q.taskId as TaskId, ctx))?.state.status === "sleeping" ? q : undefined;
    });
    await s.close();
    s = await open();
    s.faux.setResponses([done]);
    const taskId = question.taskId as TaskId;
    assert.deepEqual((await s.harness.snapshot(PendingQuestions, ctx))?.byTask[taskId], question);
    assert.equal(await s.harness.signal(taskId, QuestionSignal, question.key, { answer: "saved" }, ctx), "delivered");
    assert.equal((await (await s.harness.submission(sub.id, ctx))?.wait(ctx))?.status, "done");
    assert.equal(JSON.parse(await output(s.root, "ask_user")).answer, "saved");
    assert.equal(s.faux.state.callCount, 1);
  } finally { await s.close(); await rm(dir, { recursive: true }); }
});

test("YAML requires a locked revision before yield and before selected calls", async () => {
  const yaml = "requiredArtifacts:\n  - id: page\n    kind: draft\n    mustLock: true";
  const s = await session({ workflow: { yaml, beforeTools: ["ask_user"] } });
  try {
    const id = "page";
    await s.run(done, call("ask_user", { question: "blocked" }),
      call("artifact_create", { id, kind: "draft", text: "first" }), done,
      call("artifact_revise", { id, revision: 1, text: "second" }),
      call("artifact_lock", { id, revision: 2 }), done);
    const index = await s.harness.snapshot(Artifacts, s.root.id, ctx);
    assert.deepEqual(index?.items["artifact:page"], { id, kind: "draft", revision: 2, locked: true });
    assert.equal((await messages(s.root)).filter(m => m.role === "user" &&
      /still incomplete|required_artifacts/.test(JSON.stringify(m.content))).length, 2);
    assert.equal(JSON.parse(await s.invoke("artifact_read", { id, revision: 1 })).text, "first");
    assert.equal(JSON.parse(await s.invoke("artifact_read", { id })).text, "second");
    assert.equal(JSON.parse(await s.invoke("artifact_revise", { id, revision: 2, text: "third" })).code, "locked");
    assert.equal(JSON.parse(await s.invoke("artifact_list", {})).items.length, 1);
  } finally { await s.close(); }
});

test("window omits, replaces, restores immutable contributions, and resets at handoff", async () => {
  const s = await session();
  try {
    const sub = await s.start(done);
    const first = await sub.wait(ctx);
    assert(first.status === "done" && first.entry);
    const entryIds = [first.entry];
    const initial = async () => (await s.root.context(ctx)).contributions[0];
    const original = await initial();
    await s.invoke("window", { action: "let_go", entryIds });
    assert.deepEqual(await initial(), []);
    await s.invoke("window", { action: "let_go", entryIds, text: "pointer" });
    assert.equal((await initial())[0].content, "pointer");
    await s.invoke("window", { action: "bring_back", entryIds });
    assert.deepEqual(await initial(), original);
    await (await s.start(call("window", { action: "handoff", text: "carried" }))).wait(ctx);
    const view = await s.root.context(ctx);
    assert.equal(view.head?.kind, "pi.reset");
    assert.equal(view.messages[0].content, "carried");
  } finally { await s.close(); }
});

test("window lists entries and rooms on {}, action list, open, and let_go/bring_back shorthands", async () => {
  const replyRoom = {
    id: "room:reply",
    members: ["lead"],
    parts: { draft: "Harbor light." },
    revision: 2,
    messageCount: 1,
  };
  const s = await session({
    listWindow: async () => ({ entries: [{ entryId: 1, omitted: false, tokens: 12 }], tokens: 12 }),
    room: {
      actorId: async () => "lead",
      say: async () => ({ id: 1, roomId: "room:reply", actorId: "lead", text: "", at: 1 }),
      listen: async () => undefined,
      listRooms: async () => [replyRoom],
      readRoom: async (_actor, name) => (name === "reply" || name === "room:reply" ? replyRoom : null),
    },
  });
  try {
    const sub = await s.start(done);
    const first = await sub.wait(ctx);
    assert(first.status === "done" && first.entry);

    const listedEmpty = JSON.parse(await s.invoke("window", {}));
    assert.equal(listedEmpty.tokens, 12);
    assert.equal(listedEmpty.entries.length, 1);
    assert.deepEqual(listedEmpty.rooms.map((r: { id: string }) => r.id), ["room:reply"]);

    const listedExplicit = JSON.parse(await s.invoke("window", { action: "list" }));
    assert.equal(listedExplicit.tokens, 12);

    const opened = JSON.parse(await s.invoke("window", { open: ["reply", "author/notebook"] }));
    assert.equal(opened.rooms[0].id, "room:reply");
    assert.equal(opened.rooms[0].parts.draft, "Harbor light.");
    assert.deepEqual(opened.rooms[1], { name: "author/notebook", exists: false });

    const letGoRes = JSON.parse(await s.invoke("window", { let_go: [`call:${first.entry}`] }));
    assert.equal(letGoRes.action, "let_go");
    assert.deepEqual(letGoRes.entryIds, [first.entry]);

    const bringBackRes = JSON.parse(await s.invoke("window", { bring_back: [String(first.entry)] }));
    assert.equal(bringBackRes.action, "bring_back");
    assert.deepEqual(bringBackRes.alreadyCarried, []);

    const alreadyRes = JSON.parse(await s.invoke("window", { action: "bring_back", entryIds: [1, 9999] }));
    assert.deepEqual(alreadyRes, { action: "bring_back", restored: [], alreadyCarried: [1] });
  } finally { await s.close(); }

  // Verify real session-runtime listWindow excludes pi.system/rph.window, adds self-describing fields,
  // and handles redundant bring_back without entry_retracted.
  const dir = await mkdtemp(join(tmpdir(), "w4-window-list-"));
  try {
    const start = {
      id: "win-list",
      dbPath: join(dir, "session.sqlite"),
      dataDir: dir,
      faux: [
        { calls: [{ name: "window", args: {} }] },
        { calls: [{ name: "window", args: { action: "bring_back", entryIds: Array.from({ length: 30 }, (_, i) => i + 1) } }] },
        "Done.",
      ],
    };
    const worker = await openSessionWorker(start, ctx);
    const host = createHost<Principal>({ address: SessionKind({ id: start.id }), principal: { kind: "worker" }, compression: nodeCompression, onError() {} });
    try {
      await host.load([{ name: "w", facet: worker.facet }], ctx);
      worker.resume();
      const ref = await host.get(SessionContract, { id: start.id }, ctx);
      try {
        await ref.submit({ text: "Check the harbor lantern." }, ctx);
        const results = await eventually(async () => {
          const page = await ref.entries({ limit: 40, order: "ascending" }, ctx);
          const outs = page.items.flatMap(e => e.model ?? []).filter(
            (m): m is Extract<typeof m, { role: "toolResult" }> => m.role === "toolResult" && m.toolName === "window",
          );
          return outs.length >= 2 ? outs : undefined;
        });
        const firstList = JSON.parse((results[0]!.content[0] as { text: string }).text) as {
          entries: Array<{ entryId: number; name: string; kind: string; role: string; state: string; inContext: boolean; preview?: string }>;
        };
        assert.ok(firstList.entries.length >= 1);
        assert.equal(firstList.entries.some(e => e.kind === "pi.system" || e.kind === "rph.window"), false);
        assert.equal(firstList.entries[0]!.state, "carried");
        assert.equal(firstList.entries[0]!.inContext, true);
        assert.match(firstList.entries[0]!.name, /^(?:turn|work|call):\d+$/);
        assert.match(firstList.entries[0]!.preview ?? "", /Check the harbor lantern/);

        const redundant = JSON.parse((results[1]!.content[0] as { text: string }).text) as {
          action: string; restored: number[]; alreadyCarried: number[];
        };
        assert.equal(results[1]!.isError, false);
        assert.equal(redundant.action, "bring_back");
        assert.deepEqual(redundant.restored, []);
        assert.ok(redundant.alreadyCarried.includes(firstList.entries[0]!.entryId));
      } finally {
        ref.release();
      }
    } finally {
      await host.close(ctx);
      await worker.close(ctx);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("foreground delegate owns a child until its SubmissionSettled answer", async () => {
  const s = await session();
  try {
    await s.run(call("delegate", { agent: "reader", role: "critic", prompt: "check" }), reply("child result"), done);
    const result = JSON.parse(await output(s.root, "delegate"));
    assert.equal(result.text, "child result");
    assert.equal(result.role, "critic");
    const child = await s.harness.commit(tx => tx.conversation(result.conversationId), ctx);
    assert.equal(child?.owner?.taskId, result.taskId);
  } finally { await s.close(); }
});

test("background delegate survives abort, accepts queued control, joins and stops", async () => {
  const s = await session();
  try {
    const ask = call("ask_user", { question: "park" });
    const sub = await s.start(call("delegate", { agent: "helper", prompt: "begin", background: true, wait: false }),
      ask, ask);
    const questions = async () => Object.values((await s.harness.snapshot(PendingQuestions, ctx))?.byTask ?? {});
    await eventually(async () => (await questions()).length === 2 ? true : undefined);
    const { taskId, conversationId } = JSON.parse(await output(s.root, "delegate"));
    await s.root.abort(ctx);
    assert.equal((await sub.wait(ctx)).status, "unanswered");
    await s.root.waitForIdle(ctx);
    const graph = await s.harness.observeTaskGraph({ advance() {}, end() {} }, ctx);
    const anchor = graph.value.tasks[taskId];
    graph.detach();
    assert.equal(anchor.kind, DelegateTask.definition.name);
    assert(anchor.background && anchor.conversations.includes(conversationId));
    assert.equal((await questions()).length, 1);
    for (const action of ["steer", "followUp"]) {
      assert(JSON.parse(await s.invoke("delegate_control", { taskId, action, text: action })).submissionId);
    }
    const join = await s.start(call("delegate_wait", { taskIds: [taskId], policy: "any" }), done);
    await eventually(async () => {
      const view = await s.harness.observeTaskGraph({ advance() {}, end() {} }, ctx);
      view.detach();
      return Object.values(view.value.tasks).find(t => t.state.status === "waiting" && t.state.on.includes(taskId));
    });
    await s.harness.abortTask(taskId, ctx);
    await join.wait(ctx);
    assert.equal(JSON.parse(await output(s.root, "delegate_wait")).settled[0].status, "aborted");

    // The restarted helper has its previous prompt. Route concurrently
    // scheduled faux calls by that identity rather than provider call order.
    const route = (context: { messages: { role: string; content: unknown }[] }) =>
      context.messages.some(m => m.role === "user" && m.content === "again") ? ask : done;
    await s.run(call("delegate_control", { taskId, action: "continue", text: "again" }), route, route);
    const next = JSON.parse(await output(s.root, "delegate_control"));
    assert.notEqual(next.taskId, taskId);
    await eventually(async () => (await questions())[0]);
    assert.equal(JSON.parse(await s.invoke("delegate_control", { taskId: next.taskId, action: "stop" })).status, "marked");
    const all = JSON.parse(await s.invoke("delegate_wait", { taskIds: [taskId, next.taskId], policy: "allSettled" }));
    assert.deepEqual(all.settled.map((t: { status: string }) => t.status), ["aborted", "aborted"]);
  } finally { await s.close(); }
});

test("a background join returns the child answer after queued follow-up settles", async () => {
  const s = await session();
  try {
    const route = (context: { messages: { role: string; content: unknown }[] }) =>
      context.messages.some(m => m.role === "user" && m.content === "begin")
        ? call("ask_user", { question: "park" }) : done;
    await s.run(call("delegate", { agent: "helper", prompt: "begin", background: true, wait: false }), route, route);
    const { taskId } = JSON.parse(await output(s.root, "delegate"));
    const q = await eventually(async () => Object.values((await s.harness.snapshot(PendingQuestions, ctx))?.byTask ?? {})[0]);
    await s.invoke("delegate_control", { taskId, action: "followUp", text: "extra" });
    s.faux.setResponses([reply("first reply"), reply("next reply")]);
    await s.harness.signal(q.taskId as TaskId, QuestionSignal, q.key, { answer: "ok" }, ctx);
    const settled = await s.harness.waitForTask(taskId, ctx);
    assert.equal(settled.state.outcome.status, "completed", JSON.stringify(settled));
    const joined = JSON.parse(await s.invoke("delegate_wait", { taskIds: [taskId] }));
    assert.equal(joined.settled[0].result.text, "next reply");
  } finally { await s.close(); }
});

test("room router keeps native Pi sleep keys and wake values", async () => {
  const speech = defineSignal({ name: "invented.speech", version: 1, schema: obj({ text: str() }) });
  const s = await session({ room: {
    async actorId() { return "lead"; },
    async say(actorId, { text }) { return { actorId, id: 1, roomId: "r", at: 1, text }; },
    async listen(_, api, ctx) {
      const heard = await api.readSignal(speech, "room", ctx);
      if (heard?.kind === "value") return { actorId: "guest", id: 2, roomId: "r", at: 2, text: heard.value.text };
      return { kind: "sleep", signals: [speech.key("room")] };
    },
  } });
  try {
    assert.equal(JSON.parse(await s.invoke("say", { to: "guest", text: "hello" })).text, "hello");
    const sub = await s.start(call("listen", {}), done);
    const waiting = await eventually(async () => {
      const view = await s.harness.observeTaskGraph({ advance() {}, end() {} }, ctx);
      view.detach();
      return Object.values(view.value.tasks).find(t => t.state.status === "sleeping");
    });
    await s.harness.signal(waiting.id, speech, "room", { text: "heard" }, ctx);
    await sub.wait(ctx);
    assert.equal(JSON.parse(await output(s.root, "listen")).text, "heard");
  } finally { await s.close(); }
});
