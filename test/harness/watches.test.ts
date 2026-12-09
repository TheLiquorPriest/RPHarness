// The harness's watches on the files guidance is loaded from (`src/harness/watches.ts`), over a file port whose watch
// the test drives: a reader kept by them reads again only where a watch is not whole or reported a change; lost
// events, a stop, a watch that cannot be set and one that can only poll each make every check read, the log saying
// so once; a watch stands again after lost events. And through real turns on the folder host with its watch, the
// shipped default, each change made once the watches stand and told at the request after the harness heard of it: a
// file an agent reads, changed while its work goes on, and a file switched off between two calls of the lead.
// Every name is invented.
import { afterEach, describe, expect, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { FileChange, FilesPort, FileWatcher, Layer, Log, Refused, Scope, TurnRequest, UserScope, WatchTarget } from "../../src/contract";
import { FileError } from "../../src/hosts/disk";
import { Watches } from "../../src/harness/watches";
import { request, type Stage, stage, textOf } from "./support";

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
});

/**
 * The folder host's file port as the harness is given it, hearing what its watches are told: how many watches stand,
 * and each view path reported to the harness, after the harness was told it.
 */
function heard(): { wrap: (inner: FilesPort) => FilesPort; until: (what: () => boolean) => Promise<void>; stood: () => number; paths: string[] } {
  let stood = 0;
  const paths: string[] = [];
  const waiting = new Set<() => void>();
  const wake = () => {
    for (const one of waiting) one();
  };
  const until = (what: () => boolean): Promise<void> => {
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    if (what()) resolve();
    else {
      // The platform's watch is what is waited on: it reports within about two seconds where it is native.
      const timer = setTimeout(() => reject(new Error("The watch did not tell the harness in 10 s.")), 10_000);
      const one = () => {
        if (!what()) return;
        clearTimeout(timer);
        waiting.delete(one);
        resolve();
      };
      waiting.add(one);
    }
    return promise;
  };
  const wrap = (inner: FilesPort): FilesPort => {
    const watch = inner.watch;
    if (watch === undefined) throw new Error("The folder host gives a watch.");
    return {
      ...inner,
      watch: async (scope, targets, onChange) => {
        const made = await watch.call(inner, scope, targets, (change) => {
          onChange(change);
          if (change.kind === "paths") paths.push(...change.paths);
          wake();
        });
        if (!("status" in made)) stood += 1;
        wake();
        return made;
      },
    };
  };
  return { wrap, until, stood: () => stood, paths };
}

describe("through real turns, the watch standing", () => {
  let open: Stage | undefined;
  afterEach(async () => {
    await open?.close();
    open = undefined;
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
});
