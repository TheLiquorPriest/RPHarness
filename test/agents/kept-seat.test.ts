// A kept agent on a seat (build 2): `delegate` with `keep: true` makes its agent's conversation
// owned by a background task `rph.kept` its call creates, not by the call. It answers, and is then
// sent two messages in one answer, which name it both and so reach it in the answer's order: each
// continues it, the second once the first has its answer. The task holds while the turn goes on and
// ends with the turn's work. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { defineDocFamily, type TaskId, type ConversationRecord } from "@earendil-works/pi-durable";
import { admitSayTargets, registerSayTargets, PLAYER_SIGNAL, type PlayerCaller, type PlayerDelivery } from "../../src/agents/say";
import { loadGuidance } from "../../src/files";
import type { LoopToolCtx } from "../../src/loop/types";
import { createSpeech, type SpeechProof } from "../../src/agents/player";
import { SAID_REPORTER, SAID_UPDATE } from "../../src/durable/said";
import type { ParkedSayPlan, ParkedSayTarget } from "../../src/standing/api";
import { keptLoop } from "../../src/durable/kept";
import { Seat } from "../../src/durable/seat";
import type { Answer, RecordedRequest } from "../../src/testing/rig";
import { definition, type Stage, stage, textOf } from "./support";

let opened: Stage | undefined;
let seat: Seat | undefined;
let dir: string | undefined;
afterEach(async () => {
  await opened?.close();
  await seat?.close();
  if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  opened = undefined;
  seat = undefined;
  dir = undefined;
});

const LEAD = definition("lead", { model: "lead-model", tools: ["delegate", "agent_message"] }, "Fixture lead: you run the turn.");
const GM = definition("gm", { model: "gm-model", tools: [] }, "Fixture GM: you rule on what you are asked.");

/** Everything a request carries, as text. */
function sent(request: RecordedRequest): string {
  return request.messages.map(textOf).join("\n");
}

/** The GM rules, then answers what it was asked, both questions once it has heard both. */
const GM_ANSWERS: Answer[] = Array.from({ length: 6 }, (): Answer => (request) => {
  const all = sent(request);
  const wide = all.includes("How wide is the gap?");
  const wet = all.includes("Is the ledge wet?");
  if (!wide && !wet) return { pieces: [{ text: "Ruled: too far." }] };
  return { pieces: [{ text: wide && wet ? "Twenty feet, and wet." : "Twenty feet." }] };
});

/** The live `rph.kept` tasks of the seat. */
async function keptTasks(on: Seat): Promise<number> {
  return (await on.harness.inspect(BACKGROUND_CONTEXT)).tasks.filter((task) => task.record.kind === "rph.kept").length;
}

test("a kept agent on a seat lives under a task of its own: two messages of one answer continue it in the answer's order, and its task ends with its turn", async () => {
  dir = await mkdtemp(join(tmpdir(), "rph-kept-"));
  const own = (seat = await Seat.open({ file: join(dir, "sessions", "s1", "rph.sqlite"), restartLimit: 5, progressMs: 100, persistWithinMs: 1000, report: () => undefined }));
  // The seat's loops for a team, a kept agent's among them.
  const loops = own.teamLoops("s1");
  own.teamLoops = () => ({ ...loops, kept: loops.kept ?? (() => keptLoop(own)) });
  const s = (opened = await stage({
    seat: own,
    files: { ".agents/lead.md": LEAD, ".agents/gm.md": GM },
    models: {
      "lead-model": [
        { pieces: [{ call: "delegate", args: { agent: "gm", brief: "Rule on the jump to the far ledge.", keep: true }, id: "d-1" }] },
        {
          pieces: [
            { call: "agent_message", args: { agent: "gm-1", message: "How wide is the gap?" }, id: "m-1" },
            { call: "agent_message", args: { agent: "gm-1", message: "Is the ledge wet?" }, id: "m-2" },
          ],
        },
        { pieces: [{ text: "Settled." }] },
      ],
      "gm-model": GM_ANSWERS,
    },
  }));

  const played = await s.play("She eyes the far ledge.");
  expect(await played.done).toMatchObject({ status: "done", text: "Settled." });

  // It answered the call that made it; then the first message continued it, and the second, once the first had its answer.
  const results = s.models["lead-model"]!.requests[2]!.messages.flatMap((message) => (message.role === "toolResult" ? [{ id: message.toolCallId, text: textOf(message), error: message.isError }] : []));
  expect(results.find((one) => one.id === "d-1")?.text).toContain("Ruled: too far.");
  expect(results.filter((one) => one.id === "m-1" || one.id === "m-2").map((one) => [one.id, one.text.includes("Twenty feet, and wet.") ? "both" : one.text.includes("Twenty feet.") ? "wide" : one.text])).toEqual([
    ["m-1", "wide"],
    ["m-2", "both"],
  ]);

  // Its conversation is owned by a background task of its own, which holds while the turn goes on.
  const conversations: readonly ConversationRecord[] = await own.harness.commit(async (tx) => (await tx.scanConversations({}, 100)).items, BACKGROUND_CONTEXT);
  const keptBy = await Promise.all(conversations.map(async (record) => (record.owner === undefined ? undefined : own.harness.getTask(record.owner.taskId, BACKGROUND_CONTEXT))));
  const anchor = keptBy.find((task) => task?.kind === "rph.kept");
  expect(anchor?.background).toBe(true);
  expect(await keptTasks(own)).toBe(1);

  // The turn's work is over: the task ends with it.
  await played.team.over();
  expect(await keptTasks(own)).toBe(0);
  expect((await own.harness.getTask(anchor!.id, BACKGROUND_CONTEXT))?.state.status).toBe("terminal");
});

// An invented service boundary. Pi stores the decision and signals the original task.
const question = defineDocFamily<{ state: string; text: string }, null>({
  kind: "fixture.question", version: 1, scope: "session", family: true, checkpointWhen: () => true, initial: () => ({ state: "", text: "" }),
});

for (const storage of ["memory", "sqlite"] as const) test(`player speech sleeps only the caller, then reads the committed decision on ${storage}`, async () => {
  dir = await mkdtemp(join(tmpdir(), "rph-questions-"));
  const file = join(dir, "questions.sqlite");
  const options = { restartLimit: 3, progressMs: 0, persistWithinMs: 0, report: () => undefined };
  const own = (seat = await Seat.open(storage === "memory" ? { ...options, memory: true } : { ...options, file }));
  const ready = Promise.withResolvers<void>();
  const parked = Promise.withResolvers<TaskId>();
  const calls: PlayerDelivery[] = [];
  const resumed: TaskId[] = [];
  const refusals = ["anonymous", "wildcard", "revoked", "stopped", "interrupted", "receipt", "unanswered"];
  const s = (opened = await stage({
    seat: own,
    files: { ".agents/lead.md": LEAD.replace("[delegate, agent_message]", "[say]").replace("model:", 'speaks: ["@player"]\nmodel:') },
    models: { "lead-model": [
      async () => {
        await ready.promise;
        return { pieces: refusals.map((id) => ({ call: "say", args: { to: "@player", text: id }, id })) };
      },
      { pieces: [{ call: "say", args: { to: "@player", text: "A", attach: ["a", "b"], urgent: true, wake: true, for: "owed", leave: ["b"] }, id: "show" }] },
      { pieces: [{ call: "say", args: { to: "@player", text: "B", wait: true }, id: "ask" }] },
      { pieces: [{ text: "C" }] },
    ] },
  }));
  const turn = await s.play("start");
  Object.assign(turn.team, {
    async player(ctx: LoopToolCtx): Promise<PlayerCaller | undefined> {
      if (ctx.callId === "anonymous") return undefined;
      const guidance = loadGuidance(s.env.files, ctx.scope);
      const notices = await guidance.part("tool-notices");
      const op = ctx.callId;
      const definition = await guidance.definition(ctx.agent.definition);
      const speaker = definition && op === "wildcard" ? { ...definition, speaks: ["*"] } : definition;
      return {
        scope: { ...ctx.scope, chat: "lighthouse", host: "fixture", principal: "reader", generation: "g", path: { space: "s", branch: "b", epoch: "e" },
          grant: { id: "reader", space: "s", kind: "speak", rev: "1", digest: "a" } },
        op, reserved: true, speaker,
        notices: (key, fields) => notices?.format === "lines" ? notices.line(key, fields) : undefined,
        words: () => undefined,
        handed: async (refs) => ({ attached: refs.filter((name) => name === "a").map((name) => ({ name })), reports: [] }),
        away: (task) => parked.resolve(task),
        back: async (task) => { resumed.push(task); },
        async deliver(tx, delivery) {
          const receipt = { op, index: 0, state: "committed" as const, attempt: "a", changes: [], prior: [], resultRefs: [], seq: "1" as const };
          if (op === "revoked" || op === "stopped" || op === "interrupted" || op === "unanswered") return { state: op };
          if (op === "receipt") return { state: "shown", receipt: { ...receipt, state: "pending" } };
          const doc = await tx.doc(question, op, null);
          if (doc.state === "") {
            calls.push(delivery);
            doc.state = delivery.event.wait ? "open" : "shown";
          }
          if (doc.state === "shown") return { state: "shown", receipt };
          const ref = { id: op, rev: "1" };
          if (doc.state === "open") return { state: "open", question: ref, receipt };
          if (delivery.question?.id !== op || doc.state !== "answered") return { state: "interrupted" };
          return { state: "answered", question: ref, text: doc.text, receipt };
        },
      };
    },
  });
  ready.resolve();
  const task = await Promise.race([parked.promise, turn.done.then(() => { throw Error(JSON.stringify(s.trace.of("tool_ended"))); })]);
  expect(calls.map((call) => call.event)).toEqual([
    { kind: "spoke", to: "@player", text: "A", attach: ["a"], wait: false, urgent: false, wake: false, callId: "show" },
    { kind: "spoke", to: "@player", text: "B", wait: true, urgent: false, wake: false, callId: "ask" },
  ]);
  const text = storage === "memory" ? "" : "blue";
  const decide = () => own.harness.commit(async (tx) => {
    const doc = await tx.doc(question, "ask", null);
    if (doc.state !== "open") return false;
    doc.state = "answered";
    doc.text = text;
    return await tx.signal(task, PLAYER_SIGNAL, "ask", { id: "ask", rev: "1" }) === "delivered";
  }, BACKGROUND_CONTEXT);
  expect(await decide()).toBe(true);
  expect(await decide()).toBe(false);
  expect((await turn.done).status).toBe("done");
  expect(resumed).toEqual([task]);
  for (const id of refusals) {
    const result = s.trace.of("tool_ended").find((r) => r.event.callId === id)?.event.result;
    expect(result).toMatchObject({ error: true, details: { answer: id === "wildcard" ? "revoked" : id === "receipt" ? "interrupted" : id } });
  }
  expect(calls).toHaveLength(2);
  const notices = await loadGuidance(s.env.files, { user: "reader", chat: "lighthouse", session: "s1", turn: "t1" }).part("tool-notices");
  if (notices?.format !== "lines") throw Error("tool-notices");
  expect(sent(s.models["lead-model"]!.requests.at(-1)!)).toContain(notices.line("player_answered", { text, ...(text ? {} : { go_on: true }) })!);
  if (storage === "sqlite") {
    await s.close();
    await own.close();
    seat = await Seat.open({ ...options, file });
    expect((await seat.harness.snapshot(question, "ask", BACKGROUND_CONTEXT))?.text).toBe(text);
  }
});

test("the reporter loses unavailable slots, retains one productive submission across replay and closes an empty selection", async () => {
  const own = (seat = await Seat.open({ memory: true, restartLimit: 3, progressMs: 0, persistWithinMs: 0, report: () => undefined }));
  const ready = Promise.withResolvers<void>();
  const s = (opened = await stage({
    seat: own,
    files: { ".agents/lead.md": LEAD.replace("[delegate, agent_message]", "[say]") },
    models: { "lead-model": [
      async () => {
        await ready.promise;
        return { pieces: [{ call: "say", args: { to: "fire", text: "A", wait: true }, id: "a" }] };
      },
      { pieces: [{ text: "B" }] },
    ] },
  }));
  const turn = await s.play("start");
  const results: ParkedSayPlan[] = [];
  const replayed: { reporter: TaskId; selected: string[]; missing: string[] }[] = [];
  const drops: string[] = [];
  const ids: number[] = [];
  Object.assign(turn.team, {
    async say(_call: unknown, ctx: LoopToolCtx) {
      const pi = ctx.pi!;
      const { api, context } = pi;
      const conversation = api.conversationId;
      const plan = (keys: string[]) => {
        const targets = keys.map((key, i): ParkedSayTarget => ({
          key, conversation, who: key, signalKey: `t:${i}`, requestId: `r:${key}`, whenBusy: "steer",
          eligible: async () => key !== "gone", drop: () => { drops.push(key); },
          data: { id: key, to: key, from: { owner: true }, text: "A", attached: [], turn: "t1", wake: true, urgent: false, waits: true, at: 1 },
        }));
        return { kind: "park" as const, callerKey: "lead", session: "s1", turn: "t1", window: "fire", targets, directTargets: [], waitingOn: keys };
      };
      for (const keys of [["vanished", "retained"], ["retained"]]) {
        const { reporter, selected } = await registerSayTargets(plan(keys), pi);
        replayed.push({ reporter, selected: selected.targets.map(t => t.signalKey), missing: selected.nobody?.map(n => n.who) ?? [] });
      }
      for (const keys of [["lost"], ["busy", "gone", "revoked"]]) {
        const prepared = plan(keys);
        const reporter = await api.createTask(SAID_REPORTER, {
          callerTaskId: api.taskId, callerConversation: conversation, callerKey: "lead", session: "s1", turn: "t1", window: "fire",
          targets: prepared.targets.map(({ key, signalKey }) => ({ key, signalKey, conversation, itemId: key })),
        }, { ownership: { kind: "conversation" }, background: true, abandonOnRestart: false, key: keys[0]! }, context);
        const admit = () => admitSayTargets(plan(keys), reporter, pi, async (_tx, key) => key === "busy");
        results.push(await admit());
        if (keys.includes("busy")) {
          const read = () => api.commit(async (tx) => (await tx.submissionByRequest(conversation, "r:busy"))!.id, context);
          ids.push(await read());
          results.push(await admit());
          ids.push(await read());
        }
      }
      return { content: [] };
    },
  });
  ready.resolve();
  expect((await turn.done).status).toBe("done");
  expect(replayed).toHaveLength(2);
  expect(replayed[0]?.reporter).toBe(replayed[1]?.reporter);
  expect(replayed[1]).toMatchObject({ selected: ["t:1"], missing: ["vanished"] });
  expect(results[0]).toEqual({ kind: "immediate", answer: { kind: "off", why: "no-session", nobody: [{ who: "lost" }] } });
  expect(results).toHaveLength(3);
  for (const result of results.slice(1)) expect(result).toMatchObject({ kind: "park", waitingOn: ["busy"], nobody: [{ who: "gone" }, { who: "revoked" }] });
  expect(ids).toHaveLength(2);
  expect(ids[0]).toBe(ids[1]);
  expect(drops).toEqual(["lost", "gone", "revoked", "busy", "gone", "revoked"]);
});

for (const authority of ["current", "revoked", "missing"] as const) test(`the seat checks the original caller for a late passive reply with ${authority} authority`, async () => {
  dir = await mkdtemp(join(tmpdir(), "rph-replies-"));
  const file = join(dir, "replies.sqlite");
  const state = { granted: true, checks: 0 };
  const speech = createSpeech({
    actor: async ctx => ({
      seat: seat!, run: ctx.run, agent: ctx.agent, what: "turn", current: () => true, checkpoint: "original",
      scope: { ...ctx.scope, chat: "lighthouse", host: "fixture", principal: "speaker", generation: "g",
        path: { space: "s", branch: "b", epoch: "e", turn: ctx.scope.turn },
        grant: { space: "s", kind: "speak", id: "a", rev: "1", digest: "d" } },
    }),
    check: async (_tx, proof) => {
      state.checks++;
      return () => state.granted && proof.target === "watch" && proof.checkpoint === "original";
    },
    recover: async () => undefined, projected: async () => {}, now: () => 52,
    record: async () => { throw Error("unexpected_player"); },
  });
  const options = { file, restartLimit: 3, progressMs: 0, persistWithinMs: 0, report: () => undefined,
    ...(authority === "missing" ? {} : { late: speech.late }) };
  const own = seat = await Seat.open(options);
  const ready = Promise.withResolvers<void>();
  const s = opened = await stage({
    seat: own, files: { ".agents/lead.md": LEAD.replace("[delegate, agent_message]", "[say]") },
    models: { "lead-model": [
      async () => {
        await ready.promise;
        return { pieces: [{ call: "say", args: { to: "@watch", text: "A" }, id: "s" }] };
      },
      { pieces: [{ text: "B" }] },
    ] },
  });
  const turn = await s.play("start");
  const reporter = Promise.withResolvers<TaskId>();
  Object.assign(turn.team, {
    async say(_call: unknown, ctx: LoopToolCtx) {
      const actor = (await speech.actor(ctx))!;
      const { api, context } = ctx.pi!;
      const proof: SpeechProof = { scope: actor.scope, run: ctx.run, agent: actor.agent, checkpoint: actor.checkpoint,
        task: api.taskId, conversation: api.conversationId, call: ctx.callId, target: "watch", input: "a", attachments: [] };
      const writer = speech.writer(ctx, actor, new Map([["watch", proof]]));
      const destination = await own.conversation("watch", own.own);
      if (!await api.commit(tx => writer.current(tx, "watch", destination), context)) throw Error("denied");
      reporter.resolve(await api.createTask(SAID_REPORTER, {
        authenticated: true as const, callerTaskId: api.taskId, callerConversation: api.conversationId,
        callerKey: actor.agent.id, session: actor.scope.session, turn: actor.scope.turn!,
        targets: [{ key: "watch", conversation: destination, signalKey: "t:0", itemId: writer.id("watch") }],
      }, { ownership: { kind: "conversation" }, background: true, abandonOnRestart: false, key: "late" }, context));
      return { content: [] };
    },
  });
  ready.resolve();
  expect((await turn.done).status).toBe("done");
  expect(state.checks).toBe(1);
  const task = await reporter.promise;
  const caller = await own.conversation("s1", own.own);
  state.granted = authority !== "revoked";
  expect(await own.harness.signal(task, SAID_UPDATE, "t:0", { action: "status", status: "limit", words: "C" }, own.own)).toBe("delivered");
  await own.harness.waitForTask(task, own.own);
  expect(state.checks).toBe(authority === "missing" ? 1 : 2);
  await s.close();
  await own.close();
  const reopened = seat = await Seat.open(options);
  const queued = await reopened.queuedSaid(caller, reopened.own);
  expect(queued).toHaveLength(authority === "current" ? 1 : 0);
  if (authority === "current") expect(queued[0]).toMatchObject({ startsRun: false, data: { text: "C", waitedBefore: true, wake: false } });
});
