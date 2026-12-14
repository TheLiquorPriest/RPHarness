// A talk thread's messages as they race its run (build 3, A1's mends): a message sent to a new
// thread before its first model call is taken; a run stopped before its first call leaves its
// message in the thread, unanswered, and the next message's run takes it; two messages sent back to
// back are both answered; a message sent while a stop is under way runs; and a thread closed while a
// run goes on gets that run's answer. Each race is made certain by holding the model's first call.
// Every text is invented.
import { afterEach, expect, spyOn, test } from "bun:test";
import { Seat } from "../../src/durable/seat";
import type { RunScope, TalkEntry } from "../../src/contract";
import { CHAT, gate, type Stage, stage, USER, WatchedSink } from "../harness/support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\n---\nFixture keeper: you answer about the lighthouse.\n";
const THREAD: RunScope = { user: USER, chat: CHAT, session: "talk-1" };

/** What the user said in each request, in order. */
function said(s: Stage): string[][] {
  return s.model.requests.map((sent) => sent.messages.filter((message) => message.role === "user").map((message) => (typeof message.content === "string" ? message.content : message.content.map((part) => (part.type === "text" ? part.text : "")).join(""))));
}

/** An entry without its id and time, of each kind. */
type Bare = TalkEntry extends infer E ? (E extends TalkEntry ? Omit<E, "id" | "at"> : never) : never;

/** The thread's entries without their ids and times. */
async function entries(s: Stage): Promise<Bare[]> {
  return (await s.harness.talks!.read(THREAD)).entries.map(({ id: _id, at: _at, ...entry }) => entry as Bare);
}

test("admissions queued when close begins cannot start a new run or be acknowledged", async () => {
  const s = (open = await stage({ durable: true, files: { ".agents/keeper.md": KEEPER }, answers: [] }));
  const sinks = [new WatchedSink(), new WatchedSink()];
  const stored: number[] = [];
  const sends = sinks.map((sink, i) => s.harness.talk!(THREAD, "keeper", `Fixture: ${i}`, sink, undefined, { stored: () => stored.push(i) }));
  await Promise.all([...sends, s.harness.close()]);
  expect(stored).toEqual([]);
  expect(sinks.map((sink) => sink.errors.map((error) => error.code))).toEqual([["closed"], ["closed"]]);
  expect(s.model.requests).toEqual([]);
});

test("each concurrent send is acknowledged once in order before the first reply, and those inputs survive a restart in order", async () => {
  const started = Promise.withResolvers<void>();
  const s = (open = await stage({
    durable: true,
    files: { ".agents/keeper.md": KEEPER },
    answers: [() => {
      started.resolve();
      return { pieces: [{ hold: gate() }, { text: "Not sent." }] };
    }, { pieces: [{ text: "Fixture: all logged." }] }],
  }));
  const stored: string[] = [];
  const send = (text: string) => s.harness.talk!(THREAD, "keeper", text, new WatchedSink(), undefined, { stored: () => stored.push(text) });
  const messages = ["Fixture: first.", "Fixture: second.", "Fixture: third."];
  let ended = false;
  const first = send(messages[0]!).then(() => { ended = true; });
  await started.promise;
  expect(stored).toEqual(messages.slice(0, 1));
  await Promise.all(messages.slice(1).map(send));
  expect(stored).toEqual(messages);
  expect(ended).toBe(false);
  await s.restart(true);
  await first;
  await send("Fixture: continue.");
  expect(stored).toEqual([...messages, "Fixture: continue."]);
  expect((await entries(s)).flatMap((entry) => entry.kind === "user" ? [entry.text] : [])).toEqual(stored);
});

test("a failed busy input submission is not acknowledged as stored", async () => {
  const held = gate();
  const started = Promise.withResolvers<void>();
  const s = (open = await stage({ durable: true, files: { ".agents/keeper.md": KEEPER }, answers: [() => {
    started.resolve();
    return { pieces: [{ hold: held }, { text: "Fixture: answered." }] };
  }] }));
  const give = Seat.prototype.give;
  let seat: Seat | undefined;
  const observed = spyOn(Seat.prototype, "give").mockImplementation(function (this: Seat, ...args: Parameters<typeof give>) {
    seat = this;
    return give.apply(this, args);
  });
  const first = s.harness.talk!(THREAD, "keeper", "Fixture: first.", new WatchedSink());
  try {
    await started.promise;
    // Fail only this admission's lookup in Pi, without destroying the session of the ongoing request.
    const error = new Error("Fixture: cannot open conversation for submission.");
    const lookup = spyOn(seat!.harness, "conversation").mockRejectedValueOnce(error);
    try {
      let stored = false;
      const rejected = s.harness.talk!(THREAD, "keeper", "Fixture: not stored.", new WatchedSink(), undefined, { stored: () => { stored = true; } });
      expect(await rejected.catch((cause: unknown) => cause)).toBe(error);
      expect(stored).toBe(false);
    } finally {
      lookup.mockRestore();
    }
  } finally {
    observed.mockRestore();
    held.open();
    await first;
  }
});

test("a message sent to a new thread while its agent is made, before its first model call, is taken by that run and answered", async () => {
  let s: Stage;
  let second: Promise<void> | undefined;
  const sink = new WatchedSink();
  s = open = await stage({
    durable: true,
    files: { ".agents/keeper.md": KEEPER },
    // As its agent is made, before any call, the user writes again.
    modelAsked: async (asked) => {
      if (asked === 1) second = s.harness.talk!(THREAD, "keeper", "Fixture: and the bell?", sink);
    },
    // The first call waits until that message is the thread's.
    answers: [
      async () => {
        await second;
        return { pieces: [{ text: "Lit, and the bell rang." }] };
      },
      { pieces: [{ text: "Fixture: a run of its own." }] },
    ],
  });
  const first = new WatchedSink();
  await s.harness.talk!(THREAD, "keeper", "Fixture: is the lamp lit?", first);
  await second;
  await s.harness.talks!.get(THREAD);
  expect(said(s).flat()).toContain("Fixture: and the bell?");
  expect(first.text + sink.text).toContain("Lit, and the bell rang.");
  const read = await entries(s);
  expect(read.filter((entry) => entry.kind === "user").map((entry) => entry.kind === "user" && [entry.text, entry.unanswered === true])).toEqual([
    ["Fixture: is the lamp lit?", false],
    ["Fixture: and the bell?", false],
  ]);
  expect(read.at(-1)).toMatchObject({ kind: "agent" });
});

test("a message sent to a new thread during its first call, whose run then ends at its own limit without taking it, is run on its own after and answered to its own sink", async () => {
  const held = gate();
  // One call a run: the first ends there, the message given meanwhile never taken by it.
  const ONE_CALL = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [todo]\nlimits: { calls: 1 }\n---\nFixture keeper.\n";
  const s = (open = await stage({
    durable: true,
    files: { ".agents/keeper.md": ONE_CALL },
    answers: [{ pieces: [{ hold: held }, { call: "todo", args: { items: [{ text: "read the lamp log" }] } }] }, { pieces: [{ text: "The bell rang twice." }] }],
  }));
  const first = new WatchedSink();
  const talking = s.harness.talk!(THREAD, "keeper", "Fixture: is the lamp lit?", first);
  while (s.model.requests.length === 0) await new Promise((done) => setImmediate(done));
  const second = new WatchedSink();
  await s.harness.talk!(THREAD, "keeper", "Fixture: and the bell?", second);
  held.open();
  await talking;
  expect(first.errors.map((error) => error.code)).toEqual(["limit"]);
  expect(second.text).toBe("The bell rang twice.");
  expect(said(s).at(-1)).toContain("Fixture: and the bell?");
  const read = await entries(s);
  expect(read.filter((entry) => entry.kind === "user").map((entry) => entry.kind === "user" && [entry.text, entry.unanswered === true])).toEqual([
    ["Fixture: is the lamp lit?", false],
    ["Fixture: and the bell?", false],
  ]);
  expect(read.at(-1)).toMatchObject({ kind: "agent", text: "The bell rang twice." });
});

test("a run stopped before its first call keeps its message in the thread, unanswered, and the next message's run takes it first, in view", async () => {
  let s: Stage;
  let stopped: Promise<boolean> | undefined;
  s = open = await stage({
    durable: true,
    files: { ".agents/keeper.md": KEEPER },
    // As its agent is made, before any call, the user stops it.
    modelAsked: async (asked) => {
      if (asked === 1) stopped = s.harness.talks!.stop(THREAD);
    },
    // Asked of no call of the stopped run: the next message's is the first request.
    answers: [{ pieces: [{ text: "Both: the lamp is lit and the bell rang." }] }],
  });
  const first = new WatchedSink();
  await s.harness.talk!(THREAD, "keeper", "Fixture: is the lamp lit?", first);
  expect(await stopped).toBe(true);
  expect(first.errors.map((error) => error.code)).toEqual(["stopped"]);
  expect(s.model.requests).toHaveLength(0);
  expect(await entries(s)).toEqual([{ kind: "user", text: "Fixture: is the lamp lit?", unanswered: true }]);

  const next = new WatchedSink();
  await s.harness.talk!(THREAD, "keeper", "Fixture: and the bell?", next);
  expect(next.text).toBe("Both: the lamp is lit and the bell rang.");
  expect(said(s)).toEqual([["Fixture: is the lamp lit?", "Fixture: and the bell?"]]);
  expect(await entries(s)).toEqual([
    { kind: "user", text: "Fixture: is the lamp lit?" },
    { kind: "user", text: "Fixture: and the bell?" },
    { kind: "agent", agent: { id: "keeper", definition: "keeper" }, text: "Both: the lamp is lit and the bell rang." },
  ]);
});

test("two messages sent back to back to an idle thread are both taken and answered, neither left unanswered", async () => {
  const s = (open = await stage({ durable: true, files: { ".agents/keeper.md": KEEPER }, answers: [{ pieces: [{ text: "Fixture: one." }] }, { pieces: [{ text: "Fixture: two." }] }] }));
  const a = new WatchedSink();
  const b = new WatchedSink();
  await Promise.all([s.harness.talk!(THREAD, "keeper", "Fixture: first.", a), s.harness.talk!(THREAD, "keeper", "Fixture: second.", b)]);
  expect(said(s).flat()).toEqual(expect.arrayContaining(["Fixture: first.", "Fixture: second."]));
  const read = await entries(s);
  expect(read.filter((entry) => entry.kind === "user").map((entry) => entry.kind === "user" && entry.text)).toEqual(["Fixture: first.", "Fixture: second."]);
  expect(read.some((entry) => entry.kind === "user" && entry.unanswered === true)).toBe(false);
  expect(read.at(-1)).toMatchObject({ kind: "agent" });
});

test("a message sent while a stop is under way runs on its own after the stopped run, and is answered", async () => {
  const held = gate();
  const s = (open = await stage({
    durable: true,
    files: { ".agents/keeper.md": KEEPER },
    answers: [{ pieces: [{ hold: held }, { text: "Fixture: never said." }] }, { pieces: [{ text: "The bell rang." }] }],
  }));
  const first = new WatchedSink();
  const talking = s.harness.talk!(THREAD, "keeper", "Fixture: is the lamp lit?", first);
  while (s.model.requests.length === 0) await new Promise((done) => setImmediate(done));
  const stopping = s.harness.talks!.stop(THREAD);
  const second = new WatchedSink();
  const sending = s.harness.talk!(THREAD, "keeper", "Fixture: and the bell?", second);
  expect(await stopping).toBe(true);
  await Promise.all([talking, sending]);
  held.open();
  expect(first.errors.map((error) => error.code)).toEqual(["stopped"]);
  expect(second.text).toBe("The bell rang.");
  const read = await entries(s);
  expect(read.filter((entry) => entry.kind === "user").map((entry) => entry.kind === "user" && [entry.text, entry.unanswered === true])).toEqual([
    ["Fixture: is the lamp lit?", false],
    ["Fixture: and the bell?", false],
  ]);
  expect(read.at(-1)).toMatchObject({ kind: "agent", text: "The bell rang." });
});

test("a thread closed while its run goes on is closed at once, its run named while it lasts, and its entries take that run's answer", async () => {
  const held = gate();
  const s = (open = await stage({ durable: true, files: { ".agents/keeper.md": KEEPER }, answers: [{ pieces: [{ hold: held }, { text: "Lit since dusk." }] }] }));
  const sink = new WatchedSink();
  const talking = s.harness.talk!(THREAD, "keeper", "Fixture: is the lamp lit?", sink);
  while (s.model.requests.length === 0) await new Promise((done) => setImmediate(done));
  const closed = await s.harness.talks!.close(THREAD);
  expect(closed.state).toBe("closed");
  expect(closed.run).toBeDefined();
  held.open();
  await talking;
  expect(sink.text).toBe("Lit since dusk.");
  expect(await s.harness.talks!.get(THREAD)).toMatchObject({ state: "closed" });
  expect((await s.harness.talks!.get(THREAD))?.run).toBeUndefined();
  expect(await entries(s)).toEqual([
    { kind: "user", text: "Fixture: is the lamp lit?" },
    { kind: "agent", agent: { id: "keeper", definition: "keeper" }, text: "Lit since dusk." },
  ]);
});
