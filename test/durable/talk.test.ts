// A talk with an agent on the seat (build 2's design, §8 S8): the user's message runs the agent in
// its thread, its answer reaching the sink as it is written; a message while it works goes into its
// work at its next call; the next message goes on from the thread's work, after a restart too; each
// message is a run of the live view's and the trace's as a talk, and the thread a talk session that
// stays open. A host with no place for databases has no talk. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { createFolderHost, type FolderController, type FolderHost, type FolderEnrollment } from "../../src/hosts/folder";
import { readUse, talkUse } from "../../src/harness/stock-reads";
import type { RunScope } from "../../src/contract";
import { fauxAssistantMessage, fauxThinking, fauxToolCall } from "@earendil-works/pi-ai";
import { stamp } from "../../src/durable/spent";
import { Seats } from "../../src/durable/seats";
import { DEFAULT_SETTINGS } from "../../src/harness/settings";
import { talkEntries } from "../../src/harness/talk";
import { beginTalk, noteRun, TalkIndex, talkReads } from "../../src/durable/talk-index";
import { CHAT, gate, type Stage, stage, USER, WatchedSink } from "../harness/support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [todo]\n---\nFixture keeper: you answer the user about the lighthouse.\n";
const THREAD: RunScope = { user: USER, chat: CHAT, session: "talk-1" };

test("a talk runs the agent in its thread: its answer streams to the sink, a message while it works joins its work, and the next message goes on from the thread, after a restart too", async () => {
  let s: Stage;
  let steered: Promise<void> | undefined;
  const late = new WatchedSink();
  s = open = await stage({
    durable: true,
    files: { ".agents/keeper.md": KEEPER },
    modelAsked: async (asked) => {
      // While its first call is out, the user writes again.
      if (asked === 1) steered = s.harness.talk!(THREAD, "keeper", "Fixture: and the fog bell?", late);
    },
    answers: [
      { pieces: [{ text: "Checking the log." }, { call: "todo", args: { items: [{ text: "read the lamp log" }] } }] },
      { pieces: [{ text: "The lamp was lit at dusk; the fog bell rang twice." }] },
      { pieces: [{ text: "Yes, the keeper wrote it down." }] },
      { pieces: [{ text: "Three nights, all logged." }] },
    ],
  });
  expect(s.harness.talk).toBeDefined();

  const first = new WatchedSink();
  await s.harness.talk!(THREAD, "keeper", "Fixture: was the lamp lit last night?", first);
  await steered;
  expect(first.text).toBe("Checking the log.The lamp was lit at dusk; the fog bell rang twice.");
  expect(first.finished).toHaveLength(1);
  expect(late.text).toBe("");
  // The second request carried the message written while the first call was out.
  expect(JSON.stringify(s.model.requests[1]!.messages)).toContain("Fixture: and the fog bell?");

  const second = new WatchedSink();
  await s.harness.talk!(THREAD, "keeper", "Fixture: did anyone see it?", second);
  expect(second.text).toBe("Yes, the keeper wrote it down.");
  const carried = JSON.stringify(s.model.requests[2]!.messages);
  expect(carried).toContain("Fixture: was the lamp lit last night?");
  expect(carried).toContain("The lamp was lit at dusk; the fog bell rang twice.");
  expect(carried).toContain("Fixture: did anyone see it?");

  // Each message was a run of its own, a talk's, in the live view and the trace.
  const runs = s.trace.records.filter((record) => record.event.kind === "run_started");
  expect(runs.map((record) => (record.event.kind === "run_started" ? record.event.run : undefined))).toEqual(["talk", "talk"]);
  expect(s.trace.of("run_ended").map(r => r.run)).toEqual(runs.map(r => r.run));
  const view = await s.harness.sessions.get(THREAD);
  expect(view).toMatchObject({ kind: "talk", state: "open", turns: 2 });

  // Started again, the thread goes on from its work.
  await s.restart(true);
  const third = new WatchedSink();
  await s.harness.talk!(THREAD, "keeper", "Fixture: how many nights?", third);
  expect(third.text).toBe("Three nights, all logged.");
  const after = JSON.stringify(s.model.requests[3]!.messages);
  expect(after).toContain("Fixture: was the lamp lit last night?");
  expect(after).toContain("Yes, the keeper wrote it down.");
  expect(after).toContain("Fixture: how many nights?");
  expect(s.trace.of("resumed").filter((r) => "run" in r.event && r.event.run === "talk")).toEqual([]);

  const viewAtClose = (await s.harness.talks!.get(THREAD))!;
  await s.harness.close();
  const seats = new Seats(s.env.durable, s.env.log, DEFAULT_SETTINGS.durable);
  const scope = { ...THREAD, host: "fixture", principal: USER, generation: "g", path: { space: "fixture", branch: "b", epoch: "e" },
    grant: { space: "fixture", id: "g", rev: "1", kind: "grant", digest: "d" } };
  const limits = { scan: 3, bytes: 8192, rows: 10, chunk: 8, preview: 4 };
  const held = await seats.hold(THREAD, seats.latest);
  try {
    const seat = held.seat;
    const id = (await seat.find("talk:talk-1:keeper", seat.own))!;
    await seat.harness.commit(tx => beginTalk(tx, scope, viewAtClose, limits), seat.own);
    let issued: string | undefined;
    const index = new TalkIndex(seat, scope, id, "keeper", {
      scope: () => scope, limits: () => limits, writable: () => true,
      invocation: (_scope, conversation, assistant, call) => {
        const identity = JSON.stringify([conversation, assistant, call]);
        if (!issued) { issued = identity; return null; }
        return issued === identity ? "proof" : null;
      },
    }, talkEntries);
    await index.follow()();
    const reads = talkReads({ allowed: () => true, hold: () => seats.hold(THREAD, seats.latest), limits: () => limits,
      signingKey: crypto.getRandomValues(new Uint8Array(32)) }, () => "unknown");
    const entries = [];
    let cursor: string | undefined;
    do {
      const page = await reads.page(scope, { cursor });
      entries.push(...page.items);
      cursor = page.next;
    } while (cursor);
    const tool = entries.find(entry => entry.role === "tool")!;
    expect(tool).toMatchObject({ state: "completed", role: "tool", tool: "todo", invocation: "proof" });
    expect(tool.result).not.toBeNull();
    expect((await reads.entryRange(scope, tool.id, "arguments", tool.revision, 0, 8)).text).toContain("items");
    expect(entries.filter(entry => entry.role === "user")).toHaveLength(4);
    expect(entries.some(entry => entry.placement === "steer")).toBe(true);
  } finally {
    held.release();
    await seats.close();
  }
});

test("bounded talk replay tracks each conversation independently and leaves a stable cut on an idle sweep", async () => {
  const s = open = await stage({ durable: false, answers: [] });
  const seats = new Seats(undefined, s.env.log, DEFAULT_SETTINGS.durable);
  const scope = { ...THREAD, host: "fixture", principal: USER, generation: "g", path: { space: "fixture", branch: "b", epoch: "e" },
    grant: { space: "fixture", id: "g", rev: "1", kind: "grant", digest: "d" } };
  const view = { agent: "a", session: THREAD.session, chat: CHAT, opened: 1, last: 5, first: "one", state: "open" as const };
  const limits = { scan: 1, rows: 10, bytes: 8192, chunk: 8, preview: 4 };
  const writer = { scope: () => scope, writable: () => true, limits: () => limits };
  const reads = talkReads({ allowed: () => true, hold: () => seats.hold(THREAD, seats.latest), limits: () => ({ ...limits, scan: 10 }),
    signingKey: crypto.getRandomValues(new Uint8Array(32)) }, () => "active");
  const held = await seats.hold(THREAD, seats.latest);
  try {
    const { seat } = held;
    const a = await seat.conversation("talk:talk-1:a", seat.own);
    const b = await seat.conversation("talk:talk-1:b", seat.own);
    const run = { run: "r", generation: "g", high: 1, rev: "1" };
    const answer = fauxAssistantMessage([fauxThinking("inner"), fauxToolCall("todo", {}, { id: "first" }),
      fauxToolCall("todo", {}, { id: "second" })], { timestamp: 5 });
    stamp(answer, 5, { run: "r", agent: { id: "b", definition: "b" }, call: 1, connection: "c", model: "m" });
    await seat.harness.commit(async tx => {
      await beginTalk(tx, scope, view, limits, "r", ["a", "b"], "b");
      await noteRun(tx, scope, { ...run, state: "active" });
      await tx.appendEntry(a, { kind: "rph.input", model: [{ role: "user", content: "one", timestamp: 5 }] });
      await tx.appendEntry(b, { kind: "rph.input", model: [{ role: "user", content: "two", timestamp: 5 }] });
      await tx.appendEntry(b, { kind: "pi.assistant", model: [answer] });
    }, seat.own);
    const first = new TalkIndex(seat, scope, a, "a", writer, talkEntries);
    const second = new TalkIndex(seat, scope, b, "b", writer, talkEntries);
    await expect(first.batch(AbortSignal.abort())).rejects.toThrow();
    expect(await first.batch()).toBe(false);
    expect(await reads.head(scope)).toMatchObject({ indexState: "indexing" });
    expect((await reads.page(scope, {})).unavailable).toBe("indexing");
    for (let i = 0; i < 3; i++) expect(await second.batch()).toBe(true);
    expect(await second.batch()).toBe(false);
    const cut = await reads.head(scope);
    const catalog = await reads.heads(USER, { scope, chat: CHAT }, {});
    expect(cut).toMatchObject({ indexState: "ready", stoppable: { run: "r", generation: "g" } });
    const before = await reads.page(scope, {});
    expect(before.items.map(item => item.state)).toEqual(["interrupted", "completed", "completed", "pending", "pending"]);
    const thinking = before.items[2]!;
    expect(thinking).toMatchObject({ role: "agent", agent: { id: "b" }, truncated: { thinking: 5 } });
    expect((await reads.entryRange(scope, thinking.id, "thinking", thinking.revision, 0, 5)).text).toBe("inner");
    expect((await reads.entryRange(scope, thinking.id, "thinking", "", 0, 5)).unavailable).toBe("forbidden");
    expect(await second.batch()).toBe(false);
    await seat.harness.commit(tx => beginTalk(tx, scope, view, limits, "r", ["a", "b"], "b"), seat.own);
    expect(await reads.head(scope)).toEqual(cut);
    expect(await reads.heads(USER, { scope, chat: CHAT }, {})).toEqual(catalog);
    await seat.harness.commit(tx => noteRun(tx, scope, { ...run, state: "ended" }), seat.own);
    const ended = (await reads.page(scope, {})).items;
    expect(ended[0]).toMatchObject({ placement: "unanswered" });
    expect(ended.slice(3)).toMatchObject([{ call: "first", invocation: null, result: null, state: "unknown" },
      { call: "second", invocation: null, result: null, state: "unknown" }]);
    await seat.harness.commit(async tx => {
      await tx.appendEntry(a, { kind: "pi.assistant", model: [fauxAssistantMessage([], { stopReason: "aborted", timestamp: 6 })] });
    }, seat.own);
    await first.follow()();
    expect((await reads.page(scope, {})).items[0]?.placement).toBe("unanswered");
    await seat.harness.commit(async tx => {
      await tx.appendEntry(a, { kind: "pi.assistant", model: [fauxAssistantMessage("reply", { timestamp: 7 })] });
    }, seat.own);
    await first.follow()();
    expect((await reads.page(scope, {})).items[0]?.state).toBe("completed");
    await seat.harness.commit(async tx => {
      await tx.appendEntry(a, { kind: "pi.assistant", model: [fauxAssistantMessage([fauxToolCall("todo", { body: "x".repeat(10000) })])] });
    }, seat.own);
    expect(await first.batch()).toBe(false);
    expect((await reads.page(scope, {})).unavailable).toBe("overloaded");
    limits.bytes = 16384;
    limits.chunk = 1024;
    await first.follow()();
    expect((await reads.page(scope, {})).items.at(-1)).toMatchObject({ role: "tool", state: "unknown", invocation: null });
    await seat.harness.commit(async tx => { await tx.appendEntry(a, { kind: "rph.view", data: { placed: ["old"] } }); }, seat.own);
    await first.follow()();
    expect((await reads.page(scope, {})).unavailable).toBe("unknown");
  } finally {
    held.release();
    await seats.close();
  }
});

test("a host with no place for databases has no talk", async () => {
  const s = (open = await stage({ durable: false, answers: [] }));
  expect(s.harness.talk).toBeUndefined();
});

test("factory reads an enrolled talk on the live writer and on a reopened observer with fresh grants", async () => {
  let controller!: FolderController;
  let host: FolderHost | undefined;
  const s = open = await stage({ durable: true, files: { ".agents/keeper.md": KEEPER }, around: env => host ?? env,
    answers: [{ pieces: [{ text: "Amber" }, { text: " light" }] }, { pieces: [{ text: "Violet" }] }, { pieces: [{ text: "Blue" }] }, { pieces: [{ hold: gate() }] }] });
  const space = "shelf";
  const run = "first";
  const generation = "g1";
  const message = "Beacon";
  const { session, user, chat } = THREAD;
  let pin = true;
  const seen: string[][] = [];
  const active = await createFolderHost({ dir: s.dir, clock: s.clock, user, durable: true, authority: {
    key: randomBytes(32), connect(value) { controller = value; },
    registry: () => ({ rev: "one", actions: [], roles: [], predicates: [] }),
    limits: () => ({ rows: 30, bytes: 65536, scan: 64, preview: 128, chunk: 256, nodes: 1000, depth: 30, documentBytes: 65536,
      pieces: 8, observers: 4, graph: 20, inputBytes: 2048, minCheckMs: 100, maxCheckMs: 500, retryMs: 500 }),
    async hold() { return { current: () => pin, release() {} }; },
    async inventory(_, files) { seen.push([...files]); return { current: () => pin, release() {} }; },
  } });
  host = active;
  const input = (grant: string, access: FolderEnrollment["access"]): FolderEnrollment => ({
    user, chat, session, root: session, space, principal: "owner", generation, grant, revision: "r1", expires: s.clock.now() + 100000,
    checkpoint: "step", origin: { root: { space, id: "source", kind: "request", rev: "one", digest: "value" } },
    workflows: [], files: [], access,
  });
  try {
    let h = await s.restart(true);
    const sink = new WatchedSink();
    await expect(h.talk!(THREAD, "keeper", message, sink)).rejects.toThrow("forbidden");
    const sender = await controller.enroll({ ...input("sender", talkUse(space, session, run, "keeper", message)), run,
      agent: { id: "keeper-1", definition: "keeper" }, rights: [{ right: "start", state: "yes" }] });
    await sender.run(async () => {
      await expect(h.talk!(THREAD, "keeper", "other", sink)).rejects.toThrow("forbidden");
      await h.talk!(THREAD, "keeper", message, sink);
    });
    expect(sink.text).toBe("Amber light");
    await sender.run(async () => {
      await expect(h.talk!(THREAD, "keeper", message, sink)).rejects.toThrow();
    });
    expect(s.model.requests).toHaveLength(1);
    const head = await controller.enroll(input("head", readUse(space, "talk-head", session, generation)));
    await head.run(async scope => {
      expect(await h.talks!.head!(scope)).toMatchObject({ latestRun: run, indexState: "ready" });
      expect(await h.talks!.page!(scope, {})).toMatchObject({ unavailable: "forbidden" });
      expect(await h.talks!.head!({ ...scope, principal: "other" })).toMatchObject({ unavailable: "forbidden" });
    });
    const catalog = await controller.enroll(input("catalog", readUse(space, "talk-heads", head.scope.path.branch, head.scope.path.epoch)));
    expect((await catalog.run(scope => h.talks!.heads!(user, { scope, chat: chat! }, {}))).items).toHaveLength(1);
    expect((await head.barrier(scope => h.activity!(scope))).state).toBe("idle");
    expect(seen[0]?.length).toBeGreaterThan(0);
    const closed = h;
    h = await s.restart(true);
    expect(await head.run(scope => closed.talks!.head!(scope))).toMatchObject({ unavailable: "unavailable" });
    const page = await controller.enroll(input("page", readUse(space, "talk-page", session, generation)));
    const newest = await page.run(scope => h.talks!.page!(scope, { limit: 1 }));
    expect(newest).toMatchObject({ more: true, items: [{ role: "agent", excerpt: "Amber light" }] });
    expect(await page.run(scope => h.talks!.page!(scope, { signal: AbortSignal.abort() }))).toMatchObject({ unavailable: "cancelled" });
    const earlier = await page.run(scope => h.talks!.page!(scope, { limit: 1, cursor: newest.next }));
    expect(earlier.items[0]?.role).toBe("user");
    const { id, revision } = newest.items[0]!;
    const detail = await controller.enroll(input("field", readUse(space, "talk-entry", id, revision, "text", session)));
    expect(await detail.run(scope => h.talks!.entryRange!(scope, id, "text", revision, 0, 11))).toMatchObject({ text: "Amber light" });
    const events = await controller.enroll({ ...input("trace", readUse(space, "trace-page", run, generation)), run });
    await events.run(async scope => {
      const target = { scope, run, generation };
      const rows = await h.watches.tracePage!(target, {});
      expect(rows.items.filter(row => row.kind === "run_ended")).toHaveLength(1);
      expect(await h.watches.tracePage!({ ...target, generation: "other" }, {})).toMatchObject({ unavailable: "forbidden" });
    });
    const history = await controller.enroll({ ...input("heads", readUse(space, "run-heads", run, generation)), run });
    expect((await history.run(scope => h.watches.runHeads!(scope, run, {}))).items[0]?.state).toBe("ended");
    const stream = await controller.enroll({ ...input("stream", readUse(space, "stream", run, generation, "text", ["keeper-1", 1, 1])), run });
    expect(await stream.run(scope => h.watches.streamRange!({ scope, run, generation }, "keeper-1", 1, 1, "text", 0, 11))).toMatchObject({ text: "Amber light" });
    await page.run(async scope => {
      await page.revoke();
      expect(await h.talks!.page!(scope, {})).toMatchObject({ unavailable: "forbidden" });
    });
    const chatless = (name: string, grant: string, access: FolderEnrollment["access"]): FolderEnrollment => ({
      ...input(grant, access), session: name, root: name, chat: undefined, turn: undefined,
    });
    const shelf = await controller.enroll(chatless("catalog", "shelf", readUse(space, "talk-head", "catalog", generation)));
    const list = await controller.enroll(chatless("catalog", "list", readUse(space, "talk-heads", shelf.scope.path.branch, generation)));
    const acquire = active.authority!.acquire.bind(active.authority);
    const owners: string[] = [];
    active.authority!.seat = owner => {
      owners.push(owner.session);
      return {
        check: key => owner.user === user && owner.chat === undefined && ["one", "two"].includes(owner.session) &&
          key.kind === "generation" && key.conversation > 0 && key.task > 0 && pin ? "owned" : "unknown",
        interrupted: () => false,
      };
    };
    h = await s.restart(true);
    for (const name of ["one", "two"]) {
      const grant = await controller.enroll({ ...chatless(name, name, talkUse(space, name, name, "keeper", message)), run: name,
        agent: { id: "keeper-1", definition: "keeper" }, rights: [{ right: "start", state: "yes" }] });
      const send = () => grant.run(() => h.talk!({ user, session: name }, "keeper", message, new WatchedSink()));
      await expect(send()).rejects.toThrow("forbidden");
      await shelf.run(async () => {
        const catalog = (await acquire())!;
        let mismatch = true;
        active.authority!.acquire = async () => {
          const source = await acquire();
          if (!source) return;
          return { ...source, catalog: { scope: { ...catalog.scope, principal: mismatch ? "other" : catalog.scope.principal },
            root: catalog.root, store: catalog.store }, current: () => source.current() && catalog.current() };
        };
        try {
          await expect(send()).rejects.toThrow("forbidden");
          mismatch = false;
          await send();
          catalog.release();
          await expect(send()).rejects.toThrow("forbidden");
        } finally {
          active.authority!.acquire = acquire;
          catalog.release();
        }
      });
    }
    expect(owners).toEqual(expect.arrayContaining(["one", "two", "catalog"]));
    h = await s.restart(true);
    const aggregate = await list.run(scope => h.talks!.heads!(user, { chat: null, scope }, {}));
    expect(aggregate.items.map(row => row.view.session).sort()).toEqual(["one", "two"]);
    expect(aggregate.items.every(row => row.indexState === "ready")).toBe(true);
    expect((await list.barrier(scope => h.activity!(scope))).state).toBe("idle");
    expect(seen.at(-1)!.length).toBeGreaterThanOrEqual(4);
    const next = "parked";
    const parked = await controller.enroll({ ...input("parked", talkUse(space, session, next, "keeper", message)), run: next,
      agent: { id: "keeper-1", definition: "keeper" }, rights: [{ right: "start", state: "yes" }] });
    const started = Promise.withResolvers<void>();
    const record = active.trace.record!;
    const delivered: number[] = [];
    active.trace.record = value => {
      record(value);
      if (value.run === next) {
        delivered.push(value.seq);
        if (value.event.kind === "call_started") started.resolve();
      }
    };
    let interrupted = false;
    active.authority!.seat = owner => owner.chat === chat && owner.session === session && owner.user === user ? {
      check: key => key.kind === "generation" && pin ? "owned" : "unknown",
      interrupted: id => id === next && interrupted && pin,
    } : undefined;
    const talking = parked.run(() => h.talk!(THREAD, "keeper", message, new WatchedSink()));
    await Promise.race([started.promise, talking.then(() => { throw new Error("missing-start"); })]);
    h = await s.restart(true);
    await talking;
    const resumed = await controller.enroll({ ...input("retained", readUse(space, "trace-page", next, generation)), run: next });
    const cut = await resumed.run(scope => h.watches.tracePage!({ scope, run: next, generation }, {}));
    expect(cut.items.some(row => row.kind === "run_ended")).toBe(false);
    expect(cut.items.map(row => row.seq)).toEqual(delivered.slice(0, cut.items.length));
    expect(cut.items.find(row => row.kind === "call_started")).toBeDefined();
    expect(await head.run(scope => h.talks!.head!(scope))).not.toHaveProperty("stoppable");
    interrupted = true;
    expect(await head.run(scope => h.talks!.head!(scope))).toMatchObject({ stoppable: { run: next, generation } });
    expect(await h.talks!.stop(THREAD)).toBe(false);
    await expect(h.watches.runRecords(user, { chat, session, run: next })).rejects.toThrow("forbidden");
    await head.barrier(scope => {
      pin = false;
      expect(h.activity!(scope)).toMatchObject({ state: "unknown" });
    });
    pin = true;
    host = { ...active, evidence: undefined };
    h = await s.restart(true);
    expect(await head.run(scope => h.talks!.head!(scope))).toMatchObject({ unavailable: "forbidden" });
    expect(await head.barrier(scope => h.activity!(scope))).toMatchObject({ state: "unknown" });
    await expect(h.talks!.read(THREAD)).rejects.toThrow("forbidden");
    await expect(sender.run(() => h.talk!(THREAD, "keeper", message, sink))).rejects.toThrow("forbidden");
  } finally {
    await s.harness.close();
    await active.close();
  }
});
