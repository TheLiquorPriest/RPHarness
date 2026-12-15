// The turn's reply draft (RPH 1.2.1.3.05, the reply written a part at a time): the parts `write_reply`
// has a writer write, each under its name, in the order each was first asked for; `reply_edit` mends
// one in place; `reply_release` sends them, in their order, as the one reply. A reply written in one
// piece is one part, named `reply`. The turn holds the draft, and every change is written through to
// the turn's folder (`output/draft/<nn>-<part>.md`, `nn` the part's place from 01, fixed when it is
// first asked for), so what survives the run (a stop, a failure, a restart) is in the folder, and a
// turn gone on with reads it back (`readDraft`), with what the draft keeps of each part beside its
// text (`cache/draft.json`: its edits, and the thing of the lead's window that holds it whole, so
// `reply:<part>` names it again). What was changed by someone other than the writer since the
// writer last saw a part is kept with it, for the writer's next call to be shown.
//
// The draft is the turn's shared window `reply` (release 1.2.2's design, section 6; `src/windows/`):
// where it is opened as that window (`DraftDeps.window`), its making (the lead its owner, its writers
// by name) and every change of a part, a version, go to the window's record in the turn's folder
// (`windows/reply/`), its parts staying where the draft keeps them.
import type { AgentRef, FilesPort, Log, Scope } from "../contract";

/** The name of the part of a reply written in one piece: what guidance, rules and `reply:<part>` call it. */
export const WHOLE_PART = "reply";

/** Where the draft's parts are kept, inside the turn's folder. */
export const DRAFT_FOLDER = "output/draft/";

/** Where the released reply is kept, inside the turn's `output/` folder (§5.3): there once the reply went out. */
export const RELEASED_FILE = "output/reply.md";

/** Where what the draft keeps of its parts beside their text is, inside the turn's folder: what a turn gone on with needs to name them again. */
const DRAFT_STATE = "cache/draft.json";

/** What the draft's state file keeps of a part: its edits, beats, release timestamp, and the thing of the lead's window that holds it whole, with the part's edits when it did. */
interface PartState {
  edits: number;
  held?: { thing: string; edits: number };
  beats?: string[];
  releasedAt?: number;
}

/** A part's name: letters, digits, `-` and `_`. */
const PART_NAME = /^[A-Za-z0-9_-]+$/;

/** A file of the draft's folder: the part's place and its name. */
const PART_FILE = /^(\d+)-([A-Za-z0-9_-]+)\.md$/;

/** Whether a name can name a part. */
export function isPartName(name: string): boolean {
  return PART_NAME.test(name);
}

/** A change made to a part by someone other than its writer: a passage and what replaced it (every place it stood, with `all`), or the part's whole new text. */
export type PartEdit = { old: string; new: string; all: boolean } | { text: string };

/** A text mended by an edit: the text it becomes, how many places changed, and where the first change begins; or why nothing changed. */
export function mend(text: string, edit: PartEdit): { ok: true; text: string; times: number; at?: number } | { ok: false; why: "unmatched" | "ambiguous"; times?: number } {
  if ("text" in edit) return { ok: true, text: edit.text, times: 1 };
  const times = count(text, edit.old);
  if (edit.old === "" || times === 0) return { ok: false, why: "unmatched" };
  if (times > 1 && !edit.all) return { ok: false, why: "ambiguous", times };
  const at = text.indexOf(edit.old);
  return { ok: true, text: edit.all ? text.split(edit.old).join(edit.new) : `${text.slice(0, at)}${edit.new}${text.slice(at + edit.old.length)}`, times, at };
}

/** The reply's window's record (`windows/reply/`), which the draft tells each change of its own. */
export interface DraftRecord {
  /** Its making: its owner (the turn's lead) and its writers by name; every agent of the chat reads it. Recorded once a turn. */
  made(owner: AgentRef, writers: readonly string[]): void;
  /** A version of a part: its whole text or the edit made, who made it where known, and the owner's reason for an amendment. `first`: the part is new, at its place. */
  changed(part: DraftPart, change: PartEdit, by: AgentRef | undefined, first: boolean, reason?: string): void;
}

export interface DraftPart {
  name: string;
  /** Its place in the reply, from 1, fixed when it was first asked for. */
  order: number;
  text: string;
  /** Who wrote it last: its writer, or, for a part read back from the folder, none. */
  by?: AgentRef;
  /** What was changed in it since its writer last saw it, in order. */
  since: PartEdit[];
  /** Every change made to it by `reply_edit` since it was first written, counted. */
  edits: number;
  /** The thing of the lead's window that holds it whole (`reply:<part>` there), and its edits when it did. */
  held?: { thing: string; edits: number };
  /** The beats `write_reply` named for this part, where any were named. */
  beats?: string[];
  /** Timestamp when this part was released to the player (`reply_release` with `through` or final release); immutable once set. */
  releasedAt?: number;
}

/** What an edit came to: the part as it now stands, how many places changed, and the line that holds the first change; or why nothing changed. */
export type Edited = { ok: true; part: DraftPart; times: number; at?: string } | { ok: false; why: "no_part" | "unmatched" | "ambiguous" | "part_out"; times?: number };

export interface DraftDeps {
  files: Pick<FilesPort, "write">;
  scope: Scope;
  /** The turn's folder, ending in "/"; none: nothing is written through. */
  turn: string | undefined;
  log: Log;
  /** A write under way, for the turn's end to wait on. */
  track(write: Promise<unknown>): void;
  /** The record of the window `reply` the draft is, where it is opened as that window. */
  window?: DraftRecord;
}

/** The line of `text` that holds the stretch from `at`: enough to see a change took. */
export function lineAt(text: string, at: number): string {
  const start = text.lastIndexOf("\n", at - 1) + 1;
  const end = text.indexOf("\n", at);
  return text.slice(start, end < 0 ? text.length : end).trim();
}

/** How many times `sought` stands in `text`, none overlapping. */
function count(text: string, sought: string): number {
  let times = 0;
  for (let at = text.indexOf(sought); at >= 0; at = text.indexOf(sought, at + sought.length)) times += 1;
  return times;
}

export class ReplyDraft {
  readonly #d: DraftDeps;
  readonly #parts: DraftPart[] = [];
  /** Monotonic per-part mutation counter incremented on every `write` or `edit`, used to detect `window_write(window: "reply", part)` updates during `write_reply`. */
  readonly #revisions = new Map<string, number>();
  /** Each file's latest write, so a part's writes land in the order it changed. */
  readonly #writes = new Map<string, Promise<void>>();
  /** The reply went out: a part written or mended after it is a second reply. */
  #out = false;

  /** A draft, with what a turn gone on with read back from its folder (`readDraft`). */
  constructor(deps: DraftDeps, read: readonly ReadPart[] = []) {
    this.#d = deps;
    for (const part of [...read].sort((a, b) => a.order - b.order)) {
      this.#parts.push({
        name: part.name,
        order: part.order,
        text: part.text,
        since: [],
        edits: part.edits ?? 0,
        ...(part.held !== undefined ? { held: part.held } : {}),
        ...(part.beats !== undefined ? { beats: [...part.beats] } : {}),
        ...(part.releasedAt !== undefined ? { releasedAt: part.releasedAt } : {}),
      });
    }
  }

  /** Whether a named part has already gone out to the player (`reply_release` with `through` or final release). */
  isReleased(name: string): boolean {
    return this.part(name)?.releasedAt !== undefined;
  }

  /** Marks the named parts as released at `at` and persists `cache/draft.json`. */
  markReleased(names: readonly string[], at: number): void {
    let changed = false;
    for (const name of names) {
      const part = this.part(name);
      if (part === undefined || part.releasedAt !== undefined) continue;
      part.releasedAt = at;
      changed = true;
    }
    if (changed) this.#keepState();
  }

  /** The turn's reply went out, as its parts or otherwise: nothing more is written into the draft through the window `reply`. */
  out(): void {
    this.#out = true;
  }

  /** Whether the turn's reply went out (`out`). */
  get released(): boolean {
    return this.#out;
  }

  /** The thing of the lead's window that holds a part whole now, kept so that a turn gone on with names it again. */
  hold(name: string, thing: string): void {
    const part = this.part(name);
    if (part === undefined) return;
    part.held = { thing, edits: part.edits };
    this.#keepState();
  }

  /** The window `reply`'s making: the turn's lead its owner, and its writers by their definitions' names (the `writer:` definition, each that holds `reply_edit`). Recorded once a turn; a turn gone on with keeps what it recorded. */
  made(owner: AgentRef, writers: readonly string[]): void {
    this.#d.window?.made(owner, writers);
  }

  /** The parts, in their order. */
  parts(): readonly DraftPart[] {
    return this.#parts;
  }

  part(name: string): DraftPart | undefined {
    return this.#parts.find((part) => part.name === name);
  }

  /** Monotonic revision counter for `name` (0 before its first write or edit in this process). */
  revision(name: string): number {
    return this.#revisions.get(name) ?? 0;
  }

  /** Adopts a part already written/edited via `window_write(window: "reply", part)` during `write_reply`: records its writer and any beats and clears `since` without rewriting the part's prose. */
  adoptWritten(name: string, by: AgentRef, beats?: readonly string[]): DraftPart | undefined {
    const part = this.part(name);
    if (part === undefined) return undefined;
    part.by = by;
    part.since = [];
    if (beats !== undefined) {
      part.beats = [...beats];
      this.#keepState();
    }
    return part;
  }

  /** The file that holds a part whole, in the agents' view; none where the turn has no folder. */
  file(part: Pick<DraftPart, "name" | "order">): string | undefined {
    return this.#d.turn === undefined ? undefined : `${this.#d.turn}${DRAFT_FOLDER}${String(part.order).padStart(2, "0")}-${part.name}.md`;
  }

  /** The writer's text for a part: a new part after the others, or one written again in its place. What was changed in it before is what the writer was shown, and is cleared. `reason`: the owner's, for an amendment of a part locked in the window `reply`. */
  write(name: string, text: string, by: AgentRef, reason?: string, beats?: readonly string[]): { part: DraftPart; again: boolean } {
    const had = this.part(name);
    const part = had ?? { name, order: (this.#parts.at(-1)?.order ?? 0) + 1, text, since: [], edits: 0 };
    part.text = text;
    part.by = by;
    part.since = [];
    if (beats !== undefined) part.beats = [...beats];
    else delete part.beats;
    if (had === undefined) this.#parts.push(part);
    this.#revisions.set(name, (this.#revisions.get(name) ?? 0) + 1);
    this.#keep(part);
    this.#d.window?.changed(part, { text }, by, had === undefined, reason);
    return { part, again: had !== undefined };
  }

  /** A part mended in place: a passage and what replaces it (once, or every place with `all`), or its whole new text. `by`: who mended it, where known; `reason`: the owner's, for an amendment. */
  edit(name: string, edit: PartEdit, by?: AgentRef, reason?: string): Edited {
    const part = this.part(name);
    if (part === undefined) return { ok: false, why: "no_part" };
    if (part.releasedAt !== undefined) return { ok: false, why: "part_out" };
    const mended = mend(part.text, edit);
    if (!mended.ok) return mended;
    part.text = mended.text;
    part.since.push(edit);
    part.edits += 1;
    this.#revisions.set(name, (this.#revisions.get(name) ?? 0) + 1);
    this.#keep(part);
    this.#d.window?.changed(part, edit, by, false, reason);
    return { ok: true, part, times: mended.times, ...(mended.at !== undefined ? { at: lineAt(part.text, mended.at) } : {}) };
  }

  /** What was changed in each part since the writer last saw it, in the parts' order; then the writer has seen it. */
  seen(): { part: string; edits: PartEdit[] }[] {
    const changed = this.#parts.filter((part) => part.since.length > 0).map((part) => ({ part: part.name, edits: [...part.since] }));
    for (const part of this.#parts) part.since = [];
    return changed;
  }

  /** The parts' texts in their order, each without the blank lines it begins and ends on, `between` each two: the reply the draft sends. */
  joined(between: string): string {
    return this.joinParts(this.#parts, between);
  }

  /** Joins a subset of parts in the given order, using the same trimming and separator as `joined`. */
  joinParts(parts: readonly Pick<DraftPart, "text">[], between: string): string {
    return parts
      .map((part) => part.text.replace(/^\s*\n/, "").trimEnd())
      .filter((text) => text.trim() !== "")
      .join(between);
  }

  /** Writes a part's file, and the draft's state, after their writes before; a write that fails is logged, and the draft goes on. */
  #keep(part: DraftPart): void {
    const path = this.file(part);
    if (path === undefined) return;
    this.#write(path, part.text);
    this.#keepState();
  }

  /** Writes what the draft keeps of its parts beside their text (`cache/draft.json`). */
  #keepState(): void {
    if (this.#d.turn === undefined) return;
    const parts: Record<string, PartState> = {};
    for (const part of this.#parts) {
      parts[part.name] = {
        edits: part.edits,
        ...(part.held !== undefined ? { held: part.held } : {}),
        ...(part.beats !== undefined ? { beats: [...part.beats] } : {}),
        ...(part.releasedAt !== undefined ? { releasedAt: part.releasedAt } : {}),
      };
    }
    this.#write(`${this.#d.turn}${DRAFT_STATE}`, JSON.stringify({ parts }));
  }

  #write(path: string, text: string): void {
    const { files, scope, log } = this.#d;
    const failed = "A part of the reply's draft could not be written to the turn's folder; the turn holds it while it runs.";
    const write = (this.#writes.get(path) ?? Promise.resolve()).then(() =>
      files.write(scope, path, { op: "write", text }, "harness").then(
        (written) => {
          if (written.status !== "written") log.warn(failed, { path, status: written.status });
        },
        (error: unknown) => log.warn(failed, { path, error: error instanceof Error ? error.message : String(error) }),
      ),
    );
    this.#writes.set(path, write);
    this.#d.track(write);
  }
}

/** A part as a turn gone on with reads it back: its place, name and text, and what the draft's state file kept of it. */
export interface ReadPart {
  name: string;
  order: number;
  text: string;
  /** `reply_edit`s made to it since it was first written. */
  edits?: number;
  /** The thing of the lead's window that held it whole, and the part's edits when it did. */
  held?: { thing: string; edits: number };
  /** The beats `write_reply` named for this part, where any were named. */
  beats?: string[];
  /** Timestamp when this part was released to the player. */
  releasedAt?: number;
}

/** The draft's state file's text read back: what it keeps of each part, by name (each checked as it is read); none where it is not one. */
function keptStates(text: string): Record<string, Partial<PartState>> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return {};
  }
  if (typeof value !== "object" || value === null || !("parts" in value)) return {};
  const { parts } = value;
  return typeof parts === "object" && parts !== null && !Array.isArray(parts) ? { ...parts } : {};
}

/** Whether a turn's reply went out, as its folder holds it: its released reply is there (`RELEASED_FILE`). */
export async function readReleased(files: Pick<FilesPort, "read">, scope: Scope, turn: string): Promise<boolean> {
  const read = await files.read(scope, `${turn}${RELEASED_FILE}`).catch(() => undefined);
  return read?.status === "read";
}

/**
 * The parts a turn's folder holds (`output/draft/`), as a turn gone on with finds them: each part's
 * place, name and text, in order, with what the draft's state file (`cache/draft.json`) kept of it.
 * None where the folder holds none, or cannot be read.
 */
export async function readDraft(files: Pick<FilesPort, "find" | "read">, scope: Scope, turn: string): Promise<ReadPart[]> {
  const folder = `${turn}${DRAFT_FOLDER}`;
  const found = await files.find(scope, { by: "glob", pattern: "*.md", path: folder }).catch(() => undefined);
  if (found?.status !== "found") return [];
  const state = await files.read(scope, `${turn}${DRAFT_STATE}`).catch(() => undefined);
  const states = state?.status === "read" ? keptStates(state.text) : {};
  const parts: ReadPart[] = [];
  for (const hit of found.hits) {
    const named = PART_FILE.exec(hit.path.slice(hit.path.lastIndexOf("/") + 1));
    if (named?.[1] === undefined || named[2] === undefined) continue;
    const read = await files.read(scope, hit.path).catch(() => undefined);
    if (read?.status !== "read") continue;
    const kept = Object.hasOwn(states, named[2]) ? states[named[2]] : undefined;
    parts.push({
      order: Number(named[1]),
      name: named[2],
      text: read.text,
      ...(typeof kept?.edits === "number" ? { edits: kept.edits } : {}),
      ...(typeof kept?.held?.thing === "string" && typeof kept.held.edits === "number" ? { held: { thing: kept.held.thing, edits: kept.held.edits } } : {}),
      ...(Array.isArray(kept?.beats) && kept.beats.every((b) => typeof b === "string") ? { beats: [...kept.beats] } : {}),
      ...(typeof kept?.releasedAt === "number" ? { releasedAt: kept.releasedAt } : {}),
    });
  }
  return parts.sort((a, b) => a.order - b.order);
}
