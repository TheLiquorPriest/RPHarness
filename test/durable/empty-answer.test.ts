// An answer stopped before anything of it came (Pi's ledger keeps what it spent) is no part of what an
// agent is sent, on any path its next request is built by: a talk's next run, a job gone on with, a
// standing session's next stretch, and an agent's own live work, which a helper kept between calls
// sends, a fork starts from and a summary is made of, stopped by its run or from outside it; nor a
// work rebuilt from its conversation. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { DurablePort, Log, RunScope, Scope } from "../../src/contract";
import { type SeatSettings, Seats } from "../../src/durable/seats";
import { StandingRecords } from "../../src/durable/standing";
import { machineClock } from "../../src/hosts/folder/basics";
import { memorySeat } from "../../src/testing/rig/seat";
import { CHAT, gate, request, type Stage, stage, USER, WatchedSink } from "../harness/support";
import { jobOf } from "../jobs/support";
import { rigAgent, textOf, user } from "../loop/support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

/** Whether any of `messages` is an answer with nothing in it. */
function emptyIn(messages: readonly AgentMessage[]): boolean {
  return messages.some((message) => "role" in message && message.role === "assistant" && message.content.every((part) => (part.type === "text" ? part.text === "" : part.type === "thinking" ? part.thinking === "" : false)));
}

/** Each message as `role:text`, the system's left out. */
function said(messages: readonly AgentMessage[]): string[] {
  return messages.flatMap((message) => ("role" in message && message.role !== "system" ? [`${message.role}:${textOf(message as never)}`] : []));
}

const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\n---\nFixture keeper: you answer about the lighthouse.\n";

test("a talk stopped before any of its answer came: the next message's request holds the first message, not the stopped answer", async () => {
  const held = gate();
  const s = (open = await stage({ durable: true, files: { ".agents/keeper.md": KEEPER }, answers: [{ pieces: [{ hold: held }, { text: "Never said." }] }, { pieces: [{ text: "The bell rang." }] }] }));
  const thread: RunScope = { user: USER, chat: CHAT, session: "talk-1" };
  const talking = s.harness.talk!(thread, "keeper", "Fixture: is the lamp lit?", new WatchedSink());
  while (s.model.requests.length === 0) await new Promise((done) => setImmediate(done));
  expect(await s.harness.talks!.stop(thread)).toBe(true);
  await talking;
  held.open();
  await s.harness.talk!(thread, "keeper", "Fixture: and the bell?", new WatchedSink());
  const next = s.model.requests[1]!.messages;
  expect(emptyIn(next)).toBe(false);
  expect(said(next)).toEqual(["user:Fixture: is the lamp lit?", "user:Fixture: and the bell?"]);
});

test("a job cancelled before any of its answer came, gone on with: its next request holds no stopped answer", async () => {
  const held = gate();
  const s = (open = await stage({ durable: true, files: { ".agents/keeper.md": KEEPER }, answers: [{ pieces: [{ hold: held }, { text: "Never said." }] }, { pieces: [{ text: "Seven bells." }] }] }));
  const job = jobOf(await s.harness.jobs.start(request("t1").scope, { agent: "keeper", brief: "Count the bells." }));
  while (s.model.requests.length === 0) await new Promise((done) => setImmediate(done));
  await s.harness.jobs.cancel(USER, job.id);
  await s.trace.seen(() => s.trace.of("job").some((record) => record.event.job.state === "cancelled"));
  held.open();
  jobOf(await s.harness.jobs.resume(USER, job.id));
  await s.trace.seen(() => s.trace.of("job").some((record) => record.event.job.state === "done"));
  expect(emptyIn(s.model.requests[1]!.messages)).toBe(false);
});

const KEY = "keeper:c-7";
const SETTINGS: SeatSettings = { progressMs: 100, persistWithinMs: 1000, resumeJobs: false, synchronous: "normal" };
const LOG: Log = { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };
const USAGE = { calls: 1, input: 10, cacheRead: 0, cacheWrite: 0, output: 5 };

test("a standing session's stretch stopped before any of its answer came: the next stretch starts from its words alone", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rph-empty-"));
  const port: DurablePort = { file: async (owner) => join(dir, owner.user, "chat" in owner ? owner.chat : `_${owner.session}`, "rph.sqlite"), earlierSessions: async () => [], earlier: async (owner) => join(dir, owner.user, owner.chat ?? "_", "sessions", owner.session, "rph.sqlite") };
  const seats = new Seats(port, LOG, SETTINGS);
  try {
    const records = new StandingRecords(seats, port, () => SETTINGS, LOG, machineClock);
    const scope: Scope = { user: "u-1", chat: "c-1", session: "scene-1" };
    const record = await records.open(scope, KEY);
    const on = async (asked: readonly string[]) => asked.map((turn) => (["t1", "t2"].includes(turn) ? ["t1", "t2"].indexOf(turn) : null));
    const given = await record.give({ to: KEY, from: { owner: true }, text: "Light the lamp.", attached: [], turn: "t1", wake: true, urgent: false });
    const first = await record.begin({ turn: "t1", cause: { run: "run-t1", turn: "t1" }, line: on, took: [given.id] });
    const held = gate();
    const stopped = await rigAgent({ id: "keeper-1", definition: "keeper" }, [{ pieces: [{ hold: held }, { text: "Never said." }] }], { loop: first.loop });
    const work = stopped.runner.start({ messages: [user("Light the lamp.")] });
    while (stopped.scripted.requests.length === 0) await new Promise((done) => setImmediate(done));
    work.stop();
    await work.done;
    held.open();
    await record.end(first.record.id, "stopped", { usage: USAGE, words: "" });

    const next = await record.begin({ turn: "t2", cause: { run: "run-t2", turn: "t2" }, line: on, took: [] });
    const rig = await rigAgent({ id: "keeper-1", definition: "keeper" }, [{ pieces: [{ text: "Trimmed." }] }], { loop: next.loop });
    await rig.runner.start({ messages: [user("Trim the wick.")] }).done;
    await record.end(next.record.id, "done", { usage: USAGE, words: "Trimmed." });
    const sent = rig.scripted.requests[0]!.messages;
    expect(emptyIn(sent)).toBe(false);
  } finally {
    await seats.close();
    await rm(dir, { recursive: true, force: true });
  }
});

for (const by of ["its run", "outside its run"] as const) {
  test(`an agent's call stopped by ${by} before any of its answer came: its next request (a helper kept between calls, what a fork starts from and a summary is made of) and its work rebuilt from its conversation hold no stopped answer`, async () => {
    const rig = await memorySeat();
    try {
      const conversation = await rig.seat.side("helper");
      const held = gate();
      const agent = await rigAgent({ id: "helper-1", definition: "helper" }, [{ pieces: [{ hold: held }, { text: "Never said." }] }, { pieces: [{ text: "The log is kept." }] }], { loop: await rig.seat.loop(conversation, { fresh: true }, rig.seat.own) });
      const work = agent.runner.start({ messages: [user("Read the log.")] });
      while (agent.scripted.requests.length === 0) await new Promise((done) => setImmediate(done));
      if (by === "its run") work.stop();
      else await rig.seat.stop(conversation, rig.seat.own);
      await work.done;
      held.open();
      await agent.runner.start({ messages: [user("Read it again.")] }).done;
      const next = agent.scripted.requests[1]!.messages;
      expect(emptyIn(next)).toBe(false);
      expect(said(next)).toEqual(["user:Read the log.", "user:Read it again."]);
      expect(emptyIn(await rig.seat.work(conversation, rig.seat.own))).toBe(false);
      // What a talk's next run, or a job gone on with, starts from: the conversation's work as a reopen finds it.
      const rebuilt = await rig.seat.loop(conversation, { fresh: false }, rig.seat.own);
      const again = await rigAgent({ id: "helper-1", definition: "helper" }, [{ pieces: [{ text: "Kept." }] }], { loop: rebuilt });
      await again.runner.start({ messages: [user("Once more.")] }).done;
      expect(emptyIn(again.scripted.requests[0]!.messages)).toBe(false);
    } finally {
      await rig.close();
    }
  });
}
