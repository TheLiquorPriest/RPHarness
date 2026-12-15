// The harness's watches on the files guidance is loaded from (`src/harness/watches.ts`), over a file port whose watch
// the test drives: a reader kept by them reads again only where a watch is not whole or reported a change; lost
// events, a stop, a watch that cannot be set and one that can only poll each make every check read, the log saying
// so once; a watch stands again after lost events. And through real turns on the folder host with polling allowed,
// each change made once the watches stand and told at the request after the harness heard of it: a
// file an agent reads, changed while its work goes on, and a file switched off between two calls of the lead.
// Every name is invented.
import { afterEach, describe, expect, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { FileChange, FilesPort, FileWatcher, Layer, Log, Refused, Scope, TurnRequest, UserScope, WatchTarget } from "../../src/contract";
import { FileError } from "../../src/hosts/disk";
import { Watches } from "../../src/harness/watches";
import { heard, type HostToolFixture, request, type Stage, stage, textOf } from "./support";
import { jobOf } from "../jobs/support";

const SCOPE: Scope = { user: "reader", chat: "lighthouse", session: "s1" };
const LAYERS: Layer[] = [
  { level: "shipped", mount: "@shipped/", folders: { rules: ".rules" } },
  { level: "global", mount: "@global/", folders: { rules: ".rules" }, config: "config.yml" },
  { level: "character", mount: "@character/", folders: { rules: "rules" } },
  { level: "chat", mount: "", folders: { rules: "rules" }, config: "config.yml" },
];

interface Driven {
  files: FilesPort;
  /** Each watch set, by whether it names a chat: its targets, and its reports to give. */
  set: { chat: boolean; targets: readonly WatchTarget[]; tell: (change: FileChange) => void; stopped: boolean }[];
  logged: { message: string; fields?: Record<string, unknown> }[];
  log: Log;
}

/** A file port whose watch answers as `answer` says, and whose global config is `config`. */
function driven(answer: (scope: Scope | UserScope) => "native" | "polling" | "refused" | "throws" = () => "native", config = ""): Driven {
  const set: Driven["set"] = [];
  const logged: Driven["logged"] = [];
  const line = (message: string, fields?: Record<string, unknown>) => void logged.push({ message, ...(fields !== undefined ? { fields } : {}) });
  const files: FilesPort = {
    layers: async (scope) => ("chat" in scope ? LAYERS : LAYERS.slice(0, 2)),
    places: async () => ({ notes: "persistent-workspace/", session: "sessions/s1/", writable: [] }),
    read: async (_scope, path) => (path === "@global/config.yml" && config !== "" ? { status: "read", path, level: "global", kind: "yours", text: config, start: 1, end: 1, lines: 1, bytes: config.length, hash: "", modified: 0 } : { status: "missing", path }),
    readBytes: async (_scope, path) => ({ status: "missing", path }),
    find: async () => ({ status: "found", hits: [] }),
    write: async (_scope, path) => ({ status: "unapplied", path, reason: "missing" }),
    watch: async (scope, targets, onChange): Promise<FileWatcher | Refused> => {
      const how = answer(scope);
      if (how === "throws") throw new Error("Fixture: out of watches.");
      if (how === "refused") return { status: "refused", path: "", reason: "outside", writable: [] };
      const entry = { chat: "chat" in scope, targets, tell: onChange, stopped: false };
      set.push(entry);
      return { mode: how, stop: async () => void (entry.stopped = true) };
    },
  };
  return { files, set, logged, log: { debug: line, info: line, warn: line, error: line } };
}

/** A reader that counts its reads. */
function counted(): { read: () => Promise<number>; reads: () => number } {
  let n = 0;
  return { read: async () => ++n, reads: () => n };
}

/** Lets what is under way go on for `n` turns of the event loop: the watches are set in the background, over the port's answers, which come at once. */
async function ticks(n: number): Promise<void> {
  for (let i = 0; i < n; i++) {
    const { promise, resolve } = Promise.withResolvers<void>();
    setImmediate(resolve);
    await promise;
  }
}

/** Until `count` watches stand, and what follows their setting has run. */
async function settled(d: Driven, count: number): Promise<void> {
  for (let i = 0; i < 100 && d.set.filter((s) => !s.stopped).length < count; i++) await ticks(1);
  await ticks(3);
}

describe("a reader kept by the watches", () => {
  test("reads again only after a change is reported, and watches each level's guidance folders and tops, the shared levels apart", async () => {
    const d = driven();
    const watches = new Watches(d.files, d.log);
    const { read, reads } = counted();
    const kept = watches.fresh(SCOPE, read);
    await settled(d, 2);
    expect(d.set.map((s) => ({ chat: s.chat, targets: s.targets }))).toEqual([
      { chat: false, targets: [{ path: "@shipped/" }, { path: "@shipped/.rules/", recursive: true }, { path: "@global/" }, { path: "@global/.rules/", recursive: true }] },
      { chat: true, targets: [{ path: "@character/" }, { path: "@character/rules/", recursive: true }, { path: "" }, { path: "rules/", recursive: true }] },
    ]);
    await kept();
    await kept();
    await kept();
    expect(reads()).toBe(1);
    d.set[1]!.tell({ kind: "paths", paths: ["rules/tide.md"] });
    await kept();
    await kept();
    expect(reads()).toBe(2);
    d.set[0]!.tell({ kind: "paths", paths: ["@global/.rules/tide.md"] });
    await kept();
    expect(reads()).toBe(3);
    await watches.close();
    expect(d.set.every((s) => s.stopped)).toBe(true);
  });

  test("reads every time where the watch is switched off, and where the host gives none", async () => {
    const off = driven(undefined, "files:\n  watch: false\n");
    const watches = new Watches(off.files, off.log);
    const { read, reads } = counted();
    const kept = watches.fresh(SCOPE, read);
    await settled(off, 2);
    await kept();
    await kept();
    expect({ set: off.set.length, reads: reads() }).toEqual({ set: 0, reads: 2 });
    const none = driven();
    const { watch: _gone, ...noWatch } = none.files;
    const unwatched = new Watches(noWatch, none.log);
    const second = counted();
    const keptToo = unwatched.fresh(SCOPE, second.read);
    await keptToo();
    await keptToo();
    expect(second.reads()).toBe(2);
    await watches.close();
    await unwatched.close();
  });

  test("lost events make every check read until a watch stands again, which is set at once", async () => {
    const d = driven();
    const watches = new Watches(d.files, d.log);
    const { read, reads } = counted();
    const kept = watches.fresh(SCOPE, read);
    await settled(d, 2);
    await kept();
    d.set[1]!.tell({ kind: "overflow" });
    await kept();
    expect(reads()).toBe(2);
    expect(d.set[1]!.stopped).toBe(true);
    // A watch stands again: it is set anew, and from then nothing unchanged is read.
    await settled(d, 2);
    expect(d.set).toHaveLength(3);
    await kept();
    await kept();
    expect(reads()).toBe(3);
    expect(d.logged).toEqual([]);
    await watches.close();
  });

  test("a watch that stops is said once with its cause, every check reads, and it is set again at the next run", async () => {
    const d = driven();
    const watches = new Watches(d.files, d.log);
    const { read, reads } = counted();
    const kept = watches.fresh(SCOPE, read);
    await settled(d, 2);
    await kept();
    const failed: FileChange = { kind: "failed", error: new FileError("invalid", "Watched paths exceed 10000 directories") };
    d.set[1]!.tell(failed);
    await kept();
    await kept();
    expect(reads()).toBe(3);
    expect(d.logged).toEqual([{ message: "The watch on the files of guidance stopped; they are read again before each of an agent's requests.", fields: { scope: JSON.stringify({ user: "reader", chat: "lighthouse", session: "s1" }), cause: "Watched paths exceed 10000 directories" } }]);
    // The next run's reader sets it again.
    const next = watches.fresh(SCOPE, read);
    await settled(d, 2);
    await next();
    await next();
    expect(reads()).toBe(4);
    // Stopped again for the same cause: it is not said again.
    d.set.at(-1)!.tell(failed);
    await next();
    expect(d.logged).toHaveLength(1);
    await watches.close();
  });

  test("a watch that cannot be set, or can only poll with polling off, is said once and every check reads; with polling on, one that polls is kept", async () => {
    for (const how of ["throws", "refused", "polling"] as const) {
      const d = driven((scope) => ("chat" in scope ? how : "native"));
      const watches = new Watches(d.files, d.log);
      const { read, reads } = counted();
      watches.fresh(SCOPE, read);
      const kept = watches.fresh(SCOPE, read);
      await settled(d, 1);
      await ticks(4);
      await kept();
      await kept();
      expect({ how, reads: reads() }).toEqual({ how, reads: 2 });
      const words = how === "polling" ? "The files of guidance can only be watched by looking at them again and again, which is switched off; they are read again before each of an agent's requests." : "The files of guidance could not be watched; they are read again before each of an agent's requests.";
      expect({ how, said: d.logged.map((l) => l.message) }).toEqual({ how, said: [words] });
      await watches.close();
    }
    const polls = driven(() => "polling", "files:\n  watchPolling: true\n");
    const watches = new Watches(polls.files, polls.log);
    const { read, reads } = counted();
    const kept = watches.fresh(SCOPE, read);
    await settled(polls, 2);
    await kept();
    await kept();
    expect(reads()).toBe(1);
    await watches.close();
  });

  test("cold concurrent calls to fresh() await watch open and coalesce onto one read", async () => {
    const d = driven();
    const watches = new Watches(d.files, d.log);
    let calls = 0;
    const kept = watches.fresh(SCOPE, async () => {
      calls += 1;
      await ticks(1);
      return calls;
    });
    // Fire 5 parallel calls immediately before watches finish opening.
    const results = await Promise.all([kept(), kept(), kept(), kept(), kept()]);
    expect(results).toEqual([1, 1, 1, 1, 1]);
    expect(calls).toBe(1);
    // Subsequent call reuses the cached value under the now-open watch stamp.
    expect(await kept()).toBe(1);
    expect(calls).toBe(1);
    await watches.close();
  });
});

describe("a run's pinned files", () => {
  test("the chat's watch is set again over a file pinned for a run; the run is told every file may have changed until then and after lost events, and else the paths reported", async () => {
    const d = driven();
    const watches = new Watches(d.files, d.log);
    watches.fresh(SCOPE, async () => 0);
    await settled(d, 2);
    const changed = watches.pinned(SCOPE, ["persistent-workspace/plan.md"]);
    await settled(d, 2);
    const chats = d.set.filter((one) => one.chat);
    expect(chats.map((one) => ({ stopped: one.stopped, plan: one.targets.some((target) => target.path === "persistent-workspace/plan.md") }))).toEqual([
      { stopped: true, plan: false },
      { stopped: false, plan: true },
    ]);
    expect(changed().all).toBe(true);
    expect(changed()).toEqual({ all: false, paths: new Set() });
    chats[1]!.tell({ kind: "paths", paths: ["persistent-workspace/plan.md"] });
    expect(changed()).toEqual({ all: false, paths: new Set(["persistent-workspace/plan.md"]) });
    chats[1]!.tell({ kind: "overflow" });
    expect(changed().all).toBe(true);
    await watches.close();
  });
});

describe("through real turns, the watch standing", () => {
  let open: Stage | undefined;
  afterEach(async () => {
    await open?.close();
    open = undefined;
  });
  test("a polling folder host gives no coverage stamp without opt-in and the next read sees an external write", async () => {
    const s = (open = await stage({ watchMode: "polling", files: { "note.md": "one" }, answers: [] }));
    const watches = new Watches(s.env.files, s.env.log);
    const scope = request("t1").scope;
    try {
      const read = watches.fresh(scope, () => s.env.files.read(scope, "@global/note.md"));
      expect(await read()).toMatchObject({ status: "read", text: "one" });
      expect(watches.currentStamp(scope)).toBeUndefined();
      await writeFile(join(s.dir, "files", "note.md"), "two");
      expect(await read()).toMatchObject({ status: "read", text: "two" });
    } finally {
      await watches.close();
    }
  });

  const REPLY = { pieces: [{ text: "<reply>Wren counts the candles.</reply>" }] };
  const turn = (id: string): TurnRequest => request(id, { lead: "lead" });

  test("a file an agent reads, changed while its work goes on, is told in its next message once the watch has told the harness", async () => {
    const lead = "---\nname: lead\ndescription: Fixture lead.\nmodel: default\ntools: [delegate]\ngiven: [prompt:*, briefing]\n---\nFixture lead: you run the turn.\n";
    const keeper = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [file_read]\nreads: [ALL-AGENTS]\n---\nFixture keeper: keep the books.\n";
    const ear = heard();
    let s: Stage | undefined;
    s = open = await stage({
      filesPort: ear.wrap,
      config: "files:\n  watchPolling: true\n",
      files: { ".agents/lead.md": lead, ".agents/keeper.md": keeper, "ALL-AGENTS.md": "Fixture rule for all: keep to the log.\n" },
      answers: [
        { pieces: [{ call: "delegate", args: { agent: "keeper", brief: "Keep the books." } }] },
        { pieces: [{ call: "file_read", args: { path: "persistent-workspace/ledger.md" } }] },
        async () => {
          // The keeper's check before this call has read the files, and kept them by the watches: the change is made, and heard, after it, while its second call is answered.
          await ear.until(() => ear.stood() >= 2);
          await writeFile(join(s!.dir, "files", "ALL-AGENTS.md"), "Fixture rule for all: the log is closed.\n");
          await ear.until(() => ear.paths.some((path) => path === "@global/ALL-AGENTS.md" || path === "@global/"));
          return { pieces: [{ call: "file_read", args: { path: "persistent-workspace/tide.md" } }] };
        },
        { pieces: [{ text: "The books are kept." }] },
        REPLY,
      ],
    });
    expect((await s.turn(turn("t1"))).outcome.status).toBe("released");
    const [, , second, third] = s.model.requests;
    const notice = (text: string) => text.includes("@global/ALL-AGENTS.md was changed since this session opened.");
    expect(second!.messages.map((message) => textOf(message)).some(notice)).toBe(false);
    const told = third!.messages.slice(second!.messages.length).map((message) => textOf(message));
    expect(told.find(notice)).toContain("Fixture rule for all: the log is closed.");
  });

  test("a file switched off between two calls of the lead, once the watch has told the harness, is off at the run's end: the rule that needs it does not fire", async () => {
    const lead = "---\nname: lead\ndescription: Fixture lead.\nmodel: default\ntools: [file_read]\nreads: [TURN]\ngiven: [prompt:*, briefing]\n---\nFixture lead: you run the turn.\n";
    const leaving = { ".rules/history-leaving.md": "---\ndescription: Fixture history-leaving.\nagents: [lead]\nneeds: TURN\nat: run-end\nrepeat: once per turn\n---\nFixture: the record is behind the window.\n" };
    const ear = heard();
    let s: Stage | undefined;
    s = open = await stage({
      filesPort: ear.wrap,
      config: "files:\n  watchPolling: true\n",
      files: { ".agents/lead.md": lead, "TURN.md": "Fixture turn: keep the record ahead of the window.\n", ...leaving },
      answers: [
        { pieces: [{ call: "file_read", args: { path: "persistent-workspace/tide.md" }, id: "r-1" }] },
        async () => {
          await ear.until(() => ear.stood() >= 2);
          await writeFile(join(s!.dir, "files", "chats/wren-hale/lighthouse/config.yml"), "stack: { off: [TURN] }\n");
          await ear.until(() => ear.paths.some((path) => path === "config.yml" || path === ""));
          return REPLY;
        },
      ],
    });
    expect((await s.turn(turn("t1"))).outcome.status).toBe("released");
    expect(s.trace.of("rule_fired").map((record) => record.event.firing.rule)).toEqual([]);
    expect(s.model.requests).toHaveLength(2);
  });

  /** A keeper with a window and its pinned plan, a tool of the host's that changes the plan on the disk as its user would and answers once the watch has told the harness, and the stage's files. */
  function pinnedKeeper(ear: ReturnType<typeof heard>, dir: () => string): { files: Record<string, string>; config: string; tools: Record<string, HostToolFixture> } {
    const plan = "chats/wren-hale/lighthouse/persistent-workspace/plan.md";
    return {
      files: {
        ".agents/lead.md": "---\nname: lead\ndescription: Fixture lead.\nmodel: default\ntools: [delegate]\ngiven: [prompt:*, briefing]\n---\nFixture lead: you run the turn.\n",
        ".agents/keeper.md": "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [fixture_tide, window]\n---\nFixture keeper: keep the plan.\n",
        [plan]: "Fixture plan: sail at the first tide.\n",
      },
      config: "files:\n  watchPolling: true\nstack:\n  pins:\n    - { file: persistent-workspace/plan.md, agent: keeper }\n",
      tools: {
        fixture_tide: {
          tier: "read",
          description: "Fixture tool: the tide turns.",
          run: async () => {
            // The watch over the pinned file stands (the chat's, set again once the file was pinned) before the file changes.
            await ear.until(() => ear.covers("persistent-workspace/plan.md"));
            await writeFile(join(dir(), "files", plan), "Fixture plan: sail at the second tide.\n");
            await ear.until(() => ear.paths.includes("persistent-workspace/plan.md"));
            return { content: [{ type: "text", text: "The tide turned." }] };
          },
        },
      },
    };
  }

  /** Its request after the plan changed: the plan's new text after its work, the copy before gone from its place. */
  function handedAgain(before: { messages: readonly unknown[] }, after: { messages: readonly Parameters<typeof textOf>[0][] }): void {
    const told = after.messages.slice(before.messages.length).map((message) => textOf(message)).join("\n");
    expect(told).toContain("Fixture plan: sail at the second tide.");
    expect(after.messages.map((message) => textOf(message)).join("\n")).not.toContain("sail at the first tide");
  }

  test("a sub-agent's pinned file changed on the disk while its work goes on is handed to it again before its next request, in the place of the copy before", async () => {
    const ear = heard();
    let s: Stage | undefined;
    const keeper = pinnedKeeper(ear, () => s!.dir);
    s = open = await stage({
      filesPort: ear.wrap,
      ...keeper,
      answers: [{ pieces: [{ call: "delegate", args: { agent: "keeper", brief: "Keep the plan." } }] }, { pieces: [{ call: "fixture_tide", args: {} }] }, { pieces: [{ text: "The plan is kept." }] }, REPLY],
    });
    expect((await s.turn(turn("t1"))).outcome.status).toBe("released");
    const [, first, second] = s.model.requests;
    expect(first!.messages.map((message) => textOf(message)).join("\n")).toContain("sail at the first tide");
    handedAgain(first!, second!);
  });

  test("a job's agent's pinned file changed on the disk while its work goes on is handed to it again before its next request, in the place of the copy before", async () => {
    const ear = heard();
    let s: Stage | undefined;
    const keeper = pinnedKeeper(ear, () => s!.dir);
    s = open = await stage({ filesPort: ear.wrap, ...keeper, answers: [{ pieces: [{ call: "fixture_tide", args: {} }] }, { pieces: [{ text: "The plan is kept." }] }] });
    const ended = () => s!.trace.seen(() => s!.trace.of("job").some((record) => record.event.job.state === "done"));
    jobOf(await s.harness.jobs.start(request("t1").scope, { agent: "keeper", brief: "Keep the plan." }));
    await ended();
    const [first, second] = s.model.requests;
    expect(first!.messages.map((message) => textOf(message)).join("\n")).toContain("sail at the first tide");
    handedAgain(first!, second!);
  });

  test("a file one agent writes through the files port is known at once to another that has it pinned, before the watch says anything: the lead's next request has it", async () => {
    // The host's watch stands and is whole, and tells the harness nothing: what the lead is handed comes from the write itself.
    const deaf = (inner: FilesPort): FilesPort => ({ ...inner, watch: (scope, targets) => inner.watch!.call(inner, scope, targets, () => undefined) });
    const s = (open = await stage({
      filesPort: deaf,
      files: {
        ".agents/lead.md": "---\nname: lead\ndescription: Fixture lead.\nmodel: default\ntools: [todo, delegate]\ngiven: [prompt:*, briefing]\n---\nFixture lead: you run the turn.\n",
        ".agents/keeper.md": "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [file_write]\n---\nFixture keeper: keep the plan.\n",
        "chats/wren-hale/lighthouse/persistent-workspace/plan.md": "Fixture plan: sail at the first tide.\n",
      },
      config: "files:\n  watchPolling: true\nstack:\n  pins:\n    - { file: persistent-workspace/plan.md, agent: lead }\n",
      answers: [
        { pieces: [{ call: "todo", args: { items: [{ text: "ask the keeper", done: false }] } }] },
        { pieces: [{ call: "delegate", args: { agent: "keeper", brief: "Change the plan." } }] },
        { pieces: [{ call: "file_write", args: { path: "persistent-workspace/plan.md", op: "write", text: "Fixture plan: sail at the second tide.\n" } }] },
        { pieces: [{ text: "The plan is changed." }] },
        REPLY,
      ],
    }));
    expect((await s.turn(turn("t1"))).outcome.status).toBe("released");
    const second = s.model.requests[1]!;
    const third = s.model.requests[4]!;
    const after = third.messages.slice(second.messages.length).map((message) => textOf(message)).join("\n");
    expect(after).toContain("Fixture plan: sail at the second tide.");
  });

  test("a multi-call turn with delegates reuses watcher-cached guidance and settings instead of re-reading config and model texts on every call", async () => {
    const runWith = async (watchOn: boolean) => {
      const readsByPath = new Map<string, number>();
      let totalReads = 0;
      const wrap = (inner: FilesPort): FilesPort => ({
        ...inner,
        // Use a silent native watch so initial temp-dir creation events cannot race on macOS FSEvents.
        ...(inner.watch !== undefined ? { watch: (scope, targets) => inner.watch!.call(inner, scope, targets, () => undefined) } : {}),
        read: (scope, path, range) => {
          totalReads += 1;
          readsByPath.set(path, (readsByPath.get(path) ?? 0) + 1);
          return inner.read(scope, path, range);
        },
      });
      const lead = "---\nname: lead\ndescription: Fixture lead.\nmodel: default\ntools: [todo, delegate]\ngiven: [prompt:*, briefing]\n---\nFixture lead: you run the turn.\n";
      const scout = "---\nname: scout\ndescription: Fixture scout.\nmodel: default\ntools: [todo]\n---\nFixture scout: report quickly.\n";
      const s = (open = await stage({
        filesPort: wrap,
        ...(process.platform === "darwin" ? { watchMode: "native" } : {}),
        ...(watchOn ? {} : { config: "files:\n  watch: false\n" }),
        files: { ".agents/lead.md": lead, ".agents/scout.md": scout },
        answers: [
          { pieces: [{ call: "todo", args: { items: [{ text: "step 1", done: false }] } }] },
          { pieces: [{ call: "delegate", args: { agent: "scout", brief: "Check the pier." } }] },
          { pieces: [{ call: "todo", args: { items: [{ text: "pier checked", done: true }] } }] },
          { pieces: [{ text: "Pier is clear." }] },
          { pieces: [{ call: "delegate", args: { agent: "scout", brief: "Check the buoy." } }] },
          { pieces: [{ text: "Buoy is lit." }] },
          REPLY,
        ],
      }));
      expect((await s.turn(turn("t1"))).outcome.status).toBe("released");
      await s.close();
      open = undefined;
      const countOf = (suffix: string) => [...readsByPath.entries()].filter(([path]) => path.endsWith(suffix)).reduce((sum, [, n]) => sum + n, 0);
      return { totalReads, leadReads: countOf(".agents/lead.md"), scoutReads: countOf(".agents/scout.md") };
    };

    const watched = await runWith(true);
    const unwatched = await runWith(false);
    // Across 7 model calls (lead + 2 delegates), each definition file is read once under the standing watch.
    expect(watched.leadReads).toBe(1);
    expect(watched.scoutReads).toBe(1);
    expect(watched.totalReads).toBeLessThan(unwatched.totalReads);
  });
});
