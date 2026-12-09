// The harness's watches on the files guidance is loaded from (`src/harness/watches.ts`), over a file port whose watch
// the test drives: a reader kept by them reads again only where a watch is not whole or reported a change; lost
// events, a stop, a watch that cannot be set and one that can only poll each make every check read, the log saying
// so once; a watch stands again after lost events. Every name is invented.
import { describe, expect, test } from "bun:test";
import type { FileChange, FilesPort, FileWatcher, Layer, Log, Refused, Scope, UserScope, WatchTarget } from "../../src/contract";
import { FileError } from "../../src/hosts/disk";
import { Watches } from "../../src/harness/watches";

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
