// The file tools (§5.1, §6.8): `file_read`, `file_find` and `file_write`, over the host's file port.
// The port holds the one rule on writes (agents write only in the notes and this turn's own
// folders); these tools put its answers into the words of the tool answers' file, and say where the
// agent may write when a write is refused. Where the host narrows what an agent reaches at the
// chat's level (`Places.reads`, `Places.unreached`), these tools reach only what it leaves them
// there, by every way in.
//
// Built on Pi: a file is read by Pi's `read` (Pi Durable's `createReadTool`, which tells a picture by its bytes and gives
// it as a picture, for the seat to fit to the model as it fits every tool's pictures), edited by Pi's `edit` (several places in one call) and written whole by Pi's
// `write`, each run with the call's own api (`LoopToolCtx.pi`) and an environment made for the call on the port, which
// writes as the call's agent (`FilesEnv`). Pi's descriptions and words reach no model: these tools are offered with
// their own files' words, and every answer is worded from what the port answered (`EnvFacts`). The harness's own,
// around Pi's: a part held to the user's size in tokens, the gist, a question handed to a reader, and the
// sizes told in tokens, which Pi's `read` has no form for; `file_find`, since Pi has no tool that lists or searches
// files; an append, a delete and an edit of every place (`all`), which Pi has no tool for, on the port in Pi's queue
// of a file's changes; a picture Pi's `read` takes for none (an animated PNG), given by the port's bytes as before;
// and why an edit Pi refused could not apply, told by the harness's own count of the old text in the file, since Pi
// gives that only in words.
import { posix } from "node:path";
import { BACKGROUND_CONTEXT, type Context, withAbortSignal } from "@earendil-works/chord/context";
import type { ToolExecutionApi, ToolExecutionResult, ToolPark } from "@earendil-works/pi-durable";
import { createEditTool, createReadTool, createWriteTool, EditMatchError, type ImageProcessor, type ReadToolDetails, withFileMutationQueue } from "@earendil-works/pi-durable/tools";
import type { AgentRef, FileHit, FileOp, FileQuery, FilesPort, FindStopped, Found, JsonValue, Places, Refused, RunScope, Scope, ToolCtx, Written } from "../contract";
import { FilesEnv, type OpenedFile } from "../files/env";
import type { LoopToolCtx, LoopToolResult } from "../loop/types";
import { charsFor } from "../model/tokens";
import { answer, argumentsOf, DATA, fieldsOf, type OwnTool, text, type ToolText, whole, type Words } from "./kit";
import { firstLine, gistLine, lineCount, partLine, type PartOf, partWithLine, PULL_PROPERTIES, pullOf, type SizesOf, QUESTION_PROPERTY, questionOf, readerAnswer, tokensOf } from "./pull";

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
  /** The kind of picture a file's bytes are, by their first bytes (`type`), and of those a model takes, as the harness's picture processor reads them whole (`taken`; `Images`): what a picture Pi's `read` takes for none is known by. None: no file is read as a picture but those Pi's `read` takes. */
  pictures?: { type(head: Uint8Array): string | undefined; taken(bytes: Uint8Array): Promise<string | undefined> };
}

/**
 * The picture processor Pi's `read` is given: one that takes a picture as it is. The seat fits the pictures of every
 * tool's answer to its agent's model, by Pi's own fitting (`fit-images`), and tells the agent so, once; a picture Pi's
 * `read` had fitted already would reach it fitted, and the agent would not be told. Without a processor, Pi's `read`
 * would refuse a picture larger than its limits that the seat's fitting makes fit.
 */
const AS_IT_IS: ImageProcessor = { prepare: async (bytes, mimeType) => ({ data: Buffer.from(bytes).toString("base64"), mimeType }) };

/** Exact handed path(s) (plus spilled `queries/` & `cache/` paths) a `reader` run is confined to (`confineReader`), keyed by its `AgentRef`. */
const READER_ALLOWED = new WeakMap<AgentRef, readonly string[]>();
/** Spilled output paths appended after `confineReader` (`allowReaderPath`), excluded from path-omitted `file_find` so grep does not recurse into its own earlier spill. */
const READER_SPILLED = new WeakMap<AgentRef, Set<string>>();
/** Source file path `file_read` is handing to a `reader` during `readerAnswer`, keyed by `ToolCtx`. */
const FILE_READ_SOURCES = new WeakMap<ToolCtx, string>();

/** Confines a `reader` run's `file_read` and `file_find` calls strictly to `allowedPaths`. */
export function confineReader(agent: AgentRef, allowedPaths: readonly string[]): void {
  const unique = [...new Set(allowedPaths.map(viewPath).filter((p) => p !== ""))];
  READER_ALLOWED.set(agent, unique);
  READER_SPILLED.delete(agent);
}

/** Appends a normalized spilled output path (`queries/` or `cache/`) to an active confined reader's allowed paths. No-op when `agent` is not confined. */
export function allowReaderPath(agent: AgentRef, path: string): void {
  const existing = READER_ALLOWED.get(agent);
  if (existing === undefined) return;
  const clean = viewPath(path);
  if (clean === "") return;
  if (!existing.includes(clean)) READER_ALLOWED.set(agent, [...existing, clean]);
  let spilled = READER_SPILLED.get(agent);
  if (spilled === undefined) {
    spilled = new Set();
    READER_SPILLED.set(agent, spilled);
  }
  spilled.add(clean);
}

/** Returns true when `rawPath` is a chat-level `queries/` or `cache/` file whose basename belongs to the confined reader's own agent prefix (without `..`). */
function isReaderOwnSpill(agent: AgentRef, rawPath: string, clean: string): boolean {
  if (agent.id === "" || clean === "" || clean.startsWith("@") || clean === ".." || clean.startsWith("../")) return false;
  if (rawPath.split(/[\\/]/).includes("..")) return false;
  const parts = clean.split("/");
  if (parts.length < 2) return false;
  const dirs = parts.slice(0, -1);
  const base = parts.at(-1) ?? "";
  if (base === "" || !(dirs.includes("queries") || dirs.includes("cache"))) return false;
  const safeIdFile = agent.id.replace(/[^A-Za-z0-9._-]/g, "_");
  const safeIdDash = agent.id.replace(/[^A-Za-z0-9_-]/g, "-");
  const safeDefDash = agent.definition.replace(/[^A-Za-z0-9_-]/g, "-");
  const prefixes = new Set([`${safeDefDash}-${safeIdDash}.`, `reader-${safeIdFile}.`, `reader-${safeIdDash}.`, `${safeIdFile}.`, `${safeIdDash}.`]);
  for (const prefix of prefixes) if (base.startsWith(prefix)) return true;
  return false;
}

/** Whether a confined reader may read or search `rawPath`: either explicitly allowed or one of its own spilled `queries/` / `cache/` files. */
function readerMayRead(ctx: ToolCtx, rawPath: string, allowed: readonly string[]): boolean {
  const clean = viewPath(rawPath);
  if (clean === "") return false;
  return allowed.includes(clean) || isReaderOwnSpill(ctx.agent, rawPath, clean);
}

/** Returns the file path `file_read` handed to `Team.reader` for `ctx`, if this reader came from `file_read`. */
export function fileReadSource(ctx: ToolCtx): string | undefined {
  return FILE_READ_SOURCES.get(ctx);
}

/** Reader path confinement active on `ctx`, or undefined when the caller is not a confined reader. */
function readerAllowedPaths(ctx: ToolCtx): readonly string[] | undefined {
  const direct = (ctx as { allowedPaths?: readonly string[] }).allowedPaths;
  if (direct !== undefined) return [...new Set(direct.map(viewPath).filter((p) => p !== ""))];
  return READER_ALLOWED.get(ctx.agent);
}

/** Factual refusal for a `reader` requesting a path outside its handed source path(s), worded from guidance (`reader_outside`, else `refused_outside`). */
function readerRefusal(words: Words, path: string, allowed: readonly string[]) {
  const clean = viewPath(path);
  const custom = words("reader_outside", { path: clean, allowed: [...allowed], ...(allowed.length > 0 ? { paths: allowed.join(", ") } : {}) });
  if (custom !== undefined) return answer(custom, true);
  return refusal(words, { status: "refused", path: clean, reason: "outside", writable: [...allowed] });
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
      // The gist is read from the first line; lines are read where the call names any, including with `how: "whole"` or a question.
      const ranged = !(question === undefined && how === "gist") && (start !== undefined || end !== undefined);
      const from = ranged ? (start ?? 1) : 1;
      const limit = ranged && end !== undefined ? Math.max(0, end - from + 1) : undefined;
      const allowed = readerAllowedPaths(ctx);
      if (allowed !== undefined) {
        if (!readerMayRead(ctx, path, allowed)) return readerRefusal(deps.words, path, allowed);
      }
      const reach = await reachOf(deps.files, ctx);
      if (reach !== undefined && !reach.reaches(path)) return refusal(deps.words, reach.refused(path));
      const env = new FilesEnv(deps.files, ctx.scope, ctx.agent, reach);
      const call = piCallOf(ctx, env);
      const sizes = deps.sizes(ctx.agent, "file_read");
      // A part that names no end is read from Pi no larger than its size could be in bytes (a character of the text is three bytes at most), and cut to its size in tokens here; anything else is read whole, however long.
      const cap = how === "part" && question === undefined && end === undefined ? charsFor(sizes.partTokens, sizes.charsPerToken) * 3 : Number.POSITIVE_INFINITY;
      const read = (lines: number | undefined, maxBytes: number) => ranPi(createReadTool({ images: AS_IT_IS, maxLines: Number.POSITIVE_INFINITY, maxBytes }), { path: rooted(path), ...(from > 1 ? { offset: from } : {}), ...(lines !== undefined ? { limit: lines } : {}) }, call);
      const ran = await read(limit, cap);
      const { facts } = env;
      if (facts.refused !== undefined) return refusal(deps.words, facts.refused);
      if (facts.missing !== undefined) return answer(deps.words(facts.missing.folder === true ? "folder" : "missing", { path: facts.missing.path }), true);
      const opened = facts.opened;
      if (opened === undefined) throw ran.thrown;
      const asked = question !== undefined || (how !== undefined && how !== "whole") || start !== undefined || end !== undefined || given["into"] !== undefined;
      const kind = deps.pictures?.type(opened.data.subarray(0, HEAD));
      // A picture comes back as that picture, whole, to be fitted to the model as every tool's pictures are: lines, a part, the gist, a question or a window are not for it.
      const picture = ran.result?.output?.find((part) => part.type === "image");
      if (picture !== undefined) return asked ? answer(deps.words("picture_range", { path: opened.path }), true) : { content: [{ type: "image", data: picture.data, mimeType: picture.mimeType }] };
      // One Pi's read takes for none, that the harness's processor reads as a picture a model takes (an animated PNG): as the port's bytes, whole, as before.
      if (kind !== undefined) {
        const taken = await deps.pictures?.taken(opened.data);
        if (taken !== undefined) return asked ? answer(deps.words("picture_range", { path: opened.path }), true) : { content: [{ type: "image", data: Buffer.from(opened.data).toString("base64"), mimeType: taken }] };
      }
      // Read from past its last line: Pi's read says so in its own words, which the facts stand in for.
      if (ran.thrown !== undefined) {
        if (opened.lines > 0 && from > opened.lines) return answer(deps.words("past_end", { path: opened.path, lines: opened.lines }));
        throw ran.thrown;
      }
      let got = textOf(ran.result);
      // A first line longer than the part is given whole all the same, as a part always gives its first line.
      if (ran.result?.details?.truncation?.firstLineExceedsLimit === true) got = textOf((await read(1, Number.POSITIVE_INFINITY)).result);
      const lines = shownLines(got, from, limit, opened);
      // Nothing came back: the file is empty, or the lines asked for are past its end.
      if (lines === "") return answer(opened.lines === 0 ? deps.words("empty", { path: opened.path }) : deps.words("past_end", { path: opened.path, lines: opened.lines }));
      // Asked a question, a reader reads what was read, under the file's path, and answers it.
      if (question !== undefined) {
        FILE_READ_SOURCES.set(ctx, opened.path);
        try {
          return await readerAnswer(ctx, deps.words, "file_read", question, [{ name: opened.path, text: lines }]);
        } finally {
          FILE_READ_SOURCES.delete(ctx);
        }
      }
      // Asked for no way of reading, it answers as it always did: the text, as it is in the file.
      let shown = lines;
      let note: string | undefined;
      // The whole file's size in characters, which its tokens are counted by, as a part's are: counted from the file's bytes, whatever of it was read.
      const chars = charsOf(opened.data);
      if (how === "gist") {
        // A file has no gist in the record: its first line stands in, where it has more than one.
        const first = firstLine(lines);
        if (first.lines > 1) {
          shown = first.text;
          note = gistLine(deps.words, "file_read", false, opened.lines, chars, sizes);
        }
      } else if (how === "part") {
        // With an end named Pi's read gave the lines; with none, as many of the lines read as a part holds with its line.
        const as = (cut: PartOf): PartOf => ({ text: cut.text, from, to: from + cut.to - 1, lines: opened.lines });
        if (end !== undefined) note = partLine(deps.words, "file_read", { text: lines, from, to: from + lineCount(lines) - 1, lines: opened.lines }, chars, sizes);
        else {
          const fitted = partWithLine(lines, {}, sizes, (cut) => partLine(deps.words, "file_read", as(cut), chars, sizes));
          note = fitted.note;
          if (note !== undefined) shown = fitted.part.text;
        }
      }
      return { content: [{ type: "text", text: note === undefined ? shown : `${shown.endsWith("\n") ? shown : `${shown}\n`}${note}` }] };
    },
  };
}

/** A call's path as Pi's tools are given it: from the environment's root, "/", so that a path of another level (`@global/…`) keeps its "@", which Pi's path cleaning takes off the start of a path. */
function rooted(path: string): string {
  return `/${path}`;
}

/**
 * The api and the context Pi's own tool runs with for a call: the call's own (`LoopToolCtx.pi`, what Pi handed the call of
 * the agent's tool), with the environment made for the call in place of the one Pi built, as Pi's harness copies an api
 * once its environment is built. Where no call of Pi's runs the tool (it is run by itself, as a test runs it), what Pi's
 * `read`, `edit` and `write` read of an api: the environment, and the calling agent's model, whose limits a picture is fitted to.
 */
function piCallOf(ctx: LoopToolCtx, env: FilesEnv): { api: ToolExecutionApi; context: Context } {
  if (ctx.pi !== undefined) return { api: { ...ctx.pi.api, env }, context: ctx.pi.context };
  const model = ctx.model;
  const alone = { env, agent: async () => ({ model: model === undefined ? undefined : { provider: model.provider, modelId: model.id } }), models: { getModel: () => model } };
  // All Pi's file tools read of an api; the rest of one is a running call's of Pi's, which there is none of here.
  const api = alone as unknown as ToolExecutionApi;
  return { api, context: withAbortSignal(ctx.signal, BACKGROUND_CONTEXT) };
}

/** A call of one of Pi's tools: its result, or what it threw, which is how Pi's file tools fail. Pi's words in either reach no model: the call's environment holds the facts they are worded from. */
async function ranPi<A, D extends JsonValue>(tool: { execute(args: A, api: ToolExecutionApi<D>, context: Context): Promise<ToolExecutionResult<D> | ToolPark> }, args: A, call: { api: ToolExecutionApi; context: Context }): Promise<{ result?: ToolExecutionResult<D>; thrown?: unknown }> {
  try {
    // Pi's read, edit and write answer and never park; the api is the call's, whose details these tools give.
    const result = (await tool.execute(args, call.api as unknown as ToolExecutionApi<D>, call.context)) as ToolExecutionResult<D>;
    return { result };
  } catch (thrown) {
    return { thrown };
  }
}

/** The text a result of Pi's gave the model. */
function textOf(result: ToolExecutionResult<JsonValue> | ToolExecutionResult<ReadToolDetails> | undefined): string {
  return (result?.output ?? []).flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
}

/**
 * The lines Pi's read gave from line `from` (`limit` of them, or to the end), as the port gives lines: each with the line
 * break that ends it in the file, which Pi leaves off the last where the call named a count of lines, and lines that are
 * empty as they are, where Pi gives no text for them. Past the file's last line, nothing.
 */
function shownLines(got: string, from: number, limit: number | undefined, opened: OpenedFile): string {
  const last = Math.min(opened.lines, limit === undefined ? opened.lines : from + limit - 1);
  if (last < from) return "";
  if (got === "") return "\n".repeat(last - from + 1);
  const ends = last < opened.lines || opened.data[opened.data.length - 1] === 0x0a;
  return ends && !got.endsWith("\n") ? `${got}\n` : got;
}

/** The characters a file's bytes are as UTF-8 text (as a text's length counts them: a character past U+FFFF is two), counted from its bytes without decoding them. */
function charsOf(data: Uint8Array): number {
  let chars = 0;
  for (const byte of data) if ((byte & 0xc0) !== 0x80) chars += byte >= 0xf0 ? 2 : 1;
  return chars;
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
      const allowed = readerAllowedPaths(ctx);
      const allowedSet = allowed !== undefined ? new Set(allowed) : undefined;
      if (allowed !== undefined && allowedSet !== undefined) {
        if (path !== undefined && path.trim() !== "") {
          if (!readerMayRead(ctx, path, allowed)) return readerRefusal(deps.words, path, allowed);
        }
      }
      const reach = await reachOf(deps.files, ctx);
      // Where the agent reaches only some folders of the chat's level, a search there is refused, and one above them finds only what it reaches.
      if (reach !== undefined && path !== undefined && !reach.reaches(path) && !reach.reaches(`${viewPath(path)}/`)) return refusal(deps.words, reach.refused(path));
      try {
        if (allowed !== undefined && (path === undefined || path.trim() === "")) {
          // A confined reader omitting `path` searches only its handed source path(s), never the chat root.
          const mergedHits: FileHit[] = [];
          let stopped: FindStopped | undefined;
          const mergeStopped = (next: FindStopped | undefined): void => {
            if (next === undefined) return;
            stopped ??= {};
            if (next.limit !== undefined && stopped.limit === undefined) stopped = { ...stopped, limit: next.limit };
            if (next.large !== undefined) stopped = { ...stopped, large: { files: (stopped.large?.files ?? 0) + next.large.files, bytes: next.large.bytes } };
            if (next.cut !== undefined) stopped = { ...stopped, cut: { lines: (stopped.cut?.lines ?? 0) + next.cut.lines, chars: next.cut.chars } };
            if (next.time !== undefined && stopped.time === undefined) stopped = { ...stopped, time: next.time };
          };
          const spilled = READER_SPILLED.get(ctx.agent);
          const searchRoots = spilled !== undefined ? allowed.filter((p) => !spilled.has(p)) : allowed;
          for (const allowedPath of searchRoots) {
            if (reach !== undefined && !reach.reaches(allowedPath)) continue;
            const remaining = limit === undefined ? undefined : limit - mergedHits.length;
            if (remaining !== undefined && remaining <= 0) {
              mergeStopped({ limit: { max: limit! } });
              break;
            }
            const one = await deps.files.find(ctx.scope, { ...query, path: allowedPath, ...(remaining !== undefined ? { limit: remaining } : {}) });
            if (one.status === "refused") continue;
            for (const hit of one.hits) if (allowedSet!.has(viewPath(hit.path)) || isReaderOwnSpill(ctx.agent, hit.path, viewPath(hit.path))) mergedHits.push(hit);
            mergeStopped(one.stopped);
          }
          found = { status: "found", hits: mergedHits, ...(stopped !== undefined ? { stopped } : {}) };
        } else {
          found = await deps.files.find(ctx.scope, query);
        }
      } catch (error) {
        // The port rejects a pattern that is not one; the model is told so in the file's words.
        if (error instanceof SyntaxError) return answer(deps.words("bad_pattern", { pattern: pattern ?? "" }), true);
        throw error;
      }
      if (found.status === "refused") return refusal(deps.words, found);
      if (allowedSet !== undefined) {
        found = { ...found, hits: found.hits.filter((hit) => allowedSet.has(viewPath(hit.path)) || isReaderOwnSpill(ctx.agent, hit.path, viewPath(hit.path))) };
      }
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
        edits: { type: "array", items: { type: "object", properties: { old: { type: "string" }, new: { type: "string" } }, required: ["old", "new"] } },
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
      // An edit of one place or of several is Pi's; every other change is the port's own.
      let edits: { old: string; new: string }[] | undefined;
      let change: FileOp | undefined;
      if (op === "write" || op === "append") {
        if (body === undefined) return answer(deps.words("needs", { op, fields: ["text"] }), true);
        if (op === "append") change = { op, text: body };
      } else if (op === "edit") {
        if (given["edits"] !== undefined) {
          // The list stands alone: with old, new or all beside it, or with none in it, or one whose old text is empty, the call is told what to give.
          edits = editsOf(given["edits"]);
          if (edits === undefined || old !== undefined || replacement !== undefined || given["all"] !== undefined) return answer(deps.words("needs", { op, fields: ["edits"] }), true);
        } else {
          if (old === undefined || replacement === undefined) return answer(deps.words("needs", { op, fields: [...(old === undefined ? ["old"] : []), ...(replacement === undefined ? ["new"] : [])] }), true);
          if (old === "") return answer(deps.words("needs", { op, fields: ["old"] }), true);
          // Every place an old text is: Pi's edit has no such edit, so the port makes it.
          if (given["all"] === true) change = { op, old, new: replacement, all: true };
          else edits = [{ old, new: replacement }];
        }
      } else change = { op: "delete" };
      const allowed = readerAllowedPaths(ctx);
      if (allowed !== undefined) {
        if (!readerMayRead(ctx, path, allowed)) return readerRefusal(deps.words, path, allowed);
      }
      const reach = await reachOf(deps.files, ctx);
      if (reach !== undefined && !reach.reaches(path)) return refusal(deps.words, reach.refused(path));
      const env = new FilesEnv(deps.files, ctx.scope, ctx.agent, reach);
      const call = piCallOf(ctx, env);
      if (change !== undefined) return portChange(deps, ctx, env, call.context, path, change);
      const several = given["edits"] !== undefined;
      let ran: { result?: ToolExecutionResult<JsonValue>; thrown?: unknown };
      // The lines Pi's edit changed are read from its patch of the file (`EditToolDetails.patch`).
      let patch: string | undefined;
      if (edits !== undefined) {
        // Found only as the file holds it: a near match would rewrite every line it touched from a normalized copy (its quotes, dashes and spaces made plain), outside the text asked to change.
        const edited = await ranPi(createEditTool({ fuzzyMatch: false }), { path: rooted(path), edits: edits.map((edit) => ({ oldText: edit.old, newText: edit.new })) }, call);
        patch = edited.result?.details?.patch;
        ran = edited;
      } else ran = await ranPi(createWriteTool(), { path: rooted(path), content: body ?? "" }, call);
      const { facts } = env;
      if (facts.refused !== undefined) return refusal(deps.words, facts.refused);
      if (facts.missing !== undefined) return answer(deps.words(facts.missing.folder === true ? "not_file" : "no_file", { path: facts.missing.path }), true);
      if (ran.thrown instanceof EditMatchError) return answer(unappliedLine(deps.words, facts.text?.path ?? path, ran.thrown, several), true);
      const written = facts.written.at(-1);
      if (ran.thrown !== undefined || written === undefined) throw ran.thrown;
      // Pi's edit writes the file whole; it is the edit it was asked as, in the record of the two-step form and in the answer.
      const done: Written = edits !== undefined ? { ...written, op: "edit" } : written;
      await deps.written?.(ctx.scope, ctx.agent, done);
      const stretches = patch === undefined ? undefined : stretchesOf(patch);
      const now = await nowReads(deps, ctx.scope, done, stretches === undefined ? undefined : () => stretches);
      const lines = [...said(deps.words(DONE[done.op], { path: done.path, bytes: done.bytes })), ...now];
      return { content: lines.length === 0 ? [] : [{ type: "text", text: lines.join("\n") }] };
    },
  };
}

/** The edits of a call's list, each its old text and its new; none where the list is empty, holds anything else, or an old text that is empty. */
function editsOf(value: JsonValue): { old: string; new: string }[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const edits: { old: string; new: string }[] = [];
  for (const item of value) {
    const fields = fieldsOf(item);
    const old = text(fields, "old");
    const replacement = text(fields, "new");
    if (old === undefined || old === "" || replacement === undefined) return undefined;
    edits.push({ old, new: replacement });
  }
  return edits;
}

/**
 * A change Pi has no tool for (an append, a delete, an edit of every place an old text is), made by the port as the
 * call's agent, in Pi's queue of the file's changes, so that it waits for an edit or a write of the same file by any
 * agent and none waits for it unseen. An edit is placed by the file as it was, so its changed lines can be found in
 * the file as it is.
 */
async function portChange(deps: FileToolsDeps, ctx: LoopToolCtx, env: FilesEnv, context: Context, path: string, change: FileOp): Promise<LoopToolResult> {
  const { before, done } = await withFileMutationQueue(
    env,
    rooted(path),
    async () => {
      const before = change.op === "edit" ? await deps.files.read(ctx.scope, path) : undefined;
      return { before, done: await deps.files.write(ctx.scope, path, change, ctx.agent) };
    },
    context,
  );
  if (done.status === "refused") return refusal(deps.words, done);
  if (done.status === "unapplied") return answer(deps.words(UNAPPLIED[done.reason], { path: done.path, ...(done.matches !== undefined ? { matches: done.matches } : {}) }), true);
  await deps.written?.(ctx.scope, ctx.agent, done);
  const changed = before?.status === "read" ? (now: string) => changedLines(before.text, now) : undefined;
  const lines = [...said(deps.words(DONE[done.op], { path: done.path, bytes: done.bytes })), ...(await nowReads(deps, ctx.scope, done, changed))];
  return { content: lines.length === 0 ? [] : [{ type: "text", text: lines.join("\n") }] };
}

/** What edits Pi's edit refused are answered with, from what it found (`EditMatchError`): the edit's number in the call's list (from 1), where the call gave a list. */
function unappliedLine(words: Words, path: string, refused: EditMatchError, several: boolean): string | undefined {
  const edit = several && refused.editIndex !== undefined ? { edit: refused.editIndex + 1 } : {};
  switch (refused.code) {
    case "not_found":
      return words("no_match", { path, ...edit });
    case "duplicate":
      return words("several", { path, matches: refused.occurrences ?? 0, ...edit });
    case "overlap":
      return words("overlap", { path, edits: (refused.overlapping ?? []).map((at) => at + 1) });
    case "no_change":
      return words("unchanged", { path });
    case "empty_old_text":
      return words("needs", { op: "edit", fields: [several ? "edits" : "old"] });
  }
}

/** A line of the tool answers' file as a list: empty when the file has no such line. */
function said(line: string | undefined): string[] {
  return line === undefined ? [] : [line];
}

/** The lines of a text, a final line break ending the last line and not starting another. */
function linesOf(text: string): string[] {
  return text === "" ? [] : (text.endsWith("\n") ? text.slice(0, -1) : text).split("\n");
}

/** A stretch of lines a change made: where it starts (from 1) and the lines of the new text it holds; none where lines were only taken out, there. */
interface Stretch {
  from: number;
  shown: string[];
}

/** The stretch of lines an edit of the port's changed, the file before it to the file after: none where nothing changed. */
function changedLines(before: string, now: string): Stretch[] {
  const was = linesOf(before);
  const is = linesOf(now);
  let head = 0;
  while (head < was.length && head < is.length && was[head] === is[head]) head++;
  let tail = 0;
  while (tail < was.length - head && tail < is.length - head && was[was.length - 1 - tail] === is[is.length - 1 - tail]) tail++;
  const shown = is.slice(head, is.length - tail);
  return shown.length > 0 || is.length < was.length ? [{ from: head + 1, shown }] : [];
}

/**
 * The stretches of lines Pi's edit changed, each place apart, from its patch of the file (a unified diff of the file
 * before and after, `EditToolDetails.patch`): a run of lines it put in or took out, between lines it left as they were.
 */
function stretchesOf(patch: string): Stretch[] {
  const stretches: Stretch[] = [];
  let open: Stretch | undefined;
  let line = 0;
  let hunks = false;
  for (const row of patch.split("\n")) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(row);
    if (hunk !== null) {
      if (open !== undefined) stretches.push(open);
      open = undefined;
      hunks = true;
      // A side of no lines is numbered by the line before it.
      line = Number(hunk[1]) + (hunk[2] === "0" ? 1 : 0);
    } else if (!hunks) continue;
    else if (row.startsWith("+")) {
      open ??= { from: line, shown: [] };
      open.shown.push(row.slice(1));
      line++;
    } else if (row.startsWith("-")) open ??= { from: line, shown: [] };
    else if (row.startsWith(" ")) {
      if (open !== undefined) stretches.push(open);
      open = undefined;
      line++;
    }
  }
  if (open !== undefined) stretches.push(open);
  return stretches;
}

/**
 * What a change that went through made of the file, read back from the port: after a write or an
 * append, the text it now holds; after an edit, each stretch of lines it changed (`changed`, of the
 * file as it now reads), each line with its number; after a delete, nothing. A tool's answer is
 * clipped as every tool's is, so a long file is not given whole.
 */
async function nowReads(deps: FileToolsDeps, scope: RunScope, done: Written, changed: ((now: string) => Stretch[]) | undefined): Promise<string[]> {
  if (done.op === "delete") return [];
  const now = await deps.files.read(scope, done.path);
  if (now.status !== "read") return [];
  const fields = { path: done.path, lines: now.lines, bytes: done.bytes };
  if (done.op === "edit" && changed !== undefined) {
    return changed(now.text).flatMap((stretch) => {
      if (stretch.shown.length === 0) return said(deps.words("now_removed", { ...fields, at: stretch.from }));
      const numbered = stretch.shown.flatMap((line, at) => said(deps.words("now_line", { line: stretch.from + at, text: line })));
      return [...said(deps.words("now_stretch", { ...fields, from: stretch.from, to: stretch.from + stretch.shown.length - 1 })), ...numbered];
    });
  }
  if (now.text === "") return [];
  return [...said(deps.words("now_text", fields)), now.text.endsWith("\n") ? now.text.slice(0, -1) : now.text];
}
