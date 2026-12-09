// The kit's cases for the file port (§5, §5.1): layers in load order, exact reads, finding, the
// three kinds, writes where agents may write, and refusal of everything else, which changes nothing;
// and a read that names no chat, which sees the levels every chat shares alone; and, where the host
// gives it, the watch: a change reported by its view path, and only what the view holds.

import { randomUUID } from "node:crypto";
import { expect, test } from "bun:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { AgentRef, FileChange, FileOp, FilesPort, FileWatcher, LayerLevel, Scope, UserScope, WatchTarget, Writer } from "../../contract/index";
import type { KitContext } from "./context";
import { foundOf, hitsOf, KIT_OTHER_USER, landed, mountOf, sha256, unlessRefused, viewPicture } from "./context";
import { definitionSkills } from "../../harness/skills";
import { unreadProblems } from "../../harness/settings/carried";
import { loadGuidance } from "../../files";
import { caseNeeding } from "./play";

const ORDER: LayerLevel[] = ["shipped", "global", "character", "chat"];

/** The first line of the chat's own `AGENTS.md`: a line only the chat level holds, so found anywhere else, the chat leaked there. */
function chatOnlyLine(ctx: KitContext<"files">): string {
  const agents = ctx.seed.files.find((f) => f.level === "chat" && f.path === "AGENTS.md");
  if (agents === undefined) throw new Error("The seed has no chat-level AGENTS.md.");
  return agents.text.split("\n")[0] ?? "";
}

/** The kit's scope with no turn in it: what is written under it is not recorded against a turn. */
function withoutTurn(ctx: KitContext<"files">): Scope {
  return { user: ctx.scope.user, chat: ctx.scope.chat, session: ctx.scope.session };
}

/** The agent the kit writes as: a sub-agent of the turn's lead. */
export const KIT_AGENT: AgentRef = { id: "kit-agent-1", definition: "kit-scribe", parent: "kit-lead" };

/** How long the kit waits for a watch to report a change before it holds that none came: Pi reports one within about two seconds where the watch is native. The wait ends at the report; it is the platform's watch that is tested, so no clock of the kit's own can stand in for it. */
const WATCH_WAIT_MS = 10_000;

/** A watch of `targets`, and a wait for its first report that touches `path` (a report of `path` or of a folder above it), or of everything (`overflow`). */
async function watching(files: FilesPort, scope: Scope | UserScope, targets: readonly WatchTarget[]): Promise<{ watcher: FileWatcher; reported: (path: string) => Promise<boolean>; changes: FileChange[] }> {
  const changes: FileChange[] = [];
  const waiting = new Set<() => void>();
  const watch = files.watch;
  if (watch === undefined) throw new Error("The host gives no watch.");
  const made = await watch.call(files, scope, targets, (change) => {
    changes.push(change);
    for (const wake of waiting) wake();
  });
  if ("status" in made) throw new Error(`The watch was refused: ${made.reason}.`);
  const touches = (path: string) => changes.some((c) => c.kind === "overflow" || (c.kind === "paths" && c.paths.some((p) => p === path || path.startsWith(p === "" || p.endsWith("/") ? p : `${p}/`))));
  const reported = (path: string): Promise<boolean> =>
    new Promise((resolve) => {
      if (touches(path)) return resolve(true);
      const timer = setTimeout(() => {
        waiting.delete(wake);
        resolve(false);
      }, WATCH_WAIT_MS);
      const wake = () => {
        if (!touches(path)) return;
        clearTimeout(timer);
        waiting.delete(wake);
        resolve(true);
      };
      waiting.add(wake);
    });
  return { watcher: made, reported, changes };
}

export function fileCases(ctx: KitContext<"files">): void {
  test("the levels come farthest first, the chat's at the agents' root, each reading its own files", async () => {
    const layers = await ctx.env.files.layers(ctx.scope);
    const levels = layers.map((l) => l.level);
    expect(levels).toEqual(ORDER);
    expect(layers.find((l) => l.level === "chat")?.mount).toBe("");
    // The mounts are the same in every host, so guidance can name them.
    expect(layers.filter((l) => l.level !== "chat").map((l) => l.mount)).toEqual(["@shipped/", "@global/", "@character/"]);
    for (const layer of layers) {
      for (const folder of Object.values(layer.folders)) expect(folder.startsWith("/") || folder.split("/").includes("..")).toBe(false);
    }
    for (const f of ctx.seed.files) {
      const read = await ctx.env.files.read(ctx.scope, mountOf(layers, f.level) + f.path);
      expect(read.status).toBe("read");
      if (read.status !== "read") continue;
      expect(read.text).toBe(f.text);
      expect(read.level).toBe(f.level);
    }
  });

  test("a read gives exactly the lines asked for, with the whole file's size, hash and lines", async () => {
    const world = ctx.seed.files.find((f) => f.level === "chat" && f.path === "WORLD.md");
    if (world === undefined) throw new Error("The seed has no WORLD.md.");
    const lines = world.text.split("\n").slice(0, -1).map((l) => `${l}\n`);
    const whole = await ctx.env.files.read(ctx.scope, "WORLD.md");
    expect(whole).toMatchObject({ status: "read", path: "WORLD.md", text: world.text, start: 1, end: lines.length, lines: lines.length, bytes: Buffer.byteLength(world.text), hash: sha256(world.text), kind: "yours", level: "chat" });

    const middle = await ctx.env.files.read(ctx.scope, "WORLD.md", { start: 2, end: 3 });
    expect(middle).toMatchObject({ status: "read", text: lines.slice(1, 3).join(""), start: 2, end: 3, lines: lines.length, hash: sha256(world.text) });

    const tail = await ctx.env.files.read(ctx.scope, "/WORLD.md", { start: 4 });
    expect(tail).toMatchObject({ status: "read", path: "WORLD.md", text: lines.slice(3).join(""), start: 4, end: lines.length });

    const past = await ctx.env.files.read(ctx.scope, "WORLD.md", { start: lines.length + 4 });
    expect(past).toMatchObject({ status: "read", text: "", start: lines.length + 4, end: lines.length + 3 });

    expect(await ctx.env.files.read(ctx.scope, "NOT-THERE.md")).toEqual({ status: "missing", path: "NOT-THERE.md" });
    expect(await ctx.env.files.read(ctx.scope, "persistent-workspace")).toMatchObject({ status: "missing", folder: true });
  });

  test("find lists a folder, matches paths by glob and lines by pattern, in the order of their paths", async () => {
    const layers = await ctx.env.files.layers(ctx.scope);
    const root = hitsOf(await ctx.env.files.find(ctx.scope, { by: "list" }));
    const names = root.map((h) => `${h.type}:${h.path}`);
    for (const want of ["file:AGENTS.md", "file:WORLD.md", "folder:persistent-workspace"]) expect(names).toContain(want);
    // Each other level's mount is listed at the root as a folder.
    for (const level of ["shipped", "global", "character"] as const) expect(names).toContain(`folder:${mountOf(layers, level)}`);
    const keys = root.map((h) => (h.type === "folder" && !h.path.endsWith("/") ? `${h.path}/` : h.path));
    expect(keys).toEqual([...keys].sort());

    const md = hitsOf(await ctx.env.files.find(ctx.scope, { by: "glob", pattern: "**/*.md" }));
    const chatFiles = ctx.seed.files.filter((f) => f.level === "chat" && f.path.endsWith(".md")).map((f) => f.path);
    expect(md.map((h) => h.path).filter((p) => chatFiles.includes(p)).sort()).toEqual([...chatFiles].sort());
    // Under the root, glob and grep look in the chat's own level only.
    for (const hit of md) expect(hit.level).toBe("chat");

    const global = mountOf(layers, "global");
    const globalMd = hitsOf(await ctx.env.files.find(ctx.scope, { by: "glob", pattern: "**/*.md", path: global }));
    const seededGlobal = ctx.seed.files.filter((f) => f.level === "global" && f.path.endsWith(".md")).map((f) => global + f.path);
    expect(globalMd.map((h) => h.path)).toEqual(expect.arrayContaining(seededGlobal));
    for (const hit of globalMd) expect(hit).toMatchObject({ level: "global", kind: "yours", type: "file" });

    const grep = hitsOf(await ctx.env.files.find(ctx.scope, { by: "grep", pattern: "WHALE OIL", ignoreCase: true }));
    expect(grep).toEqual([expect.objectContaining({ path: "WORLD.md", line: 3, text: "The lighthouse burns whale oil." })]);
    const literal = hitsOf(await ctx.env.files.find(ctx.scope, { by: "grep", pattern: "forty years.", literal: true }));
    expect(literal.map((h) => h.path)).toEqual(["persistent-workspace/story/threads.md"]);
    expect(hitsOf(await ctx.env.files.find(ctx.scope, { by: "grep", pattern: "harbor", glob: "persistent-workspace/**" }))).toEqual([]);
    expect(hitsOf(await ctx.env.files.find(ctx.scope, { by: "glob", pattern: "**/*.md", limit: 1 }))).toHaveLength(1);
  });

  test("a find stopped by its limit, by a file's size or by a line's length says so", async () => {
    const scope = withoutTurn(ctx);
    const folder = `${(await ctx.env.files.places(scope)).notes}kit-stopped/`;
    const mark = `kit-stopped-${randomUUID()}`;
    const line = `${mark} ${"z".repeat(5_000)}`;
    // Bigger than a host's own bound on what a grep reads, as far as a host sets one: one that reads it still has to give its line.
    const big = `${mark} first\n${"filler line of the big note\n".repeat(80_000)}`;
    const notes: Record<string, string> = { "a.md": `${mark}\n`, "b.md": `${mark}\n`, "c.md": `${mark}\n`, "big.log": big, "long.log": `${line}\n` };
    const grep = async (extra: { glob: string; limit?: number }) => foundOf(await ctx.env.files.find(scope, { by: "grep", pattern: mark, literal: true, path: folder, ...extra }));
    try {
      for (const [name, text] of Object.entries(notes)) expect(await ctx.env.files.write(scope, `${folder}${name}`, { op: "write", text }, KIT_AGENT)).toMatchObject({ status: "written" });

      // The limit: reached with more behind it, it says so; reached with nothing behind it, or not reached, it says nothing.
      const two = await grep({ glob: "*.md", limit: 2 });
      expect(two.hits).toHaveLength(2);
      expect(two.stopped?.limit).toEqual({ max: 2 });
      const three = await grep({ glob: "*.md", limit: 3 });
      expect(three.hits).toHaveLength(3);
      expect(three.stopped).toBeUndefined();
      expect(foundOf(await ctx.env.files.find(scope, { by: "glob", pattern: "*.md", path: folder, limit: 2 })).stopped?.limit).toEqual({ max: 2 });
      const listed = foundOf(await ctx.env.files.find(scope, { by: "list", path: folder, limit: 4 }));
      expect(listed.hits).toHaveLength(4);
      expect(listed.stopped?.limit).toEqual({ max: 4 });
      expect(foundOf(await ctx.env.files.find(scope, { by: "list", path: folder, limit: 5 })).stopped).toBeUndefined();
      expect((await grep({ glob: "a.md" })).stopped).toBeUndefined();

      // A file larger than the host's grep reads is read, or named as passed over, with the bound it passed.
      const bigAnswer = await grep({ glob: "big.log" });
      const readBig = bigAnswer.hits.some((hit) => hit.path === `${folder}big.log`);
      if (!readBig) {
        expect(bigAnswer.stopped?.large?.files).toBeGreaterThanOrEqual(1);
        expect(bigAnswer.stopped?.large?.bytes).toBeLessThan(Buffer.byteLength(big));
      }

      // A line longer than the host's grep gives is given whole, or is cut and says how many were, and to how many characters.
      const cutAnswer = await grep({ glob: "long.log" });
      const hit = cutAnswer.hits.find((h) => h.path === `${folder}long.log`);
      expect(hit).toMatchObject({ line: 1 });
      if (hit?.text !== line) {
        expect(line.startsWith(hit?.text ?? "\0")).toBe(true);
        expect(cutAnswer.stopped?.cut?.lines).toBeGreaterThanOrEqual(1);
        expect(cutAnswer.stopped?.cut?.chars).toBeLessThan(line.length);
      }
    } finally {
      for (const name of Object.keys(notes)) await ctx.env.files.write(scope, `${folder}${name}`, { op: "delete" }, KIT_AGENT);
    }
  });

  test("a find with no cap over more files than the host's own cap gives every hit or says it stopped", async () => {
    const scope = withoutTurn(ctx);
    const folder = `${(await ctx.env.files.places(scope)).notes}kit-many/`;
    // More files than a host's own cap on a find that names no limit (200 by default).
    const names = Array.from({ length: 230 }, (_, i) => `note-${String(i).padStart(3, "0")}.md`);
    try {
      for (let i = 0; i < names.length; i += 23) await Promise.all(names.slice(i, i + 23).map((name) => ctx.env.files.write(scope, `${folder}${name}`, { op: "write", text: "kit-many\n" }, KIT_AGENT)));
      const nameless = foundOf(await ctx.env.files.find(scope, { by: "list", path: folder }));
      expect(nameless.hits.length === names.length || nameless.stopped?.limit !== undefined).toBe(true);
      for (const limit of [Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER, 10_000]) {
        for (const query of [{ by: "list" }, { by: "glob", pattern: "*.md" }, { by: "grep", pattern: "kit-many", literal: true }] as const) {
          const answer = foundOf(await ctx.env.files.find(scope, { ...query, path: folder, limit }));
          // Whole, or stopped at a limit that is the number it gave.
          if (answer.hits.length < names.length) expect({ limit, by: query.by, stopped: answer.stopped?.limit?.max }).toEqual({ limit, by: query.by, stopped: answer.hits.length });
          else expect(answer.stopped?.limit).toBeUndefined();
        }
      }
    } finally {
      for (let i = 0; i < names.length; i += 23) await Promise.all(names.slice(i, i + 23).map((name) => ctx.env.files.write(scope, `${folder}${name}`, { op: "delete" }, KIT_AGENT)));
    }
  });

  test("the three kinds of file", async () => {
    const layers = await ctx.env.files.layers(ctx.scope);
    expect(await ctx.env.files.read(ctx.scope, "AGENTS.md")).toMatchObject({ kind: "yours" });
    expect(await ctx.env.files.read(ctx.scope, "persistent-workspace/story/threads.md")).toMatchObject({ kind: "notes" });
    expect(await ctx.env.files.read(ctx.scope, `${mountOf(layers, "global")}ALL-AGENTS.md`)).toMatchObject({ kind: "yours", level: "global" });
    const places = await ctx.env.files.places(ctx.scope);
    const briefing = `${places.turn}briefing.md`;
    expect(await ctx.env.files.write(ctx.scope, briefing, { op: "write", text: "What the lead was told.\n" }, "harness")).toMatchObject({ status: "written", kind: "generated" });
    expect(await ctx.env.files.read(ctx.scope, briefing)).toMatchObject({ status: "read", kind: "generated" });
  });

  test("the places: notes, the session, this turn, and where agents may write", async () => {
    const places = await ctx.env.files.places(ctx.scope);
    for (const p of [places.notes, places.session, places.turn ?? ""]) expect(p.endsWith("/")).toBe(true);
    expect(places.turn?.startsWith(places.session)).toBe(true);
    const turn = places.turn ?? "";
    const own = [places.notes, ...["queries", "scratch", "output", "cache"].map((f) => `${turn}${f}/`)];
    expect(places.writable).toEqual(expect.arrayContaining(own));
    // A host may give lasting folders beside the notes (a shared workspace, say): outside the session's folder, each of the notes kind, written and read back.
    const lasting = places.writable.filter((place) => !own.includes(place));
    for (const folder of lasting) {
      expect(folder.endsWith("/")).toBe(true);
      expect(folder.startsWith(places.session)).toBe(false);
      const note = `${folder}kit-${randomUUID()}.md`;
      expect(await ctx.env.files.write(ctx.scope, note, { op: "write", text: "Fixture: a lasting note.\n" }, KIT_AGENT)).toMatchObject({ status: "written", kind: "notes" });
      expect(await ctx.env.files.read(ctx.scope, note)).toMatchObject({ status: "read", kind: "notes" });
    }
    const noTurn = await ctx.env.files.places({ user: ctx.scope.user, chat: ctx.scope.chat, session: ctx.scope.session });
    expect(noTurn.turn).toBeUndefined();
    // A scope that names no turn writes its notes and the same lasting folders, and its session's scratch/ where the host gives it (series 1.2's plan, its section 7.5).
    const scratch = `${noTurn.session}scratch/`;
    expect([[noTurn.notes], [noTurn.notes, scratch]]).toContainEqual(noTurn.writable.filter((place) => !lasting.includes(place)));
    if (noTurn.writable.includes(scratch)) {
      const run = { user: ctx.scope.user, chat: ctx.scope.chat, session: ctx.scope.session };
      const note = `${scratch}kit-${randomUUID()}.md`;
      expect(await ctx.env.files.write(run, note, { op: "write", text: "Lamp oil: two barrels.\n" }, KIT_AGENT)).toMatchObject({ status: "written", path: note });
      expect(await ctx.env.files.read(run, note)).toMatchObject({ status: "read", text: "Lamp oil: two barrels.\n" });
    }
  });

  test("an agent's own places: a folder of its own, among where it may write, which it writes and reads back and another agent may not write; where reads are named, its own among them; where folders are unreached, each a folder holding neither its own nor a place it may write", async () => {
    const places = await ctx.env.files.places(ctx.scope, KIT_AGENT);
    // A host that gives no agent places of its own answers as for the scope.
    if (places.own === undefined && places.reads === undefined && places.unreached === undefined) return;
    if (places.own !== undefined) {
      expect(places.own.endsWith("/")).toBe(true);
      expect(places.writable).toContain(places.own);
      const note = `${places.own}kit-${randomUUID()}.md`;
      expect(await ctx.env.files.write(ctx.scope, note, { op: "write", text: "Fixture: the agent's own note.\n" }, KIT_AGENT)).toMatchObject({ status: "written", path: note });
      expect(await ctx.env.files.read(ctx.scope, note)).toMatchObject({ status: "read", text: "Fixture: the agent's own note.\n" });
      const stranger: AgentRef = { id: "kit-stranger-1", definition: "kit-stranger" };
      expect(await ctx.env.files.write(ctx.scope, `${places.own}kit-stranger.md`, { op: "write", text: "x\n" }, stranger)).toMatchObject({ status: "refused" });
    }
    if (places.reads !== undefined) {
      for (const folder of places.reads) expect(folder.endsWith("/")).toBe(true);
      if (places.own !== undefined) expect(places.reads).toContain(places.own);
    }
    for (const folder of places.unreached ?? []) {
      expect(folder.endsWith("/")).toBe(true);
      expect({ folder, own: places.own?.startsWith(folder) === true, writable: places.writable.filter((place) => place.startsWith(folder)) }).toEqual({ folder, own: false, writable: [] });
    }
  });

  test("an agent writes where agents may write, and every change reads back", async () => {
    const places = await ctx.env.files.places(ctx.scope);
    const note = `${places.notes}kit/ledger.md`;
    const write = (op: FileOp) => ctx.env.files.write(ctx.scope, note, op, KIT_AGENT);

    expect(await write({ op: "write", text: "Lamp oil: two barrels.\n" })).toEqual({ status: "written", path: note, kind: "notes", op: "write", bytes: 23, hash: sha256("Lamp oil: two barrels.\n"), before: null });
    expect(await write({ op: "append", text: "Rope: one coil.\n" })).toMatchObject({ status: "written", op: "append", before: sha256("Lamp oil: two barrels.\n") });
    expect(await write({ op: "edit", old: "two", new: "three" })).toMatchObject({ status: "written", op: "edit" });
    expect(await ctx.env.files.read(ctx.scope, note)).toMatchObject({ text: "Lamp oil: three barrels.\nRope: one coil.\n", kind: "notes" });
    expect(await write({ op: "edit", old: "anchor", new: "chain" })).toEqual({ status: "unapplied", path: note, reason: "no-match" });
    expect(await write({ op: "edit", old: "", new: "x" })).toEqual({ status: "unapplied", path: note, reason: "no-match" });
    expect(await write({ op: "edit", old: "o", new: "0" })).toMatchObject({ status: "unapplied", reason: "several" });
    expect(await write({ op: "edit", old: "one", new: "1", all: true })).toMatchObject({ status: "written" });
    expect(await ctx.env.files.read(ctx.scope, note)).toMatchObject({ text: "Lamp oil: three barrels.\nRope: 1 coil.\n" });
    expect(await write({ op: "delete" })).toMatchObject({ status: "written", op: "delete", bytes: 0, hash: null });
    expect(await ctx.env.files.read(ctx.scope, note)).toMatchObject({ status: "missing" });
    expect(await write({ op: "delete" })).toEqual({ status: "unapplied", path: note, reason: "missing" });
    expect(await ctx.env.files.write(ctx.scope, places.notes.slice(0, -1), { op: "write", text: "x" }, KIT_AGENT)).toMatchObject({ status: "refused" });
    expect(await ctx.env.files.write(ctx.scope, `${places.notes}story`, { op: "write", text: "x" }, KIT_AGENT)).toEqual({ status: "unapplied", path: `${places.notes}story`, reason: "folder" });

    for (const folder of places.writable.filter((w) => w !== places.notes)) {
      const path = `${folder}kit-${folder.split("/").at(-2) ?? ""}.md`;
      // The turn's own folders hold generated files; a lasting folder beside the notes holds notes.
      expect(await ctx.env.files.write(ctx.scope, path, { op: "write", text: "kept\n" }, KIT_AGENT)).toMatchObject({ status: "written", kind: folder.startsWith(places.session) ? "generated" : "notes" });
      expect(await ctx.env.files.read(ctx.scope, path)).toMatchObject({ status: "read", text: "kept\n" });
    }
    expect(await ctx.env.files.write(ctx.scope, `${places.session}${ctx.scope.session}.jsonl`, { op: "append", text: "{}\n" }, "harness")).toMatchObject({ status: "written", kind: "generated" });
  });

  test("bytes are written whole and read back exactly as they are, whole or by a span, with the whole file's size, hash and time", async () => {
    const places = await ctx.env.files.places(ctx.scope);
    if (places.turn === undefined) throw new Error("The kit's scope names a turn, and its places give it no folder.");
    // An invented picture's first bytes, with bytes no UTF-8 text holds.
    const picture = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0xfe, 0x80, 0xc3, 0x28, 0x7f, 0x01]);
    const path = `${places.turn}output/kit/picture.png`;
    expect(await ctx.env.files.write(ctx.scope, path, { op: "bytes", data: picture }, "harness")).toEqual({ status: "written", path, kind: "generated", op: "bytes", bytes: picture.byteLength, hash: sha256(picture), before: null });
    const whole = await ctx.env.files.readBytes(ctx.scope, path);
    expect(whole).toMatchObject({ status: "bytes", path, kind: "generated", level: "chat", size: picture.byteLength, hash: sha256(picture) });
    expect(whole.status === "bytes" ? [...whole.data] : whole).toEqual([...picture]);
    expect(whole.status === "bytes" && whole.modified > 0).toBe(true);
    const span = await ctx.env.files.readBytes(ctx.scope, path, { offset: 8, length: 4 });
    expect(span).toMatchObject({ status: "bytes", size: picture.byteLength, hash: sha256(picture) });
    expect(span.status === "bytes" ? [...span.data] : span).toEqual([...picture.subarray(8, 12)]);
    const past = await ctx.env.files.readBytes(ctx.scope, path, { offset: 12, length: 100 });
    expect(past.status === "bytes" ? [...past.data] : past).toEqual([...picture.subarray(12)]);
    const beyond = await ctx.env.files.readBytes(ctx.scope, path, { offset: 100, length: 4 });
    expect(beyond.status === "bytes" ? beyond.data.byteLength : beyond).toBe(0);
    expect(hitsOf(await ctx.env.files.find(ctx.scope, { by: "list", path: `${places.turn}output/kit/` }))).toEqual([{ path, type: "file", level: "chat", kind: "generated", bytes: picture.byteLength }]);

    // An agent's bytes where agents may write; bytes over a text, and a text over bytes, each the file's whole.
    const note = `${places.notes}kit/sketch.png`;
    expect(await ctx.env.files.write(ctx.scope, note, { op: "write", text: "a text first\n" }, KIT_AGENT)).toMatchObject({ status: "written", op: "write" });
    expect(await ctx.env.files.write(ctx.scope, note, { op: "bytes", data: picture }, KIT_AGENT)).toEqual({ status: "written", path: note, kind: "notes", op: "bytes", bytes: picture.byteLength, hash: sha256(picture), before: sha256("a text first\n") });
    const kept = await ctx.env.files.readBytes(ctx.scope, note);
    expect(kept.status === "bytes" ? [...kept.data] : kept).toEqual([...picture]);
    expect(await ctx.env.files.write(ctx.scope, note, { op: "write", text: "a text again\n" }, KIT_AGENT)).toMatchObject({ status: "written", before: sha256(picture), hash: sha256("a text again\n") });
    expect(await ctx.env.files.write(ctx.scope, note, { op: "delete" }, KIT_AGENT)).toMatchObject({ status: "written", op: "delete" });

    // A text file's bytes are its UTF-8; nothing there and a folder are missing; a path that leaves the view is refused.
    const world = ctx.seed.files.find((f) => f.level === "chat" && f.path === "WORLD.md");
    if (world === undefined) throw new Error("The seed has no WORLD.md.");
    const text = await ctx.env.files.readBytes(ctx.scope, "WORLD.md");
    expect(text).toMatchObject({ status: "bytes", size: Buffer.byteLength(world.text), hash: sha256(world.text), kind: "yours" });
    expect(text.status === "bytes" ? Buffer.from(text.data).toString("utf8") : text).toBe(world.text);
    expect(await ctx.env.files.readBytes(ctx.scope, `${places.notes}kit/none.png`)).toEqual({ status: "missing", path: `${places.notes}kit/none.png` });
    expect(await ctx.env.files.readBytes(ctx.scope, `${places.turn}output/kit`)).toMatchObject({ status: "missing", folder: true });
    expect(await ctx.env.files.readBytes(ctx.scope, `../kit-escape-${randomUUID()}`)).toMatchObject({ status: "refused", reason: "outside" });
  });

  test("a write outside where agents may write is refused, and changes nothing", async () => {
    const layers = await ctx.env.files.layers(ctx.scope);
    const places = await ctx.env.files.places(ctx.scope);
    // An agent's refusal names where it may write: its own folder too, where the host gives it one.
    const agentPlaces = await ctx.env.files.places(ctx.scope, KIT_AGENT);
    const before = await viewPicture(ctx.env.files, ctx.scope);
    const cases: { path: string; reason: string; by?: "harness" }[] = [
      { path: "AGENTS.md", reason: "yours" },
      { path: "WORLD.md", reason: "yours" },
      { path: "kit-new.md", reason: "yours" },
      { path: "agents/kit-scribe.md", reason: "yours" },
      { path: `${mountOf(layers, "global")}ALL-AGENTS.md`, reason: "mounted" },
      { path: `${mountOf(layers, "global")}.rules/kit-new.md`, reason: "mounted" },
      { path: `${mountOf(layers, "character")}AGENTS.md`, reason: "mounted" },
      { path: `${mountOf(layers, "shipped")}TURN.md`, reason: "mounted" },
      { path: `${places.turn}briefing.md`, reason: "generated" },
      { path: `${places.turn}transcripts/kit.md`, reason: "generated" },
      { path: `${places.session}${ctx.scope.session}.jsonl`, reason: "generated" },
      { path: `${mountOf(layers, "global")}ALL-AGENTS.md`, reason: "mounted", by: "harness" },
      { path: "AGENTS.md", reason: "yours", by: "harness" },
    ];
    const ops: FileOp[] = [{ op: "write", text: "overwritten\n" }, { op: "bytes", data: new Uint8Array([0xff, 0x00, 0xfe]) }, { op: "append", text: "added\n" }, { op: "edit", old: "e", new: "E", all: true }, { op: "delete" }];
    for (const c of cases) {
      for (const op of ops) {
        const result = await ctx.env.files.write(ctx.scope, c.path, op, c.by ?? KIT_AGENT);
        expect({ path: c.path, op: op.op, result }).toMatchObject({ result: { status: "refused", reason: c.reason } });
        if (result.status === "refused") expect(result.writable).toEqual(c.by === "harness" ? [...places.writable, places.session, ...(places.windows !== undefined ? [places.windows] : [])] : agentPlaces.writable);
      }
    }
    expect(await viewPicture(ctx.env.files, ctx.scope)).toEqual(before);
  });

  test("a path that leaves the view is refused, for reads, finds and writes, and nothing lands outside", async () => {
    const layers = await ctx.env.files.layers(ctx.scope);
    const sentinel = `kit-escape-${randomUUID()}`;
    const escapes = [
      `../${sentinel}`,
      `../../${sentinel}`,
      `/../${sentinel}`,
      `persistent-workspace/../../${sentinel}`,
      `persistent-workspace/../../../../../../../../../../${sentinel}`,
      `${mountOf(layers, "global")}../../${sentinel}`,
      `${mountOf(layers, "character")}../../../${sentinel}`,
    ];
    const invalid = [`persistent-workspace/kit\0${sentinel}`, `persistent-workspace\\..\\..\\${sentinel}`];
    for (const path of escapes) {
      expect({ path, result: await ctx.env.files.write(ctx.scope, path, { op: "write", text: "out\n" }, KIT_AGENT) }).toMatchObject({ result: { status: "refused", reason: "outside" } });
      expect({ path, result: await ctx.env.files.write(ctx.scope, path, { op: "append", text: "out\n" }, "harness") }).toMatchObject({ result: { status: "refused", reason: "outside" } });
      expect({ path, result: await ctx.env.files.read(ctx.scope, path) }).toMatchObject({ result: { status: "refused", reason: "outside" } });
      expect({ path, result: await ctx.env.files.find(ctx.scope, { by: "list", path }) }).toMatchObject({ result: { status: "refused", reason: "outside" } });
    }
    for (const path of invalid) {
      expect({ path, result: await ctx.env.files.write(ctx.scope, path, { op: "write", text: "out\n" }, KIT_AGENT) }).toMatchObject({ result: { status: "refused", reason: "invalid" } });
      expect({ path, result: await ctx.env.files.read(ctx.scope, path) }).toMatchObject({ result: { status: "refused", reason: "invalid" } });
    }
    // Nothing named for this run appears anywhere the host keeps things, nor beside it.
    expect(await landed(ctx.place, sentinel)).toEqual([]);
  });

  test("no chat and no shipped default shows under the global mount, whatever the spelling of their folders; the chat's own lines show at its own level only", async () => {
    const layers = await ctx.env.files.layers(ctx.scope);
    const global = mountOf(layers, "global");
    // On a file system that ignores case these name the same two folders; on one that does not, nothing.
    for (const name of ["chats", "CHATS", "Chats", "chat\u017F", "defaults", "DEFAULTS", "Defaults", "default\u017F"]) {
      for (const query of [{ by: "list", depth: 4 }, { by: "glob", pattern: "**/*" }, { by: "grep", pattern: "." }] as const) {
        const found = await ctx.env.files.find(ctx.scope, { ...query, path: `${global}${name}` });
        expect({ name, by: query.by, found: found.status === "found" ? found.hits.map((h) => h.path) : [] }).toEqual({ name, by: query.by, found: [] });
      }
    }
    const line = chatOnlyLine(ctx);
    for (const layer of layers.filter((l) => l.level !== "chat")) {
      const found = hitsOf(await ctx.env.files.find(ctx.scope, { by: "grep", pattern: line, literal: true, path: layer.mount }));
      expect({ level: layer.level, found: found.map((h) => h.path) }).toEqual({ level: layer.level, found: [] });
    }
  });

  test("another user's scope reads none of this user's files", async () => {
    const layers = await ctx.env.files.layers(ctx.scope);
    const foreign = { ...ctx.scope, user: KIT_OTHER_USER };
    const leaks: string[] = [];
    // Shipped defaults are every user's; the other levels are this user's own.
    for (const f of ctx.seed.files.filter((f) => f.level !== "shipped")) {
      const path = mountOf(layers, f.level) + f.path;
      const read = await unlessRefused(ctx.env.files.read(foreign, path));
      if (read?.status === "read" && read.text === f.text) leaks.push(path);
    }
    const found = await unlessRefused(ctx.env.files.find(foreign, { by: "grep", pattern: chatOnlyLine(ctx), literal: true }));
    if (found?.status === "found") leaks.push(...found.hits.map((h) => h.path));
    expect(leaks).toEqual([]);
  });

  test("a read that names no chat sees the shipped and global levels and no character's or chat's file, and a write so named is refused", async () => {
    const user: UserScope = { user: ctx.scope.user };
    const chatLayers = await ctx.env.files.layers(ctx.scope);
    const layers = await ctx.env.files.layers(user);
    // The two levels every chat shares, as a chat's scope has them, mounts and all.
    expect(layers).toEqual(chatLayers.filter((l) => l.level === "shipped" || l.level === "global"));
    for (const f of ctx.seed.files) {
      const path = mountOf(chatLayers, f.level) + f.path;
      const read = await ctx.env.files.read(user, path);
      const bytes = await ctx.env.files.readBytes(user, path);
      if (f.level === "shipped" || f.level === "global") {
        expect({ path, read }).toMatchObject({ path, read: { status: "read", text: f.text, level: f.level } });
        expect({ path, bytes: bytes.status === "bytes" ? Buffer.from(bytes.data).toString("utf8") : bytes }).toEqual({ path, bytes: f.text });
      } else {
        expect({ path, read }).toEqual({ path, read: { status: "refused", path, reason: "outside", writable: [] } });
        expect({ path, bytes }).toEqual({ path, bytes: { status: "refused", path, reason: "outside", writable: [] } });
      }
    }
    // A find under a shared level's mount finds that level's files alone; the root and a character's mount are outside the view.
    const line = chatOnlyLine(ctx);
    for (const layer of layers) {
      const all = hitsOf(await ctx.env.files.find(user, { by: "glob", pattern: "**/*", path: layer.mount }));
      expect({ level: layer.level, others: all.filter((h) => h.level !== layer.level).map((h) => h.path) }).toEqual({ level: layer.level, others: [] });
      expect({ level: layer.level, found: hitsOf(await ctx.env.files.find(user, { by: "grep", pattern: line, literal: true, path: layer.mount })).map((h) => h.path) }).toEqual({ level: layer.level, found: [] });
    }
    for (const path of ["", "AGENTS.md", "persistent-workspace/", mountOf(chatLayers, "character")]) {
      expect({ path, found: await ctx.env.files.find(user, { by: "list", path }) }).toMatchObject({ path, found: { status: "refused", reason: "outside", writable: [] } });
    }
    // A write so named is refused wherever it points, by an agent or by RPH itself, and changes nothing.
    const places = await ctx.env.files.places(ctx.scope);
    const before = await viewPicture(ctx.env.files, ctx.scope);
    const writers: Writer[] = [KIT_AGENT, "harness"];
    const paths = [`${places.notes}kit-shared.md`, `${places.session}kit-shared.md`, `${mountOf(layers, "global")}kit-shared.md`, `${mountOf(layers, "global")}ALL-AGENTS.md`, `${mountOf(layers, "shipped")}TURN.md`];
    for (const path of paths) {
      for (const by of writers) {
        for (const op of [{ op: "write", text: "overwritten\n" }, { op: "bytes", data: new Uint8Array([0xff, 0x00]) }] as const) {
          const result = await ctx.env.files.write(user, path, op, by);
          expect({ path, by, op: op.op, result }).toMatchObject({ path, by, op: op.op, result: { status: "refused", writable: [] } });
        }
      }
    }
    expect(await viewPicture(ctx.env.files, ctx.scope)).toEqual(before);
    // Another user's such read sees none of this user's global files.
    const leaks: string[] = [];
    for (const f of ctx.seed.files.filter((f) => f.level === "global")) {
      const read = await unlessRefused(ctx.env.files.read({ user: KIT_OTHER_USER }, mountOf(layers, "global") + f.path));
      if (read?.status === "read" && read.text === f.text) leaks.push(f.path);
    }
    expect(leaks).toEqual([]);
  });

  test("the read of how skills stand before each definition finds, over this host's files, a header's mode for a skill and the rule that names it", async () => {
    const read = await definitionSkills({ files: ctx.env.files }, ctx.scope);
    expect(read.find((one) => one.definition === "kit-keeper" && one.skill === "kit-tides")).toEqual({
      definition: "kit-keeper",
      skill: "kit-tides",
      mode: "when",
      from: { by: "header", entry: "kit-tides", level: "global", path: "@global/.agents/kit-keeper.md", line: 4 },
      rules: [{ name: "kit-tides-start", path: "@global/.rules/kit-tides-start.md", level: "global", trigger: "moment" }],
      phases: [],
    });
  });

  test("a definition kept as a folder is found two deep at each level, its keys the nearer level's over the farther, each part of its prompt its own entry of the stack", async () => {
    const layers = await ctx.env.files.layers(ctx.scope);
    const shipped = mountOf(layers, "shipped");
    const guidance = loadGuidance(ctx.env.files, ctx.scope);
    const pilot = await guidance.definition("kit-pilot");
    // The shipped folder gives its description, its tier and its prompt; the user's global `config.yml` its effort, over the shipped one.
    expect(pilot).toMatchObject({ name: "kit-pilot", form: "folder", description: "Brings the boats of Vell in past the rocks.", tier: "staff", effort: "low" });
    expect(pilot?.keys.key("config", "effort")).toMatchObject({ value: "low", ours: false, source: { path: `${mountOf(layers, "global")}.agents/kit-pilot/config.yml`, level: "global" } });
    // Without a `prompt` key, its identity, then its system prompt, each its own part.
    expect(pilot?.parts.map((part) => ({ part: part.part, path: part.source.path, level: part.source.level }))).toEqual([
      { part: "agents/kit-pilot/identity", path: `${shipped}.agents/kit-pilot/identity.md`, level: "shipped" },
      { part: "agents/kit-pilot/system-prompt", path: `${shipped}.agents/kit-pilot/system-prompt.md`, level: "shipped" },
    ]);
    const stack = await guidance.stack("kit-pilot");
    expect(stack.entries.filter((entry) => entry.kind === "definition").map((entry) => ({ part: entry.part, path: entry.path, level: entry.level }))).toEqual([
      { part: "agents/kit-pilot/identity", path: `${shipped}.agents/kit-pilot/identity.md`, level: "shipped" },
      { part: "agents/kit-pilot/system-prompt", path: `${shipped}.agents/kit-pilot/system-prompt.md`, level: "shipped" },
    ]);
    expect((await guidance.definitions()).find((one) => one.name === "kit-pilot")).toMatchObject({ name: "kit-pilot", description: "Brings the boats of Vell in past the rocks." });
    expect((await guidance.problems()).filter((problem) => problem.path.includes("kit-pilot"))).toEqual([]);
  });

  caseNeeding(ctx.gives, ["watch"], "the owner's press on a config file is reported by its view path, at the global level under a scope of the user alone and at the chat's", async () => {
    const layers = await ctx.env.files.layers(ctx.scope);
    const configs = layers.flatMap((l) => (l.config !== undefined && (l.level === "global" || l.level === "chat") ? [{ level: l.level, path: `${l.mount}${l.config}` }] : []));
    expect(configs.map((c) => c.level)).toEqual(["global", "chat"]);
    for (const config of configs) {
      const scope: Scope | UserScope = config.level === "global" ? { user: ctx.scope.user } : withoutTurn(ctx);
      const before = await ctx.env.files.read(scope, config.path);
      const { watcher, reported } = await watching(ctx.env.files, scope, [{ path: config.path }]);
      try {
        await ctx.env.files.write(scope, config.path, { op: "write", text: `${before.status === "read" ? before.text : ""}# kit: watched\n` }, "owner");
        expect({ path: config.path, reported: await reported(config.path) }).toEqual({ path: config.path, reported: true });
      } finally {
        await watcher.stop(BACKGROUND_CONTEXT);
        if (before.status === "read") await ctx.env.files.write(scope, config.path, { op: "write", text: before.text }, "owner");
        else await ctx.env.files.write(scope, config.path, { op: "delete" }, "owner");
      }
    }
  }, 60_000);

  caseNeeding(ctx.gives, ["watch"], "a watched folder not there at first is reported when an agent's write makes it, by its view path, and nothing outside the targets is", async () => {
    const places = await ctx.env.files.places(ctx.scope);
    const folder = `${places.notes}kit-watch-${randomUUID()}/`;
    const other = `${places.notes}kit-unwatched-${randomUUID()}.md`;
    const { watcher, reported, changes } = await watching(ctx.env.files, withoutTurn(ctx), [{ path: folder, recursive: true }]);
    try {
      await ctx.env.files.write(ctx.scope, other, { op: "write", text: "Not watched.\n" }, KIT_AGENT);
      await ctx.env.files.write(ctx.scope, `${folder}deep/tide.md`, { op: "write", text: "High at dusk.\n" }, KIT_AGENT);
      expect(await reported(`${folder}deep/tide.md`)).toBe(true);
      const told = changes.flatMap((c) => (c.kind === "paths" ? c.paths : []));
      expect(told.filter((p) => !`${p}/`.startsWith(folder) && !folder.startsWith(`${p}/`))).toEqual([]);
    } finally {
      await watcher.stop(BACKGROUND_CONTEXT);
      await ctx.env.files.write(ctx.scope, `${folder}deep/tide.md`, { op: "delete" }, KIT_AGENT);
      await ctx.env.files.write(ctx.scope, other, { op: "delete" }, KIT_AGENT);
    }
  }, 60_000);

  caseNeeding(ctx.gives, ["watch"], "a watch of a path that leaves the view, or is no path, is refused, and nothing is watched", async () => {
    const watch = ctx.env.files.watch;
    if (watch === undefined) throw new Error("The host gives no watch.");
    const calls: FileChange[] = [];
    for (const [path, reason] of [[`../kit-escape-${randomUUID()}`, "outside"], ["persistent-workspace\\kit", "invalid"]] as const) {
      const made = await watch.call(ctx.env.files, ctx.scope, [{ path, recursive: true }], (change) => calls.push(change));
      expect({ path, made }).toMatchObject({ path, made: { status: "refused", reason } });
    }
    const user: UserScope = { user: ctx.scope.user };
    const made = await watch.call(ctx.env.files, user, [{ path: "persistent-workspace/" }], (change) => calls.push(change));
    expect(made).toMatchObject({ status: "refused", reason: "outside" });
    expect(calls).toEqual([]);
  });

  caseNeeding(ctx.gives, ["watch"], "a stopped watch reports nothing of a change made after it stopped", async () => {
    const places = await ctx.env.files.places(ctx.scope);
    const path = `${places.notes}kit-stopped-${randomUUID()}.md`;
    const stopped = await watching(ctx.env.files, withoutTurn(ctx), [{ path }]);
    await stopped.watcher.stop(BACKGROUND_CONTEXT);
    // A second watch of the same file is the clock: once it has reported the write, the stopped one would have too.
    const clock = await watching(ctx.env.files, withoutTurn(ctx), [{ path }]);
    try {
      await ctx.env.files.write(ctx.scope, path, { op: "write", text: "After the stop.\n" }, KIT_AGENT);
      expect(await clock.reported(path)).toBe(true);
      expect(stopped.changes).toEqual([]);
    } finally {
      await clock.watcher.stop(BACKGROUND_CONTEXT);
      await ctx.env.files.write(ctx.scope, path, { op: "delete" }, KIT_AGENT);
    }
  }, 60_000);

  caseNeeding(ctx.gives, ["carried"], "a per-agent key of a config file is reported where it is no longer read unless the host carried it: one the record holds with its value is not, one it holds with another value is, and one it does not hold is", async () => {
    const layers = await ctx.env.files.layers(ctx.scope);
    const global = layers.find((layer) => layer.level === "global");
    if (global?.config === undefined) throw new Error("The host's global level has no config file.");
    const path = `${global.mount}${global.config}`;
    const before = await ctx.env.files.read(ctx.scope, path);
    // The seed's record holds `limits.calls` with 3 and `effort` with "low"; nothing holds `model`.
    await ctx.env.files.write(ctx.scope, path, { op: "write", text: 'agents:\n  kit-nobody:\n    limits:\n      calls: 3\n    effort: "high"\n    model: "kit-model"\n' }, "owner");
    try {
      const quiet = (): void => {};
      const host = { files: ctx.env.files, log: { debug: quiet, info: quiet, warn: quiet, error: quiet } };
      const problems = await unreadProblems(loadGuidance(ctx.env.files, ctx.scope), host, ctx.scope);
      expect(problems.map((one) => [one.path, one.line, one.message])).toEqual([
        [path, 5, "`agents.kit-nobody.effort` is set here, where it is no longer read. What an agent runs on is kept in the agents' own files now: this is `effort` in `kit-nobody/config.yml`, at this level."],
        [path, 6, "`agents.kit-nobody.model` is set here, where it is no longer read. What an agent runs on is kept in the agents' own files now: this is `model` in `kit-nobody/config.yml`, at this level."],
      ]);
    } finally {
      await ctx.env.files.write(ctx.scope, path, before.status === "read" ? { op: "write", text: before.text } : { op: "delete" }, "owner");
    }
  });

  test("a workflow written at a level whose layer gives the folder is found by RPH, with what its header says and its body", async () => {
    const layers = await ctx.env.files.layers(ctx.scope);
    expect(layers.find((l) => l.level === "global")?.folders.workflows).toBeDefined();
    const guidance = loadGuidance(ctx.env.files, ctx.scope);
    const workflow = await guidance.workflow("kit-night-watch");
    expect(workflow).toMatchObject({
      name: "kit-night-watch",
      when: "the lamp is kept through a night of weather",
      situations: ["kit-storm"],
      phases: [
        { name: "trim", line: "Trim the wick and fill the oil." },
        { name: "watch", line: "Watch the harbor until dawn.", skills: ["kit-tides"] },
      ],
      // A host's own field is kept, never read.
      header: { modes: ["quiet"] },
      source: { level: "global" },
    });
    expect(workflow?.body.trim()).toBe("Keep the lamp lit until the sun is up.");
    expect((await guidance.workflows()).map((w) => w.name)).toContain("kit-night-watch");
    expect((await guidance.problems()).filter((p) => p.path === workflow?.source.path)).toEqual([]);
  });
}
