// The Assistant's talk threads (build 3, A1): a thread of a chat and one of no chat, each listed and
// read from the work its database keeps (the user's messages, the agent's words and thinking, each
// tool call with its arguments and its answer), paged; a message to a busy thread joining its work as
// `talk.whileBusy` says, a steer at its next call or a follow-up once it would end; a run shown in the
// live view as the thread's `run`, stopped by `stop` with no signal; and a thread closed, then opened
// again by its next message. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { dirname } from "node:path";
import type { RunScope } from "../../src/contract";
import { CHAT, gate, said, type Stage, stage, USER, WatchedSink } from "../harness/support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [todo]\n---\nFixture keeper: you answer the user about the lighthouse.\n";
const THREAD: RunScope = { user: USER, chat: CHAT, session: "talk-1" };
const BUILDING: RunScope = { user: USER, session: "talk-world" };

test("a thread of a chat is listed with its agent and first line, read from its work with thinking, tool calls and their answers, closed, and opened again by its next message", async () => {
  const s = (open = await stage({
    durable: true,
    files: { ".agents/keeper.md": KEEPER },
    answers: [
      { pieces: [{ thinking: "The log first." }, { text: "Checking the log." }, { call: "todo", args: { items: [{ text: "read the lamp log" }] }, id: "c-1" }] },
      { pieces: [{ text: "The lamp was lit at dusk." }] },
      { pieces: [{ text: "Yes, twice." }] },
    ],
  }));
  expect(s.harness.talks).toBeDefined();
  const first = new WatchedSink();
  await s.harness.talk!(THREAD, "keeper", "Fixture: was the lamp lit?\nAsk the keeper.", first);
  expect(first.finished).toHaveLength(1);

  const { talks } = await s.harness.talks!.list(USER, { chat: CHAT });
  expect(talks).toEqual([{ session: "talk-1", chat: CHAT, agent: "keeper", opened: expect.any(Number), last: expect.any(Number), state: "open", first: "Fixture: was the lamp lit?" }]);
  expect((await s.harness.talks!.list(USER, { chat: null })).talks).toEqual([]);

  const { entries, before } = await s.harness.talks!.read(THREAD);
  expect(before).toBeUndefined();
  expect(entries.map(({ id: _id, at: _at, ...entry }) => entry)).toEqual([
    { kind: "user", text: "Fixture: was the lamp lit?\nAsk the keeper." },
    { kind: "agent", agent: { id: "keeper", definition: "keeper" }, text: "Checking the log.", thinking: "The log first." },
    { kind: "tool", agent: { id: "keeper", definition: "keeper" }, call: "c-1", tool: "todo", arguments: { items: [{ text: "read the lamp log" }] }, answer: expect.stringContaining("1 open") },
    { kind: "agent", agent: { id: "keeper", definition: "keeper" }, text: "The lamp was lit at dusk." },
  ]);

  const closed = await s.harness.talks!.close(THREAD);
  expect(closed.state).toBe("closed");
  expect((await s.harness.sessions.get(THREAD as never))?.state).toBe("closed");
  await s.harness.talk!(THREAD, "keeper", "Fixture: did it stay lit?", new WatchedSink());
  expect((await s.harness.talks!.get(THREAD))?.state).toBe("open");
  expect((await s.harness.sessions.get(THREAD as never))?.state).toBe("open");
});

test("a thread of no chat keeps its database at the user's level, reads the global level, and is listed apart from any chat's", async () => {
  const s = (open = await stage({ durable: true, files: { ".agents/keeper.md": KEEPER }, answers: [{ pieces: [{ text: "A world starts with its places." }] }] }));
  const sink = new WatchedSink();
  await s.harness.talk!(BUILDING, "keeper", "Fixture: how do I start a world?", sink);
  expect(sink.text).toBe("A world starts with its places.");
  expect(sink.finished).toHaveLength(1);
  const file = await s.env.durable!.file({ user: USER, session: "talk-world" });
  expect(file).not.toContain(`/chats/`);
  expect(existsSync(file) || existsSync(dirname(file))).toBe(true);
  expect((await s.harness.talks!.list(USER, { chat: null })).talks.map((one) => [one.session, one.chat])).toEqual([["talk-world", undefined]]);
  expect((await s.harness.talks!.list(USER, { chat: CHAT })).talks).toEqual([]);
  expect((await s.harness.talks!.read(BUILDING)).entries.map((entry) => entry.kind)).toEqual(["user", "agent"]);
});

for (const whileBusy of ["steer", "follow-up"] as const) {
  test(`a message to a busy thread with talk.whileBusy ${whileBusy} joins its work ${whileBusy === "steer" ? "at its next call" : "once it would end"}, and its read marks it so`, async () => {
    let s: Stage;
    let given: Promise<void> | undefined;
    s = open = await stage({
      durable: true,
      files: { ".agents/keeper.md": KEEPER },
      config: `talk:\n  whileBusy: ${whileBusy}\n`,
      modelAsked: async (asked) => {
        // While its first call is out, the user writes again.
        if (asked === 1) given = s.harness.talk!(THREAD, "keeper", "Fixture: and the fog bell?", new WatchedSink());
      },
      answers: [
        { pieces: [{ text: "Checking the log." }, { call: "todo", args: { items: [{ text: "read the lamp log" }] } }] },
        { pieces: [{ text: "The lamp was lit." }] },
        { pieces: [{ text: "The fog bell rang twice." }] },
      ],
    });
    const sink = new WatchedSink();
    await s.harness.talk!(THREAD, "keeper", "Fixture: was the lamp lit?", sink);
    await given;
    const second = JSON.stringify(s.model.requests[1]!.messages);
    if (whileBusy === "steer") {
      // In with the call after the tool's: then the agent answers, and is done.
      expect(second).toContain("Fixture: and the fog bell?");
      expect(sink.text).toBe("Checking the log.The lamp was lit.");
    } else {
      // Not until the agent would have ended: then its work goes on with it, in the same run.
      expect(second).not.toContain("Fixture: and the fog bell?");
      expect(JSON.stringify(s.model.requests[2]!.messages)).toContain("Fixture: and the fog bell?");
      expect(sink.text).toBe("Checking the log.The lamp was lit.The fog bell rang twice.");
    }
    const users = (await s.harness.talks!.read(THREAD)).entries.filter((entry) => entry.kind === "user");
    expect(users.map(({ id: _id, at: _at, ...entry }) => entry)).toEqual([{ kind: "user", text: "Fixture: was the lamp lit?" }, { kind: "user", text: "Fixture: and the fog bell?", ...(whileBusy === "steer" ? { steer: true } : { followUp: true }) }]);
  });
}

test("a thread's run is in the live view as its run while it works, and stop ends it with no signal of the host's", async () => {
  const running = gate();
  const s = (open = await stage({
    durable: true,
    files: { ".agents/keeper.md": "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [lamp_check]\n---\nFixture keeper.\n" },
    tools: {
      lamp_check: {
        tier: "read",
        description: "Fixture: checks the lamp, slowly.",
        run: async (_args, ctx) => {
          running.open();
          await new Promise<void>((done) => ctx.signal?.addEventListener("abort", () => done(), { once: true }));
          return said("Checked.");
        },
      },
    },
    answers: [{ pieces: [{ call: "lamp_check", args: {}, id: "l-1" }] }],
  }));
  const sink = new WatchedSink();
  const talking = s.harness.talk!(THREAD, "keeper", "Fixture: check the lamp.", sink);
  await running.opened;
  const run = (await s.harness.talks!.get(THREAD))?.run;
  expect(run).toBeDefined();
  expect(s.harness.live.running(USER)).toContainEqual(expect.objectContaining({ run, what: "talk" }));
  expect(await s.harness.talks!.stop(THREAD)).toBe(true);
  await talking;
  expect(sink.errors.map((error) => error.code)).toEqual(["stopped"]);
  expect(s.trace.of("run_ended").filter(record => record.run === run)).toMatchObject([{ event: { outcome: { status: "stopped" } } }]);
  expect((await s.harness.talks!.get(THREAD))?.run).toBeUndefined();
  expect(await s.harness.talks!.stop(THREAD)).toBe(false);
});

test("threads and a thread's entries are paged: a list by after and limit, newest opened first, and a read by before and limit, oldest first", async () => {
  const s = (open = await stage({
    durable: true,
    files: { ".agents/keeper.md": KEEPER },
    config: "talk:\n  page: 2\n  entriesPage: 3\n",
    answers: [{ pieces: [{ text: "One." }] }, { pieces: [{ text: "Two." }] }, { pieces: [{ text: "Three." }] }, { pieces: [{ text: "Again." }] }],
  }));
  for (const session of ["talk-a", "talk-b", "talk-c"]) {
    s.clock.advance(1000);
    await s.harness.talk!({ user: USER, chat: CHAT, session }, "keeper", `Fixture: ${session}`, new WatchedSink());
  }
  const page = await s.harness.talks!.list(USER, { chat: CHAT });
  expect(page.talks.map((one) => one.session)).toEqual(["talk-c", "talk-b"]);
  expect(page.next).toBe("talk-b");
  const rest = await s.harness.talks!.list(USER, { chat: CHAT }, { after: page.next! });
  expect(rest.talks.map((one) => one.session)).toEqual(["talk-a"]);
  expect(rest.next).toBeUndefined();
  expect((await s.harness.talks!.list(USER, { chat: CHAT }, { limit: 3 })).talks).toHaveLength(3);

  const a = { user: USER, chat: CHAT, session: "talk-a" };
  await s.harness.talk!(a, "keeper", "Fixture: again", new WatchedSink());
  // Four entries: two messages, two answers; a page of three, then the one before it.
  const last = await s.harness.talks!.read(a);
  expect(last.entries.map((entry) => (entry.kind === "user" || entry.kind === "agent" ? entry.text : entry.kind))).toEqual(["One.", "Fixture: again", "Again."]);
  expect(last.before).toBe(last.entries[0]!.id);
  const earlier = await s.harness.talks!.read(a, { before: last.before! });
  expect(earlier.entries.map((entry) => (entry.kind === "user" || entry.kind === "agent" ? entry.text : entry.kind))).toEqual(["Fixture: talk-a"]);
  expect(earlier.before).toBeUndefined();
  expect((await s.harness.talks!.read(a, { limit: 1 })).entries).toHaveLength(1);
});

test("a thread no message opened has no view and no entries, nothing to stop, and cannot be closed", async () => {
  const s = (open = await stage({ durable: true, answers: [] }));
  expect(await s.harness.talks!.get(THREAD)).toBeUndefined();
  expect(await s.harness.talks!.read(THREAD)).toEqual({ entries: [] });
  expect(await s.harness.talks!.stop(THREAD)).toBe(false);
  await expect(s.harness.talks!.close(THREAD)).rejects.toThrow("no message opened it");
});
