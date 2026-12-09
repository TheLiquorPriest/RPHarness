// The file tools (§5.1, §6.8): `file_read`, `file_find` and `file_write`, over the host's file port.
// The port holds the one rule on writes (agents write only in the notes and this turn's own
// folders); these tools put its answers into the words of the tool answers' file, and say where the
// agent may write when a write is refused. Where the host narrows what an agent reaches at the
// chat's level (`Places.reads`, `Places.unreached`), these tools reach only what it leaves them
// there, by every way in.
import { posix } from "node:path";
import type { FileHit, FileOp, FileQuery, FileRead, FilesPort, FindStopped, Found, JsonValue, Places, Refused, RunScope, Scope, ToolCtx, Written } from "../contract";
import { answer, argumentsOf, DATA, fieldsOf, type OwnTool, text, type ToolText, whole, type Words } from "./kit";
import { firstLine, gistLine, partLine, type PartOf, partWithLine, PULL_PROPERTIES, pullOf, type SizesOf, QUESTION_PROPERTY, questionOf, readerAnswer, tokensOf } from "./pull";

/** What the file tools are made with. */
export interface FileToolsDeps {
  files: FilesPort;
  words: Words;
  /** Each tool's file, by tool name. */
  texts: ReadonlyMap<string, ToolText>;
  /** The most hits one `file_find` asks for (the user's `tools.perCall`): a limit the agent names is held to it before the host is asked; with none, the host's own cap holds. Absent, as in a spike, nothing holds the agent's. */
  most?: number;
  /** How much a part of a file holds when a read names no end (the user's `tools.partTokens`), and the ratio a size is told at: the calling agent's, its connection's ratio. */
  sizes: SizesOf;
  /** A write went through: for the intent record of the two-step form, which the lead writes itself (§10.7). */
  written?(scope: RunScope, by: { id: string; definition: string }, done: Written): Promise<void>;
  /** The kind of picture a file's bytes are, by their first bytes (`type`), and of those a model takes, as the harness's picture processor reads them whole (`taken`; `Images`); none: no file is read as a picture. */
  pictures?: { type(head: Uint8Array): string | undefined; taken(bytes: Uint8Array): Promise<string | undefined> };
}

export function refusal(words: Words, refused: Refused) {
  return answer(words(`refused_${refused.reason}`, { path: refused.path, writable: refused.writable }), true);
}

/** The ending a file of each kind of picture a model takes is named with. */
const ENDINGS: Readonly<Record<string, string>> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };

/** The ending a file holding a picture of `mimeType` is named with; undefined for a kind no model takes. */
export function pictureEnding(mimeType: string): string | undefined {
  return ENDINGS[mimeType.toLowerCase()];
}

/** The first bytes a file is looked at by for whether it may be a picture. */
const HEAD = 16;

/** A path as the view reads it: no `./`, no leading `/`, its `..` resolved where it stays in the view. */
function viewPath(path: string): string {
  const clean = posix.normalize(path.trim() === "" ? "." : path.trim()).replace(/^\/+/, "");
  return clean === "." ? "" : clean;
}

/** What a call names of a file (`LoopTool.touches`): the file at `path` as the view reads it, so `a.md`, `./a.md` and `//a.md` are one file; a folder names every file below it, and the root (`file:`) every file. */
export function fileNamed(path: string): string {
  return `file:${viewPath(path)}`;
}

/** What a file tool's call names (`LoopTool.touches`): the file at its path; nothing where it sends no path. */
function fileTouched(args: JsonValue): string[] {
  const path = text(fieldsOf(args), "path");
  return path === undefined || path.trim() === "" ? [] : [fileNamed(path)];
}

/**
 * Whether an agent's file tools reach a file RPH kept at the chat's level for it (a clipped answer's whole, a task's answers), by its
 * places as `reachOf` reads them: not in a folder `Places.unreached` names, and with `Places.reads`, in one it names or the agent's own.
 * A line that names such a file to an agent it does not reach would send it where its tools refuse it, so the file is not named.
 */
export function keptReaches(places: Places, path: string): boolean {
  const at = viewPath(path);
  if ((places.unreached ?? []).some((folder) => at.startsWith(folder))) return false;
  return places.reads === undefined || [...places.reads, ...(places.own !== undefined ? [places.own] : [])].some((folder) => at.startsWith(folder));
}

/**
 * What an agent's file tools reach, where its host narrows it at the chat's level: with `Places.reads`,
 * only the folders it names there and the agent's own; never a folder `Places.unreached` names, nor
 * anything in one. The other levels as they are. `reaches` is asked of a path a call names; `shows`
 * of a hit a find gives, which may be an unreached folder itself (that it is there), never what it
 * holds. None where the host narrows nothing.
 */
export async function reachOf(files: FilesPort, ctx: ToolCtx): Promise<{ reaches(path: string): boolean; shows(path: string): boolean; refused(path: string): Refused } | undefined> {
  if (ctx.scope.chat === undefined) return undefined;
  const places = await files.places(ctx.scope, ctx.agent);
  const unreached = places.unreached ?? [];
  if (places.reads === undefined && unreached.length === 0) return undefined;
  const folders = places.reads === undefined ? undefined : [...places.reads, ...(places.own !== undefined ? [places.own] : [])];
  const layers = await files.layers(ctx.scope as Scope);
  const chat = layers.find((layer) => layer.level === "chat")?.mount ?? "";
  const others = layers.filter((layer) => layer.level !== "chat").map((layer) => layer.mount);
  /** Whether a path is the host's to judge, not these tools': one that leaves the view, or one of another level. */
  const beyond = (at: string): boolean => at.startsWith("../") || at === ".." || !at.startsWith(chat) || others.some((mount) => mount !== "" && (at.startsWith(mount) || `${at}/` === mount));
  /** Whether the reads the host names hold a path: a folder above one is only a way there. */
  const named = (at: string): boolean => folders === undefined || at === "" || folders.some((folder) => at.startsWith(folder) || folder.startsWith(`${at.replace(/\/$/, "")}/`));
  /** An unreached folder itself, as a path names it with or without its "/". */
  const isUnreached = (at: string): boolean => unreached.includes(`${at.replace(/\/$/, "")}/`);
  const within = (at: string): boolean => unreached.some((folder) => at.startsWith(folder));
  const reaches = (path: string): boolean => {
    const at = viewPath(path);
    return beyond(at) || (!isUnreached(at) && !within(at) && named(at));
  };
  const shows = (path: string): boolean => {
    const at = viewPath(path);
    return beyond(at) || (isUnreached(at) ? named(at) : reaches(path));
  };
  const writable = places.writable.filter((place) => (folders === undefined || folders.some((folder) => place.startsWith(folder))) && !within(place));
  return { reaches, shows, refused: (path) => ({ status: "refused", path: viewPath(path), reason: "outside", writable }) };
}

export function fileRead(deps: FileToolsDeps): OwnTool {
  const own = deps.texts.get("file_read");
  return {
    name: "file_read",
    family: "files",
    tier: "read",
    // It reads what its path names: a call of one answer after a write of that path reads what was written.
    touches: fileTouched,
    // It reads a file, or asks a reader a question of it (a model call, asked again): run again after a crash cut it off, it does so again and changes nothing anyone keeps.
    replay: "safe",
    reading: true,
    description: own?.description ?? "",
    parameters: argumentsOf({ path: { type: "string" }, start: { type: "integer", minimum: 1 }, end: { type: "integer", minimum: 1 }, how: PULL_PROPERTIES.how, ...QUESTION_PROPERTY }, ["path"], own),
    async run(args, ctx) {
      const given = fieldsOf(args);
      const path = text(given, "path") ?? "";
      const { how, start, end } = pullOf(given);
      const question = questionOf(given);
      // The whole and the gist are read from the first line; lines are asked of the port where the call names any. Asked a question, what is read is the file, or the lines the call names.
      const range = (question === undefined && (how === "whole" || how === "gist")) || (start === undefined && end === undefined) ? undefined : { start: start ?? 1, ...(end !== undefined ? { end } : {}) };
      const reach = await reachOf(deps.files, ctx);
      if (reach !== undefined && !reach.reaches(path)) return refusal(deps.words, reach.refused(path));
      // A file whose bytes are a picture of a kind a model takes comes back as that picture, whole: lines, a part, the gist, a question or a window are not for it. Any other file is read as text.
      const head = deps.pictures === undefined ? undefined : await deps.files.readBytes(ctx.scope, path, { offset: 0, length: HEAD });
      if (head?.status === "bytes" && deps.pictures?.type(head.data) !== undefined) {
        const bytes = await deps.files.readBytes(ctx.scope, path);
        const picture = bytes.status === "bytes" ? await deps.pictures?.taken(bytes.data) : undefined;
        if (bytes.status === "bytes" && picture !== undefined) {
          if (question !== undefined || (how !== undefined && how !== "whole") || start !== undefined || end !== undefined || given["into"] !== undefined) return answer(deps.words("picture_range", { path: bytes.path }), true);
          return { content: [{ type: "image", data: Buffer.from(bytes.data).toString("base64"), mimeType: picture }] };
        }
      }
      const read = await deps.files.read(ctx.scope, path, range);
      if (read.status === "refused") return refusal(deps.words, read);
      if (read.status === "missing") return answer(deps.words(read.folder === true ? "folder" : "missing", { path: read.path }), true);
      // Nothing came back: the file is empty, or the lines asked for are past its end.
      if (read.text === "") return answer(read.lines === 0 ? deps.words("empty", { path: read.path }) : deps.words("past_end", { path: read.path, lines: read.lines }));
      // Asked a question, a reader reads what was read, under the file's path, and answers it.
      if (question !== undefined) return readerAnswer(ctx, deps.words, "file_read", question, [{ name: read.path, text: read.text }]);
      // Asked for no way of reading, it answers as it always did: the text, as it is in the file.
      let shown = read.text;
      let note: string | undefined;
      // The whole file's size in characters, which its tokens are counted by, as a part's are: counted where the whole was read; where only lines of it were, worked out from the file's bytes at the rate of the lines read (a character's bytes differ by script).
      const chars = range === undefined ? read.text.length : Math.round(read.bytes * (read.text.length / Math.max(1, Buffer.byteLength(read.text, "utf8"))));
      if (how === "gist") {
        // A file has no gist in the record: its first line stands in, where it has more than one.
        const first = firstLine(read.text);
        if (first.lines > 1) {
          shown = first.text;
          note = gistLine(deps.words, "file_read", false, read.lines, chars, deps.sizes(ctx.agent, "file_read"));
        }
      } else if (how === "part") {
        // With an end named the port gave the lines; with none, as many of the lines read as a part holds with its line.
        const sizes = deps.sizes(ctx.agent, "file_read");
        const as = (cut: PartOf): PartOf => ({ text: cut.text, from: read.start, to: read.start + cut.to - 1, lines: read.lines });
        if (end !== undefined) note = partLine(deps.words, "file_read", { text: read.text, from: read.start, to: read.end, lines: read.lines }, chars, sizes);
        else {
          const fitted = partWithLine(read.text, {}, sizes, (cut) => partLine(deps.words, "file_read", as(cut), chars, sizes));
          note = fitted.note;
          if (note !== undefined) shown = fitted.part.text;
        }
      }
      return { content: [{ type: "text", text: note === undefined ? shown : `${shown.endsWith("\n") ? shown : `${shown}\n`}${note}` }] };
    },
  };
}

/** What a find's answer gives a program: each hit as its line names it (a file's size in bytes and tokens; a grep's line and its text), and why it stopped before it had looked everywhere. */
const FIND_DATA = DATA.object(
  {
    hits: DATA.list(DATA.object({ path: DATA.string, type: { type: "string", enum: ["file", "folder"] }, bytes: DATA.count, tokens: DATA.count, line: DATA.count, text: DATA.string }, ["path", "type"])),
    stopped: DATA.object({
      limit: DATA.object({ max: DATA.count }, ["max"]),
      large: DATA.object({ files: DATA.count, bytes: DATA.count }, ["files", "bytes"]),
      cut: DATA.object({ lines: DATA.count, chars: DATA.count }, ["lines", "chars"]),
      time: DATA.object({ ms: DATA.number }, ["ms"]),
    }),
  },
  ["hits"],
);

export function fileFind(deps: FileToolsDeps): OwnTool {
  const own = deps.texts.get("file_find");
  return {
    name: "file_find",
    family: "files",
    tier: "read",
    // It reads every file below the folder its path names (the root where it names none): a call of one answer after a write below it finds what was written.
    touches: (args) => [fileNamed(text(fieldsOf(args), "path") ?? "")],
    // It lists files: run again after a crash cut it off, it does so again and changes nothing anyone keeps.
    replay: "safe",
    reading: true,
    description: own?.description ?? "",
    parameters: argumentsOf(
      {
        by: { type: "string", enum: ["list", "glob", "grep"] },
        path: { type: "string" },
        pattern: { type: "string" },
        literal: { type: "boolean" },
        ignore_case: { type: "boolean" },
        glob: { type: "string" },
        depth: { type: "integer", minimum: 1 },
        limit: { type: "integer", minimum: 1 },
      },
      ["by"],
      own,
    ),
    dataSchema: FIND_DATA,
    async run(args, ctx) {
      const given = fieldsOf(args);
      const by = text(given, "by");
      const path = text(given, "path");
      const pattern = text(given, "pattern");
      // A limit the agent names is held to the user's; however deep a listing goes, it stops there.
      const asked = whole(given, "limit");
      const limit = asked === undefined ? undefined : Math.min(asked, deps.most ?? asked);
      const where = { ...(path !== undefined ? { path } : {}), ...(limit !== undefined ? { limit } : {}) };
      if (by !== "list" && pattern === undefined) return answer(deps.words("needs", { op: by ?? "", fields: ["pattern"] }), true);
      const depth = whole(given, "depth");
      const glob = text(given, "glob");
      const query: FileQuery =
        by === "list"
          ? { by: "list", ...where, ...(depth !== undefined ? { depth } : {}) }
          : by === "glob"
            ? { by: "glob", pattern: pattern ?? "", ...where }
            : { by: "grep", pattern: pattern ?? "", ...where, ...(given["literal"] === true ? { literal: true } : {}), ...(given["ignore_case"] === true ? { ignoreCase: true } : {}), ...(glob !== undefined ? { glob } : {}) };
      let found: Found | Refused;
      const reach = await reachOf(deps.files, ctx);
      // Where the agent reaches only some folders of the chat's level, a search there is refused, and one above them finds only what it reaches.
      if (reach !== undefined && path !== undefined && !reach.reaches(path) && !reach.reaches(`${viewPath(path)}/`)) return refusal(deps.words, reach.refused(path));
      try {
        found = await deps.files.find(ctx.scope, query);
      } catch (error) {
        // The port rejects a pattern that is not one; the model is told so in the file's words.
        if (error instanceof SyntaxError) return answer(deps.words("bad_pattern", { pattern: pattern ?? "" }), true);
        throw error;
      }
      if (found.status === "refused") return refusal(deps.words, found);
      if (reach !== undefined) {
        const atOf = (hit: FileHit): string => (hit.type === "folder" ? `${hit.path.replace(/\/$/, "")}/` : hit.path);
        // A folder it may not reach is shown as there, with nothing of what it holds.
        const bare = ({ bytes: _bytes, line: _line, text: _text, ...hit }: FileHit): FileHit => hit;
        const hits = found.hits.filter((hit) => reach.shows(atOf(hit))).map((hit) => (reach.reaches(atOf(hit)) ? hit : bare(hit)));
        found = { ...found, hits };
      }
      const sizeOf = (hit: FileHit): { bytes?: number; tokens?: number } => (hit.bytes === undefined ? {} : { bytes: hit.bytes, tokens: tokensOf(hit.bytes, deps.sizes(ctx.agent, "file_find")) });
      const hitLines = found.hits.flatMap((hit) => {
        const size = sizeOf(hit);
        const line = hit.line !== undefined ? deps.words("hit_line", { path: hit.path, line: hit.line, text: hit.text ?? "" }) : deps.words(hit.type === "folder" ? "hit_folder" : "hit_file", { path: hit.path, ...size });
        return line === undefined ? [] : [line];
      });
      const none = deps.words("none_found");
      const lines = [...(found.hits.length === 0 ? (none === undefined ? [] : [none]) : hitLines), ...stoppedLines(deps.words, by === "list" || by === "glob" ? by : "grep", found.stopped)];
      const hits: JsonValue[] = found.hits.map((hit) => ({ path: hit.path, type: hit.type, ...sizeOf(hit), ...(hit.line !== undefined ? { line: hit.line, text: hit.text ?? "" } : {}) }));
      const data: JsonValue = { hits, ...(found.stopped !== undefined ? { stopped: found.stopped as unknown as JsonValue } : {}) };
      return { content: lines.length === 0 ? [] : [{ type: "text", text: lines.join("\n") }], data };
    },
  };
}

/**
 * What a find that stopped before it had looked everywhere tells the agent: a line of the tool
 * answers' file for each way it stopped, with its counts, and `by` (`list`, `glob` or `grep`, as a
 * field of its own) so that the file's words say how that kind of search is narrowed.
 */
function stoppedLines(words: Words, by: "list" | "glob" | "grep", stopped: FindStopped | undefined): string[] {
  if (stopped === undefined) return [];
  const kind = { [by]: true };
  const lines = [
    stopped.limit === undefined ? undefined : words("stopped_limit", { ...kind, max: stopped.limit.max }),
    stopped.large === undefined ? undefined : words("stopped_large", { ...kind, files: stopped.large.files, bytes: stopped.large.bytes }),
    stopped.cut === undefined ? undefined : words("stopped_cut", { ...kind, lines: stopped.cut.lines, chars: stopped.cut.chars }),
    stopped.time === undefined ? undefined : words("stopped_time", { ...kind, ms: stopped.time.ms }),
  ];
  return lines.filter((line): line is string => line !== undefined);
}

/** What each change is answered with when it went through: a write of bytes, which no agent asks of this tool, as the whole write it is. */
const DONE: Record<FileOp["op"], string> = { write: "wrote", bytes: "wrote", append: "appended", edit: "edited", delete: "deleted" };
/** What each reason a change could not apply is answered with. */
const UNAPPLIED = { missing: "no_file", folder: "not_file", "no-match": "no_match", several: "several" } as const;

export function fileWrite(deps: FileToolsDeps): OwnTool {
  const own = deps.texts.get("file_write");
  return {
    name: "file_write",
    family: "files",
    tier: "write",
    // It writes the file its path names: calls of one answer that name that path take effect in the answer's order.
    touches: fileTouched,
    description: own?.description ?? "",
    parameters: argumentsOf(
      {
        path: { type: "string" },
        op: { type: "string", enum: ["write", "append", "edit", "delete"] },
        text: { type: "string" },
        old: { type: "string" },
        new: { type: "string" },
        all: { type: "boolean" },
      },
      ["path", "op"],
      own,
    ),
    async run(args, ctx) {
      const given = fieldsOf(args);
      const path = text(given, "path") ?? "";
      const op = text(given, "op");
      const body = text(given, "text");
      const old = text(given, "old");
      const replacement = text(given, "new");
      let change: FileOp;
      if (op === "write" || op === "append") {
        if (body === undefined) return answer(deps.words("needs", { op, fields: ["text"] }), true);
        change = { op, text: body };
      } else if (op === "edit") {
        if (old === undefined || replacement === undefined) return answer(deps.words("needs", { op, fields: [...(old === undefined ? ["old"] : []), ...(replacement === undefined ? ["new"] : [])] }), true);
        change = { op, old, new: replacement, ...(given["all"] === true ? { all: true } : {}) };
      } else change = { op: "delete" };
      // An edit is placed by the file as it was, so its changed lines can be found in the file as it is.
      const reach = await reachOf(deps.files, ctx);
      if (reach !== undefined && !reach.reaches(path)) return refusal(deps.words, reach.refused(path));
      const before = change.op === "edit" ? await deps.files.read(ctx.scope, path) : undefined;
      const done = await deps.files.write(ctx.scope, path, change, ctx.agent);
      if (done.status === "refused") return refusal(deps.words, done);
      if (done.status === "unapplied") return answer(deps.words(UNAPPLIED[done.reason], { path: done.path, ...(done.matches !== undefined ? { matches: done.matches } : {}) }), true);
      await deps.written?.(ctx.scope, ctx.agent, done);
      const lines = [...said(deps.words(DONE[done.op], { path: done.path, bytes: done.bytes })), ...(await nowReads(deps, ctx.scope, done, before))];
      return { content: lines.length === 0 ? [] : [{ type: "text", text: lines.join("\n") }] };
    },
  };
}

/** A line of the tool answers' file as a list: empty when the file has no such line. */
function said(line: string | undefined): string[] {
  return line === undefined ? [] : [line];
}

/** The lines of a text, a final line break ending the last line and not starting another. */
function linesOf(text: string): string[] {
  return text === "" ? [] : (text.endsWith("\n") ? text.slice(0, -1) : text).split("\n");
}

/** The stretch of lines an edit changed: where it starts (1-based), the lines of the new text it holds, and whether lines were taken out and none put in. */
function changedLines(before: string, now: string): { from: number; shown: string[]; removed: boolean } {
  const was = linesOf(before);
  const is = linesOf(now);
  let head = 0;
  while (head < was.length && head < is.length && was[head] === is[head]) head++;
  let tail = 0;
  while (tail < was.length - head && tail < is.length - head && was[was.length - 1 - tail] === is[is.length - 1 - tail]) tail++;
  const shown = is.slice(head, is.length - tail);
  return { from: head + 1, shown, removed: shown.length === 0 && is.length < was.length };
}

/**
 * What a change that went through made of the file, read back from the port: after a write or an
 * append, the text it now holds; after an edit, the lines it changed, each with its number; after
 * a delete, nothing. A tool's answer is clipped as every tool's is, so a long file is not given whole.
 */
async function nowReads(deps: FileToolsDeps, scope: RunScope, done: Written, before: FileRead | undefined): Promise<string[]> {
  if (done.op === "delete") return [];
  const now = await deps.files.read(scope, done.path);
  if (now.status !== "read") return [];
  const fields = { path: done.path, lines: now.lines, bytes: done.bytes };
  if (done.op === "edit" && before?.status === "read") {
    const changed = changedLines(before.text, now.text);
    if (changed.shown.length > 0) {
      const numbered = changed.shown.flatMap((line, at) => said(deps.words("now_line", { line: changed.from + at, text: line })));
      return [...said(deps.words("now_stretch", { ...fields, from: changed.from, to: changed.from + changed.shown.length - 1 })), ...numbered];
    }
    return changed.removed ? said(deps.words("now_removed", { ...fields, at: changed.from })) : [];
  }
  if (now.text === "") return [];
  return [...said(deps.words("now_text", fields)), now.text.endsWith("\n") ? now.text.slice(0, -1) : now.text];
}
