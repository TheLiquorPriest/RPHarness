// The windows of one run's agents (series 1.2's plan, its section 7.2): what each agent's builder
// placed, named as the `window` tool names it, and where what each lets go is kept whole. A lead's
// things are the prompt slice by slice (`prompt:<marker>`), each lore entry that activated where its
// text stands in the prompt (`lore:<id>`), each of the host's blocks of the briefing where its text
// stands there (`briefing:<name>`) and the rest of the briefing as one (`briefing:rest`), what the
// session carries (`carry`) and each item given by name (`given:<ref>`); a sub-agent's or a job's
// agent's, each item given by name in its brief. The results of every agent's calls are its window's
// own to find. What is let go, and what a window holds in a message of its own making, is kept whole
// in the record of the agent's conversation (`rph.window`, with the change the gate writes before a
// request), each kept at the point of its work it was made at, so a run that goes on after a restart,
// or with a turn's run that ended unfinished, or back to a point of it, puts the same changes in
// place again from what its conversation holds. A seat in memory keeps nothing past its close, so
// there the window keeps them in the turn's `cache/window/` instead (the session's for a run with no
// turn), a file for each agent's session, with a copy at each point of a turn's lead's work; an
// earlier build kept them there too, and such a file is read where the record keeps none. A standing
// session's stretch keeps its window in its session's record and starts from what that kept. Every
// word is a file's: the lines of `.prompts/window.md`, the layout of `.prompts/window-kept.md`, and
// what others changed in a shared window, `.prompts/window-changed.md`.
import type { Message } from "@earendil-works/pi-ai";
import type { AgentRef, ContextBlock, FactValue, FilesPort, JsonObject, Log, Places, RunScope } from "../contract";
import type { Guidance, OwnFactValues, PromptPart } from "../files/api";
import { marksOff } from "../agents/attachments";
import { madeAs, type DescribeMessage, type RunTrace, type ToolGate } from "../loop";
import { type KeptWindow, type PastPiece, type PlacedHome, type PlacedThing, textOf, Window, type WindowDeps, type WindowWords } from "../loop/window";
import { type InboxEntry, inboxText } from "../standing/inbox";
import type { TurnPrompt } from "../prompt/prompt";
import type { Words } from "../tools/kit";
import type { SharedWindows } from "../windows/api";
import { lines, template } from "./means";
import type { NamedText } from "./parts";
import { placed, placedAs } from "./requests";

/** Where the windows' kept files are, under the turn's folder or the session's: a seat in memory's, and an earlier build's. */
const KEPT = "cache/window/";

/** The lines of the window's answers and the line in a thing's place (`.prompts/window.md`). */
const LINES_PART = "window";

/** How kept things are laid out (`.prompts/window-kept.md`). */
const KEPT_PART = "window-kept";

/** What others changed in a shared window an agent holds open (`.prompts/window-changed.md`). */
const CHANGED_PART = "window-changed";

/**
 * An activated lore entry, as the lead may read it: what finds it in the prompt (`carried`, its
 * text as the host says the prompt carries it, else `text`, its text as read, where the prompt does
 * not hold the first; one with neither is not looked for), and what its line says of it (its title,
 * and the host's index line where it keeps one).
 */
export interface LoreText {
  id: string;
  title: string;
  text?: string;
  carried?: string;
  gist?: string;
}

/** What a lead's builder placed: the prompt's messages and slices, what the session carries, the briefing and the items given by name. */
export interface LeadPlaced {
  prompt?: { turn: TurnPrompt; at: ReadonlyMap<Message, number>; lore: readonly LoreText[] };
  carry?: Message;
  briefing?: { message: Message; blocks: readonly ContextBlock[] };
  given?: { message: Message; found: readonly HandedText[] };
}

/** What a builder placed, as the window takes it. */
export interface Placed {
  check?: WindowDeps["checkSource"];
  copy?: WindowDeps["sourceCopy"];
  homes: PlacedHome[];
  things: PlacedThing[];
}

/** Where each of `named`'s texts stands in `text`, each found once, where it overlaps none found before it. */
function foundIn(text: string, named: readonly NamedText[]): { name: string; start: number; end: number }[] {
  const taken: [number, number][] = [];
  const found: { name: string; start: number; end: number }[] = [];
  for (const { name, text: whole } of named) {
    const sought = whole.trim();
    if (sought === "") continue;
    for (let at = text.indexOf(sought); at >= 0; at = text.indexOf(sought, at + 1)) {
      const end = at + sought.length;
      if (taken.some(([from, to]) => at < to && end > from)) continue;
      taken.push([at, end]);
      found.push({ name, start: at, end });
      break;
    }
  }
  return found;
}

/** The stretches of `text` that hold something but blank, outside `taken`. */
function rest(text: string, taken: readonly { start: number; end: number }[]): [number, number][] {
  const ordered = [...taken].sort((a, b) => a.start - b.start);
  const out: [number, number][] = [];
  let at = 0;
  for (const piece of [...ordered, { start: text.length, end: text.length }]) {
    let start = at;
    let end = piece.start;
    while (start < end && /\s/.test(text.charAt(start))) start += 1;
    while (end > start && /\s/.test(text.charAt(end - 1))) end -= 1;
    if (end > start) out.push([start, end]);
    at = Math.max(at, piece.end);
  }
  return out;
}

/** The things a lead's builder placed, named as the window names them. */
export function leadPlaced(of: LeadPlaced): Placed {
  const homes: PlacedHome[] = [];
  const things: PlacedThing[] = [];
  const prompt = of.prompt;
  if (prompt !== undefined) {
    const messages = new Map<number, Message>();
    for (const [message, index] of prompt.at) messages.set(index, message);
    // Where each host message's text starts in the message the request carries (a tool's is marked).
    const base = new Map<number, number>();
    for (const [index, message] of messages) {
      homes.push({ message, part: "prompt" });
      const host = prompt.turn.texts[index] ?? "";
      const own = textOf(message);
      const at = own === host ? 0 : own.indexOf(host);
      if (at >= 0) base.set(index, at);
    }
    for (const slice of prompt.turn.slices) {
      if (slice.marker === "") continue;
      const byMessage = new Map<number, [number, number][]>();
      for (const span of slice.spans) {
        const at = base.get(span.message);
        if (at === undefined || span.end <= span.start) continue;
        const ranges = byMessage.get(span.message) ?? [];
        ranges.push([at + span.start, at + span.end]);
        byMessage.set(span.message, ranges);
      }
      const places = [...byMessage].flatMap(([index, ranges]) => {
        const message = messages.get(index);
        return message === undefined ? [] : [{ message, ranges }];
      });
      if (places.length > 0) things.push({ name: `prompt:${slice.marker}`, kind: "prompt", what: { slice: slice.kind }, places, piece: { part: "prompt", name: slice.kind } });
    }
    // Each entry that activated, where its text stands in a message of the prompt: as the host says the prompt carries it, else as it is read.
    for (const entry of prompt.lore) {
      const texts = [entry.carried, entry.text].map((text) => text?.trim() ?? "").filter((text) => text !== "");
      const found = texts.flatMap((sought) => [...messages.values()].flatMap((message) => {
        const at = textOf(message).indexOf(sought);
        return at < 0 ? [] : [{ message, ranges: [[at, at + sought.length] as const] }];
      }))[0];
      if (found !== undefined) things.push({ name: `lore:${entry.id}`, kind: "lore", what: { title: entry.title, id: entry.id, ...(entry.gist !== undefined ? { gist: entry.gist } : {}) }, places: [found], piece: { part: "prompt", name: "lore" } });
    }
  }
  if (of.carry !== undefined) {
    homes.push({ message: of.carry, part: "carry" });
    things.push({ name: "carry", kind: "carry", places: [{ message: of.carry, ranges: [[0, textOf(of.carry).length]] }] });
  }
  if (of.briefing !== undefined) {
    const { message, blocks } = of.briefing;
    const text = textOf(message);
    homes.push({ message, part: "briefing" });
    const sections = foundIn(text, blocks.map((block) => ({ name: block.name, text: block.text })));
    things.push(...sections.map((section) => ({ name: `briefing:${section.name}`, kind: "briefing" as const, places: [{ message, ranges: [[section.start, section.end] as const] }], piece: { part: "briefing" as const, name: section.name } })));
    const left = rest(text, sections);
    if (left.length > 0) things.push({ name: "briefing:rest", kind: "briefing", places: [{ message, ranges: left }] });
  }
  if (of.given !== undefined) things.push(...givenThings(of.given.message, of.given.found, homes, "given"));
  return { homes, things };
}

/**
 * An item handed by name, as the window takes it: its name as written and its text; the thing it is
 * (`thing`, a slice `at-hand:prompt:kind(<kind>)` gives; else `given:<its name without its marks>`),
 * with what its line says of it (`title`, and a slice's kind, `slice`); whether it is given at hand;
 * and, for an item handed to a standing session's stretch, the hash of its text.
 */
export interface HandedText extends NamedText {
  thing?: string;
  title?: string;
  slice?: string;
  atHand?: { changed?: true };
  /** Given at hand because it is past the door: the door's line that stands for it in place of the at-hand line (`PlacedThing.line`). */
  line?: string;
  hash?: string;
  /** What it gives adds to what was handed under its name before (`ContextBlock.adds`): a newer copy never takes the place of an earlier one. */
  adds?: true;
}

/** The items given by name in a message that holds them (a lead's given part, a sub-agent's brief, a stretch's input), each a thing of the window. */
export function givenThings(message: Message, found: readonly HandedText[], homes: PlacedHome[], part: "given" | "brief"): PlacedThing[] {
  homes.push({ message, part });
  const byName = new Map(found.map((item) => [item.name, item] as const));
  return foundIn(textOf(message), found).map((at) => {
    const item = byName.get(at.name);
    const name = item?.thing ?? `given:${marksOff(at.name)}`;
    const what = { ...(item?.slice !== undefined ? { slice: item.slice } : {}), ...(item?.title !== undefined ? { title: item.title } : {}) };
    return {
      name,
      kind: item?.thing !== undefined ? ("prompt" as const) : ("given" as const),
      ...(Object.keys(what).length > 0 ? { what } : {}),
      places: [{ message, ranges: [[at.start, at.end]] }],
      piece: { part: "given" as const, name: at.name },
      ...(item?.atHand !== undefined ? { atHand: item.atHand } : {}),
      ...(item?.atHand !== undefined && item.line !== undefined ? { line: item.line } : {}),
      ...(item?.hash !== undefined ? { hash: item.hash } : {}),
      ...(item?.adds === true ? { adds: true as const } : {}),
    };
  });
}

/** What a sub-agent's or a job's agent's builder placed: its brief, and the items given by name in it. */
export function briefPlaced(brief: Message, found: readonly HandedText[]): Placed {
  const homes: PlacedHome[] = [];
  const things = givenThings(brief, found, homes, "brief");
  return { homes, things };
}

/** A describer that tells a message an agent's window changed apart by what it still holds, and every other as `base` does. */
export function windowed(window: Window, base: DescribeMessage): DescribeMessage {
  return (message, made) => window.describe(message) ?? base(message, made);
}

/**
 * A window's kept file, as a seat in memory's window or an earlier build wrote it: what the window kept whole as it stood, and,
 * for an agent whose work can be gone back to a point (a turn's lead), the point it was written at
 * (`at`: how many whole answers the work held) and every point a copy was kept at along this work
 * (`points`), each copy the window as it stood at that point (`<session>@<point>.json` beside it).
 */
interface KeptFile extends KeptWindow {
  at?: number;
  points?: number[];
}

/** A window's kept file's text read back, where it is one. */
function keptFrom(text: string): KeptFile | undefined {
  try {
    const value = JSON.parse(text) as unknown;
    if (typeof value !== "object" || value === null || !Array.isArray((value as KeptWindow).things)) return undefined;
    return value as KeptFile;
  } catch {
    return undefined;
  }
}

/** What a point's copy of a kept file is named by, beside the file (`<session>@<point>.json`). */
function pointPath(path: string, point: number): string {
  return `${path.slice(0, -".json".length)}@${point}.json`;
}

export interface WindowsDeps {
  files: FilesPort;
  /** Where the run works: where its windows' files are, where its seat keeps nothing (and where an earlier build kept them). */
  scope: RunScope;
  places(): Promise<Places>;
  guidance: Pick<Guidance, "part">;
  trace: RunTrace;
  /** `limits.cachedWeight` and `limits.cacheWriteWeight`. */
  weights(): { cached: number; write: number };
  /** `tokens.pictureTokens`, as it stands. */
  pictureTokens(): number;
  /** Each write of a kept file, which the run's end waits for. */
  track(write: Promise<unknown>): void;
  log: Log;
  /** The run's shared windows, which every agent's window opens, lays out by the role they give it, and shows the changes of; none: none opens. */
  shared?: Pick<SharedWindows, "read" | "since" | "role">;
}

/** The windows of one run's agents, by the agent's handle. */
export class Windows {
  readonly #d: WindowsDeps;
  readonly #all = new Map<string, Window>();
  /** Each kept file's latest write, so a file's writes land in the order its window changed. */
  readonly #writes = new Map<string, Promise<void>>();
  #words: Promise<{ lines: Words; window: WindowWords }> | undefined;

  constructor(deps: WindowsDeps) {
    this.#d = deps;
  }

  /** The lines of the window's answers, and the words a window lays out its lines and messages in, read once a run. */
  words(): Promise<{ lines: Words; window: WindowWords }> {
    this.#words ??= Promise.all([this.#d.guidance.part(LINES_PART), this.#d.guidance.part(KEPT_PART), this.#d.guidance.part(CHANGED_PART)]).then(([part, kept, changed]) => {
      const said = lines(part);
      const layout = template(kept);
      const changes = template(changed);
      const line: Words = (name, fields) => said?.line(name, fields);
      return { lines: line, window: { line: (name, fields) => said?.line(name, fields), kept: (fields: JsonObject) => layout?.render(fields).text.trim(), changed: (fields: JsonObject) => changes?.render(fields).text.trim() } };
    });
    return this.#words;
  }

  /** An agent's window, where one was made for it this run. */
  of(agent: Pick<AgentRef, "id">): Window | undefined {
    return this.#all.get(agent.id);
  }

  /**
   * Makes an agent's window over what its builder placed. `kept`: what its conversation's record
   * kept of it, where the run goes on in a session it worked in before (a turn's run that goes on
   * with one that ended unfinished, as it stood at the point the run goes back to; a standing
   * session's stretch, as the stretch it starts from left it). What it keeps whole is held for its
   * run's point to take, which its loop keeps in its conversation's record. `files`: its seat keeps
   * nothing past its close (a seat in memory), so the window keeps what it keeps whole in its
   * session's kept file instead, written after each change, which a run that goes on in a session it
   * worked in before (`again`) reads, once every write of it made so far has landed. With `again`
   * and nothing kept in the record, that file is read too, as an earlier build wrote it. `upTo`: the
   * run goes back to that point of the agent's work, and the file is read as it stood there (the copy
   * kept at the latest point not past it, none where it had changed at none, with the sizes its
   * answers were first counted at). `point`: how many whole answers the agent's work holds now, for
   * an agent whose work can be gone back to: what each state it keeps is kept at, and, in a file,
   * each write where the window changed is kept as a copy at its point too.
   */
  async open(agent: AgentRef, made: { session: string; placed: Placed; ratio(): number; laidAt?: number; again?: boolean; upTo?: number; point?: () => number; kept?: KeptWindow; files?: boolean; rescue?: WindowDeps["rescue"]; pieces?: readonly PastPiece[]; plays?: boolean; thinkingCrosses?: boolean | null }): Promise<Window> {
    let kept: KeptFile | undefined = made.kept;
    // Source-bound windows always use the authenticated Pi state, including on
    // a memory seat. A legacy session file has no entry or branch proof.
    if (made.placed.check && made.again && !kept) throw new Error("unknown");
    const path = !made.placed.check && (made.files === true || (kept === undefined && made.again === true)) ? await this.#path(made.session) : undefined;
    if (path !== undefined && kept === undefined && made.again === true) {
      // A window opened again within the run that wrote it reads what it last kept, not a write still on its way.
      await this.#writes.get(path);
      kept = await this.#read(path);
      const { upTo } = made;
      if (kept !== undefined && upTo !== undefined && (kept.at ?? 0) > upTo) {
        const stood = (kept.points ?? []).filter((point) => point <= upTo);
        const last = stood.at(-1);
        // An answer's size is the one it was first counted at, whatever point it is read back at: a write that changed only sizes keeps no copy of its own.
        const sizes = kept.sizes;
        const copy = last === undefined ? undefined : await this.#read(pointPath(path, last));
        kept = copy === undefined ? (sizes !== undefined ? { things: [], sizes } : undefined) : { ...copy, points: stood, ...(sizes !== undefined || copy.sizes !== undefined ? { sizes: { ...sizes, ...copy.sizes } } : {}) };
      }
    }
    // The points of this work a copy was kept at, those past where the run went back to left out: a copy is read only along the work that kept it.
    const pointed = made.point === undefined ? undefined : { at: made.point, points: [...(kept?.points ?? [])] };
    const filed = made.files === true ? path : undefined;
    const window = new Window(
      {
        agent,
        checkSource: made.placed.check,
        sourceCopy: made.placed.copy,
        trace: this.#d.trace,
        ratio: () => made.ratio(),
        ...(made.laidAt !== undefined ? { laidAt: made.laidAt } : {}),
        ...(made.rescue !== undefined ? { rescue: made.rescue } : {}),
        ...(made.pieces !== undefined ? { pieces: made.pieces } : {}),
        ...(made.plays === true ? { plays: true as const } : {}),
        ...(made.thinkingCrosses !== undefined ? { thinkingCrosses: made.thinkingCrosses } : {}),
        weights: () => this.#d.weights(),
        pictureTokens: () => this.#d.pictureTokens(),
        words: async () => (await this.words()).window,
        ...(filed !== undefined ? { keep: (state: KeptWindow, sizesOnly?: boolean) => this.#keep(filed, state, pointed === undefined ? undefined : { at: pointed.at(), points: pointed.points }, sizesOnly === true) } : made.point !== undefined ? { at: made.point } : {}),
        ...(this.#d.shared !== undefined ? { shared: this.#d.shared } : {}),
        copied: (from, to) => {
          const block = placedAs(from);
          if (block !== undefined) placed(to, block);
        },
      },
      made.placed.homes,
      made.placed.things,
      kept,
    );
    this.#all.set(agent.id, window);
    return window;
  }

  /** A kept file read back, where it is there and is one. */
  async #read(path: string): Promise<KeptFile | undefined> {
    const read = await this.#d.files.read(this.#d.scope, path).catch(() => undefined);
    return read?.status === "read" ? keptFrom(read.text) : undefined;
  }

  async #path(session: string): Promise<string | undefined> {
    try {
      const places = await this.#d.places();
      return `${places.turn ?? places.session}${KEPT}${session.replace(/[^A-Za-z0-9._-]/g, "_")}.json`;
    } catch {
      return undefined;
    }
  }

  /**
   * Writes what a window of a seat in memory keeps whole, after its write before, the run's end
   * waiting for it; a write that fails is logged, and the window goes on. `point`: the point of the
   * agent's work it is written at, and the points copies were kept at before. Where the window
   * changed (`sizesOnly` false), it is kept as that point's copy too, which going back to the point
   * reads (`open`'s `upTo`), and the file names every point with a copy; where only the sizes of
   * answers come in changed, the file alone is written, a copy reading its sizes from it.
   */
  #keep(path: string, state: KeptWindow, point: { at: number; points: number[] } | undefined, sizesOnly: boolean): void {
    const writes: [string, string][] = [];
    if (point === undefined) writes.push([path, JSON.stringify(state)]);
    else if (sizesOnly) writes.push([path, JSON.stringify({ ...state, at: point.at, points: point.points })]);
    else {
      while (point.points.length > 0 && point.points.at(-1)! >= point.at) point.points.pop();
      point.points.push(point.at);
      writes.push([pointPath(path, point.at), JSON.stringify({ ...state, at: point.at })], [path, JSON.stringify({ ...state, at: point.at, points: point.points })]);
    }
    const failed = "What an agent let go of could not be kept whole; it comes back only while the run lasts.";
    let write = this.#writes.get(path) ?? Promise.resolve();
    for (const [to, text] of writes) {
      write = write.then(() =>
        this.#d.files.write(this.#d.scope, to, { op: "write", text }, "harness").then(
          (written) => {
            if (written.status !== "written") this.#d.log.warn(failed, { path: to, status: written.status });
          },
          (error: unknown) => this.#d.log.warn(failed, { path: to, error: error instanceof Error ? error.message : String(error) }),
        ),
      );
    }
    this.#writes.set(path, write);
    this.#d.track(write);
  }
}

/**
 * Computes `window.over`, `window.tell`, and `window.largest` rule facts (`4.51 (c)`) for an agent
 * given its current window tokens, its definition's resolved `sizes.tellTokens`, and its `Window`.
 */
export function windowOverFacts(
  tokens: number | undefined,
  tellTokens: number | null | undefined,
  window: Window | undefined,
): Pick<OwnFactValues, "window.over" | "window.tell" | "window.largest"> {
  if (tokens === undefined) return {};
  const tell = typeof tellTokens === "number" && tellTokens >= 0 ? tellTokens : undefined;
  const largest = window?.largest() ?? [];
  const over = tell !== undefined && tokens > tell ? 1 : 0;
  const largestValue: FactValue = {
    count: largest.length,
    names: largest.map((item) => item.name),
    fields: { ".": largest.map((item) => ({ name: item.name, tokens: item.tokens })) },
  };
  return {
    "window.over": {
      count: over,
      fields: {
        tokens,
        ...(tell !== undefined ? { tell } : {}),
        largest: largest.map((item) => ({ name: item.name, tokens: item.tokens })),
      },
    },
    ...(tell !== undefined ? { "window.tell": { count: tell } } : { "window.tell": { count: 0 } }),
    "window.largest": largestValue,
  };
}

/**
 * Formats inbox entries (`.prompts/inbox.md`), passing every attachment through `gate.attached`
 * (`4.51`: attachment door on words said to a session). Returns `undefined` if no attachment was
 * doored and `onlyIfDoored` is true; otherwise lays the message (registering doored attachments as
 * `atHand` items in `window` when `holds && window` are present so `bring_back` restores them whole).
 */
export async function doorInboxEntries(params: {
  entries: readonly InboxEntry[];
  inboxPart: PromptPart | undefined;
  gate: Pick<ToolGate, "attached">;
  window: Window | undefined;
  holds: boolean;
  laidAt?: number;
  timestamp: number;
  onlyIfDoored?: boolean;
}): Promise<Message | undefined> {
  const { entries, inboxPart, gate, window, holds, laidAt, timestamp, onlyIfDoored } = params;
  if (entries.length === 0) return undefined;
  const atHandWindow = holds && window !== undefined;
  const dooredItems: HandedText[] = [];
  let anyDoored = false;
  const processed: InboxEntry[] = await Promise.all(
    entries.map(async (entry) => {
      if (entry.attached.length === 0) return entry;
      const nextAttached = await Promise.all(
        entry.attached.map(async (att) => {
          const thingName = `given:${marksOff(att.name)}`;
          const line = await gate.attached?.(thingName, att.text, atHandWindow, laidAt);
          if (line === undefined) return att;
          anyDoored = true;
          if (atHandWindow) {
            dooredItems.push({ name: att.name, text: att.text, thing: thingName, atHand: {}, line });
            return att;
          }
          return { ...att, text: line };
        }),
      );
      return { ...entry, attached: nextAttached };
    }),
  );
  if (onlyIfDoored === true && !anyDoored) return undefined;
  const formatted = inboxText(inboxPart, processed).trimEnd();
  if (formatted === "") return undefined;
  const message = madeAs({ role: "user", content: [{ type: "text", text: formatted }], timestamp } as Message, "brief");
  if (!atHandWindow || dooredItems.length === 0) return message;
  const homes: PlacedHome[] = [];
  window.place(homes, givenThings(message, dooredItems, homes, "brief"));
  return await window.lay(message);
}
