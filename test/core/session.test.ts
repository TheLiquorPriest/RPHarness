// PLAN §3. Invented scenes, branches, room traffic and delegation on Pi Durable.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { defineExtension, defineTool, type Conversation, type Harness } from "@earendil-works/pi-durable";
import { obj } from "@earendil-works/pi-schema";
import { Actors, RoomInbox, RoomSpeechSignal, Todo, Workflow, type RoomEngine, type CoreSession } from "../../src/core/index.ts";
import { ctx, seat, until } from "./session.ts";

const transcript = async (conversation: Conversation) => JSON.stringify((await conversation.context(ctx)).messages);

test("native forks inherit the selected entry and asOf state, with independent standing stretches", async () => {
  const session = await seat({ actors: [{ id: "bard", standing: true }] });
  try {
    const { actors, harness } = session;
    const bard = (await actors.find("bard", ctx))!;
    const record = (value: string) => bard.commit(async tx => {
      (await tx.doc(Todo, bard.id)).work = value;
      (await tx.doc(Workflow, bard.id)).chosen = value;
      return tx.appendEntry(bard.id, { kind: "test.line", model: [{ role: "user", content: value, timestamp: 0 }] });
    }, ctx);
    const first = await record("first");
    await actors.stretch("bard", ctx);
    await record("later");
    const branch = await actors.fork(bard, first.id, ctx);
    const inherited = (await branch.context(ctx)).entries;
    assert.equal(inherited.length, 1);
    assert.equal(inherited[0].id, first.id);
    assert.equal(inherited[0].conversationId, bard.id);
    assert.equal((await harness.snapshot(Todo, branch.id, ctx))?.work, "first");
    assert.equal((await harness.snapshot(Workflow, branch.id, ctx))?.chosen, "first");
    assert.equal((await harness.snapshot(Workflow, bard.id, ctx))?.chosen, "later");
    assert.equal((await actors.stretch("bard", ctx)).kind, "rph.stretch");
    assert.equal(Object.keys((await harness.snapshot(Actors, ctx))!.byId).length, 2);
  } finally { await session.close(); }
});

test("private knots keep speech and parts from nonmembers, passive delivery writes and active speech runs", async () => {
  const session = await seat({ attachments: { doorTokens: 1 } });
  try {
    const { rooms, actors, root, harness, faux } = session;
    const knot = "play/harbor/lead+bard";
    for (const who of ["lead", "bard", "guard"]) await rooms.addMember("play/harbor", who, ctx);
    for (const who of ["lead", "bard"]) await rooms.addMember(knot, who, ctx);
    const bard = (await actors.find("bard", ctx))!, guard = (await actors.find("guard", ctx))!;
    await assert.rejects(rooms.addMember(knot, "guard", ctx), /room_member_required/);
    await assert.rejects(rooms.say("lead", { room: knot, to: "guard", text: "private" }, ctx));
    await assert.rejects(rooms.messages(knot, "guard", ctx));
    assert.equal(await rooms.updatePart(knot, "bard", "outline", "plan", 2, ctx), true);
    assert.equal(await rooms.updatePart(knot, "lead", "reply", "draft", 3, ctx), true);
    assert.equal(await rooms.updatePart(knot, "lead", "reply", "stale", 3, ctx), false);
    assert.equal(await rooms.updatePart(knot, "lead", "reply", "revision", 4, ctx), true);
    assert.equal(await rooms.partAt(knot, "bard", "reply", 4, ctx), "draft");
    await assert.rejects(rooms.partAt(knot, "guard", "reply", 4, ctx));
    await rooms.say("lead", { room: knot, to: "*", text: "private", wake: false,
      attach: [{ name: "index", text: "unread prose" }, { name: "denied", text: "forbidden", unreached: true }] }, ctx);
    assert.match(await transcript(bard), /private.*reference.*missing/);
    assert.doesNotMatch(await transcript(bard), /unread prose|forbidden/);
    assert.equal((await harness.snapshot(RoomInbox, "actor:" + bard.id, ctx))?.received, 1);
    assert.equal(faux.state.callCount, 0);
    faux.setResponses([fauxAssistantMessage("heard")]);
    await rooms.say("lead", { room: knot, to: "bard", text: "go", urgent: true }, ctx);
    await bard.waitForIdle(ctx);
    assert.match(await transcript(bard), /go.*heard/);
    assert.equal(faux.state.callCount, 1);
    assert.equal(await transcript(guard), "[]");
    assert.equal(await transcript(root), "[]");
    assert.equal((await rooms.messages(knot, "lead", ctx, undefined, 1))[0].text, "go");
    await rooms.say("bard", { to: "lead", text: "direct", wake: false }, ctx);
    assert.match(await transcript(root), /direct/);
    assert.equal(await transcript(guard), "[]");
  } finally { await session.close(); }
});

async function parked(harness: Harness, signal: string) {
  return (await harness.inspect(ctx)).tasks.some(({ record }) => record.state.status === "sleeping" &&
    record.state.signals?.some(s => s.signal === signal));
}

test("listen sleeps through reopen and a different sender, then wakes on RoomSpeechSignal", async () => {
  let engine: RoomEngine;
  const listen = defineTool({ name: "listen", description: "listen", parameters: obj({}), replay: "safe",
    async execute(_, api, context) {
      const result = await engine.listen({ room: "play/mist", from: "bard" }, api, context);
      if (result && "kind" in result) return result;
      return { output: [{ type: "text", text: result?.text ?? "" }] };
    },
  });
  const session = await seat({ extensions: [defineExtension({ name: "test", tools: [listen] })] });
  try {
    engine = session.rooms;
    for (const actor of ["lead", "bard", "guard"]) await engine.addMember("play/mist", actor, ctx);
    session.faux.setResponses([fauxAssistantMessage(fauxToolCall("listen", {}), { stopReason: "toolUse" }),
      fauxAssistantMessage("awake")]);
    const input = await session.root.submit({ type: "input", content: "wait" }, ctx);
    await until(() => parked(session.harness, RoomSpeechSignal.name));
    const reopened = await session.reopen();
    engine = reopened.rooms;
    await engine.say("guard", { room: "play/mist", to: "lead", text: "other", wake: false }, ctx);
    assert.ok(await parked(reopened.harness, RoomSpeechSignal.name));
    await engine.say("bard", { room: "play/mist", to: "lead", text: "arrival", wake: false }, ctx);
    await until(async () => (await (await reopened.harness.submission(input.id, ctx))!.status(ctx)).status === "done");
    assert.match(await transcript(reopened.root), /arrival.*awake/);
  } finally { await session.close(); }
});

test("foreground delegation drains on parent abort, a background submission survives and resumes", async () => {
  const session = await seat();
  try {
    const { delegation, root, harness, faux } = session;
    let release!: () => void;
    const gate = new Promise<void>(done => { release = done; });
    faux.setResponses([0, 1].map(() => async () => {
      await gate;
      return fauxAssistantMessage("finished");
    }));
    const fg = await delegation.start(root, { agent: "editor", text: "read" }, ctx);
    const bg = await delegation.start(root, { agent: "artist", text: "draw", background: true }, ctx);
    await until(async () => faux.state.callCount === 2);
    const live = await harness.inspect(ctx);
    assert.ok(live.tasks.some(t => t.record.id === bg.taskId && t.record.background));
    assert.ok(await parked(harness, "pi.submission-settled"));
    const abort = root.abort(ctx);
    await until(async () => (await harness.getTask(fg.taskId, ctx))?.abortRequested === true ||
      (await harness.getTask(fg.taskId, ctx))?.state.status === "terminal");
    release();
    await abort;
    const [first] = await delegation.wait([fg, bg], "any", ctx);
    assert.ok([fg.taskId, bg.taskId].includes(first.id));
    const [cancelled, finished] = await delegation.wait([fg, bg], "allSettled", ctx);
    assert.equal(cancelled.state.outcome.status, "aborted");
    assert.equal(finished.state.outcome.status, "completed");
    assert.equal(finished.state.outcome.result?.status, "done");
    faux.setResponses([fauxAssistantMessage("more")]);
    const next = await delegation.continue(bg, ctx, "again");
    assert.equal((await delegation.wait([next], "allSettled", ctx))[0].state.outcome.result?.status, "done");
    assert.match(await transcript((await harness.conversation(next.conversationId, ctx))!), /finished.*again.*more/);
  } finally { await session.close(); }
});

test("a delegating Pi tool parks on its own task and resumes once with the original receipt", async () => {
  let manager: CoreSession["delegation"];
  const delegate = defineTool({ name: "delegate", description: "delegate", parameters: obj({}), replay: "safe",
    async execute(_, api, context) {
      const result = await manager.delegate(api, { agent: "scribe", role: "copy", text: "copy" }, context);
      if ("kind" in result) return result;
      return { output: [{ type: "text", text: JSON.stringify(result) }] };
    },
  });
  const session = await seat({ extensions: [defineExtension({ name: "test", tools: [delegate] })] });
  try {
    manager = session.delegation;
    session.faux.setResponses([fauxAssistantMessage(fauxToolCall("delegate", {}), { stopReason: "toolUse" }),
      fauxAssistantMessage("copied"), fauxAssistantMessage("ready")]);
    const sub = await session.root.submit({ type: "input", content: "start" }, ctx);
    assert.equal((await sub.wait(ctx)).status, "done");
    assert.match(await transcript(session.root), /submissionId.*ready/);
    assert.equal(session.faux.state.callCount, 3);
  } finally { await session.close(); }
});

test("a background anchor parks across restart and accepts steer, follow-up and stop", async () => {
  const pause = defineTool({ name: "pause", description: "pause", parameters: obj({}), replay: "safe",
    async execute() { return { kind: "sleep", signals: [RoomSpeechSignal.key("pause")] }; },
  });
  const session = await seat({ extensions: [defineExtension({ name: "test", tools: [pause] })] });
  try {
    session.faux.setResponses([fauxAssistantMessage(fauxToolCall("pause", {}), { stopReason: "toolUse" })]);
    const handle = await session.delegation.start(session.root, { agent: "editor", background: true, text: "proof" }, ctx);
    await until(() => parked(session.harness, RoomSpeechSignal.name));
    const { delegation, harness, root } = await session.reopen();
    await root.abort(ctx);
    assert.ok(await parked(harness, RoomSpeechSignal.name));
    const steer = await delegation.steer(handle, "now", ctx);
    const next = await delegation.followUp(handle, "later", ctx);
    for (const item of [steer, next]) assert.equal((await item.status(ctx)).status, "queued");
    await delegation.stop(handle, ctx);
    assert.equal((await harness.waitForTask(handle.taskId, ctx)).state.outcome.status, "aborted");
    for (const item of [steer, next]) assert.equal((await item.status(ctx)).status, "unanswered");
  } finally { await session.close(); }
});
