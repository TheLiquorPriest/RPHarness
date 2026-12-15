// A shared window as its files keep it (release 1.2.2's design, section 6): a folder of three
// files of JSON lines, each line with the number of the change it is, when, and the turn it was
// written in. `record.jsonl` holds the window's making, its members added and removed, its locks and
// the order of its parts; `versions.jsonl` each version of each part, a whole text or an edit (with
// the owner's reason, for an amendment of what is locked); `said.jsonl` its conversation. A turn's
// window also keeps each part's newest text as `parts/<nn>-<part>.md` (the reply its parts in the
// draft's folder, `output/draft/`).
//
// Every change to a window is numbered in the window's own order, from 1, one count across its three
// files: that number is what an agent "has seen" of a window (`SharedWindows.since(name, seen)`, the
// `seen` its own window keeps), the newest change it was shown. A new change takes the number after
// the highest any line of the folder holds, on the line of the reading or not, so no two changes
// share one. A scene's or the chat's window reads as the line of the reading's turn stands: a line
// whose turn is off it is not there, its making, members, locks, versions and words alike.
import type { AgentRef, CarriedWindowsView, CarryWindowsOptions, FilesPort, JsonObject, Scope, SharedWindowView } from "../contract/index";
import { mend, type PartEdit } from "../reply/draft";
import type { LineOf } from "../standing/api";
import type { MemberRole, SaidLine, WindowChange, WindowLife, WindowMember } from "./api";

export const RECORD = "record.jsonl";
export const VERSIONS = "versions.jsonl";
export const SAID = "said.jsonl";
/** Where a turn's window keeps each part's newest text, inside its folder. */
export const PARTS = "parts/";
/** The reply's own window: the turn's draft is its parts. */
export const REPLY = "reply";

/** A window's name: a path of names of letters, digits, `-` and `_` (`gm/table` is inside `gm`). */
const NAME = /^[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*$/;

export function isWindowName(name: string): boolean {
  return NAME.test(name);
}

/**
 * Whether `name` is a carryable shared window eligible for cross-turn reading (4.51) and
 * cross-turn carry (`WindowsApi.carry`, RPE 4.75): `outline`, `play` and anything nested under
 * `play/`, `sandbox`, `told`, and `campfire` (and anything nested under `campfire/`).
 * Explicitly NEVER `reply` (nor anything under `reply/`).
 */
export function isCarryableTurnWindow(name: string): boolean {
  return name === "outline" || name === "sandbox" || name === "told" || name === "play" || name.startsWith("play/") || name === "campfire" || name.startsWith("campfire/");
}

/** Who did a thing, as a window's lines and views name them: a session's or a lead's key, else a helper's handle. */
export function whoOf(agent: AgentRef): string {
  return agent.key ?? agent.id;
}

/** How an agent is written as a member: its session's key (`@<key>`), else its definition's name (its every agent). */
export function memberOf(agent: AgentRef): string {
  return agent.key !== undefined ? `@${agent.key}` : agent.definition;
}

/** A member as written, as the name it stands for now (`Moves.member`): one written by a name that moved is the new one's. */
export type MemberNow = (who: string) => string;

/** Every member as it is written. */
export const AS_WRITTEN: MemberNow = (who) => who;

/** What a line of a window's files holds beside its own fields: its change's number, when, and the turn it was written in (none for work of no turn, which stands on every line). */
interface Line {
  n: number;
  at: number;
  turn?: string;
}

export type RecordLine = Line &
  (
    /** `weighty`: made as one where what is done carries much, so that a piece woken through it runs on its purpose's weighty profile. */
    | { op: "made"; by: string; life: WindowLife; weighty?: true; owner: string; writers: string[]; readers: string[] }
    | { op: "members"; by: string; add?: WindowMember[]; remove?: string[] }
    | { op: "locked"; by: string; part?: string }
    | { op: "part"; part: string; order: number }
  );

export type VersionLine = Line & { by?: string; part: string; version: number; text?: string; edit?: { old: string; new: string; all: boolean }; reason?: string };

export type SaidEntry = Line & { id?: string; from: string; text: string };

/** The next deterministic monotonic line id for a shared window (`l1`, `l2`, …), past every line ever appended to its `said.jsonl`. */
export function nextLineId(said: readonly SaidEntry[]): string {
  let max = 0;
  for (const entry of said) {
    if (entry.id === undefined) continue;
    const match = /^l(\d+)$/.exec(entry.id);
    if (match !== null) max = Math.max(max, Number(match[1]));
  }
  return `l${Math.max(max, said.length) + 1}`;
}

/** A window's three files read. */
export interface Raw {
  records: RecordLine[];
  versions: VersionLine[];
  said: SaidEntry[];
}

export const EMPTY: Raw = { records: [], versions: [], said: [] };

/** The lines of a file of JSON lines that are lines of a window (each with its number); any other is passed over. */
function linesOf<T extends Line>(text: string | undefined): T[] {
  if (text === undefined) return [];
  const out: T[] = [];
  for (const row of text.split("\n")) {
    if (row.trim() === "") continue;
    try {
      const value = JSON.parse(row) as unknown;
      if (typeof value === "object" && value !== null && typeof (value as Line).n === "number") out.push(value as T);
    } catch {
      // A line cut short by a stop is no change.
    }
  }
  return out;
}

/** A window's folder read: its three files, each missing one empty. */
export async function load(files: Pick<FilesPort, "read">, scope: Scope, folder: string): Promise<Raw> {
  const read = async (file: string): Promise<string | undefined> => {
    const got = await files.read(scope, `${folder}${file}`).catch(() => undefined);
    return got?.status === "read" ? got.text : undefined;
  };
  const [records, versions, said] = await Promise.all([read(RECORD), read(VERSIONS), read(SAID)]);
  return { records: linesOf<RecordLine>(records), versions: linesOf<VersionLine>(versions), said: linesOf<SaidEntry>(said) };
}

/** The highest change's number a window's folder holds, on any line. */
export function newest(raw: Raw): number {
  let n = 0;
  for (const line of [...raw.records, ...raw.versions, ...raw.said]) n = Math.max(n, line.n);
  return n;
}

/** What stands of a window on a line: every line of it whose turn stands there, or that names none. */
export async function standing(raw: Raw, line: LineOf): Promise<Raw> {
  const turns = [...new Set([...raw.records, ...raw.versions, ...raw.said].flatMap((entry) => (entry.turn !== undefined ? [entry.turn] : [])))];
  if (turns.length === 0) return raw;
  const places = await line(turns);
  const off = new Set(turns.filter((_, at) => places[at] === null || places[at] === undefined));
  if (off.size === 0) return raw;
  const stands = (entry: Line): boolean => entry.turn === undefined || !off.has(entry.turn);
  return { records: raw.records.filter(stands), versions: raw.versions.filter(stands), said: raw.said.filter(stands) };
}

/** The members of a window as it stands, from its making and each change of them after, each by the name it stands for now: a change names a member by any name it stands for. The record keeps them as written. */
function membersOf(made: Extract<RecordLine, { op: "made" }> | undefined, records: readonly RecordLine[], now: MemberNow): SharedWindowView["members"] {
  const members = { owner: made?.owner ?? "", writers: [...(made?.writers ?? [])], readers: [...(made?.readers ?? [])] };
  const same = (one: string, other: string): boolean => one === other || now(one) === now(other);
  for (const record of records) {
    if (record.op !== "members") continue;
    for (const who of record.remove ?? []) {
      members.writers = members.writers.filter((other) => !same(other, who));
      members.readers = members.readers.filter((other) => !same(other, who));
    }
    for (const added of record.add ?? []) {
      if (same(added.who, members.owner)) continue;
      members.writers = members.writers.filter((other) => !same(other, added.who));
      members.readers = members.readers.filter((other) => !same(other, added.who));
      (added.as === "reader" ? members.readers : members.writers).push(added.who);
    }
  }
  if (now === AS_WRITTEN) return members;
  const named = (all: readonly string[]): string[] => [...new Set(all.map(now))];
  return { owner: now(members.owner), writers: named(members.writers), readers: named(members.readers) };
}

/**
 * The window a folder holds, as it stands (`standing`): undefined where it was not made on that line.
 * `reply`: the reply's window, which stands with every turn whether or not its making was recorded
 * yet (every agent of the chat reads it), with the draft's parts as the folder of the draft keeps
 * them where its versions do not hold them (a draft written by the build before). `now`: the names
 * its members stand for now, by which a change of them names them.
 */
export function viewOf(name: string, raw: Raw, inside: string[], reply?: { turn: string; parts: readonly { name: string; order: number; text: string }[] }, now: MemberNow = AS_WRITTEN): SharedWindowView | undefined {
  const made = raw.records.find((record): record is Extract<RecordLine, { op: "made" }> => record.op === "made");
  if (made === undefined && reply === undefined) return undefined;
  const members = made === undefined ? { owner: "", writers: [], readers: ["*"] } : membersOf(made, raw.records, now);
  let lock: SharedWindowView["lock"] = null;
  const partLocks = new Map<string, { by: string; at: number }>();
  const orders = new Map<string, number>();
  for (const record of raw.records) {
    if (record.op === "locked") {
      if (record.part === undefined) lock ??= { by: record.by, at: record.at };
      else if (!partLocks.has(record.part)) partLocks.set(record.part, { by: record.by, at: record.at });
    } else if (record.op === "part" && !orders.has(record.part)) orders.set(record.part, record.order);
  }
  const parts = new Map<string, SharedWindowView["parts"][number]>();
  for (const version of [...raw.versions].sort((a, b) => a.n - b.n)) {
    let part = parts.get(version.part);
    if (part === undefined) {
      part = { name: version.part, order: orders.get(version.part) ?? Math.max(0, ...[...orders.values()]) + parts.size + 1, versions: [] };
      parts.set(version.part, part);
    }
    const before = part.versions.at(-1)?.text ?? "";
    let text = before;
    if (version.text !== undefined) text = version.text;
    else if (version.edit !== undefined) {
      const mended = mend(before, version.edit);
      if (mended.ok) text = mended.text;
    }
    part.versions.push({ version: version.version, by: version.by ?? "", at: version.at, turn: version.turn ?? "", text, ...(version.reason !== undefined ? { reason: version.reason } : {}) });
  }
  for (const kept of reply?.parts ?? []) {
    if (!parts.has(kept.name)) parts.set(kept.name, { name: kept.name, order: kept.order, versions: [{ version: 1, by: "", at: 0, turn: reply?.turn ?? "", text: kept.text }] });
  }
  return {
    name,
    life: made?.life ?? "turn",
    ...(made?.weighty === true ? { weighty: true as const } : {}),
    members,
    lock,
    parts: [...parts.values()].sort((a, b) => a.order - b.order).map((part) => {
      const locked = partLocks.get(part.name);
      return lock === null && locked !== undefined ? { ...part, lock: locked } : part;
    }),
    conversation: raw.said.map((line): SaidLine => ({ ...(line.id !== undefined ? { id: line.id } : {}), from: line.from, text: line.text, at: line.at, turn: line.turn ?? "" })),
    inside,
  };
}

/** The role an agent has in a window: the first its members give it, owner then writer then reader; none where it is no member. A member and the agent are each the names they stand for now (`now`). */
export function roleIn(members: SharedWindowView["members"], agent: AgentRef, now: MemberNow = AS_WRITTEN): MemberRole | undefined {
  const forms = new Set(["*", agent.definition, ...(agent.key !== undefined ? [`@${agent.key}`] : [])].flatMap((form) => [form, now(form)]));
  const is = (who: string): boolean => forms.has(who) || forms.has(now(who));
  if (is(members.owner)) return "owner";
  if (members.writers.some(is)) return "writer";
  if (members.readers.some(is)) return "reader";
  return undefined;
}

/** The sessions words said into a window go to: its owner and its writers written `@<key>`, each by the key it stands for now, never a reader and never the speaker. */
export function hearers(members: SharedWindowView["members"], speaker: string | undefined, now: MemberNow = AS_WRITTEN): string[] {
  const keys = [members.owner, ...members.writers].flatMap((who) => (who.startsWith("@") ? [now(who).slice(1)] : []));
  const self = speaker === undefined ? undefined : now(`@${speaker}`).slice(1);
  return [...new Set(keys)].filter((key) => key !== speaker && key !== self);
}

/** A part's newest text, where the window has the part. */
export function partText(view: SharedWindowView, part: string): string | undefined {
  return view.parts.find((candidate) => candidate.name === part)?.versions.at(-1)?.text;
}

/**
 * What changed in a window after the change numbered `seen`, as it stands, in order: each version of
 * a part (an edit as its passage, a text whole, an amendment with its reason), each line said, each
 * change of members. Its making, its locks and the order of its parts are none of them.
 */
export function changesSince(name: string, raw: Raw, seen: number): WindowChange[] {
  const out: { n: number; change: WindowChange }[] = [];
  for (const version of raw.versions) {
    if (version.n <= seen) continue;
    out.push({
      n: version.n,
      change: { window: name, part: version.part, from: seen, to: version.n, by: version.by ?? "", ...(version.edit !== undefined ? { edits: [version.edit] } : { text: version.text ?? "" }), ...(version.reason !== undefined ? { reason: version.reason } : {}) },
    });
  }
  for (const line of raw.said) {
    if (line.n > seen) out.push({ n: line.n, change: { window: name, from: seen, to: line.n, by: line.from, said: [{ ...(line.id !== undefined ? { id: line.id } : {}), from: line.from, text: line.text, at: line.at, turn: line.turn ?? "" }] } });
  }
  for (const record of raw.records) {
    if (record.n <= seen || record.op !== "members") continue;
    out.push({ n: record.n, change: { window: name, from: seen, to: record.n, by: record.by, members: { ...(record.add !== undefined ? { add: record.add } : {}), ...(record.remove !== undefined ? { remove: record.remove } : {}) } } });
  }
  return out.sort((a, b) => a.n - b.n).map((item) => item.change);
}

/** Where `sought` stands in `text` overlapping none of `taken`, from `from` on, else before it; -1 where nowhere. */
function placeIn(text: string, sought: string, from: number, taken: readonly (readonly [number, number])[]): number {
  for (const start of [from, 0]) {
    for (let at = text.indexOf(sought, start); at >= 0; at = text.indexOf(sought, at + 1)) {
      if (!taken.some(([s, e]) => at < e && at + sought.length > s)) return at;
    }
  }
  return -1;
}

/** The fields `.prompts/window-kept.md` lays a shared window out by (its `window` block): the window, or one part of it (`part`), as `role` holds it. */
export function windowFields(view: SharedWindowView, role: MemberRole | undefined, part?: string): JsonObject {
  const parts = view.parts.filter((candidate) => part === undefined || candidate.name === part);
  const { lock } = view;
  return {
    window: {
      name: view.name,
      life: view.life,
      [view.life]: true,
      owner: view.members.owner,
      writers: view.members.writers,
      readers: view.members.readers,
      ...(role !== undefined ? { role, [role]: true } : {}),
      ...(lock !== null ? { locked: true, locked_by: lock.by } : {}),
      ...(part !== undefined ? { one_part: part } : {}),
      parts: parts.map((one) => {
        const newest = one.versions.at(-1);
        return { name: one.name, order: one.order, text: newest?.text ?? "", version: newest?.version ?? 0, by: newest?.by ?? "", ...(one.lock !== undefined ? { locked: true, locked_by: one.lock.by } : {}) };
      }),
      ...(part === undefined && view.conversation.length > 0 ? { said: view.conversation.map((line) => ({ ...(line.id !== undefined ? { id: line.id } : {}), from: line.from, text: line.text })), said_count: view.conversation.length } : {}),
      ...(part === undefined && view.inside.length > 0 ? { inside: view.inside } : {}),
    },
  };
}

/**
 * A shared window laid out as `.prompts/window-kept.md` lays it (`kept`, its template filled in), with
 * where each part's text and its conversation stand in it: what an opened window's message is, and
 * what a window given or attached by name is. What the layout leaves out of them follows it, each
 * whole and plain, so nothing of the window is lost whatever the layout; with no layout, that is all
 * of it.
 */
export function laidOut(view: SharedWindowView, role: MemberRole | undefined, kept: ((fields: JsonObject) => string | undefined) | undefined, part?: string): { text: string; parts: Map<string, [number, number]>; said?: [number, number] } {
  let text = kept?.(windowFields(view, role, part)) ?? "";
  const taken: [number, number][] = [];
  const at = new Map<string, [number, number]>();
  const lacking: { part?: string; text: string }[] = [];
  let from = 0;
  for (const one of view.parts.filter((candidate) => part === undefined || candidate.name === part)) {
    const whole = (one.versions.at(-1)?.text ?? "").trim();
    if (whole === "") continue;
    const found = placeIn(text, whole, from, taken);
    if (found < 0) {
      lacking.push({ part: one.name, text: whole });
      continue;
    }
    at.set(one.name, [found, found + whole.length]);
    taken.push([found, found + whole.length]);
    from = found + whole.length;
  }
  let said: [number, number] | undefined;
  if (part === undefined && view.conversation.length > 0) {
    const first = view.conversation[0]!.text.trim();
    const last = view.conversation.at(-1)!.text.trim();
    const start = first === "" ? -1 : placeIn(text, first, from, taken);
    const end = start < 0 || last === "" ? -1 : text.indexOf(last, start);
    if (start >= 0 && end >= 0) said = [start, end + last.length];
    else lacking.push({ text: view.conversation.map((line) => line.text.trim()).filter((line) => line !== "").join("\n") });
  }
  for (const piece of lacking) {
    if (piece.text === "") continue;
    text = `${text.trimEnd()}${text.trim() === "" ? "" : "\n\n"}${piece.text}`;
    const range: [number, number] = [text.length - piece.text.length, text.length];
    if (piece.part !== undefined) at.set(piece.part, range);
    else said = range;
  }
  return { text, parts: at, ...(said !== undefined ? { said } : {}) };
}

/** A part's edit as a version line keeps it. */
export function editOf(change: PartEdit): { text: string } | { edit: { old: string; new: string; all: boolean } } {
  return "text" in change ? { text: change.text } : { edit: { old: change.old, new: change.new, all: change.all } };
}

/** The windows made inside a window's folder that stand on the line (`gm/table` inside `gm`), by their names. */
export async function insideOf(files: Pick<FilesPort, "find" | "read">, scope: Scope, folder: string, name: string, line: LineOf): Promise<string[]> {
  const found = await files.find(scope, { by: "glob", pattern: `*/${RECORD}`, path: folder, limit: Number.POSITIVE_INFINITY }).catch(() => undefined);
  if (found?.status !== "found") return [];
  const inside: string[] = [];
  for (const hit of found.hits) {
    if (!hit.path.startsWith(folder)) continue;
    const child = hit.path.slice(folder.length, -`/${RECORD}`.length);
    if (!isWindowName(child) || child.includes("/")) continue;
    const raw = await standing(await load(files, scope, `${folder}${child}/`), line);
    if (raw.records.some((record) => record.op === "made")) inside.push(`${name}/${child}`);
  }
  return inside.sort();
}

/**
 * Captures the newest change number (`n`) of every carryable turn-owned shared window (`outline`,
 * `play`, `play/<name>` + nested, `sandbox`, `told`; never `reply`) currently standing in
 * `turnFolder` at reply release, so `WindowsApi.carry(..., { asOf: "release" })` excludes
 * post-reply writes even on a frozen clock.
 */
export async function snapshotTurnWindows(files: Pick<FilesPort, "find" | "read">, scope: Scope, turnFolder: string): Promise<Record<string, number>> {
  const base = `${turnFolder}windows/`;
  const found = await files.find(scope, { by: "glob", pattern: `**/${RECORD}`, path: base, limit: Number.POSITIVE_INFINITY }).catch(() => undefined);
  if (found?.status !== "found") return {};
  const watermarks: Record<string, number> = {};
  for (const hit of found.hits) {
    if (!hit.path.startsWith(base)) continue;
    const name = hit.path.slice(base.length, -`/${RECORD}`.length);
    if (!isWindowName(name) || !isCarryableTurnWindow(name)) continue;
    const raw = await load(files, scope, `${base}${name}/`);
    if (raw.records.some((record) => record.op === "made")) watermarks[name] = newest(raw);
  }
  return watermarks;
}

/** Whether `name` matches an optional `CarryWindowsOptions.names` filter (exact match or nested child under a named prefix such as `"play"` or `"play/table"`). */
function matchesCarryFilter(name: string, filter: readonly string[] | undefined): boolean {
  if (filter === undefined) return true;
  return filter.some((wanted) => name === wanted || name.startsWith(`${wanted}/`));
}

/**
 * Carries eligible turn-owned (`outline`, `play/<name>` with everything inside it, `sandbox`, `told`,
 * `campfire/*`) and scene-owned (`campfire`, or scene-life windows requested in `options.names`; never
 * `reply`) shared windows from `from.turn` onto `to.turn` as they stood at `options.asOf` (default
 * `"release"` using `release` watermarks/timestamps captured when `from.turn`'s reply went out),
 * rewriting `turn` on copied lines to `to.turn` so they remain on-line even if `from.turn` is later
 * swiped, while leaving `from.turn`'s own copies intact.
 */
export async function carryTurnWindows(
  files: Pick<FilesPort, "find" | "read" | "write" | "places">,
  from: Scope & { turn: string },
  to: Scope & { turn: string },
  options: CarryWindowsOptions = {},
  release?: { at: number; windows?: Record<string, number> },
  onCarried?: (toTurnFolder: string) => Promise<void>,
): Promise<CarriedWindowsView> {
  // The file-only writer has no Pi identity or proof of a complete cut.
  if (options.cut !== undefined) return { carried: [], skipped: [], unavailable: "unknown" };
  const carried: string[] = [];
  const skipped: string[] = [];
  const [fromPlaces, toPlaces] = await Promise.all([files.places(from), files.places(to)]);
  if (fromPlaces.turn === undefined || toPlaces.turn === undefined) return { carried, skipped };

  const filter = options.names;
  const isReplyName = (name: string): boolean => name === REPLY || name.startsWith(`${REPLY}/`);
  const scanWindowNames = async (base: string): Promise<string[]> => {
    const found = await files.find(from, { by: "glob", pattern: `**/${RECORD}`, path: base, limit: Number.POSITIVE_INFINITY }).catch(() => undefined);
    if (found?.status !== "found") return [];
    return found.hits
      .flatMap((hit) => {
        if (!hit.path.startsWith(base)) return [];
        const name = hit.path.slice(base.length, -`/${RECORD}`.length);
        return isWindowName(name) ? [name] : [];
      })
      .sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b));
  };

  const fromTurnBase = `${fromPlaces.turn}windows/`;
  const toTurnBase = `${toPlaces.turn}windows/`;
  const fromSceneBase = fromPlaces.session !== "" ? `${fromPlaces.session}windows/` : undefined;
  const toSceneBase = toPlaces.session !== "" ? `${toPlaces.session}windows/` : undefined;

  const [turnNames, sceneNames] = await Promise.all([
    scanWindowNames(fromTurnBase),
    fromSceneBase !== undefined && toSceneBase !== undefined ? scanWindowNames(fromSceneBase) : Promise.resolve([]),
  ]);
  const sceneNameSet = new Set(sceneNames);

  if (filter !== undefined) {
    for (const wanted of filter) {
      const inScene = !isReplyName(wanted) && sceneNames.some((s) => s === wanted || s.startsWith(`${wanted}/`));
      if (isReplyName(wanted) || (!isCarryableTurnWindow(wanted) && !inScene)) {
        if (!skipped.includes(wanted)) skipped.push(wanted);
      }
    }
  }

  const asOf = options.asOf ?? "release";
  const rewrite = <T extends Line>(line: T): T => ({ ...line, turn: to.turn });
  const keepLineFor = (name: string, life: "turn" | "scene"): ((line: Line) => boolean) => {
    if (asOf === "latest") return () => true;
    if (typeof asOf === "object") {
      const cutoff = asOf.at;
      return (line) => line.at <= cutoff;
    }
    if (release?.windows !== undefined && Object.prototype.hasOwnProperty.call(release.windows, name)) {
      const watermark = release.windows[name]!;
      return (line) => line.n <= watermark;
    }
    if (life === "turn" && release?.windows !== undefined) {
      return () => false;
    }
    if (release !== undefined) {
      const cutoff = release.at;
      return (line) => line.at <= cutoff;
    }
    return () => true;
  };
  const serialize = (lines: readonly object[]): string => `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`;

  for (const name of turnNames) {
    if (!isCarryableTurnWindow(name)) {
      if (filter === undefined && name === REPLY) continue;
      if (!skipped.includes(name)) skipped.push(name);
      continue;
    }
    if (!matchesCarryFilter(name, filter)) continue;

    const toFolder = `${toTurnBase}${name}/`;
    const existing = await load(files, to, toFolder);
    if (existing.records.some((record) => record.op === "made")) {
      if (!skipped.includes(name)) skipped.push(name);
      continue;
    }

    const fromFolder = `${fromTurnBase}${name}/`;
    const raw = await load(files, from, fromFolder);
    const keepLine = keepLineFor(name, "turn");

    const filtered: Raw = {
      records: raw.records.filter(keepLine).map(rewrite),
      versions: raw.versions.filter(keepLine).map(rewrite),
      said: raw.said.filter(keepLine).map(rewrite),
    };
    if (!filtered.records.some((record) => record.op === "made")) {
      if (!skipped.includes(name)) skipped.push(name);
      continue;
    }

    await files.write(to, `${toFolder}${RECORD}`, { op: "write", text: serialize(filtered.records) }, "harness");
    if (filtered.versions.length > 0) await files.write(to, `${toFolder}${VERSIONS}`, { op: "write", text: serialize(filtered.versions) }, "harness");
    if (filtered.said.length > 0) await files.write(to, `${toFolder}${SAID}`, { op: "write", text: serialize(filtered.said) }, "harness");

    const view = viewOf(name, filtered, []);
    if (view !== undefined) {
      for (const part of view.parts) {
        const text = part.versions.at(-1)?.text ?? "";
        const path = `${toFolder}${PARTS}${String(part.order).padStart(2, "0")}-${part.name}.md`;
        await files.write(to, path, { op: "write", text }, "harness");
      }
    }
    carried.push(name);
  }

  // Carry scene-life windows (`campfire`, `campfire/*`, or any non-`reply` scene window explicitly requested via `options.names`).
  if (fromSceneBase !== undefined && toSceneBase !== undefined) {
    const sameScene = fromSceneBase === toSceneBase;
    for (const name of sceneNames) {
      if (isReplyName(name) || carried.includes(name)) continue;
      const eligible = isCarryableTurnWindow(name) || (filter !== undefined && matchesCarryFilter(name, filter));
      if (!eligible || !matchesCarryFilter(name, filter)) continue;
      if (!sceneNameSet.has(name)) continue;

      const fromFolder = `${fromSceneBase}${name}/`;
      const raw = await load(files, from, fromFolder);
      const madeRecord = raw.records.find((record) => record.op === "made");
      if (madeRecord?.op !== "made" || madeRecord.life !== "scene") continue;

      const keepLine = keepLineFor(name, "scene");
      if (sameScene) {
        // Same scene folder: append pre-cutoff lines recorded under `from.turn` re-tagged to `to.turn` with fresh monotonic `n`, leaving `from.turn`'s lines intact.
        const alreadyCarried =
          raw.records.some((line) => line.turn === to.turn) ||
          raw.versions.some((line) => line.turn === to.turn) ||
          raw.said.some((line) => line.turn === to.turn);
        if (alreadyCarried) {
          if (!skipped.includes(name)) skipped.push(name);
          continue;
        }
        const fromKeep = (line: Line): boolean => line.turn === from.turn && keepLine(line);
        const combined: ({ kind: "record"; line: RecordLine } | { kind: "version"; line: VersionLine } | { kind: "said"; line: SaidEntry })[] = [
          ...raw.records.filter(fromKeep).map((line) => ({ kind: "record" as const, line })),
          ...raw.versions.filter(fromKeep).map((line) => ({ kind: "version" as const, line })),
          ...raw.said.filter(fromKeep).map((line) => ({ kind: "said" as const, line })),
        ].sort((a, b) => a.line.n - b.line.n);
        if (combined.length === 0) continue;

        let nextN = newest(raw);
        const addRecords: RecordLine[] = [];
        const addVersions: VersionLine[] = [];
        const addSaid: SaidEntry[] = [];
        for (const item of combined) {
          nextN += 1;
          if (item.kind === "record") addRecords.push({ ...item.line, n: nextN, turn: to.turn });
          else if (item.kind === "version") addVersions.push({ ...item.line, n: nextN, turn: to.turn });
          else addSaid.push({ ...item.line, n: nextN, turn: to.turn });
        }
        const toFolder = `${toSceneBase}${name}/`;
        if (addRecords.length > 0) await files.write(to, `${toFolder}${RECORD}`, { op: "append", text: serialize(addRecords) }, "harness");
        if (addVersions.length > 0) await files.write(to, `${toFolder}${VERSIONS}`, { op: "append", text: serialize(addVersions) }, "harness");
        if (addSaid.length > 0) await files.write(to, `${toFolder}${SAID}`, { op: "append", text: serialize(addSaid) }, "harness");
        carried.push(name);
      } else {
        const toFolder = `${toSceneBase}${name}/`;
        const existing = await load(files, to, toFolder);
        if (existing.records.some((record) => record.op === "made")) {
          if (!skipped.includes(name)) skipped.push(name);
          continue;
        }
        const rewriteScene = <T extends Line>(line: T): T => (line.turn === from.turn ? { ...line, turn: to.turn } : line);
        const keepSceneLine = (line: Line): boolean => (line.turn === from.turn ? keepLine(line) : keepLine(line));
        const filtered: Raw = {
          records: raw.records.filter(keepSceneLine).map(rewriteScene),
          versions: raw.versions.filter(keepSceneLine).map(rewriteScene),
          said: raw.said.filter(keepSceneLine).map(rewriteScene),
        };
        if (!filtered.records.some((record) => record.op === "made")) {
          if (!skipped.includes(name)) skipped.push(name);
          continue;
        }
        await files.write(to, `${toFolder}${RECORD}`, { op: "write", text: serialize(filtered.records) }, "harness");
        if (filtered.versions.length > 0) await files.write(to, `${toFolder}${VERSIONS}`, { op: "write", text: serialize(filtered.versions) }, "harness");
        if (filtered.said.length > 0) await files.write(to, `${toFolder}${SAID}`, { op: "write", text: serialize(filtered.said) }, "harness");
        carried.push(name);
      }
    }
  }

  if (carried.length > 0 && onCarried !== undefined) await onCarried(toPlaces.turn);
  return { carried, skipped };
}
