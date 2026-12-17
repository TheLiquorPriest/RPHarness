// The seat (build 2): a lead's turn run on pi durable's loop, through the agent runner as it is, on a
// root session's database. A call that passes the gate, an instance of `task` on a conversation its
// call owns, a fork of the lead's conversation at the answer that made the call, whose first
// request is the lead's last byte for byte, and every request reported by part as the runner
// reports it. Then the process is killed in the middle of a run, and the run goes on after the
// database is opened again: the call that had run is not run again, the work is found as it stood,
// and the request that was cut off is made again. The process killed is this file, run again as a
// script (`SEAT_CHILD`). Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Message } from "@earendil-works/pi-ai";
import type { ConversationRecord } from "@earendil-works/pi-durable";
import type { WorkMaker } from "../../src/loop";
import type { RequestPoint } from "../../src/loop/types";
import { LiveDoc } from "@earendil-works/pi-durable";
import { keptData, outsideCall, Seat, windowChange } from "../../src/durable/seat";
import { Seats } from "../../src/durable/seats";
import { fired, gate, rigAgent, said, scriptedModel, tool, user } from "../loop/support";
import { memorySeat } from "../../src/testing/rig";
import { entriesOf, INPUT } from "../../src/durable/view";
import { CHARACTER, CHAT, definition, type Stage, stage, textOf } from "../agents/support";

/** A seat over `file`, with pi durable's own defaults for its pacing and limits: a cut-off run of a conversation a key names waits there to be taken up. */
function open(file: string): Promise<Seat> {
  return Seat.open({ file, restartLimit: 5, progressMs: 100, persistWithinMs: 1000, report: () => undefined });
}

/** The agent of the run that is killed: a tool that counts its runs (and, where `hang`, never finishes; where `safe`, is declared safe to run again), its brief, and the answers it is given. */
async function killedAgent(seatLoop: WorkMaker, answers: Parameters<typeof rigAgent>[1], runs: { count: number }, hang?: () => void, safe = process.env.SEAT_CHILD_SAFE === "1") {
  const tools = [tool("note_read", async () => {
    runs.count += 1;
    if (hang !== undefined) {
      hang();
      return new Promise(() => undefined);
    }
    return said("The lamp room is locked from the inside.");
  }, safe ? { replay: "safe" } : {})];
  return await rigAgent({ id: "lead-1", definition: "lead" }, answers, { tools, context: [user("Fixture brief: find out who locked the lamp room.")], loop: seatLoop });
}

if (process.env.SEAT_CHILD !== undefined) {
  // The process that is killed: it runs the agent until its second request (or, `SEAT_CHILD_IN=tool`, into its tool), says so, and waits there.
  const seat = await open(process.env.SEAT_CHILD);
  // It says what its run is, as a turn's does, so the next open keeps the run to be taken up.
  const loop = await seat.loop(await seat.conversation("lead-1", BACKGROUND_CONTEXT), { fresh: true }, BACKGROUND_CONTEXT, () => ({ run: "run-1", what: "turn", scope: { user: "u-1", chat: CHAT, session: "s1", turn: "t1" }, agent: { id: "lead-1", definition: "lead" } }));
  const inTool = process.env.SEAT_CHILD_IN === "tool";
  const said = (): void => void process.stdout.write("asked\n");
  const rig = await killedAgent(loop, [{ pieces: [{ call: "note_read", args: { note: "lamp room" }, id: "n-1" }] }, () => {
    said();
    return new Promise(() => undefined);
  }], { count: 0 }, inTool ? said : undefined);
  rig.runner.start({ messages: [user("Who locked it?")] });
} else {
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

  test("size deltas and cold text pointers follow the selected checkpoint across a reset", async () => {
    dir = await mkdtemp(join(tmpdir(), "rph-seat-"));
    const file = join(dir, "seat.sqlite");
    seat = await open(file);
    const id = await seat.conversation("lamp", seat.own);
    const held = { state: { things: [{ name: "lamp", text: "Blue glass" }], sizes: { before: 7 } }, at: 1, sizesOnly: false };
    const known = new Set<string>();
    await seat.harness.commit(async tx => {
      await tx.appendEntry(id, { kind: "rph.window", data: keptData(held, known)! });
      await tx.appendEntry(id, { kind: "pi.reset", head: "self" });
      const base = await tx.appendEntry(id, { kind: "rph.window", data: keptData(held, known)! });
      const data = windowChange({ ...held, state: { ...held.state, sizes: { after: 8 } }, at: 2, sizesOnly: true }, [base]);
      expect(data).toMatchObject({ base: base.id, sized: { before: null, after: 8 } });
      expect(data.kept).toBeUndefined();
      await tx.appendEntry(id, { kind: "rph.window", data });
    }, seat.own);
    for (const point of [undefined, 1]) {
      await seat.close();
      seat = await open(file);
      const kept = await seat.windowKept(id, point, seat.own);
      expect(kept?.things[0]?.text).toBe("Blue glass");
      expect(kept?.sizes).toEqual(point === undefined ? { after: 8 } : { before: 7, after: 8 });
    }
  });

  test("asynchronous forks share the issuing answer and keep distinct reporter slots", async () => {
    dir = await mkdtemp(join(tmpdir(), "rph-seat-"));
    const local = seat = await open(join(dir, "seat.sqlite"));
    const id = await local.conversation("lead", local.own);
    const loop = await local.loop(id, { fresh: true }, local.own);
    const launch = tool("task", async (_, ctx) => {
      const specs = [0, 1].map(i => ({
        callerConversation: id, callerKey: "lead", caller: { id: "lead", definition: "lead" }, turn: "turn", session: "thread",
        callId: ctx.callId, tool: "task", parent: { run: "run", agent: "lead", call: ctx.callId },
        agent: { id: "helper-" + i, definition: "lead", parent: "lead" }, helperSession: "piece-" + i, level: 1, kept: false,
        task: "Inspect the pier.", operation: "task", fork: true, signalKey: "signal-" + i, requestId: "request-" + i,
        answerLine: "Result", failedTemplate: "Failed", wakeStarter: false,
      } as const));
      const fork = () => Promise.all(specs.map((spec, slot) => local.asyncFork(ctx.callId, spec, slot)));
      const made = await fork();
      expect(made.every(Boolean)).toBe(true);
      expect(new Set(made.map(m => m!.reporterTaskId)).size).toBe(2);
      expect(await fork()).toEqual(made);
      expect(await local.asyncFork(ctx.callId, specs[1]!, 0)).toBeUndefined();
      return said("Done");
    });
    const rig = await rigAgent({ id: "lead", definition: "lead" }, [{ pieces: [{ call: "task", args: { note: "Launch" }, id: "launch" }] },
      { pieces: [{ text: "Done" }] }], { tools: [launch], context: [user("Inspect the river.")], loop });
    expect((await rig.runner.start({ messages: [user("Proceed")] }).done).status).toBe("done");
    expect((await local.activeHelpers()).length).toBe(2);
  });

  const LEAD = definition("lead", { model: "lead-model", tools: ["task", "file_read"] }, "Fixture lead: you run the turn.");
  const SCOUT = definition("scout", { model: "scout-model", tools: [] }, "Fixture scout: you look once.");
  const LEDGE = "The far ledge is twenty feet off, wet basalt.\n";

  for (const replace of [false, true]) test(replace
    ? "a released hold cannot wake a replacement loop which never claimed the input"
    : "an owner hold replaced before the gate wakes keeps the wait and makes exactly one request after release", async () => {
    dir = await mkdtemp(join(tmpdir(), "rph-seat-"));
    const first = gate();
    const next = gate();
    const armed = gate();
    const rearmed = gate();
    let until: ReturnType<typeof gate> | undefined = first;
    let wait: string | undefined;
    seat = await Seat.open({ file: join(dir, "seat.sqlite"), restartLimit: 5, progressMs: 100, persistWithinMs: 1000,
      report() {}, runs: async entries => { wait = entries[0]?.wait?.on; return true; },
      recovery: {
        check: () => until ? "held" : "owned",
        until: () => {
          (until === first ? armed : rearmed).open();
          return until?.opened;
        },
        report() {},
      },
    });
    const conversation = await seat.conversation("lead-1", seat.own);
    const loop = await seat.loop(conversation, { fresh: true }, seat.own, () => ({
      run: "r", what: "turn", scope: { user: "u", chat: CHAT, session: "s", turn: "t" },
      agent: { id: "lead-1", definition: "lead" },
    }));
    const rig = await rigAgent({ id: "lead-1", definition: "lead" }, [{ pieces: [{ text: "Fixture reply" }] }], { loop });
    const work = rig.runner.start({ messages: [user("Fixture input")] });
    await armed.opened;
    until = next;
    first.open();
    await rearmed.opened;
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(wait).toBe("hold");
    expect(rig.scripted.requests).toHaveLength(0);
    if (replace) {
      const another = await rigAgent({ id: "lead-1", definition: "lead" }, [], {
        loop: await seat.loop(conversation, { fresh: false }, seat.own),
      });
      until = undefined;
      next.open();
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(wait).toBe("hold");
      expect(another.scripted.requests).toHaveLength(0);
      expect(rig.scripted.requests).toHaveLength(0);
      work.stop();
      expect(await work.done).toMatchObject({ status: "stopped" });
      return;
    }
    until = undefined;
    next.open();
    expect(await work.done).toMatchObject({ status: "done", text: "Fixture reply" });
    expect(rig.scripted.requests).toHaveLength(1);
    expect(wait).toBeUndefined();
  });

  test("a turn runs on a seat: a call through the gate, an instance on a conversation its call owns, a fork of the lead's conversation whose first request is the lead's last, and each request by part", async () => {
    dir = await mkdtemp(join(tmpdir(), "rph-seat-"));
    seat = await open(join(dir, "sessions", "s1", "rph.sqlite"));
    const s = (opened = await stage({
      seat,
      files: { ".agents/lead.md": LEAD, ".agents/scout.md": SCOUT, [`chats/${CHARACTER}/${CHAT}/persistent-workspace/ledge.md`]: LEDGE },
      models: {
        "lead-model": [
          { pieces: [{ call: "file_read", args: { path: "persistent-workspace/ledge.md" }, id: "r-1" }] },
          { pieces: [{ text: "Two looks at it." }, { call: "task", args: { pieces: [{ brief: "Look at the ledge again, as if for the first time.", fork: true, name: "again" }, { brief: "Say how wet the basalt is.", agent: "scout", name: "wet" }] }, id: "t-1" }] },
          { pieces: [{ text: "It is too far." }] },
          { pieces: [{ text: "Settled." }] },
        ],
        "scout-model": [{ pieces: [{ text: "Soaked." }] }],
      },
    }));

    const outcome = await (await s.play("She eyes the far ledge.")).done;

    expect(outcome).toMatchObject({ status: "done", text: "Settled." });
    // The read passed the gate and answered whole.
    const read = s.trace.of("tool_ended").find((record) => record.event.callId === "r-1")!.event;
    expect(read).toMatchObject({ tool: "file_read", clean: true });
    expect(textOf(read.result)).toContain("wet basalt");
    // The fork's first request is the lead's last, byte for byte, then the answer that made the call, its calls answered, and its brief.
    const [, last, fork, after] = s.models["lead-model"]!.requests;
    expect(JSON.stringify(fork!.messages.slice(0, last!.messages.length))).toBe(JSON.stringify(last!.messages));
    expect(fork!.messages.slice(last!.messages.length).map((message: Message) => message.role)).toEqual(["assistant", "toolResult", "user"]);
    expect(fork!.options.sessionId).toBe(last!.options.sessionId);
    // The lead reads both receipts.
    const receipts = textOf(after!.messages.at(-1)!);
    expect(receipts).toContain("It is too far.");
    expect(receipts).toContain("Soaked.");
    // Each request by part, as the runner reports it: the lead's opening and tools, the player's message, its own calls and results.
    for (const record of s.trace.of("call_started")) expect(record.event.parts!.length).toBeGreaterThan(0);
    const leadId = s.trace.of("agent_started").find((record) => record.event.operation === "lead")!.agent!.id;
    const leadParts = s.trace.of("call_started").filter((record) => record.agent?.id === leadId).map((record) => record.event.parts!.map((part) => part.part));
    expect(leadParts[0]).toEqual(expect.arrayContaining(["opening", "tools"]));
    expect(leadParts[1]).toEqual(expect.arrayContaining(["calls", "results"]));

    // In the database: the lead's conversation, the instance's owned by the `task` call's task, and the fork of the lead's.
    const conversations: readonly ConversationRecord[] = await seat.harness.commit(async (tx) => (await tx.scanConversations({}, 100)).items, BACKGROUND_CONTEXT);
    const scene = await seat.conversation("s1", BACKGROUND_CONTEXT);
    const owned = conversations.filter((record) => record.owner?.conversationId === scene);
    expect(owned.length).toBe(2);
    const forked = owned.find((record) => record.parent !== undefined)!;
    expect(forked.parent!.conversationId).toBe(scene);
    const answer = (await (await seat.harness.conversation(scene, BACKGROUND_CONTEXT))!.entries({}, 100, undefined, BACKGROUND_CONTEXT)).items.find((entry) => entry.id === forked.parent!.at)!;
    expect(answer.kind).toBe("pi.assistant");
    expect(JSON.stringify(answer.model)).toContain("t-1");
    const instance = owned.find((record) => record.parent === undefined)!;
    expect(instance.owner!.taskId).toBe(forked.owner!.taskId);
  });

  test("a run killed in the middle goes on when its database is opened again: the call that ran is not run again, and the request cut off is made again from the work as it stood", async () => {
    dir = await mkdtemp(join(tmpdir(), "rph-seat-"));
    const file = join(dir, "sessions", "s1", "rph.sqlite");
    expect(await killedAt(file, "request")).toContain("asked");

    seat = await open(file);
    const conversation = await seat.conversation("lead-1", BACKGROUND_CONTEXT);
    expect(await seat.live(BACKGROUND_CONTEXT)).toContain(conversation);
    const runs = { count: 0 };
    const rig = await killedAgent(await seat.loop(conversation, { fresh: false }, BACKGROUND_CONTEXT), [{ pieces: [{ text: "The keeper did." }] }], runs);
    expect(rig.runner.transcript.map((message) => message.role)).toEqual(["user", "assistant", "toolResult"]);

    const outcome = await rig.runner.start({ resume: true }).done;

    expect(outcome).toMatchObject({ status: "done", text: "The keeper did." });
    expect(runs.count).toBe(0);
    const [again] = rig.scripted.requests;
    expect(again!.messages.map((message) => message.role)).toEqual(["system", "user", "user", "assistant", "toolResult"]);
    expect(textOf(again!.messages.at(-1)!)).toContain("locked from the inside");
    expect(rig.recorder.of("call_started")[0]!.event.parts!.map((part) => part.part)).toEqual(["tools", "brief", "calls", "results"]);
  });

  test("a tool killed while it ran is never run again when its database is opened again: its call is answered in the runner's words for a call cut off, ended so in the trace, and the run goes on", async () => {
    dir = await mkdtemp(join(tmpdir(), "rph-seat-"));
    const file = join(dir, "sessions", "s1", "rph.sqlite");
    expect(await killedAt(file, "tool")).toContain("asked");

    seat = await open(file);
    const conversation = await seat.conversation("lead-1", BACKGROUND_CONTEXT);
    const runs = { count: 0 };
    const rig = await killedAgent(await seat.loop(conversation, { fresh: false }, BACKGROUND_CONTEXT), [{ pieces: [{ text: "Nobody can say yet." }] }], runs);
    expect(rig.runner.transcript.map((message) => message.role)).toEqual(["user", "assistant"]);

    const outcome = await rig.runner.start({ resume: true }).done;

    expect(outcome).toMatchObject({ status: "done", text: "Nobody can say yet." });
    expect(runs.count).toBe(0);
    const [again] = rig.scripted.requests;
    expect(again!.messages.map((message) => message.role)).toEqual(["system", "user", "user", "assistant", "toolResult"]);
    expect(textOf(again!.messages.at(-1)!)).toBe("Fixture: note_read did not finish.");
    // The run taken up again ends the call in the trace, so a page that follows it shows it ended.
    expect(rig.recorder.of("tool_ended").map((record) => [record.event.callId, record.event.tool, record.event.result.error, textOf(record.event.result)])).toEqual([["n-1", "note_read", true, "Fixture: note_read did not finish."]]);
  });

  test("a tool safe to run again, killed while it ran, runs again when its database is opened again and its run is taken up: its call is answered as itself, and the run goes on", async () => {
    dir = await mkdtemp(join(tmpdir(), "rph-seat-"));
    const file = join(dir, "sessions", "s1", "rph.sqlite");
    expect(await killedAt(file, "tool", true)).toContain("asked");

    seat = await open(file);
    const conversation = await seat.conversation("lead-1", BACKGROUND_CONTEXT);
    const runs = { count: 0 };
    const rig = await killedAgent(await seat.loop(conversation, { fresh: false }, BACKGROUND_CONTEXT), [{ pieces: [{ text: "The keeper did." }] }], runs, undefined, true);

    const outcome = await rig.runner.start({ resume: true }).done;

    expect(outcome).toMatchObject({ status: "done", text: "The keeper did." });
    expect(runs.count).toBe(1);
    const [again] = rig.scripted.requests;
    expect(again!.messages.map((message) => message.role)).toEqual(["system", "user", "user", "assistant", "toolResult"]);
    expect(textOf(again!.messages.at(-1)!)).toContain("locked from the inside");
  });

  test("a run left at work when its database is opened again, whose model is among no models the seat has, parks before its next request and is taken up by its agent's loop on the model it has now: nothing ends for want of its model", async () => {
    dir = await mkdtemp(join(tmpdir(), "rph-seat-"));
    const file = join(dir, "sessions", "s1", "rph.sqlite");
    expect(await killedAt(file, "tool")).toContain("asked");

    // Held as the harness holds a root session's seat.
    const logged: { message: string; fields: unknown }[] = [];
    const warn = (message: string, fields?: unknown): void => void logged.push({ message, fields });
    const seats = new Seats({ file: async () => file, earlierSessions: async () => [], earlier: async () => join(dir!, "earlier", "rph.sqlite") }, { debug: () => undefined, info: () => undefined, warn, error: () => undefined }, { progressMs: 100, persistWithinMs: 1000, resumeJobs: true, synchronous: "normal" });
    const held = await seats.hold({ user: "u-1", session: "s1" }, seats.latest);
    seat = held.seat;
    const conversation = await seat.conversation("lead-1", BACKGROUND_CONTEXT);
    // No loop of its agent yet, and no models given the seat: the run parks at its gate before any request, where its model is not asked for.
    expect(await seat.parked(conversation, BACKGROUND_CONTEXT)).toBe(true);
    expect((await seat.harness.snapshot(LiveDoc, conversation, BACKGROUND_CONTEXT))?.runFailure).toBeUndefined();

    const rig = await killedAgent(await seat.loop(conversation, { fresh: false }, BACKGROUND_CONTEXT), [{ pieces: [{ text: "Nobody can say yet." }] }, { pieces: [{ text: "Still nobody." }] }], { count: 0 });
    expect(await rig.runner.start({ resume: true }).done).toMatchObject({ status: "done", text: "Nobody can say yet." });
    expect(await rig.runner.start({ messages: [user("And now?")] }).done).toMatchObject({ status: "done", text: "Still nobody." });
    expect(logged).toEqual([]);
    held.release();
    await seats.close();
    seat = undefined;
  });

  test("a run whose point throws on a seat ends failed with the cause whole, as it ends off a seat, and its agent's next run goes on", async () => {
    dir = await mkdtemp(join(tmpdir(), "rph-seat-"));
    seat = await open(join(dir, "sessions", "s1", "rph.sqlite"));
    const thrown = (): RequestPoint => {
      let once = true;
      return {
        reserve: 0,
        check: () => {
          if (!once) return undefined;
          once = false;
          throw new Error("Fixture: the disk is full.");
        },
      };
    };
    const answers = [{ pieces: [{ text: "The lamp is lit." }] }];
    const off = await rigAgent({ id: "lead-1", definition: "lead" }, answers, { point: thrown() });
    const offSeat = await off.runner.start({ messages: [user("Light the lamp.")] }).done;
    expect(offSeat).toMatchObject({ status: "failed", error: "Fixture: the disk is full." });

    const loop = await seat.loop(await seat.conversation("lead-1", BACKGROUND_CONTEXT), { fresh: true }, BACKGROUND_CONTEXT);
    const rig = await rigAgent({ id: "lead-1", definition: "lead" }, answers, { point: thrown(), loop });
    const onSeat = await rig.runner.start({ messages: [user("Light the lamp.")] }).done;
    expect(onSeat).toMatchObject({ status: offSeat.status, error: offSeat.error, failure: offSeat.failure });
    expect(rig.scripted.requests).toHaveLength(0);
    expect(await rig.runner.start({ messages: [user("Light it again.")] }).done).toMatchObject({ status: "done", text: "The lamp is lit." });
  });

  /** A run cut to fit, the process stopped before its request goes again, and the run gone on with (`input`) on the database opened again: its outcome and what it sent. */
  async function goneOnAfterCut(input: { resume: true } | { messages: [] }) {
    dir = await mkdtemp(join(tmpdir(), "rph-seat-"));
    const file = join(dir, "sessions", "s1", "rph.sqlite");
    seat = await open(file);
    // Asked again after the cut, the point never answers: the process stops there, before the request goes again.
    const holding: RequestPoint = { window: 64_000, reserve: 0, check: (request) => (request.refused === undefined ? undefined : new Promise(() => undefined)) };
    const cut = scriptedModel([{ pieces: [], end: "length", usage: { input: 64_000, output: 0 } }], { contextWindow: 64_000, id: "lead-model" });
    const first = await rigAgent({ id: "lead-1", definition: "lead" }, [], { model: cut.model, streamFn: cut.streamFn, point: holding, overflowTries: 1, loop: await seat.loop(await seat.conversation("lead-1", BACKGROUND_CONTEXT), { fresh: true }, BACKGROUND_CONTEXT) });
    void first.runner.start({ messages: [user("Count the crates.")] }).done;
    // The cut is in: its end is traced, and the point is asked again.
    while (!first.recorder.records.some((record) => record.event.kind === "call_ended")) await Bun.sleep(5);
    await Bun.sleep(20);
    await seat.close();

    seat = await open(file);
    const again = scriptedModel([{ pieces: [{ text: "Fixture: forty crates." }] }], { contextWindow: 64_000, id: "lead-model" });
    const going = await rigAgent({ id: "lead-1", definition: "lead" }, [], { model: again.model, streamFn: again.streamFn, point: { window: 64_000, reserve: 0, check: () => undefined }, overflowTries: 1, loop: await seat.loop(await seat.conversation("lead-1", BACKGROUND_CONTEXT), { fresh: false }, BACKGROUND_CONTEXT) });
    return { outcome: await going.runner.start(input).done, requests: again.requests };
  }

  test("a restart between a cut to fit and its resend: the run gone on with on the database opened again sends the request again", async () => {
    const { outcome, requests } = await goneOnAfterCut({ resume: true });
    expect(outcome).toMatchObject({ status: "done", text: "Fixture: forty crates." });
    expect(requests).toHaveLength(1);
    expect(requests[0]!.messages.map((message) => message.role)).toEqual(["user"]);
  });

  test("a restart between a cut to fit and its resend: a run gone on with an empty list of messages (a turn whose notice for going on is empty) sends the request again", async () => {
    const { outcome, requests } = await goneOnAfterCut({ messages: [] });
    expect(outcome).toMatchObject({ status: "done", text: "Fixture: forty crates." });
    expect(requests).toHaveLength(1);
    expect(requests[0]!.messages.map((message) => message.role)).toEqual(["user"]);
  });

  test("a stop ends a run on a seat whose model never answers and does not heed the stop, and the seat closes", async () => {
    dir = await mkdtemp(join(tmpdir(), "rph-seat-"));
    seat = await open(join(dir, "sessions", "s1", "rph.sqlite"));
    const loop = await seat.loop(await seat.conversation("lead-1", BACKGROUND_CONTEXT), { fresh: true }, BACKGROUND_CONTEXT);
    const asked = gate();
    const never = gate();
    const rig = await rigAgent({ id: "lead-1", definition: "lead" }, [() => {
      asked.open();
      return { ignoreAbort: true, pieces: [{ hold: never }, { text: "Never said." }] };
    }], { loop });
    const work = rig.runner.start({ messages: [user("Light the lamp.")] });
    await asked.opened;
    work.stop();
    expect(await work.done).toMatchObject({ status: "stopped" });
    await seat.close();
    seat = undefined;
  });

  test("a steer given as a round of calls ends (an after-message rule's line) is placed by Pi at that round's end, as an input of its own after the round's result, and the next request carries it there", async () => {
    const rigged = await memorySeat({ progressMs: 0, persistWithinMs: 0 });
    try {
      const conversation = await rigged.seat.side("steered");
      const due = [fired("mind-the-lamp", "after-message", "Fixture rule: mind the lamp.")];
      const rig = await rigAgent({ id: "lead-1", definition: "lead" }, [{ pieces: [{ call: "note_read", args: {}, id: "n-1" }] }, { pieces: [{ text: "Done." }] }], {
        tools: [tool("note_read", async () => said("The lamp is lit."))],
        afterMessage: { due: () => due.splice(0) },
        loop: await rigged.seat.loop(conversation, { fresh: true }, rigged.seat.own),
      });
      expect(await rig.runner.start({ messages: [user("Fixture: check the lamp.")] }).done).toMatchObject({ status: "done" });
      const second = rig.scripted.requests[1]!.messages.filter((message) => message.role !== "system");
      expect(second.slice(-2).map((message) => message.role)).toEqual(["toolResult", "user"]);
      expect(textOf(second.at(-1)!)).toContain("Fixture rule: mind the lamp.");
      // In the record: the result's entry, then the steer's, given as a steer.
      const handle = await rigged.seat.harness.conversation(conversation, rigged.seat.own);
      const placed = (await entriesOf(handle!, rigged.seat.own)).flatMap((entry) => (entry.kind === "pi.tool-result" ? ["result"] : entry.kind === INPUT && (entry.data as { as?: unknown } | undefined)?.as === "steer" ? ["steer"] : []));
      expect(placed).toEqual(["result", "steer"]);
    } finally {
      await rigged.close();
    }
  });

  test("inCall marks the active call inactive once finished, and outsideCall hides any active call immediately", async () => {
    const rigged = await memorySeat({ progressMs: 0, persistWithinMs: 0 });
    try {
      const conversation = await rigged.seat.side("calls-lifetime");
      const loop = await rigged.seat.loop(conversation, { fresh: true }, rigged.seat.own);
      let duringCall = false;
      let insideOutsideCall = true;
      let escapedRead: (() => boolean) | undefined;
      const rig = await rigAgent({ id: "lead-1", definition: "lead" }, [{ pieces: [{ call: "note_read", args: {}, id: "n-1" }] }, { pieces: [{ text: "Done." }] }], {
        tools: [
          tool("note_read", async () => {
            duringCall = rigged.seat.current() !== undefined;
            insideOutsideCall = outsideCall(() => rigged.seat.current() !== undefined);
            // Simulate a detached closure escaping the tool's AsyncLocalStorage scope.
            const escaped = Promise.resolve().then(() => rigged.seat.current() !== undefined);
            escapedRead = () => false;
            void escaped.then((seen) => {
              escapedRead = () => seen;
            });
            return said("Checked.");
          }),
        ],
        loop,
      });
      expect(await rig.runner.start({ messages: [user("Fixture: check call lifetime.")] }).done).toMatchObject({ status: "done" });
      expect(duringCall).toBe(true);
      expect(insideOutsideCall).toBe(false);
      // Even a timer/callback that inherited CALLS sees undefined once inCall has finished or its signal aborted.
      let afterCall!: Promise<boolean>;
      await rigged.seat.inCall({} as never, loop as never, rigged.seat.own, async () => {
        afterCall = new Promise<boolean>((resolve) => {
          setTimeout(() => resolve(rigged.seat.current() !== undefined), 0);
        });
      });
      expect(await afterCall).toBe(false);
      expect(escapedRead?.()).toBe(true);
      const aborted = new AbortController();
      let whileAborted = true;
      await rigged.seat.inCall({} as never, loop as never, { ...rigged.seat.own, abortSignal: aborted.signal }, async () => {
        aborted.abort();
        whileAborted = rigged.seat.current() !== undefined;
      });
      expect(whileAborted).toBe(false);
    } finally {
      await rigged.close();
    }
  });
}

/** Runs this file as the process that is killed, until it says it is where it waits, then kills it. */
async function killedAt(file: string, where: "request" | "tool", safe = false): Promise<string> {
  const child = Bun.spawn([process.execPath, import.meta.path], { env: { ...process.env, SEAT_CHILD: file, SEAT_CHILD_IN: where, ...(safe ? { SEAT_CHILD_SAFE: "1" } : {}) }, stdout: "pipe", stderr: "inherit" });
  const reader = child.stdout.getReader();
  let heard = "";
  while (!heard.includes("asked")) {
    const { value, done } = await reader.read();
    if (done) break;
    heard += new TextDecoder().decode(value);
  }
  child.kill(9);
  await child.exited;
  return heard;
}
