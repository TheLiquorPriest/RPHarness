// RPH's close while work of its own is under way that no turn's call waits on (task 4.89): a writer's
// warm read in flight and one due, a judge's call in flight, the open of a database an earlier build
// wrote (its copy and its move to this pi durable's schema), and the take-up of a turn's, a talk's and
// a piece's run a close left parked. In each the close ends, every database is free to another process
// once it has resolved, and nothing is lost: the work goes on at the next start. Every name and text is
// invented.
import { copyFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "bun:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { RunScope } from "../../src/contract";
import { gate, type RecordedRequest, type Reply } from "../../src/testing/rig";
import { CHARACTER, CHAT, request, type Stage, stage, stageAt, textOf, USER, WatchedSink } from "../harness/support";
import { anthropicStream, anthropicTurn, eventStream, scriptedFetch, type Sent } from "../model/support";
import { all } from "../standing/support";
import { FIXTURE_FILES, FIXTURE_REPLY } from "./fixtures/pi-schema-turn";
import { Seat } from "../../src/durable/seat";
import { lockedToAnother } from "./locks";

const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: []\n---\nFixture keeper: you keep the lamp.\n";
const WATCH = "---\nname: watch\ndescription: Fixture watch.\nmodel: default\nstanding: true\ntools: []\n---\nFixture watch: you watch the shore.\n";
const FILES = { ".agents/keeper.md": KEEPER, ".agents/watch.md": WATCH };
const THREAD: RunScope = { user: USER, chat: CHAT, session: "talk-1" };

/** A model call nobody answers. */
const silent = (): Promise<never> => new Promise<never>(() => undefined);

/** Waits in real time until `holds`: what is under way writes the disk, which no turn of the event loop finishes. */
async function until(holds: () => boolean): Promise<void> {
  for (let waited = 0; waited < 2_000 && !holds(); waited++) await Bun.sleep(5);
  expect(holds()).toBe(true);
}

/** Closes the stage's harness and makes it again over the same folder, and asks that every database was free once the close had resolved. */
async function closedFree(s: Stage): Promise<void> {
  await s.harness.close();
  expect(lockedToAnother(s.dir)).toEqual([]);
  await s.restart(true);
}

test("a turn's run taken up after a close, the close coming while its taken-up call is with the model: the close ends with every database free, and the next start takes the run up whole and answers", async () => {
  const s = await stage({ durable: true, files: FILES, answers: [{ pieces: [{ hold: gate() }] }, silent, { pieces: [{ text: "<reply>Fixture: the lamp is lit.</reply>" }] }] });
  try {
    void s.turn(request("t1", { lead: "keeper" }));
    await until(() => s.model.requests.length === 1);
    await closedFree(s);
    const going = s.turn(request("t1", { lead: "keeper", resume: {} }));
    await until(() => s.model.requests.length === 2);
    await closedFree(s);
    expect((await going).outcome).toMatchObject({ status: "failed", error: { code: "closed" } });
    expect(await s.harness.resumable(request("t1").scope)).toMatchObject({ cause: "restart", parked: true });
    const { outcome, sink } = await s.turn(request("t1", { lead: "keeper", resume: {} }));
    expect(outcome.status).toBe("released");
    expect(sink.text).toContain("Fixture: the lamp is lit.");
    expect(await s.harness.live.waiting(USER, CHAT)).toEqual([]);
  } finally {
    await s.close();
  }
}, 30_000);

test("a talk's run taken up after a close by the thread's next message, the close coming while its call is with the model: the close ends with every database free, and the next message after the start takes the run up and is answered", async () => {
  const s = await stage({ durable: true, files: FILES, answers: [{ pieces: [{ hold: gate() }] }, silent, { pieces: [{ text: "Fixture: lit since dusk." }] }] });
  try {
    void s.harness.talk!(THREAD, "keeper", "Fixture: is the lamp lit?", new WatchedSink());
    await until(() => s.model.requests.length === 1);
    await closedFree(s);
    const cut = new WatchedSink();
    const going = s.harness.talk!(THREAD, "keeper", "Fixture: and now?", cut);
    await until(() => s.model.requests.length === 2);
    await closedFree(s);
    await going;
    expect(cut.errors.map((error) => error.code)).toEqual(["closed"]);
    const next = new WatchedSink();
    await s.harness.talk!(THREAD, "keeper", "Fixture: once more?", next);
    expect(next.text).toBe("Fixture: lit since dusk.");
    // Every message given stands in the thread.
    const said = (await s.harness.talks!.read(THREAD)).entries.filter((entry) => entry.kind === "user").map((entry) => entry.text);
    expect(said).toEqual(["Fixture: is the lamp lit?", "Fixture: and now?", "Fixture: once more?"]);
  } finally {
    await s.close();
  }
}, 30_000);

test("a piece's run taken up after a close by the session's next words, the close coming while its call is with the model: the close ends with every database free, and the next words after the start take the run up, with every word given", async () => {
  const asked: RecordedRequest[] = [];
  const answer = (reply: () => Reply | Promise<Reply>) => (r: RecordedRequest) => (asked.push(r), reply());
  const s = await stage({ durable: true, files: FILES, answers: [answer(() => ({ pieces: [{ hold: gate() }] })), answer(silent), answer(() => ({ pieces: [{ text: "Fixture watch: the shore is clear." }] }))] });
  try {
    expect(await s.harness.live.tell(USER, CHAT, "@watch", "Fixture words: watch the shore.")).toBe("woken");
    await until(() => asked.length === 1);
    await closedFree(s);
    expect(await s.harness.live.tell(USER, CHAT, "@watch", "Fixture words: report.")).toBe("woken");
    await until(() => asked.length === 2);
    await closedFree(s);
    expect(await s.harness.live.tell(USER, CHAT, "@watch", "Fixture words: once more.")).toBe("woken");
    await s.trace.seen((record) => record.event.kind === "agent_ended" && record.agent?.key === "watch" && asked.length === 3);
    for (const words of ["Fixture words: watch the shore.", "Fixture words: report.", "Fixture words: once more."]) expect(all(asked[2]!)).toContain(words);
  } finally {
    await s.close();
  }
}, 30_000);

test("a judge's call in flight when the close comes, the lead waiting on its answer: the close ends with every database free, and the turn is offered to be gone on with", async () => {
  const QUESTION = "Does it promise a reward?";
  const LEAD = "---\nname: lead\ndescription: Fixture lead.\nmodel: default\ntools: [todo]\ngiven:\n  - briefing\n---\nFixture lead: you run the turn.\n";
  const RULE = `---\ndescription: Fixture - a reward promised.\nagents: [lead]\nscope: [text]\nquestion: ${QUESTION}\ninterrupt: always\n---\nFixture rule: no reward is promised here.\n`;
  const judging = (r: RecordedRequest): boolean => r.messages.some((message) => textOf(message).includes(QUESTION));
  const route = (r: RecordedRequest): Reply | Promise<Reply> => (judging(r) ? silent() : { pieces: [{ text: "A reward awaits whoever climbs." }, { call: "todo", args: { items: [{ text: "climb the tower" }] } }] });
  const s = await stage({ durable: true, files: { ".agents/lead.md": LEAD, ".rules/fixture-reward.md": RULE }, answers: Array(4).fill(route) });
  try {
    void s.turn(request("t1", { lead: "lead" }));
    await until(() => s.model.requests.some(judging));
    await closedFree(s);
    expect(await s.harness.resumable(request("t1").scope)).toBeDefined();
  } finally {
    await s.close();
  }
}, 30_000);

/** The writer's warm read: a request for one token. */
const isWarm = (sent: Sent): boolean => (sent.body as Record<string, unknown>)["max_tokens"] === 1;
const CHIEF = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [write_reply, reply_release]\ngiven: [prompt:*]\nwriter: scribe\n---\nFixture chief: you run the turn.\n";
const SCRIBE = "---\nname: scribe\ndescription: Fixture writer.\nmodel: default\ntools: []\ngiven: [prompt:*, brief]\n---\nFixture scribe: you write the reply.\n";
/** When pi-ai reads a request asked the short lifetime again: nine tenths of its five minutes. */
const DUE = 270_000;

for (const when of ["in flight", "due"] as const) {
  test(`a writer's warm read ${when} when the close comes: the close ends with every database free, no read is made after it, and the turn is offered to be gone on with`, async () => {
    const tool = (id: string, name: string, input: Record<string, unknown>) => eventStream(anthropicStream(anthropicTurn({ tool: { id, name, input } })));
    const text = (said: string) => eventStream(anthropicStream(anthropicTurn({ text: said })));
    const answers = [() => tool("toolu_1", "write_reply", { part: "arrival", brief: "Fixture brief: Wren reaches the quay." }), () => text("Wren reaches the quay."), () => new Promise<Response>(() => undefined)];
    let calls = 0;
    const { fetch, sent } = scriptedFetch((one) => {
      // A warm read the provider never answers.
      if (isWarm(one)) return new Promise<Response>(() => undefined);
      const next = answers[calls] ?? (() => new Promise<Response>(() => undefined));
      calls += 1;
      return next();
    });
    const s = await stage({ durable: true, files: { ".agents/chief.md": CHIEF, ".agents/scribe.md": SCRIBE }, fetch, answers: [] });
    try {
      const saved = await s.harness.models.save(USER, { name: "Claude", provider: "anthropic", auth: "key", model: "claude-sonnet-4-5" }, "sk-ant-api03-Wren0123456789abcdefHale");
      await s.harness.models.setDefault(USER, saved.id);
      void s.turn(request("t1", { lead: "chief" }));
      // The writer's first part is written; the lead's next request is out.
      await until(() => sent.filter((one) => !isWarm(one)).length >= 3);
      if (when === "in flight") {
        s.clock.advance(DUE);
        await until(() => sent.some(isWarm));
      }
      const before = sent.length;
      await s.harness.close();
      expect(lockedToAnother(s.dir)).toEqual([]);
      // A read due after the close is never made.
      s.clock.advance(DUE * 2);
      await Bun.sleep(50);
      expect(sent.length).toBe(before);
      await s.restart(true);
      expect(await s.harness.resumable(request("t1").scope)).toMatchObject({ cause: "restart", parked: true });
    } finally {
      await s.close();
    }
  }, 30_000);
}

for (const delay of [0, 1, 3, 10]) {
  test(`the open of a database an earlier build wrote, under way when the close comes ${delay} ms after the turn that opens it: the close ends with every database free, and the session goes on at the next start with what the earlier build kept`, async () => {
    // Before the close the model never answers; after it, it answers the next turn.
    let closed = false;
    const route = (): Reply | Promise<Reply> => (closed ? { pieces: [{ text: "<reply>She climbs back to the near ledge.</reply>" }] } : silent());
    const { s, folder } = await (async () => {
      const base = await stage({ durable: true, files: FIXTURE_FILES, answers: [] });
      const dir = base.dir;
      await base.close();
      // At the chat's place: a chat's database an earlier pi durable wrote.
      const folder = join(dir, "files", "chats", CHARACTER, CHAT);
      await mkdir(folder, { recursive: true });
      await copyFile(join(import.meta.dir, "fixtures", "pi-schema-2", "rph.sqlite"), join(folder, "rph.sqlite"));
      return { s: await stageAt(dir, { durable: true, files: FIXTURE_FILES, answers: Array(4).fill(route) }), folder };
    })();
    try {
      // The turn opens the chat's database, which is copied and moved on as it opens; the close comes at once.
      const going = s.turn(request("t2", { lead: "chief" }));
      await Bun.sleep(delay);
      await closedFree(s);
      closed = true;
      await going;
      const { outcome } = await s.turn(request("t3", { lead: "chief" }));
      expect(outcome.status).toBe("released");
      await s.harness.close();
      expect(lockedToAnother(s.dir)).toEqual([]);
      // The session's conversation is the one the earlier build made: its reply and this turn's are both in it.
      const seat = await Seat.open({ file: join(folder, "rph.sqlite"), restartLimit: 5, progressMs: 100, persistWithinMs: 1000, report: () => undefined });
      try {
        const scene = await seat.find("s1", BACKGROUND_CONTEXT);
        const entries = await (await seat.harness.conversation(scene!, BACKGROUND_CONTEXT))!.entries({ order: "ascending" }, 500, undefined, BACKGROUND_CONTEXT);
        const answers = entries.items.filter((entry) => entry.kind === "pi.assistant").map((entry) => JSON.stringify(entry.model));
        expect(answers.findIndex((text) => text.includes(FIXTURE_REPLY))).toBeGreaterThanOrEqual(0);
        expect(answers.findIndex((text) => text.includes("She climbs back to the near ledge."))).toBeGreaterThan(answers.findIndex((text) => text.includes(FIXTURE_REPLY)));
      } finally {
        await seat.close();
      }
    } finally {
      await s.close();
    }
  }, 30_000);
}
