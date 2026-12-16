// What a sub-agent is given by name (§10.5 `delegate`, §5.4 `given:`), found and handed over in
// full. RPH finds its own kinds itself:
//   file:<path>                 a file, from the chat's folder, or failing that from this turn's;
//                               a folder by what is in it, each file by its path and size
//   chat:history[scene]         a stretch of the chat the host names
//   chat:history[-30:]          the last thirty messages
//   chat:history[#120..#179]    messages 120 to 179, both included, counted from 0
//   lore:<id>                   a lore entry, as the agent may read it, marked with who may know it
//   prompt:<name>               a slice of the prompt, through the prompt map
//   call:<id>, work:<id>..<id>, briefing:<section>, given:<name>, carry
//                               a thing of the caller's own window, as it came into that window
//                               (one its window does not hold is asked of the host, as a view)
//   reply:<part>, reply:*       a part of the turn's reply draft, or the whole draft, as it stands now
//   window:<name>, window:<name>/<part>
//                               a shared window, or one part of it, as the agent given it may read it
//                               (its member's read), never as the caller's own window holds it; a
//                               window's name may hold `/` (`play/table`), so a name with `/` is read
//                               first as the window before its last `/` and the part after it, and
//                               where that gives nothing, as a window whole (a part hides a window
//                               inside of the same name)
//   first:<item>                any of these, given where the moment is no standing session's stretch
//                               or its first, and left out of a later stretch (neither given nor missing)
//   at-hand:<item>              any of these, alone or after first:, given at hand: found as any other,
//                               and a thing its agent's window holds let go, never laid whole, where
//                               the agent can bring it back (`AttachDeps.atHand`); else given whole.
//                               at-hand:prompt:kind(<kind>) gives each slice of the kind, prompt:<marker>
// Every other name is a view the host offers: the host gives its text. A `lore:` name the lore does
// not give the agent stays RPH's own, with no text: the lore leaves out what a character may not
// know as if there were no such entry (§9.4), so no other place is asked for it. The whole list goes
// to the host, which keeps it with the turn (§10.5: "the list is saved with the turn"). A name nobody
// could give is handed back, for the delegate call's result.
// A stretch of the chat is given whole, however long: read page by page of the user's
// `tools.perCall` messages, in order, nothing cut (§10.5: "each in full").
// Messages and entries are laid out by lines of a file; nothing here adds a word.
import type { AgentRef, AttachMoment, AttachmentRef, ChatMessage, ContextBlock, Environment, FilesPort, HistoryRange, RunScope, Scope } from "../contract";
import type { LinesPart } from "../files/api";
import { listOnce } from "../files/template";
import { checkLoreAbort, loreBatch, LoreRefused } from "../tools/base/lore";

/** A name an agent is given, and where it was named: its definition's `given:`, or the call that started it. */
export interface Wanted {
  ref: string;
  from: AttachmentRef["from"];
}

/**
 * What was found, in the order it was named, each under its name as written; the names nobody could
 * give; and the names of the call that were not handed over because its caller plays a character and
 * could not read them itself (`AttachDeps.hands`).
 */
export interface Given {
  blocks: GivenBlock[];
  missing: string[];
  withheld: string[];
}

/**
 * A text found for a name, under the name as written; for a slice `at-hand:prompt:kind(<kind>)`
 * gives, the thing of the window it is (`thing`, `prompt:<marker>`) and the line the prompt's map
 * keeps for it (`title`); and whether it is given at hand. Every other is the thing
 * `given:<its name without its marks>` (`thingOf`).
 */
export interface GivenBlock extends ContextBlock {
  thing?: string;
  title?: string;
  /** For a slice `at-hand:prompt:kind(<kind>)` gives: its kind, and the name as written that gave it. */
  slice?: string;
  of?: string;
  atHand?: true;
}

/** The thing of an agent's window a text found for a name is: a slice of a kind by its marker, every other `given:<its name without its marks>`. */
export function thingOf(block: GivenBlock): string {
  return block.thing ?? `given:${marksOff(block.name)}`;
}

/** A slice of the prompt as `at-hand:prompt:kind(<kind>)` gives it: its name (`prompt:<marker>`), its text, and the line the prompt's map keeps for it. */
export interface KindSlice {
  name: string;
  text: string;
  title?: string;
}

/**
 * What an agent that plays a character may hand on by name (§9.4, §13.4: an agent it starts plays
 * the same character and holds only what that character may know): the character, and whether the
 * agent holds a tool. The names its definition and the user's pins give are not its choice, and are
 * given as they are.
 */
export interface Hands {
  plays: string;
  holds(tool: string): boolean;
}

/** One private comparison, tied to the lead's current stretch. */
export interface GivenProof {
  name: string;
  before(reader: AgentRef): void;
  rendered(block: ContextBlock): void;
  placed(message: import("@earendil-works/pi-ai").Message, from: number): void;
}

export interface AttachDeps {
  givenProof?: GivenProof;
  /** Cancellation for direct and prompt lore lookups. */
  signal?: AbortSignal;
  env: Pick<Environment, "files" | "chat" | "lore" | "events" | "log">;
  /** Where the agent works: a chat's scope, or a job's of no chat (C-23), where a stretch of the chat or a lore entry is not found. */
  scope: RunScope;
  /** The lines a chat message (`chat_message`) and a lore entry's head (`lore_entry`) are laid out by. */
  lines: LinesPart | undefined;
  /** A slice of the prompt by its name as written (`prompt:persona`), from the prompt map; none: such a name is not found. */
  slice?(ref: string, reader: AgentRef, signal?: AbortSignal): Promise<string | undefined>;
  /** Each slice of a kind (`style`), in order, from the prompt map, for `at-hand:prompt:kind(<kind>)`; none: such a name gives the kind's slices as one text, as `slice` does. */
  slices?(kind: string, reader: AgentRef): Promise<KindSlice[]>;
  /** Set where the agent can bring back what is given at hand (it holds `window`): an item written `at-hand:` is given so. Else it is given whole. */
  atHand?: true;
  /** A thing of the window of the agent whose call starts this one, by its name there (`call:<id>`, `briefing:<section>`…), its text whole; none: such a name is not found. */
  window?(name: string): string | undefined;
  /** A part of the turn's reply draft by its name (`reply:<part>`), or the whole draft (`reply:*`), as it stands now; none: such a name is not found. */
  draft?(name: string): string | undefined;
  /** A shared window (`window:<name>`), or one part of it (`window:<name>/<part>`), laid out as `reader` may read it (`SharedWindows.text`); undefined where it may not, or there is none. None: such a name is not found. */
  windows?(name: string, part: string | undefined, reader: AgentRef): Promise<string | undefined>;
  /** How many messages one read of the chat asks for (the user's `tools.perCall`): a stretch is read in pages of so many, all of them. */
  most: number;
  /** The moment the items are for (C-T13, R-144): the task the brief gave the agent, and on a continuation the message that continues it; told to the host with the list. */
  moment: AttachMoment;
  /**
   * Set where the agent whose call names items plays a character: it hands on only what it holds or
   * could read itself. A name of its call that is a file, a stretch of the chat or a slice of the
   * prompt is handed over only where it holds the tool that reads such a thing (`file_read`,
   * `chat_read`, `prompt`), and is withheld otherwise; a lore entry is read as the agent given it
   * reads, who plays the same character; a thing of its own window it holds already; and a view of
   * the host's is asked of the host with the character named (`AttachMoment.handedBy`).
   */
  hands?: Hands;
}

/** A stretch of the chat as a name gives it. */
type Stretch = { named: string } | { last: number } | { from: number; to: number };

/** What RPH makes of a name. */
type Kind = { kind: "file"; path: string } | { kind: "chat"; stretch: Stretch } | { kind: "lore"; id: string } | { kind: "prompt" } | { kind: "window" } | { kind: "shared"; path: string } | { kind: "reply" } | { kind: "host" };

/** RPH's own answer for a name: its text, or none (not found, or `withheld` from an agent that plays a character and could not read it itself); or the host is asked. */
type Own = { own: true; text: string | undefined; withheld?: true } | { own: false };

const HISTORY = /^chat:history\[(.+)\]$/;
const LAST = /^-(\d+):$/;
const BETWEEN = /^#(\d+)\.\.#(\d+)$/;
const NAMED = /^[\w-]+$/;
/** A name of a thing of an agent's own window that no other kind of name has (`window`). */
const WINDOW = /^(?:call:.+|work:.+\.\..+|briefing:.+|given:.+|carry)$/;
/** A shared window by its name, or one part of it (`window`): what follows `window:`, read by `sharedText`. */
const SHARED = /^window:([^/]+(?:\/.+)?)$/;
/** `at-hand:prompt:kind(<kind>)`: each slice of the kind, at hand. */
const KIND_SLICES = /^prompt:kind\(\s*([a-z]+)\s*\)$/i;
/** The mark of an item given on a standing session's first stretch alone (`given: [first:<item>]`). */
export const FIRST_MARK = "first:";
/** The mark of an item given at hand (`given: [at-hand:<item>]`, or `first:at-hand:<item>`): found as any other, never laid whole. */
export const AT_HAND_MARK = "at-hand:";

/** An item's name as it is found: without its `first:` mark, where it has one. */
export function firstOff(ref: string): string {
  return ref.startsWith(FIRST_MARK) ? ref.slice(FIRST_MARK.length) : ref;
}

/** An item's name as it is found: without its `first:` mark and its `at-hand:` mark, where it has them. */
export function marksOff(ref: string): string {
  const first = firstOff(ref);
  return first.startsWith(AT_HAND_MARK) ? first.slice(AT_HAND_MARK.length) : first;
}

/** What a brief's or a given part's layout heads each item with: its name with neither mark, as the window names its thing, and its text. */
export function headed(items: readonly { name: string; text: string }[]): { name: string; text: string }[] {
  return items.map(({ name, text }) => ({ name: marksOff(name), text }));
}

/** Whether an item is written to be given at hand (`at-hand:<item>`, `first:at-hand:<item>`). */
export function atHandOf(ref: string): boolean {
  return firstOff(ref).startsWith(AT_HAND_MARK);
}

function kindOf(ref: string): Kind {
  if (ref.startsWith("file:") && ref.length > "file:".length) return { kind: "file", path: ref.slice("file:".length) };
  if (ref.startsWith("lore:") && ref.length > "lore:".length) return { kind: "lore", id: ref.slice("lore:".length) };
  if (ref.startsWith("prompt:")) return { kind: "prompt" };
  if (ref.startsWith("reply:") && ref.length > "reply:".length && !ref.includes("(")) return { kind: "reply" };
  const shared = SHARED.exec(ref)?.[1];
  if (shared !== undefined) return { kind: "shared", path: shared };
  if (WINDOW.test(ref)) return { kind: "window" };
  const inner = HISTORY.exec(ref)?.[1]?.trim();
  if (inner !== undefined) {
    const last = LAST.exec(inner);
    if (last?.[1] !== undefined) return { kind: "chat", stretch: { last: Number(last[1]) } };
    const between = BETWEEN.exec(inner);
    if (between?.[1] !== undefined && between[2] !== undefined) return { kind: "chat", stretch: { from: Number(between[1]), to: Number(between[2]) } };
    if (NAMED.test(inner)) return { kind: "chat", stretch: { named: inner } };
  }
  return { kind: "host" };
}

/** Names the starting agent's own window, not a shared window (`window:<name>`). */
export function ofStartersWindow(ref: string): boolean {
  return kindOf(marksOff(ref)).kind === "window";
}

/**
 * A shared window, or one part of it, by what follows `window:`, as `reader` may read it. A window's
 * name may hold `/` and a part's never does, so a path with `/` is first the window before its last
 * `/` and the part after it (what `window:<name>/<part>` has always meant), and where that gives
 * nothing, the window the whole path names. Each is read as `reader` may read it, so neither hands
 * what it may not.
 */
async function sharedText(deps: Pick<AttachDeps, "windows">, path: string, reader: AgentRef): Promise<string | undefined> {
  const cut = path.lastIndexOf("/");
  const part = cut > 0 ? await deps.windows?.(path.slice(0, cut), path.slice(cut + 1), reader) : undefined;
  return part ?? (await deps.windows?.(path, undefined, reader));
}

/** Texts one after another: each without the line break it ends on, the empty ones left out, a blank line between. */
export function joined(texts: readonly string[]): string {
  return texts
    .map((text) => text.trimEnd())
    .filter((text) => text.trim() !== "")
    .join("\n\n");
}

/**
 * A name as a job an agent starts keeps it (`job_start`): a `file:` found only in the folder of the
 * turn the agent works in (`file:scratch/scene.md`), by its whole path from the chat's folder, which
 * reads the same from the job's own session, where "this turn's folder" is the job's; every other
 * name as it was written.
 */
export async function startedRef(files: Pick<FilesPort, "read" | "places">, scope: RunScope, ref: string): Promise<string> {
  const kind = kindOf(ref);
  if (kind.kind !== "file") return ref;
  const turn = (await files.places(scope)).turn;
  for (const path of [kind.path, ...(turn === undefined || kind.path.startsWith(turn) ? [] : [`${turn}${kind.path}`])]) {
    const read = await files.read(scope, path, { start: 1, end: 1 }).catch(() => undefined);
    if (read?.status === "read" || (read?.status === "missing" && read.folder === true)) return `file:${path}`;
  }
  return ref;
}

/** Finds and lays out what the agent `reader` is given, and gives the host the whole list to keep. */
export async function attach(deps: AttachDeps, reader: AgentRef, wanted: readonly Wanted[]): Promise<Given> {
  const { env, scope, lines } = deps;
  const seen = new Set<string>();
  // An item marked `first:` is given where the moment is no stretch or a session's first, and left out of a later stretch, counted neither as given nor as missing.
  const later = deps.moment.stretch !== undefined && !deps.moment.stretch.first;
  const list = wanted.filter((item) => {
    if (later && item.ref.startsWith(FIRST_MARK)) return false;
    if (seen.has(item.ref)) return false;
    seen.add(item.ref);
    return true;
  });
  let turnFolder: Promise<string | undefined> | undefined;

  /** A folder named as a file: what is in it, every file at any depth by its path and size, as many as the user's `tools.perCall`. */
  const folderText = async (path: string): Promise<string | undefined> => {
    const found = await env.files.find(scope, { by: "glob", pattern: "**", path, limit: deps.most });
    if (found.status !== "found") return undefined;
    const head = lines?.line("folder", { path, ...(found.hits.length === 0 ? { empty: true } : {}) });
    const files = found.hits.map((hit) => lines?.line("folder_file", { path: hit.path, ...(hit.bytes !== undefined ? { bytes: hit.bytes } : {}) }));
    const more = found.stopped?.limit === undefined ? undefined : lines?.line("folder_more", { max: found.stopped.limit.max });
    return [head, ...files, more].filter((line): line is string => line !== undefined && line !== "").join("\n");
  };

  /** A file's text, a folder's listing, or `null` where nothing is at `path`. */
  const at = async (path: string): Promise<string | undefined | null> => {
    const read = await env.files.read(scope, path);
    if (read.status === "read") return read.text;
    if (read.status !== "missing") return undefined;
    return read.folder === true ? await folderText(read.path) : null;
  };

  const fileText = async (path: string): Promise<string | undefined> => {
    const found = await at(path);
    if (found !== null) return found;
    // A definition cannot know the turn's folder, so it names a file of the turn from there (`file:scratch/scene.md`).
    turnFolder ??= env.files.places(scope).then((places) => places.turn);
    const turn = await turnFolder;
    if (turn === undefined || path.startsWith(turn)) return undefined;
    return (await at(`${turn}${path}`)) ?? undefined;
  };

  const chatText = async (scope: Scope, stretch: Stretch): Promise<string | undefined> => {
    let range: HistoryRange | undefined;
    if ("named" in stretch) {
      const { ranges } = await env.chat.info(scope);
      range = Object.hasOwn(ranges, stretch.named) ? ranges[stretch.named] : undefined;
    } else if ("last" in stretch) {
      const { length } = await env.chat.info(scope);
      range = { from: Math.max(0, length - stretch.last), to: length };
    } else range = { from: stretch.from, to: stretch.to + 1 };
    if (range === undefined || range.to <= range.from) return undefined;
    const messages: ChatMessage[] = [];
    for (let from = range.from; from < range.to; ) {
      const to = Math.min(range.to, from + Math.max(1, deps.most));
      const page = await env.chat.read(scope, { from, to });
      messages.push(...page);
      // A page short of what was asked is the chat's end.
      if (page.length < to - from) break;
      from = to;
    }
    if (messages.length === 0) return undefined;
    // Each message as the `chat_message` line lays it out; nothing when the file has no such line.
    const laid = messages.map(
      (message) =>
        lines?.line("chat_message", {
          index: message.index,
          id: message.id,
          role: message.role,
          name: message.name,
          ...(message.text !== undefined ? { text: message.text } : {}),
          ...(message.hidden === true ? { hidden: true } : {}),
          ...(message.summarized === true ? { summarized: true } : {}),
          ...(message.story === false ? { outside_story: true } : {}),
        }) ?? "",
    );
    return joined(laid);
  };

  // A list of explicit lore references is a single bounded request, even with first/at-hand aliases.
  const loreIds = list.flatMap(({ ref }) => {
    const kind = kindOf(marksOff(ref));
    return kind.kind === "lore" ? [kind.id] : [];
  });
  const lore = scope.chat === undefined || !loreIds.length ? undefined
    : await loreBatch(env.lore, scope, loreIds, reader, deps.signal);
  const loreText = (id: string): string | undefined => {
    const entries = lore?.get(id);
    if (!entries?.length) return undefined;
    return joined(entries.map((entry) => {
      const head = lines?.line("lore_entry", { id: entry.id, title: entry.title, source: entry.source, keys: listOnce(entry.keys) }) ?? "";
      // Who may know it, as `lore_read` marks it (§9.4: every entry "marked with who may know it").
      const { knowing } = entry;
      const known = knowing?.by === "characters" ? lines?.line("lore_known_by", { names: listOnce(knowing.names) }) : knowing?.by === "gate" ? lines?.line("lore_gate", { gate: knowing.gate, ...(knowing.open ? { open: true } : {}) }) : undefined;
      return joined([head, known ?? "", entry.text]);
    }));
  };

  /** The tool that reads each kind of thing RPH finds itself and a character's own knowledge does not bound. */
  const reads = { file: "file_read", chat: "chat_read", prompt: "prompt" } as const;
  const own = async ({ ref: written, from }: Wanted): Promise<Own> => {
    const ref = marksOff(written);
    const kind = kindOf(ref);
    // A name of the call of an agent that plays a character, of a kind it holds no tool to read: not its to hand on.
    if (deps.hands !== undefined && from === "delegate" && (kind.kind === "file" || kind.kind === "chat" || kind.kind === "prompt") && !deps.hands.holds(reads[kind.kind])) return { own: true, text: undefined, withheld: true };
    try {
      switch (kind.kind) {
        case "file":
          return { own: true, text: await fileText(kind.path) };
        case "chat":
          return { own: true, text: scope.chat === undefined ? undefined : await chatText(scope, kind.stretch) };
        case "lore":
          return { own: true, text: loreText(kind.id) };
        case "prompt":
          return { own: true, text: await deps.slice?.(ref, reader, deps.signal) };
        case "reply": {
          const text = deps.draft?.(ref);
          if (text === undefined && ref === "reply:part") return { own: false };
          return { own: true, text };
        }
        case "shared":
          // Read as the agent given it may read the window: a window it may not read, or none, is not found.
          return { own: true, text: await sharedText(deps, kind.path, reader) };
        case "window": {
          // What the caller's window does not hold may be a view of the host's by that name.
          const text = deps.window?.(ref);
          return text !== undefined ? { own: true, text } : { own: false };
        }
        case "host":
          return { own: false };
      }
    } catch (error) {
      if (error instanceof LoreRefused) throw error;
      if (kind.kind === "lore" || (kind.kind === "prompt" && /^prompt:(?:kind\(\s*lore\s*\)|lore\[)/i.test(ref))) {
        checkLoreAbort(deps.signal, error);
        throw new LoreRefused({ reason: "unavailable", retryable: true });
      }
      env.log.warn("Something an agent was to be given could not be read.", { agent: reader.id, ref, error: error instanceof Error ? error.message : String(error) });
      return { own: true, text: undefined };
    }
  };

  // Each slice of a kind given at hand, where the prompt's map gives them one by one; a name so read is no other's.
  const kinds = await Promise.all(
    list.map(async (item) => {
      const kind = deps.atHand === true && atHandOf(item.ref) ? KIND_SLICES.exec(marksOff(item.ref))?.[1]?.toLowerCase() : undefined;
      // Resolve lore by reader, never by the raw prompt span carrying the lead's version.
      return kind === undefined || kind === "lore" || deps.slices === undefined ? undefined : { kind, slices: await deps.slices(kind, reader) };
    }),
  );
  const found = await Promise.all(list.map((item, at) => (kinds[at] !== undefined ? Promise.resolve<Own>({ own: true, text: undefined }) : own(item))));
  if (lore) checkLoreAbort(deps.signal);
  const refs: AttachmentRef[] = list.map((item, at) => ({ ref: marksOff(item.ref), from: item.from, own: found[at]?.own ?? false }));
  const proof = deps.givenProof;
  if (proof) {
    const asked = wanted.filter(item => marksOff(item.ref) === proof.name);
    if (asked.length !== 1 || asked[0]?.ref !== proof.name || asked[0].from !== "definition" ||
      kindOf(proof.name).kind !== "host" || !refs.some(r => r.ref === proof.name && !r.own)) throw new Error("forbidden");
    proof.before(reader);
  }
  // The host is told where the call's names come from an agent that plays a character, so that it gives only what that character may hold.
  const moment: AttachMoment = deps.hands !== undefined && list.some((item) => item.from === "delegate") ? { ...deps.moment, handedBy: deps.hands.plays } : deps.moment;
  let hosted: ContextBlock[] = [];
  if (refs.length > 0) {
    try {
      hosted = await env.events.attachments(scope, reader, refs, moment);
    } catch (error) {
      env.log.error("The host could not be told what an agent is given, or give its part of it.", { agent: reader.id, error: error instanceof Error ? error.message : String(error) });
    }
  }
  if (proof) {
    const matches = hosted.filter(block => block.name === proof.name);
    if (matches.length !== 1 || !matches[0]) throw new Error("unknown");
    proof.rendered(matches[0]);
  }
  const given: Given = { blocks: [], missing: [], withheld: [] };
  for (const [at, item] of list.entries()) {
    const mine = found[at];
    const name = marksOff(item.ref);
    const atHand = deps.atHand === true && atHandOf(item.ref) ? { atHand: true as const } : {};
    const kind = kinds[at];
    if (kind !== undefined) {
      if (kind.slices.length === 0) given.missing.push(item.ref);
      for (const slice of kind.slices) given.blocks.push({ name: slice.name, text: slice.text, thing: slice.name, ...(slice.title !== undefined ? { title: slice.title } : {}), slice: kind.kind, of: item.ref, ...atHand });
      continue;
    }
    // Each under its name as written, its marks and all, so that what named it finds it; the thing of the window it is, by its name without them.
    const host = mine?.own === true ? undefined : hosted.find((block) => block.name === name);
    const text = mine?.own === true ? mine.text : host?.text;
    if (mine?.own === true && mine.withheld === true) given.withheld.push(item.ref);
    else if (text === undefined) given.missing.push(item.ref);
    else given.blocks.push({ name: item.ref, text, ...atHand, ...(host?.adds === true ? { adds: true as const } : {}) });
  }
  return given;
}
