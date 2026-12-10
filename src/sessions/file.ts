// The session file (§11): one line per entry, a tree by parent, in the shape pi's coding agent keeps
// its sessions in. The first line says what the file is; every other line is an entry with its own
// id and the id of the entry it follows. Nothing in it is ever changed or deleted: a swipe is a
// branch from the entry before the turn it replaces, and a turn that left the path is marked so,
// its entries kept where they are.
//
// Which entries are on the path is worked out from the file alone, by reading it in order, so a
// harness that starts again finds the session as it stood.
import type { Effort, HaltCause, JsonObject, JsonValue, SessionParent, TurnKind, Usage } from "../contract";
import { isMapping } from "../files/header";

/**
 * The file's first line: which session, whose, when it began, and for a branch, where it was forked
 * from. For an agent's run that is a session of its own (§13.4): `kind` (absent: a scene's), what
 * started it (`parent`), and the agent's definition (`agent`).
 */
export interface SessionHeader {
  type: "session";
  version: 1;
  id: string;
  user: string;
  /** Its chat; none for a job of no chat (C-23), whose session sits at the user's level. */
  chat?: string;
  at: number;
  from?: { chat: string; session: string; turn: string };
  kind?: "agent" | "job" | "talk" | "standing";
  parent?: SessionParent;
  agent?: string;
  /** Its agent's handle in the run that started it: with `agent`, what its files in that run's turn folder are named by (`transcripts/<agent>-<handle>…`). */
  handle?: string;
  /** The session and turn of the run it ran in, whose turn folder holds its files (a standing session's helper ran in the run that woke it). */
  ranIn?: { session: string; turn?: string };
  /** For a standing session (`kind: "standing"`): its key (`character:c-12`). */
  key?: string;
  /**
   * The characters to a token what its agent was handed at its start was laid at, where that laying
   * held a size (an item at hand, one past the door): laid again as the session goes on, an unchanged
   * thing is the same bytes, and its provider's cache holds. Absent where it held none.
   */
  laidAt?: number;
}

interface EntryBase {
  id: string;
  /** The entry this one follows; null for the first of a tree. */
  parent: string | null;
  /** When it was written, in milliseconds since 1970. */
  at: number;
}

/** The host opened the session (§11: a scene opens), with the summary it opened with. */
export interface OpenedEntry extends EntryBase {
  type: "opened";
  summary?: string;
}

/**
 * The host's word on the summary the session opens with from then on (S-6), given after it opened:
 * a scene before's summary written or corrected later (bootstrap, a migrated chat's filing, a later
 * turn). The newest in the order of the file stands, in place of the one it opened with; an empty one
 * says it opens with none. A mark of the host's word: it belongs to no turn, and is never the leaf.
 */
export interface OpensWithEntry extends EntryBase {
  type: "opensWith";
  summary: string;
  turn?: undefined;
}

/** A turn began: the request's turn, its kind, its lead, and the turn it follows as the request named it. */
export interface TurnEntry extends EntryBase {
  type: "turn";
  turn: string;
  kind: TurnKind;
  lead: string;
  follows?: string;
  /** Where the turn was played, for a turn a branch took over from another session; absent, in this file's own session. */
  played?: { chat: string; session: string };
}

/**
 * A standing session's stretch began (release 1.2.2): the stretch, recorded under `turn`, what
 * caused it, and the stretch it goes on from (`base`), under whose last line it hangs; the
 * session's first hangs under none. Its work follows it, entry by entry, so the file's tree is the
 * stretches' bases, and each stretch's own entries are its branch.
 */
export interface StretchEntry extends EntryBase {
  type: "stretch";
  turn: string;
  stretch: string;
  key: string;
  base?: string;
  /** Stretches laid after its start by their own work alone. */
  replayed?: string[];
  cause: { run: string; turn?: string; job?: string } | { owner: true };
}

/** The lead's intent record (§10.3), as it was written. */
export interface IntentEntry extends EntryBase {
  type: "intent";
  turn: string;
  text: string;
}

/** What the lead wrote in one model call: its text and why the call stopped. Its thinking is never kept. */
export interface MessageEntry extends EntryBase {
  type: "message";
  turn: string;
  call: number;
  text: string;
  stop: string;
  error?: string;
  /** Its provider cut the request to fit and wrote nothing (`call_ended.cutToFit`): a call made, no part of the work, never given back. */
  cutToFit?: true;
}

/** A tool call of the lead, as it ran: by `tool_use`, or by a script it ran in code mode, when `via` says so. */
export interface CallEntry extends EntryBase {
  type: "call";
  turn: string;
  callId: string;
  tool: string;
  args: JsonValue;
  via?: "tool_use" | "codemode";
}

/** What came back to a call, as the lead read it: its text, the reports after it, whether it failed, and the file that holds it whole where one does (`ToolResult.kept`). Pictures are not kept. */
export interface ResultEntry extends EntryBase {
  type: "result";
  turn: string;
  callId: string;
  tool: string;
  text: string;
  reports?: string[];
  error?: true;
  /** The path, as agents see the files, of the file that holds the whole answer. */
  file?: string;
  /** The answer was cut to fit and its whole kept nowhere (`ToolResult.notKept`): the text is all there is. */
  notKept?: true;
}

/** What a session keeps of a call's answer for a rescue in a later run (`GateDeps.recorded`): the file that holds it whole, where one does, or that it was cut and its whole kept nowhere. */
export interface RecordedAnswer {
  file?: string;
  notKept?: true;
}

/** What a result entry says of its answer's whole (`RecordedAnswer`). */
export function recordedOf(entry: ResultEntry): RecordedAnswer {
  return { ...(entry.file !== undefined ? { file: entry.file } : {}), ...(entry.notKept === true ? { notKept: true as const } : {}) };
}

/**
 * The host closed the session (§11), as the work of `turn` where it named one: closing belongs to that
 * turn. `by`: the owner's own close (S-3), hung after the chat's newest turn, which his `reopen` takes
 * back.
 */
export interface ClosedEntry extends EntryBase {
  type: "closed";
  turn?: string;
  by?: "user";
}

/**
 * The owner took back his own close (S-4): the closing `closing` no longer stands, wherever it is on
 * a path. A mark of his word: it belongs to no turn, and is never the leaf.
 */
export interface ReopenedEntry extends EntryBase {
  type: "reopened";
  closing: string;
  turn?: undefined;
}

/** The host said a turn is off the path (swiped away, deleted). A mark: no entry follows it. */
export interface LeftEntry extends EntryBase {
  type: "left";
  turn: string;
}

/**
 * The host said an earlier attempt is shown again (a swipe flipped back, on an earlier reply too):
 * it is on the path again, in the place of the other attempts at its place, which are off it, and
 * what followed them follows it. A mark: no entry follows it.
 */
export interface ShownEntry extends EntryBase {
  type: "shown";
  turn: string;
}

/**
 * The session's earlier turns were summarized (§11), as the work of `turn`: the summary stands for
 * every turn on the path before `kept`, the turn entry of the first turn kept as it was. The turns it
 * stands for stay in the file, and a path that does not pass through it has them all. With `of:
 * "run"`, the summary is of the turn's own older calls, made mid-run when a call would not fit: it
 * stands for those entries of the turn, which the file keeps, and what a later turn carries is not
 * changed by it (`kept` is the turn's own first entry). What the Sessions page shows of it: the
 * turns it stands for (`turns`), why it was made (`reason`), and the request's size as counted
 * before and after (`before`, `after`); absent in an entry written before they were kept.
 */
export interface CompactedEntry extends EntryBase {
  type: "compacted";
  turn: string;
  summary: string;
  kept: string;
  of?: "run";
  turns?: string[];
  reason?: "would-not-fit" | "background" | "refused" | "asked" | "fold";
  before?: number;
  after?: number;
}

/** The owner undid a summary (S-8, R-38): `compacted` no longer stands, so from the next turn the turns it stood for are carried whole again, until a later compaction. A mark of his word: it belongs to no turn, and is never the leaf. */
export interface UncompactedEntry extends EntryBase {
  type: "uncompacted";
  compacted: string;
  turn?: undefined;
}

/** The host asked for a compaction (§11): the session's next turn compacts at its start. A mark that holds until a compaction is written after it. */
export interface CompactEntry extends EntryBase {
  type: "compact";
  /** It belongs to no turn: the host's word, like a closing that names none. */
  turn?: undefined;
}

/**
 * The owner pressed "Apply now" (R-119): every lead's opening block written before it no longer
 * stands. The blocks made afresh at the press follow it as `opening` entries; a lead with none after
 * it makes its block at its next run's start, and writes it. A mark of the host's word: it belongs to
 * no turn, and is never the leaf.
 */
export interface AppliedEntry extends EntryBase {
  type: "applied";
  turn?: undefined;
}

/**
 * A lead's opening block (§10.2 block 1), as it was made: at the session's first turn for that lead,
 * or afresh by "Apply now". The newest for a lead, in the order of the file, is the one its turns go
 * on with, wherever the turn that made it stands. Kept as plain JSON, so what the block comes to hold
 * is carried here unchanged. A mark: it belongs to no turn, is never the leaf, and no entry follows it.
 */
export interface OpeningEntry extends EntryBase {
  type: "opening";
  lead: string;
  opening: JsonObject;
  turn?: undefined;
}

/**
 * Something the session's cache keeps (§11, R-111), as the work of `turn`: `key` says what (a scratch
 * file it carries, by its path in a turn's folder, `scratch/scene.md`; a lore entry read in full,
 * `lore/<id>`; the scene's prompt map, `prompt-map`), and `file` names its text in the cache folder,
 * by what it is and its text's hash, so each version is its own file. The newest of a key on a path
 * is the one that stands there, so a swipe or a delete finds the cache as it stood at that turn's
 * start, and a branch takes it as it stood at the branch point.
 */
export interface CachedEntry extends EntryBase {
  type: "cached";
  turn: string;
  key: string;
  file: string;
  meta?: JsonObject;
}

/**
 * What a turn's runs have spent so far (N-22), written as each run of it ends: the calls and tokens
 * of every agent of its runs, their answers that called tools (`rounds`, absent in a mark written
 * before they were counted), and their wall time in milliseconds, added up. `limits`: what the
 * turn's limits held, which counts besides what each piece of a standing session's work tagged with
 * the turn spent while its runs were open (absent in a mark written before the two were kept apart,
 * where they are one). `runs`: the runs whose spend it holds, each once, a run a restart cut off
 * among them once its spend was made up (task 4.87); absent in a mark written before they were
 * named. The newest for a turn, in the order of the file, is the turn's: a later run
 * of it (a continue, a run that settles) goes on counting from it, over a restart too. A mark: it is
 * never the leaf, and no entry follows it.
 */
export interface SpentEntry extends EntryBase {
  type: "spent";
  turn: string;
  usage: Usage;
  rounds?: number;
  limits?: { usage: Usage; rounds: number };
  runs?: string[];
  ms: number;
}

/**
 * A run of a turn ended unfinished and was kept to be gone on with (`Harness.resumable`): why
 * (`cause`), the turn's error or limit as given, the reply text the player was shown, the lead's
 * definition and what it ran on, the entry after which the lead's work this run went on with began
 * (`from`: the run's own start, or, for a run that went on with an earlier one, that one's), and
 * whether a session database held the work (`whole`). Written after the run's `spent`. A run that
 * ends with nothing after its entries but this mark can be gone on with; one a restart cut off has
 * neither. One RPH's orderly stop left parked (its `close`) has this mark with the cause `restart`,
 * as a restart leaves it, and what it ran on with it. A mark: it is never the leaf, nor its turn's tip.
 */
export interface HaltedEntry extends EntryBase {
  type: "halted";
  turn: string;
  cause: HaltCause;
  error?: JsonObject;
  limit?: JsonObject;
  shown: string;
  lead: { definition: string; connection: string; model: string; effort?: Effort };
  from: string;
  whole: boolean;
}

export type SessionEntry = StretchEntry | OpeningEntry | OpenedEntry | OpensWithEntry | TurnEntry | IntentEntry | MessageEntry | CallEntry | ResultEntry | CachedEntry | ClosedEntry | ReopenedEntry | LeftEntry | ShownEntry | CompactedEntry | UncompactedEntry | CompactEntry | AppliedEntry | SpentEntry | HaltedEntry;

/** The entries of a turn's runs as they work, by which the newest run of a session is found, and what it ended with. */
const WORKED: Readonly<Record<string, true>> = { turn: true, intent: true, message: true, call: true, result: true, compacted: true, spent: true, halted: true };

/** One line of the file, as written. */
export function lineOf(item: SessionHeader | SessionEntry): string {
  return `${JSON.stringify(item)}\n`;
}

/** The counts a kept `Usage` holds, each a number. */
const USAGE_FIELDS = ["calls", "input", "output", "cacheRead", "cacheWrite"] as const;

const KINDS: Record<TurnKind, true> = { new: true, swipe: true, regenerate: true, continue: true, impersonate: true };

function str(v: unknown): v is string {
  return typeof v === "string";
}

function optional(v: unknown, test: (v: unknown) => boolean): boolean {
  return v === undefined || test(v);
}

/** Whether a parsed line is an entry of its kind, with every field it must have. */
function isEntry(v: Record<string, unknown>): boolean {
  if (!str(v["id"]) || !(v["parent"] === null || str(v["parent"])) || typeof v["at"] !== "number") return false;
  switch (v["type"]) {
    case "opened":
      return optional(v["summary"], str);
    case "turn":
      return str(v["turn"]) && str(v["kind"]) && Object.hasOwn(KINDS, v["kind"]) && str(v["lead"]) && optional(v["follows"], str) && optional(v["played"], (p) => isMapping(p) && str(p["chat"]) && str(p["session"]));
    case "intent":
      return str(v["turn"]) && str(v["text"]);
    case "stretch":
      return str(v["turn"]) && str(v["stretch"]) && str(v["key"]) && optional(v["base"], str) && optional(v["replayed"], (r) => Array.isArray(r) && r.every(str)) && isMapping(v["cause"]);
    case "message":
      return str(v["turn"]) && typeof v["call"] === "number" && str(v["text"]) && str(v["stop"]) && optional(v["error"], str);
    case "call":
      return str(v["turn"]) && str(v["callId"]) && str(v["tool"]) && v["args"] !== undefined;
    case "result":
      return str(v["turn"]) && str(v["callId"]) && str(v["tool"]) && str(v["text"]) && optional(v["reports"], (r) => Array.isArray(r) && r.every(str)) && optional(v["file"], str);
    case "cached":
      return str(v["turn"]) && str(v["key"]) && str(v["file"]) && optional(v["meta"], isMapping);
    case "closed":
      return optional(v["turn"], str) && optional(v["by"], (by) => by === "user");
    case "reopened":
      return v["turn"] === undefined && str(v["closing"]);
    case "uncompacted":
      return v["turn"] === undefined && str(v["compacted"]);
    case "left":
      return str(v["turn"]);
    case "shown":
      return str(v["turn"]);
    case "compacted":
      return str(v["turn"]) && str(v["summary"]) && str(v["kept"]) && optional(v["of"], (of) => of === "run");
    case "compact":
    case "applied":
      return v["turn"] === undefined;
    case "opensWith":
      return v["turn"] === undefined && str(v["summary"]);
    case "opening":
      return v["turn"] === undefined && str(v["lead"]) && isMapping(v["opening"]);
    case "spent": {
      const usage = v["usage"];
      const counted = (u: unknown): boolean => isMapping(u) && USAGE_FIELDS.every((field) => typeof u[field] === "number");
      const limits = v["limits"];
      return str(v["turn"]) && counted(usage) && (v["rounds"] === undefined || typeof v["rounds"] === "number") && (limits === undefined || (isMapping(limits) && counted(limits["usage"]) && typeof limits["rounds"] === "number")) && optional(v["runs"], (runs) => Array.isArray(runs) && runs.every(str)) && typeof v["ms"] === "number";
    }
    case "halted": {
      const lead = v["lead"];
      return str(v["turn"]) && (v["cause"] === "failed" || v["cause"] === "stopped" || v["cause"] === "limit" || v["cause"] === "restart") && str(v["shown"]) && str(v["from"]) && typeof v["whole"] === "boolean" && isMapping(lead) && str(lead["definition"]) && str(lead["connection"]) && str(lead["model"]) && optional(v["error"], isMapping) && optional(v["limit"], isMapping);
    }
    default:
      return false;
  }
}

function isHeader(v: Record<string, unknown>): boolean {
  return v["type"] === "session" && str(v["id"]) && str(v["user"]) && str(v["chat"]) && typeof v["at"] === "number";
}

/** A session file read: its header, its entries in the order written, and the lines that could not be read (a write cut off part-way). */
export interface ParsedSession {
  header?: SessionHeader;
  entries: SessionEntry[];
  /** Line numbers, from 1. */
  unread: number[];
}

export function parseSession(text: string): ParsedSession {
  const out: ParsedSession = { entries: [], unread: [] };
  const lines = text.split("\n");
  for (const [index, line] of lines.entries()) {
    if (line.trim() === "") continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      out.unread.push(index + 1);
      continue;
    }
    if (isMapping(value) && out.header === undefined && out.entries.length === 0 && isHeader(value)) out.header = value as unknown as SessionHeader;
    else if (isMapping(value) && isEntry(value)) out.entries.push(value as unknown as SessionEntry);
    else out.unread.push(index + 1);
  }
  return out;
}

/**
 * The lines a session was given while the earlier build's lines of it could not be read (its root's
 * earlier database not carried yet: the session began again, with a header of its own), joined onto
 * those lines once they are carried, so the session reads whole under the earlier header: the later
 * part's header is left out, each entry of it that began a tree hangs where it would have hung had
 * the earlier lines been read (a turn under the turn its request followed, as `SessionLog.anchor`
 * finds it; anything else at the earlier lines' leaf), and an id of it the earlier lines hold already
 * is told apart (`<id>~2`), wherever the later part names it. The same lines are joined the same way
 * at every read. Nothing stored is changed. Answers what each later piece of lines reads as.
 */
export function joinedOnto(earlier: string): (lines: string) => string {
  const parsed = parseSession(earlier);
  const log = new SessionLog(parsed.entries);
  const taken = new Set(parsed.entries.map((entry) => entry.id));
  const renamed = new Map<string, string>();
  const named = (value: unknown): unknown => {
    if (typeof value === "string") return renamed.get(value) ?? value;
    if (Array.isArray(value)) return value.map(named);
    if (isMapping(value)) return Object.fromEntries(Object.entries(value).map(([key, field]) => [key, named(field)]));
    return value;
  };
  let first = true;
  return (lines) =>
    lines
      .split("\n")
      .flatMap((line): string[] => {
        if (line.trim() === "") return [line];
        let value: unknown;
        try {
          value = JSON.parse(line);
        } catch {
          return [line];
        }
        const opening = first;
        first = false;
        if (!isMapping(value)) return [line];
        if (opening && isHeader(value)) return [];
        if (!isEntry(value)) return [line];
        const id = value["id"] as string;
        if (taken.has(id)) {
          let n = 2;
          while (taken.has(`${id}~${n}`)) n += 1;
          renamed.set(id, `${id}~${n}`);
        }
        const entry = named(value) as Record<string, unknown>;
        taken.add(entry["id"] as string);
        if (entry["parent"] === null) entry["parent"] = entry["type"] === "turn" ? log.anchor(typeof entry["follows"] === "string" ? entry["follows"] : undefined) : log.leaf;
        return [JSON.stringify(entry)];
      })
      .join("\n");
}

/** Whether a piece of a session's lines begins as a session does: with its header. */
export function beginsSession(lines: string): boolean {
  const line = lines.split("\n").find((one) => one.trim() !== "");
  if (line === undefined) return false;
  try {
    const value: unknown = JSON.parse(line);
    return isMapping(value) && isHeader(value);
  } catch {
    return false;
  }
}

/**
 * A session's entries as a tree, with where it stands. The path is followed by parent from an
 * entry up to the first. What stands is worked out as each entry is added, in the order of the
 * file:
 *
 * - a turn's first entry is the session's position (its leaf);
 * - a later entry of a turn, or a closing, is the leaf when it follows the leaf (an older turn
 *   still at work after a newer one began goes on in its own branch);
 * - a turn the host said left the path is off it, its entries with it, wherever it stands on a
 *   path, until a later turn names it as the turn it follows (a swipe shown again); when the leaf
 *   is in that turn, the leaf goes back to where the turn began;
 * - an earlier attempt the host said is shown again is on the path in the place of the other
 *   attempts at its place, which are off it: what followed them follows it (`parentOf`), and a leaf
 *   in one of them goes to it;
 * - a compaction the host asked for is waiting from its mark until a compaction is written after it,
 *   in the order of the file, wherever either stands; the mark is never the leaf, so a turn at work
 *   when it was given goes on where the session stands;
 * - a lead's opening block stands from its mark until a newer one for that lead is written, or the
 *   owner's "Apply now" mark, in the order of the file, wherever either stands; neither mark is ever
 *   the leaf;
 * - what a turn's runs spent stands from its mark until a newer one for that turn is written; the
 *   mark is never the leaf, nor its turn's tip; nor is a run's mark that it ended unfinished;
 * - the owner's undo of his close takes that closing back wherever it stands; the mark is never the
 *   leaf.
 *
 * Each entry keeps its place in the file, so what the host said can be told apart from what was
 * written before it (a summary written before a turn it stands for left the path).
 */
export class SessionLog {
  readonly entries: SessionEntry[] = [];
  readonly #byId = new Map<string, SessionEntry>();
  readonly #turns = new Map<string, TurnEntry>();
  /** Each turn's newest entry: where a turn that follows it hangs. */
  readonly #tips = new Map<string, string>();
  /** The turns off the path now, each with the host's word that put it off. */
  readonly #left = new Map<string, LeftEntry | ShownEntry>();
  /** The attempts an earlier one was shown again in place of, each with the attempt shown. */
  readonly #replaced = new Map<string, string>();
  /** Each entry's place in the file, from 0. */
  readonly #places = new Map<string, number>();
  #leaf: string | null = null;
  /** The entry the host opened the session with. */
  #opened: OpenedEntry | undefined;
  /** The host's mark asking for a compaction, while no compaction has been written after it. */
  #asked: CompactEntry | undefined;
  /** Each lead's newest opening block, in the order of the file. */
  readonly #openings = new Map<string, OpeningEntry>();
  /** What each turn's runs spent, the newest mark of each, in the order of the file. */
  readonly #spent = new Map<string, SpentEntry>();
  /** Each turn's newest entry of its runs' work (`WORKED`), and the newest of them all: the session's newest run. */
  readonly #worked = new Map<string, SessionEntry>();
  #newest: SessionEntry | undefined;
  /** The owner's undo of each closing he took back, by the closing. */
  readonly #reopened = new Map<string, ReopenedEntry>();
  /** The summaries the owner undid, by the summary. */
  readonly #undone = new Map<string, UncompactedEntry>();
  /** The host's newest word on the summary the session opens with, in the order of the file. */
  #opensWith: OpensWithEntry | undefined;
  /** For a standing session: the stretch each entry of a stretch's work belongs to, and each stretch's last entry. */
  readonly #stretchOf = new Map<string, string>();
  readonly #stretchTips = new Map<string, string>();
  /** What came back to each call, by its id, the newest where an id was answered twice. */
  readonly #results = new Map<string, ResultEntry>();

  constructor(entries: readonly SessionEntry[] = []) {
    for (const entry of entries) this.add(entry);
  }

  add(entry: SessionEntry): void {
    if (this.#byId.has(entry.id)) return;
    this.#places.set(entry.id, this.entries.length);
    this.entries.push(entry);
    this.#byId.set(entry.id, entry);
    this.#work(entry);
    if (entry.type === "result") this.#results.set(entry.callId, entry);
    const stretch = entry.type === "stretch" ? entry.stretch : entry.parent === null ? undefined : this.#stretchOf.get(entry.parent);
    if (stretch !== undefined) {
      this.#stretchOf.set(entry.id, stretch);
      this.#stretchTips.set(stretch, entry.id);
    }
    switch (entry.type) {
      case "opened":
        this.#opened ??= entry;
        this.#leaf = entry.id;
        return;
      case "turn":
        this.#turns.set(entry.turn, entry);
        this.#tips.set(entry.turn, entry.id);
        if (entry.follows !== undefined) {
          this.#left.delete(entry.follows);
          this.#replaced.delete(entry.follows);
        }
        this.#leaf = entry.id;
        return;
      case "left": {
        // Its first word holds while it is off the path: saying it again changes nothing.
        if (!this.#left.has(entry.turn)) this.#left.set(entry.turn, entry);
        const at = this.#leaf === null ? undefined : this.#byId.get(this.#leaf);
        const begun = this.#turns.get(entry.turn);
        if (at !== undefined && at.type !== "opened" && at.turn === entry.turn && begun !== undefined) this.#leaf = this.#back(begun.parent);
        return;
      }
      case "shown": {
        const shown = this.#turns.get(entry.turn);
        if (shown === undefined) return;
        this.#left.delete(entry.turn);
        this.#replaced.delete(entry.turn);
        const place = this.#placeOf(shown);
        const at = this.#leaf === null ? undefined : this.#byId.get(this.#leaf);
        for (const other of this.#turns.values()) {
          if (other.turn === entry.turn || this.#placeOf(other) !== place) continue;
          if (!this.#left.has(other.turn)) this.#left.set(other.turn, entry);
          this.#replaced.set(other.turn, entry.turn);
          if (at !== undefined && at.type !== "opened" && at.turn === other.turn) this.#leaf = this.#tips.get(entry.turn) ?? shown.id;
        }
        return;
      }
      case "compact":
        this.#asked = entry;
        return;
      case "opening":
        this.#openings.set(entry.lead, entry);
        return;
      case "applied":
        this.#openings.clear();
        return;
      case "spent":
        this.#spent.set(entry.turn, entry);
        return;
      case "halted":
        return;
      case "reopened":
        if (!this.#reopened.has(entry.closing)) this.#reopened.set(entry.closing, entry);
        return;
      case "uncompacted":
        if (!this.#undone.has(entry.compacted)) this.#undone.set(entry.compacted, entry);
        return;
      case "opensWith":
        this.#opensWith = entry;
        return;
      default: {
        if (entry.type === "compacted" && entry.of === undefined) this.#asked = undefined;
        if (entry.turn !== undefined) this.#tips.set(entry.turn, entry.id);
        if (this.#leaf === entry.parent) this.#leaf = entry.id;
        return;
      }
    }
  }

  /** What came back to a call, by its id, as the file keeps it: its text as the model first read it, and the file that holds it whole where one does (`ResultEntry.file`). */
  result(callId: string): ResultEntry | undefined {
    return this.#results.get(callId);
  }

  get(id: string): SessionEntry | undefined {
    return this.#byId.get(id);
  }

  /** The session's own position: where its path ends now. */
  get leaf(): string | null {
    return this.#leaf;
  }

  get opened(): OpenedEntry | undefined {
    return this.#opened;
  }

  /** The host's newest word on the summary the session opens with, given after it opened. */
  get opensWith(): OpensWithEntry | undefined {
    return this.#opensWith;
  }

  /** The host's mark asking for a compaction, while none has been written since. */
  get asked(): CompactEntry | undefined {
    return this.#asked;
  }

  /** A lead's newest opening block, in the order of the file: the one its turns go on with. */
  opening(lead: string): OpeningEntry | undefined {
    return this.#openings.get(lead);
  }

  /** Each lead's newest opening block, in the order they were written. */
  openings(): OpeningEntry[] {
    return [...this.#openings.values()].sort((a, b) => this.place(a.id) - this.place(b.id));
  }

  /** What a turn's runs have spent so far: its newest mark, in the order of the file. */
  spent(turn: string): SpentEntry | undefined {
    return this.#spent.get(turn);
  }

  /** The turn of the session's newest run: the turn whose runs wrote last. */
  get newestRun(): string | undefined {
    const newest = this.#newest;
    return newest !== undefined && "turn" in newest ? newest.turn : undefined;
  }

  /** A turn's newest entry of its runs' work: a `halted` mark when its last run ended unfinished, a `spent` when it ended so, anything else when a run of it was cut off (or works now). */
  lastWorked(turn: string): SessionEntry | undefined {
    return this.#worked.get(turn);
  }

  #work(entry: SessionEntry): void {
    if (!Object.hasOwn(WORKED, entry.type) || !("turn" in entry) || entry.turn === undefined) return;
    this.#worked.set(entry.turn, entry);
    this.#newest = entry;
  }

  /** The owner's undo that took back the closing `id`, if he took it back. */
  reopened(id: string): ReopenedEntry | undefined {
    return this.#reopened.get(id);
  }

  /** The owner's undo of the summary `id`, if he undid it. */
  undone(id: string): UncompactedEntry | undefined {
    return this.#undone.get(id);
  }

  /** A turn's first entry. */
  turn(turn: string): TurnEntry | undefined {
    return this.#turns.get(turn);
  }

  /** A standing session's stretch's last entry: where a stretch that goes on from it hangs. */
  stretchTip(stretch: string): string | undefined {
    return this.#stretchTips.get(stretch);
  }

  /** A turn's newest entry. */
  tip(turn: string): string | undefined {
    return this.#tips.get(turn);
  }

  /** Whether the host said a turn left the path, and no turn has followed it since. */
  left(turn: string): boolean {
    return this.#left.has(turn);
  }

  /** The turns off the path now. */
  leftTurns(): string[] {
    return [...this.#left.keys()];
  }

  /** The host's word that put a turn off the path, while it is off it. */
  leftBy(turn: string): LeftEntry | ShownEntry | undefined {
    return this.#left.get(turn);
  }

  /** Whether a turn is off the path by the host's word given after the entry `id` was written. */
  leftAfter(turn: string, id: string): boolean {
    const mark = this.#left.get(turn);
    return mark !== undefined && this.place(mark.id) > this.place(id);
  }

  /** An entry's place in the file, from 0; -1 for one the file does not hold. */
  place(id: string): number {
    return this.#places.get(id) ?? -1;
  }

  /**
   * Where a turn hangs that follows `follows`, as the request names it (`TurnRequest.parent`): left
   * out, the session's latest turn, where its path ends now; a turn of this session, that turn's
   * newest entry; `null`, or a turn that is not this session's, where the session began (the entry
   * it was opened with, or nothing).
   */
  anchor(follows: string | null | undefined): string | null {
    if (follows === undefined) return this.#leaf;
    const tip = follows === null ? undefined : this.#tips.get(follows);
    return tip ?? this.#opened?.id ?? null;
  }

  /**
   * The entries from the first down to `to`, in that order. What followed an attempt another was
   * shown again in place of follows the attempt shown (`parentOf`); `raw`, each entry's own parent
   * alone, as the file was written.
   */
  path(to: string | null, raw = false): SessionEntry[] {
    const out: SessionEntry[] = [];
    let at = to === null ? undefined : this.#byId.get(to);
    while (at !== undefined) {
      out.push(at);
      const parent = raw ? at.parent : this.parentOf(at);
      at = parent === null ? undefined : this.#byId.get(parent);
    }
    return out.reverse();
  }

  /** The entry an entry follows on a path: its own parent, but where that is an attempt an earlier one was shown again in place of, and the entry is not that attempt's own, the newest entry of the attempt shown. */
  parentOf(entry: SessionEntry): string | null {
    if (entry.parent === null || this.#replaced.size === 0) return entry.parent;
    const parent = this.#byId.get(entry.parent);
    const turn = parent === undefined || parent.type === "opened" ? undefined : parent.turn;
    if (turn === undefined || (entry.type !== "opened" && entry.turn === turn)) return entry.parent;
    const shown = this.#replaced.get(turn);
    return shown === undefined ? entry.parent : (this.#tips.get(shown) ?? entry.parent);
  }

  /** The entry that stands on a path in place of `id`: the first entry of the attempt shown again in place of the turn `id` begins, or `id` itself. */
  inPlaceOf(id: string): string {
    const entry = this.#byId.get(id);
    const shown = entry?.type === "turn" ? this.#replaced.get(entry.turn) : undefined;
    return shown === undefined ? id : (this.#turns.get(shown)?.id ?? id);
  }

  /** Where a turn began, by the turn it followed (the attempts at one place begin after the same turn, wherever that turn had got to), or the entry it hangs from outside any turn. */
  #placeOf(begun: TurnEntry): string | null {
    const parent = begun.parent === null ? undefined : this.#byId.get(begun.parent);
    if (parent === undefined) return begun.parent;
    return parent.type === "opened" || parent.turn === undefined ? `entry ${parent.id}` : `turn ${parent.turn}`;
  }

  /** Where the leaf goes back to from a turn that left: the newest entry of the turn it hung from, or the entry itself outside any turn. */
  #back(parent: string | null): string | null {
    const entry = parent === null ? undefined : this.#byId.get(parent);
    if (entry === undefined) return null;
    const turn = entry.type === "opened" ? undefined : entry.turn;
    return turn === undefined ? entry.id : (this.#tips.get(turn) ?? entry.id);
  }
}
