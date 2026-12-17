// An agent's window (series 1.2's plan, its section 7.2): what its requests carry after its opening
// block, thing by thing, and what it lets go of, brings back and hands off. Its builder names the
// things it placed as text in the messages the agent starts from (a slice of the prompt, a lore
// entry, a section of the briefing, an item given by name, what the session carries); the results
// of its own calls are found in its work as they come (`call:<callId>`); a stretch of its own work is
// named by the calls it runs between (`work:<callId>..<callId>`). Its opening block and its tools
// are never among them, and neither is what it started from where that is another's work: a fork's
// window holds its brief and its own calls, and nothing of its caller's that stands before them.
//
// A change is asked for in a tool call and put in place at the agent's next request, through the
// run's point before it, every change asked since in one step, one after another on the request as
// it stands. A thing let go becomes a line that says what it was, its size and the call that brings
// it back, or the agent's own note in its place: inside the message that holds it, where it is text
// there; in place of its result, where it is a call's (its call's message stays, so no call is ever
// parted from its result); or one line in place of the whole stretch. Brought back, it is whole
// again where its line stands, what inside it stays let go still its line; where its place is gone
// (a handoff left it, a compaction summarized the work that held it), it comes after the agent's
// work so far, laid out with its name. A handoff puts one message in place of everything after the
// opening block: the agent's note and the things it keeps, whole; what the layout leaves out of them
// follows it, plain. Only the messages that change are put in place; the opening block is never
// touched. What the request then holds is described as the harness described it, less what is let
// go; what a change spared and what the next call writes again are counted, and told to the trace.
// The answer to the call that asks is worked out the same way, each change put in place on a copy
// of the agent's last request as the changes before it leave it, so it says what the trace is told.
//
// Where nothing is asked, the run's own point (compaction) is asked as before, and what it puts in
// place is followed: what it replaced in the run's fixed context (what the session carries, made
// afresh) is the thing in its new message; what its summary stands for is gone, and can be brought
// back. What was let go is kept whole for the harness to keep (`keep`), so that it comes back after a
// restart: a window made with what was kept puts the same changes in place at its first request,
// a handoff in place of the work up to the call that asked it, and what came after as it was.
//
// A shared window (`src/windows/`) is opened into the window (`open`): at the next request, one
// message after the agent's work lays it out, a thing `window:<name>` with a thing inside it for each
// part (`window:<name>/<part>`) and one for its conversation (`window:<name>#said`), each let go,
// brought back or kept by a handoff as any thing is. At each request after, what others changed in
// each window it holds open since it last looked (versions of parts, words said, members added and
// removed) goes after its work in one message. What it has seen of a window is the number of the
// window's newest change it was shown (the windows' own count, `SharedWindows.since`), kept with what
// it holds open (`KeptWindow.opened`), so a window made again from what was kept opens each again as
// it stands and shows only what changed after.
// Every word a model reads here comes from the words its builder gives (`.prompts/window.md`,
// `.prompts/window-kept.md`, `.prompts/window-changed.md`).
import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { ImageContent, Message, TextContent, ToolResultMessage } from "@earendil-works/pi-ai";
import type { AgentRef, JsonObject, JsonValue, RequestPartKind, SharedWindowView, TraceEvent, WindowItem } from "../contract";
import { refusedTokens } from "../model/failure";
import { messageText, promptTokens, refusedScale, scaledTokens, tokensOf } from "../model/tokens";
import type { MemberRole, SharedWindows, WindowAnswer, WindowChange, WindowLife } from "../windows/api";
import { laidOut, whoOf } from "../windows/kept";
import { madeAs, madeOf } from "./runner";
import type { RunTrace } from "./trace";
import { countRanges, type CopyCheck, type SourceCheck, type WindowPart, type WindowSource } from "./window-source";
import type { AnswerSize, Described, KeptHeld, PartSize, PendingRequest, RequestPoint, RequestSpan } from "./types";

/** What a thing of a window is. */
export type ThingKind = "prompt" | "lore" | "briefing" | "given" | "carry" | "call" | "work" | "window" | "piece" | "scene" | "thinking";

/**
 * One earlier piece of a standing session's work on the active path (4.51 (a)): its name
 * (`piece:<turn>`), turn id, optional scene id, stretch ids, active message span `[from, to)` in
 * the conversation's work at the start of the current stretch (undefined when summarized before
 * `view.head`), its original unedited messages (from Pi's entry log, so `bring_back` restores them
 * whole across restarts and compactions), its first message entry id (for the net's cut boundary),
 * and whether it was already summarized by compaction.
 */
export interface PastPiece {
  name: string;
  turn: string;
  scene?: string;
  stretchIds: string[];
  range?: [number, number];
  original: Message[];
  firstEntryId?: number;
  lastEntryId?: number;
  summarized?: true;
}

/** A message a builder placed, with the things it holds as text, each by its offsets into the message's text (its text parts, joined). */
export interface PlacedHome {
  message: Message;
  /** The part of a request it is (`call_started.parts`), and which, as the harness describes it. */
  part: RequestPartKind;
  name?: string;
}

/** A thing a builder placed as text: its name, what it is, and where its text stands. */
export interface PlacedThing {
  source?: WindowSource;
  name: string;
  kind: Exclude<ThingKind, "call" | "work">;
  /** What a line and the ledger say it is beside its name and size: the fields its words are filled with. */
  what?: JsonObject;
  /** Its stretches of text, each in a message of `PlacedHome`, in order. */
  places: { message: Message; ranges: readonly (readonly [number, number])[] }[];
  /** The part of a request it is by name, where the harness tells it apart (a slice of the prompt by its kind, a section of the briefing). */
  piece?: { part: RequestPartKind; name: string };
  /** Given at hand: placed let go, its line `.prompts/window.md`'s `at_hand` until it is brought back; `changed` where its text changed since the agent last held it. */
  atHand?: { changed?: true };
  /** For a thing given at hand because it is past the door (release 3.2.2's means, section 2.1): the line that stands for it in place of the at-hand line, its outline under it. */
  line?: string;
  /** An item handed to a standing session's stretch, by the hash of its text: what its window keeps of it while its work holds it is where it stands there, not its text. */
  hash?: string;
  /** A newer copy of an item the window holds already (a sub-agent continued after it changed): the copy before it leaves for the `replaced` line. */
  replaces?: true;
  /** What it gives adds to what was handed under its name before (`ContextBlock.adds`): a newer copy never takes the place of the one before, which stays a thing of its own, `earlier:<n>:<name>`. */
  adds?: true;
}

/** The words the window lays out its lines and messages in. */
export interface WindowWords {
  /** A line of `.prompts/window.md`, filled in; undefined where the file has none. */
  line(name: string, fields: JsonObject): string | undefined;
  /** The message that holds a note and things whole (`.prompts/window-kept.md`): a handoff's fresh window, or what came back where its place was gone; and a shared window opened into it (its `window` block). */
  kept(fields: JsonObject): string | undefined;
  /** What others changed in the shared windows it holds open since it last looked (`.prompts/window-changed.md`); none: nothing is said of it. */
  changed?(fields: JsonObject): string | undefined;
}

/**
 * What a window keeps whole for after a restart: each thing let go or gone, and each thing carried in
 * a message the window made (which the session's file does not keep), with its text, in the order
 * they came into the window; and the handoff made, where one was.
 */
export interface KeptWindow {
  things: KeptThing[];
  handoff?: { note: string; keep: string[]; after: string };
  /** The shared windows it holds open, each with the number of the window's newest change it was shown (`SharedWindows.since`). Absent in what a build before kept: none. */
  opened?: { name: string; seen: number }[];
  /** For each item whose copies add (`PlacedThing.adds`), by its name: the number the next copy to stop being the newest takes (`earlier:<n>:<name>`). Absent: none has. */
  earlier?: Record<string, number>;
  /** The size each answer still carried whole was counted at when it came into the window, by its thing's name: listed the same when the window is made again, whatever the ratio then. Absent in what a build before kept: each is counted afresh. */
  sizes?: Record<string, number>;
}

export interface KeptThing {
  source?: WindowSource;
  name: string;
  kind: ThingKind;
  what: JsonObject;
  /** Its text whole; absent for an item handed to a stretch that its work holds whole (`at`), where its text stands. */
  text?: string;
  tokens: number;
  since: number;
  /** `carried`: whole in a message the window made, a handoff's fresh window or what brought it back after the work. */
  state: "let_go" | "gone" | "carried";
  note?: string;
  left?: "handoff" | "summary";
  /** For a thing brought back after its place went: where its message stands in the work, after the results of the call `after`, or at the work's start. */
  back?: { after?: string };
  /** An item handed to a standing session's stretch: the hash of its text, as the team handed it. */
  hash?: string;
  /** Where such an item stands in its stretch's work, its text or its line: the message, by the hash of its whole text, and the stretch of its text, with the hash of what stands there. A later stretch's window finds it there. */
  at?: { message: string; start: number; end: number; hash: string };
  /** Given at hand and never brought back (`PlacedThing.atHand`). */
  atHand?: { changed?: true };
  /** The part of a request it is by name (`PlacedThing.piece`). */
  piece?: { part: RequestPartKind; name: string };
  /** Its text was kept and could not be read back (a damaged store): it stays listed, and cannot be brought back while the read fails. */
  unreadable?: true;
  /** For one unreadable: the hash its text is kept under, which every later kept window names again, so a later read of the store tries it again. */
  textHash?: string;
  /** Its copies add (`PlacedThing.adds`). */
  adds?: true;
  /** The door's line it stands as, let go by the rescue (`Thing.door`): after a restart its place is laid that line again, whether the work comes back holding the line or the answer whole. */
  door?: string;
  /** For a `thinking:<piece>` item: explicitly brought back by the session, so `sizes.thinkingCrosses: false` keeps it across the next piece boundary until let go again. */
  broughtBack?: true;
}

/** Token breakdown of one piece of work or the work currently under way (`4.51 (a)`). */
export interface WorkBreakdown {
  words: number;
  thinking: number;
  args: number;
  answers: number;
}

export interface WindowDeps {
  checkSource?: SourceCheck;
  sourceCopy?: CopyCheck;
  agent: AgentRef;
  trace: RunTrace;
  /** The characters to a token every size the window gives is counted at: its agent's connection's ratio (`model/ratio.ts`), else `tokens.charsPerToken`. */
  ratio(): number;
  /** The tokens a picture counts as in every size the window gives (`tokens.pictureTokens`), whatever the ratio. */
  pictureTokens(): number;
  /** The characters to a token what its builder placed is laid at: what its maker laid the things it handed at (`SessionHeader.laidAt`, as a session goes on). None: the ratio as it stands. */
  laidAt?: number;
  /** `limits.cachedWeight` and `limits.cacheWriteWeight`, as they stand. */
  weights(): { cached: number; write: number };
  words(): Promise<WindowWords>;
  /** Earlier pieces of a standing session's own work on the active path (`4.51 (a)`), oldest first. */
  pieces?: readonly PastPiece[];
  /** Whether this session plays a character (`plays` set): lists `scene:<scene>` groupings over its pieces. */
  plays?: boolean;
  /** `sizes.thinkingCrosses` from the definition: `false` omits previous pieces' thinking at the boundary into this piece while keeping them restorable as `thinking:<piece>`. */
  thinkingCrosses?: boolean | null;
  /** Where its run's seat keeps nothing past its close (a seat in memory): what to keep whole for after a restart, after each change put in place, at most once a request, kept by the deps themselves. `sizesOnly`: nothing changed since it was last kept but the sizes of answers come in (`KeptWindow.sizes`). None: the window holds it for its run's point to take (`RequestPoint.kept`), which its loop keeps in its conversation's record. */
  keep?(kept: KeptWindow, sizesOnly?: boolean): void;
  /** The point of the agent's work now, for an agent whose work can be gone back to (how many whole answers it holds): what the state it holds for its point is kept at. */
  at?(): number;
  /** A message the window put in place of one its builder placed: marks the copy as the original was marked (`requests.ts` `placed`). */
  copied?(from: Message, to: Message): void;
  /** The run's shared windows, which `open` opens into the window and whose changes it shows, each laid out by the role they give the agent. None: none opens. */
  shared?: Pick<SharedWindows, "read" | "since" | "role">;
  /**
   * The rescue (release 3.2.2's means, section 2.3): the line a call's answer is turned into when a
   * request would not fit its model, or was refused as too long (the door's, naming the file its
   * whole stands in), with that file; and what the agent is told of the answers so turned, each by
   * its name and its file. None: a request that would not fit is left to the run's own point.
   */
  rescue?: {
    /** The door's line for an answer: its text, its size as the request counts it (`size`, its pictures among it, and how many), and how far a provider's refusal counted past the harness's count (`scale`). */
    line(call: { callId: string; tool: string; args: JsonValue }, text: string, size: AnswerSize, scale: number): Promise<{ text: string; path: string } | undefined>;
    told(items: readonly { name: string; path: string }[]): Promise<string | undefined>;
  };
}

/** One row of the ledger: a thing, what it is, its size, its age in calls, and where it stands. */
export interface LedgerRow {
  name: string;
  kind: ThingKind;
  what: JsonObject;
  tokens: number;
  age: number;
  /** `at_hand`: given at hand and never brought back. */
  state: "carried" | "let_go" | "at_hand" | "gone" | "inside";
  note?: string;
  /** For a thing gone: a handoff left it, or a compaction summarized the work that held it. */
  left?: "handoff" | "summary";
  /** For a thing inside a thing let go, so that the request holds neither it nor its line: that thing, a stretch of work or the text that holds its own. */
  within?: string;
}

/** What an agent asks of its window in one call. */
export interface WindowAsk {
  letGo: { name: string; note?: string }[];
  bringBack: string[];
  handoff?: { note: string; keep: string[] };
}

/** Why a change asked for will not be put in place. */
export type Refusal = "unknown" | "already" | "not_let_go" | "inside" | "reversed" | "twice" | "unreadable";

/**
 * Each change asked: put in place at the next request, or why not. `tokens` is what the request
 * holds of the thing before the change (a thing brought back: what it comes back as; one brought
 * back after the work: its text whole), and `spared` what each later call is spared by the change
 * (less than 0 where it adds), each as the change puts it in place on the request as the changes
 * before it leave it, the size the trace's `window` record gives. `still`: what stays let go inside
 * a thing brought back, each its line there.
 */
export type ChangeOutcome =
  | { op: "let_go" | "bring_back"; name: string; ok: true; tokens: number; spared: number; note?: true; after?: true; still?: string[] }
  | { op: "let_go" | "bring_back"; name: string; ok: false; why: Refusal; within?: string };

/** What a call asked of its window comes to, from the agent's last request. */
export interface Asked {
  changes: ChangeOutcome[];
  handoff?: { keep: string[]; unknown: string[] };
  /** What every later call is spared, in tokens (less than 0 where it carries more), and at the cached weight. */
  spared: number;
  saved: number;
  /** What the next call writes to the cache again, from the first change on, in tokens, and at the write weight. */
  following: number;
  cost: number;
  /** Whether anything will be put in place. */
  queued: boolean;
}

/**
 * A change waiting for the next request; one made again after a restart is `quiet` (it was told when it was made), and a thing brought back after the work then goes `after` the results of the call its message stood after.
 * A shared window opened (`open`, as it was read, with the role it gave the agent and the newest change it was then shown) or closed; one held open before a restart (`reopen`), read again at the next request.
 */
type Change =
  | { op: "let_go"; name: string; note?: string; call?: string; quiet?: true }
  | { op: "bring_back"; name: string; quiet?: true; after?: string }
  | { op: "handoff"; note: string; keep: readonly string[]; after: string; text?: string; quiet?: true }
  | { op: "open"; name: string; view: SharedWindowView; role: MemberRole | undefined; seen: number; quiet?: true }
  | { op: "reopen"; name: string; seen: number }
  | { op: "close"; name: string; life: WindowLife };

/** A cut of a message's text: its stretch, and what stands there in its place. */
interface Cut {
  owner?: string;
  start: number;
  end: number;
  text: string;
}

/** A message holding things as text: as it was placed, and as the request carries it now. */
interface Home {
  placed: Message;
  current: Message;
  part: RequestPartKind;
  partName?: string;
  things: Thing[];
  /** A message of the window's own making: a handoff's fresh window (`handoff`), what brings a thing back after the work (`back`), or a shared window opened (`open`). Its builder placed every other. */
  made?: "handoff" | "back" | "open";
  /** Placed by its builder after the agent's work began (`place`): what stands after it is the agent's own work all the same. */
  later?: true;
  /** For what brings a thing back after the work: the call whose results it came after, none where it came first. */
  after?: string;
  /** For a shared window opened: its name. */
  window?: string;
  /** What turned its message as placed into the one its requests carry, where that is not placed itself: each line in its place, as it was made. Where a thing stands in what is sent is read from these, never from lines made again. */
  cuts?: Cut[];
  /** Cuts frozen into this home (an `at-hand:` item's line left in place when it is brought back whole after the work): kept whenever the message is remade, never undone. */
  frozen?: Cut[];
}

interface Place {
  home: Home;
  ranges: readonly (readonly [number, number])[];
}

interface Thing {
  source?: WindowSource;
  name: string;
  kind: ThingKind;
  what: JsonObject;
  /** The calls the agent had made when it came into the window: its age counts from here. */
  since: number;
  /** Its text whole, as it came into the window, and its size. */
  text: string;
  tokens: number;
  state: "carried" | "let_go" | "gone";
  note?: string;
  left?: "handoff" | "summary";
  /** Where its text stands, where it stands as text in a message (a thing placed, one kept by a handoff, one brought back after its place went). */
  places?: Place[];
  piece?: { part: RequestPartKind; name: string };
  /** The thing its text stands inside, in the same message (a lore entry in its slice of the prompt). */
  outer?: Thing;
  /** A call's result: the call, its tool, its result as it came, and the result that stands in its place while it is let go. */
  call?: { id: string; tool: string; result: Message; line?: Message };
  /** A stretch of work: the calls it runs between, the messages it held when let go, and the message that stands in their place. */
  work?: { first: string; last: string; original: Message[]; line?: Message };
  /** Given at hand and never brought back. */
  atHand?: { changed?: true };
  /** The door's line that stands for it while it is let go, in place of the window's own: one given at hand past the door (`PlacedThing.line`), or a call's answer the rescue turned into its line. */
  door?: string;
  /** An item handed to a standing session's stretch, by the hash of its text (`PlacedThing.hash`). */
  hash?: string;
  /** Its text was kept and could not be read back (`KeptThing.unreadable`): its `text` is what stands for it, and it is not brought back. */
  unreadable?: true;
  /** For one unreadable: the hash its text is kept under (`KeptThing.textHash`), kept again with it. */
  textHash?: string;
  /** Its copies add (`PlacedThing.adds`). */
  adds?: true;
  /** One earlier piece of a standing session's own work (`piece:<turn>`). */
  pieceRef?: { turn: string; scene?: string; stretchIds: string[]; original: Message[]; firstEntryId?: number; lastEntryId?: number; range?: [number, number]; line?: Message; activeMessages?: Message[] };
  /** All pieces of one scene for a played character (`scene:<scene>`). */
  sceneRef?: { scene: string; pieceNames: string[]; line?: Message };
  /** The thinking blocks of one earlier piece (`thinking:<turn>`). */
  thinkingRef?: { pieceName: string; turn: string; broughtBack?: true };
}

/** The request being changed, its fixed context and its own work apart. */
interface Scene {
  fixed: Message[];
  work: Message[];
}

/** What one change put in place: its action as the trace names it, the thing, and its tokens less on each later call. */
interface Done {
  action: "let_go" | "note" | "restore" | "handoff" | "replaced" | "rescued";
  items: WindowItem[];
  spared: number;
  quiet: boolean;
}

/** A message's text as the window's offsets count it: its text parts, joined with nothing between them. */
export function textOf(message: Message): string {
  const m = message as Message;
  if (typeof m.content === "string") return m.content;
  let text = "";
  for (const part of m.content) if (part.type === "text") text += part.text;
  return text;
}

/** `text` with each cut that falls in it, where it begins at `at` in its message's text: the cut's own text where the cut begins, nothing for the rest of it. */
function cutText(text: string, at: number, cuts: readonly Cut[]): string {
  let out = "";
  let from = 0;
  for (const cut of cuts) {
    const start = cut.start - at;
    const end = cut.end - at;
    if (end <= 0 || start >= text.length || (start === end && start < 0)) continue;
    out += text.slice(from, Math.max(start, from));
    if (start >= 0) out += cut.text;
    from = Math.max(from, Math.min(end, text.length));
  }
  return out + text.slice(from);
}

/** A copy of `message` with each cut put in its text (cuts in order); its pictures, calls and every other part as they were. */
function cutMessage(message: Message, cuts: readonly Cut[]): Message {
  const m = message as Message;
  if (typeof m.content === "string") return { ...m, content: cutText(m.content, 0, cuts) } as Message;
  let at = 0;
  const content = (m.content as readonly (TextContent | ImageContent | { type: string })[]).map((part) => {
    if (part.type !== "text") return part;
    const text = (part as TextContent).text;
    const edited = { ...part, text: cutText(text, at, cuts) };
    at += text.length;
    return edited;
  });
  return { ...m, content } as Message;
}

/** The ids of the calls an assistant message makes. */
function callIds(message: Message | undefined): string[] {
  const m = message as Message | undefined;
  if (m?.role !== "assistant") return [];
  return m.content.flatMap((part) => (part.type === "toolCall" ? [part.id] : []));
}

/** Where a call stands in `work`: from the message that makes it through the last result of that message's calls; undefined where it is not there. */
function groupOf(work: readonly Message[], id: string): [number, number] | undefined {
  const at = work.findIndex((message) => callIds(message).includes(id));
  if (at < 0) return undefined;
  const ids = new Set(callIds(work[at]));
  let end = at;
  work.forEach((message, index) => {
    if (index > at && message.role === "toolResult" && ids.has(message.toolCallId)) end = Math.max(end, index);
  });
  return [at, end];
}

/** Where a call's result stands in `work`, or -1. */
function resultAt(work: readonly Message[], id: string): number {
  return work.findIndex((message) => message.role === "toolResult" && message.toolCallId === id);
}

/** The arguments a call was made with, as the message that made it holds them; none where `work` holds no such call. */
function argumentsOf(work: readonly Message[], id: string): JsonValue {
  for (const message of work) {
    if (message.role !== "assistant") continue;
    for (const part of message.content) if (part.type === "toolCall" && part.id === id) return part.arguments as JsonValue;
  }
  return {};
}

/** The stretch of `old` that `now` differs in, between what both begin and end with (the very same messages): the span that puts `now`'s in its place, at `offset`. In an agent's own work (`whole`), widened until it holds every call it holds with its results. */
function differ(old: readonly Message[], now: readonly Message[], offset: number, whole: boolean): RequestSpan | undefined {
  let head = 0;
  while (head < old.length && head < now.length && old[head] === now[head]) head += 1;
  if (head === old.length && head === now.length) return undefined;
  let tail = 0;
  while (tail < old.length - head && tail < now.length - head && old[old.length - 1 - tail] === now[now.length - 1 - tail]) tail += 1;
  if (whole) {
    for (let moved = true; moved; ) {
      moved = false;
      for (const messages of [old, now]) {
        const end = messages.length - tail;
        const ids = new Set(messages.slice(head, end).flatMap(callIds));
        for (let index = end; index < messages.length; index++) {
          const message = messages[index];
          if (message?.role === "toolResult" && ids.has(message.toolCallId) && messages.length - (index + 1) < tail) {
            tail = messages.length - (index + 1);
            moved = true;
          }
        }
        for (let index = head; index < end; index++) {
          const message = messages[index];
          if (message?.role !== "toolResult" || ids.has(message.toolCallId)) continue;
          const call = messages.findIndex((other, at) => at < head && callIds(other).includes(message.toolCallId));
          if (call >= 0 && call < head) {
            head = call;
            moved = true;
          }
        }
      }
    }
  }
  return { from: offset + head, to: offset + old.length - tail, messages: now.slice(head, now.length - tail) };
}

/** `request` with `spans` put in place as the runner puts them, its fixed context longer or shorter by what a span in it puts there, and its size by the change, as `tokens` counts messages. */
function spliced(request: PendingRequest, spans: readonly RequestSpan[], tokens: (messages: readonly Message[]) => number): PendingRequest {
  const messages = [...request.messages];
  let to = request.context.to;
  for (const span of [...spans].sort((a, b) => b.from - a.from)) {
    messages.splice(span.from, span.to - span.from, ...span.messages);
    if (span.to <= request.context.to) to += span.messages.length - (span.to - span.from);
  }
  return { ...request, messages, context: { from: request.context.from, to }, tokens: request.tokens + tokens(messages) - tokens(request.messages) };
}

/** A stretch of work's text as a thing's text: what each of its messages says, one after another. */
function stretchText(messages: readonly Message[]): string {
  return messages
    .map((message) => messageText(message as Message).trim())
    .filter((text) => text !== "")
    .join("\n\n");
}

/** Token breakdown of a piece of work or the work under way: assistant text, thinking, tool-call arguments, and tool answers, at `ratio` / `pictureTokens`. */
function breakdownOf(messages: readonly Message[], ratio: number, pictureTokens: number): WorkBreakdown {
  let words = 0;
  let thinking = 0;
  let args = 0;
  let answers = 0;
  for (const m of messages) {
    if (m.role === "assistant") {
      for (const part of m.content) {
        if (part.type === "text") words += tokensOf(part.text, ratio);
        else if (part.type === "thinking") thinking += tokensOf(part.thinking, ratio);
        else if (part.type === "toolCall") args += tokensOf(`${part.name} ${JSON.stringify(part.arguments ?? {})}`, ratio);
      }
    } else if (m.role === "toolResult") {
      answers += promptTokens([m], ratio, pictureTokens);
    }
  }
  return { words, thinking, args, answers };
}

/** All thinking blocks in `messages`, joined as text. */
function thinkingTextOf(messages: readonly Message[]): string {
  const parts: string[] = [];
  for (const m of messages) {
    if (m.role !== "assistant") continue;
    for (const part of m.content) {
      if (part.type === "thinking" && part.thinking.trim() !== "") parts.push(part.thinking);
    }
  }
  return parts.join("\n\n");
}

/** Whether any assistant message in `messages` carries a thinking block. */
function hasThinking(messages: readonly Message[]): boolean {
  return messages.some((m) => m.role === "assistant" && m.content.some((part) => part.type === "thinking"));
}

/** Copy of an assistant message with its thinking blocks removed (non-assistant or already stripped returned unchanged). */
function stripThinking(message: Message): Message {
  if (message.role !== "assistant") return message;
  if (!message.content.some((part) => part.type === "thinking")) return message;
  const kept = message.content.filter((part) => part.type !== "thinking");
  return { ...message, content: kept.length > 0 ? kept : [{ type: "text", text: "" }] } as Message;
}

/** Positive 1-based call index pattern for `work:<first>..<last>` call numbers (`4.51 (a)`). */
const CALL_NUMBER = /^[1-9]\d*$/;

/** A `work:` name's two calls, where it is one. */
function stretchOf(name: string): { first: string; last: string } | undefined {
  const found = /^work:(.+?)\.\.(.+)$/.exec(name.trim());
  return found?.[1] === undefined || found[2] === undefined ? undefined : { first: found[1].trim(), last: found[2].trim() };
}

/** Puts `saved`'s fields back on `target` as they were when it was copied: a field set since goes. */
function refill<T extends object>(target: T, saved: T): void {
  for (const key of Object.keys(target)) if (!Object.hasOwn(saved, key)) delete (target as Record<string, unknown>)[key];
  Object.assign(target, saved);
}

/** Where `sought` stands in `text` overlapping none of `taken`: the first such place from `from` on, else the first before it; -1 where there is none. */
function placeIn(text: string, sought: string, from: number, taken: readonly (readonly [number, number])[]): number {
  for (const start of [from, 0]) {
    for (let at = text.indexOf(sought, start); at >= 0; at = text.indexOf(sought, at + 1)) {
      if (!taken.some(([s, e]) => at < e && at + sought.length > s)) return at;
    }
  }
  return -1;
}

/** What a thing whose kept text could not be read carries from what was kept: that it is unreadable, and the hash its text is kept under, so the next read of the store tries it again. */
function unreadableOf(saved: Pick<KeptThing, "unreadable" | "textHash">): Pick<Thing, "unreadable" | "textHash"> {
  return saved.unreadable === true ? { unreadable: true, ...(saved.textHash !== undefined ? { textHash: saved.textHash } : {}) } : {};
}

/** A copy of an item whose copies add that a newer one followed: its number and the item's name. */
const EARLIER = /^earlier:(\d+):(.+)$/;

/** The hash a window keeps a stretch of text by, to know it again where it stands. */
function hashOf(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/**
 * Where the stretch `start` to `end` of a text stands once `cuts` (in start order) are put
 * in it: moved by what each cut before it took away or added; where it is a cut's own stretch, where
 * that cut's text stands. Undefined where a cut covers part of it.
 */
function movedBy(cuts: readonly Cut[], start: number, end: number): [number, number] | undefined {
  let shift = 0;
  let consumed = 0;
  for (const cut of cuts) {
    if (cut.start === start && cut.end === end) return [start + shift, start + shift + cut.text.length];
    if (cut.end <= start) {
      shift += cut.text.length - Math.max(0, cut.end - Math.max(consumed, cut.start));
      consumed = Math.max(consumed, cut.end);
      continue;
    }
    if (cut.start >= end) break;
    return undefined;
  }
  return [start + shift, end + shift];
}

export class Window {
  readonly #d: WindowDeps;
  readonly #accepted = new Map<Thing, NonNullable<WindowPart["accepted"]>>();
  readonly #things = new Map<string, Thing>();
  readonly #homes: Home[] = [];
  /** The changes asked since the last request, put in place at the next one. */
  #queued: Change[] = [];
  /** The agent's last request as the window was shown it. */
  #last: PendingRequest | undefined;
  /** The run's own point, asked where nothing of the window's is to be put in place. */
  #inner: RequestPoint | undefined;
  /** The handoff made, and the call it was asked in: what a run that goes on after a restart puts in place again first. */
  #handedAfter: KeptWindow["handoff"];
  /** Other names of things (`reply:<part>`), each with the thing it names now. */
  readonly #aliases = new Map<string, string>();
  /** By a thing's own name: the other name it goes by now, where it does, and what its ledger row and line say beside its own. */
  readonly #named = new Map<string, { alias?: string; what: () => JsonObject }>();
  /** The shared windows it holds open, each with the number of the window's newest change it was shown and its life. */
  readonly #opened = new Map<string, { seen: number; life: WindowLife }>();
  /** Whether what it was shown of a window moved since its window was last kept. */
  #seenMoved = false;
  /** Whether an answer came into it and was counted since it was last kept: its size is kept at the request it came in. */
  #sized = false;
  /** The sizes the answers it carried whole were counted at, by their things' names, as a window made again was given them: each taken as its answer comes in again. */
  readonly #sizes = new Map<string, number>();
  /**
   * Each call's result it let go before it was made again (a restart, a later stretch of a standing
   * session), by its thing's name, with what was kept of it: where the work it goes on from holds
   * the result's line already, the thing is let go there, its text and size as kept, and comes back
   * whole from what was kept.
   */
  readonly #restored = new Map<string, KeptThing>();
  /** The items handed to earlier stretches of a standing session that its window kept where they stand in the work, to find there at its first request. */
  #pending: KeptThing[] = [];
  /** The things brought back after the work that the window was made again with, each kept with where its message stood: found in the work at the first request. */
  #backs: KeptThing[] = [];
  /** For each item whose copies add, the number the next copy to stop being the newest takes: given once, never again for that name. */
  readonly #earlierNext = new Map<string, number>();
  /** Messages a copy let go in took its `earlier:` name in since the last request: made again at the next, its line naming it so. */
  readonly #renamed = new Set<Home>();
  /** The copies of items handed again whose newer copy was placed since the last request: each leaves for the `replaced` line at the next. */
  #replacing: Thing[] = [];
  /** Whether it was made from what was kept and has not kept itself since: its first request keeps it, so a later stretch goes on from it whatever this one changes. */
  #unkept = false;
  /** What it kept since its run's point last took it, where its deps keep nothing themselves (`#keep`). */
  #toKeep: KeptHeld | undefined;
  /** The characters to a token what its builder placed is laid at (`WindowDeps.laidAt`). */
  readonly #laidAt: number;
  /** The words its lines are made of, once read: what says where a thing's line stands in a message, for what is kept. */
  #words: WindowWords | undefined;
  /** Saved state from `KeptWindow` for `piece:`, `scene:`, and `thinking:` things, reconciled against Pi's `view.contributions` at the first `check()`. */
  readonly #restoredPast = new Map<string, KeptThing>();
  /** Whether past pieces (`piece:`, `scene:`, `thinking:`) have been bound to `scene.work` on this stretch's first `check()`. */
  #pastBound = false;

  constructor(deps: WindowDeps, homes: readonly PlacedHome[], things: readonly PlacedThing[], kept?: KeptWindow) {
    this.#d = deps;
    this.#laidAt = deps.laidAt ?? deps.ratio();
    this.#placeAll(homes, things, 0, false);
    if (deps.pieces !== undefined && deps.pieces.length > 0) this.#initPieces(deps.pieces, deps.plays === true);
    if (kept !== undefined) {
      this.#unkept = true;
      this.#restore(kept);
    }
  }

  /** Registers earlier pieces (`piece:<turn>`), their thinking (`thinking:<turn>`), and (when `plays`) scene groupings (`scene:<scene>`). */
  #initPieces(pieces: readonly PastPiece[], plays: boolean): void {
    const ratio = this.#d.ratio();
    const pictureTokens = this.#d.pictureTokens();
    const byScene = new Map<string, PastPiece[]>();
    for (const past of pieces) {
      const breakdown = breakdownOf(past.original, ratio, pictureTokens);
      const tokens = this.#tokens(past.original, ratio);
      const text = stretchText(past.original);
      const pieceThing: Thing = {
        name: past.name,
        kind: "piece",
        what: { turn: past.turn, ...(past.scene !== undefined ? { scene: past.scene } : {}), ...breakdown },
        since: 0,
        text,
        tokens,
        state: past.summarized === true ? "gone" : "carried",
        ...(past.summarized === true ? { left: "summary" as const } : {}),
        pieceRef: {
          turn: past.turn,
          ...(past.scene !== undefined ? { scene: past.scene } : {}),
          stretchIds: [...past.stretchIds],
          original: past.original,
          ...(past.firstEntryId !== undefined ? { firstEntryId: past.firstEntryId } : {}),
          ...(past.lastEntryId !== undefined ? { lastEntryId: past.lastEntryId } : {}),
          ...(past.range !== undefined ? { range: past.range } : {}),
        },
      };
      this.#things.set(pieceThing.name, pieceThing);
      if (breakdown.thinking > 0) {
        const thinkingName = past.name.startsWith("piece:") ? `thinking:${past.name.slice("piece:".length)}` : `thinking:${past.turn}`;
        const thinkingThing: Thing = {
          name: thinkingName,
          kind: "thinking",
          what: { piece: past.name },
          since: 0,
          text: thinkingTextOf(past.original),
          tokens: breakdown.thinking,
          state: past.summarized === true ? "gone" : "carried",
          ...(past.summarized === true ? { left: "summary" as const } : {}),
          thinkingRef: { pieceName: past.name, turn: past.turn },
        };
        this.#things.set(thinkingThing.name, thinkingThing);
      }
      if (plays && past.scene !== undefined) {
        const list = byScene.get(past.scene) ?? [];
        list.push(past);
        byScene.set(past.scene, list);
      }
    }
    for (const [scene, group] of byScene) {
      const members = group.map((p) => this.#things.get(p.name)).filter((t): t is Thing => t !== undefined);
      if (members.length === 0) continue;
      const tokens = members.reduce((sum, t) => sum + t.tokens, 0);
      const allSummarized = group.every((p) => p.summarized === true);
      const sceneThing: Thing = {
        name: `scene:${scene}`,
        kind: "scene",
        what: { scene, pieces: members.length, ...(members.length === 1 ? { one: true } : {}) },
        since: 0,
        text: members.map((t) => t.text).filter((t) => t !== "").join("\n\n"),
        tokens,
        state: allSummarized ? "gone" : "carried",
        ...(allSummarized ? { left: "summary" as const } : {}),
        sceneRef: { scene, pieceNames: members.map((t) => t.name) },
      };
      this.#things.set(sceneThing.name, sceneThing);
    }
  }

  /**
   * Opens a shared window into the window at the next request, as it stands now, read as the agent
   * may read it: what it read, or why it may not. A window it holds open already is laid out again
   * as it stands, in place of what held it.
   */
  async open(name: string): Promise<WindowAnswer> {
    const shared = this.#d.shared;
    if (shared === undefined) return { refused: "no_window", window: name };
    const read = await shared.read(this.#d.agent, name);
    if (!("ok" in read)) return read;
    const seen = Math.max(0, ...(await shared.since(name, 0)).map((change) => change.to));
    this.#queued = this.#queued.filter((change) => !((change.op === "open" || change.op === "reopen" || change.op === "close") && change.name === name));
    this.#queued.push({ op: "open", name, view: read.ok, role: shared.role(this.#d.agent, name), seen });
    return read;
  }

  /** Closes a shared window it holds open, at the next request: what held it leaves the window. False where it holds none of that name open. */
  close(name: string): boolean {
    const open = this.#opened.get(name);
    if (open === undefined && !this.#queued.some((change) => (change.op === "open" || change.op === "reopen") && change.name === name)) return false;
    this.#queued = this.#queued.filter((change) => !((change.op === "open" || change.op === "reopen" || change.op === "close") && change.name === name));
    if (open !== undefined) this.#queued.push({ op: "close", name, life: open.life });
    return true;
  }

  /**
   * Messages its builder placed after the agent's work began (what a later stretch of the turn's
   * writer is given by name), with the things each holds: things of the window from the call they
   * came at, as those placed first are. The agent's own work is what stands after the first ones.
   */
  place(homes: readonly PlacedHome[], things: readonly PlacedThing[]): void {
    this.#placeAll(homes, things, this.#last?.call ?? 0, true);
  }

  /**
   * A message its builder placed, as the agent is first laid it: each thing in it given at hand its
   * at-hand line. Where it holds items handed to a stretch, what the window keeps is kept now, so the
   * session's next stretch finds them whatever this one does.
   */
  async lay(message: Message): Promise<Message> {
    const home = this.#homes.find((candidate) => candidate.placed === message);
    if (home === undefined) return message;
    const words = await this.#d.words();
    this.#words = words;
    this.#checkSources();
    this.#remade(home, words);
    if (home.things.some((thing) => thing.hash !== undefined)) this.#keep(this.kept());
    return home.current;
  }

  /** Lay the authenticated opening once, before the first request and its measurements. */
  async layOpening(messages: readonly Message[]): Promise<Message[]> {
    const words = await this.#d.words();
    this.#words = words;
    this.#checkSources();
    const laid = [...messages];
    for (const home of this.#homes) {
      if (!home.things.some(t => t.source)) continue;
      const index = messages.indexOf(home.placed);
      if (index < 0 || messages.lastIndexOf(home.placed) !== index || home.cuts) throw new Error("unknown");
      laid[index] = this.#remade(home, words);
    }
    // During replay the accepted state includes work the first check has yet to rebind.
    if (!this.#unkept) this.#keep(this.kept());
    return laid;
  }

  #checkSource(source: WindowSource, text: string, name: string): void {
    if (source.name !== name || !text.isWellFormed() || hashOf(text) !== source.material.source.digest ||
      this.#d.checkSource?.(source) !== true) throw new Error("stale");
  }

  #checkSources(): void {
    if (!this.#d.checkSource) return;
    for (const thing of this.#things.values()) {
      if (thing.source && (!this.#d.checkSource(thing.source) || (thing.source.whole && thing.state !== "carried" && !this.#unkept))) throw new Error("stale");
    }
    for (const saved of this.#backs) {
      if (saved.source && !this.#d.checkSource(saved.source)) throw new Error("stale");
    }
  }

  /** Positions in the window's projection only. The request hook still matches the actual Pi entries. */
  sourceParts(): WindowPart[] {
    this.#checkSources();
    const parts = new Map<string, WindowPart>();
    const texts = new Map<Message, string>();
    const slice = (message: Message, from: number, to: number) => {
      let text = texts.get(message);
      if (text === undefined) {
        text = textOf(message);
        texts.set(message, text);
      }
      return text.slice(from, to);
    };
    const active = this.#last && new Set(this.#last.messages);
    for (const thing of this.#things.values()) {
      if (!thing.source) continue;
      const { name, source, text } = thing;
      const accepted = this.#accepted.get(thing);
      const visible: WindowPart["visible"] = [];
      const part: WindowPart = { name, source, text, visible, ...(accepted ? { accepted } : {}) };
      parts.set(name, part);
      if (thing.state !== "carried") continue;
      let next = 0;
      for (const { home, ranges } of thing.places ?? []) {
        for (const [start, end] of ranges) {
          // A substitution is never the original, even with identical bytes.
          if (home.cuts?.some(cut => cut.start < end && cut.end > start)) throw new Error("stale");
          const at = movedBy(home.cuts ?? [], start, end);
          if (!at) throw new Error("unknown");
          // #placeAll normalizes disjoint ranges with two LF characters.
          // The separator belongs to the source, never to the projected framing.
          if (next) {
            if (text.slice(next, next + 2) !== "\n\n") throw new Error("stale");
            next += 2;
          }
          const sourceSpan = { from: next, to: next + end - start };
          if (at[1] - at[0] !== end - start || slice(home.current, ...at) !== text.slice(next, sourceSpan.to)) throw new Error("stale");
          next = sourceSpan.to;
          if (!active || active.has(home.current)) visible.push({ message: home.current, span: { from: at[0], to: at[1] }, pointer: false, sourceSpan });
          else part.omitted = (part.omitted ?? 0) + 1;
        }
      }
      if (next !== text.length) throw new Error("stale");
    }
    // Frozen pointers survive bringing a separate copy back after the work.
    for (const home of this.#homes) {
      if (!home.cuts || active && !active.has(home.current)) continue;
      let consumed = 0;
      let sent = 0;
      for (const cut of home.cuts ?? []) {
        sent += Math.max(0, cut.start - consumed);
        const part = cut.owner && parts.get(cut.owner);
        const to = sent + cut.text.length;
        if (part && sent < to) {
          if (slice(home.current, sent, to) !== cut.text) throw new Error("stale");
          part.visible.push({ message: home.current, span: { from: sent, to }, pointer: true });
        }
        sent = to;
        consumed = Math.max(consumed, cut.end);
      }
    }
    return [...parts.values()];
  }

  #placeAll(homes: readonly PlacedHome[], things: readonly PlacedThing[], since: number, later: boolean): void {
    const added = homes.map((placed): Home => ({ placed: placed.message, current: placed.message, part: placed.part, ...(placed.name !== undefined ? { partName: placed.name } : {}), things: [], ...(later ? { later: true as const } : {}) }));
    const byMessage = new Map<Message, Home>();
    for (const home of added) {
      if (!byMessage.has(home.placed)) byMessage.set(home.placed, home);
      else if (this.#d.checkSource) throw new Error("conflict");
    }
    this.#homes.push(...added);
    for (const declared of things) {
      const source = declared.source;
      if (source) {
        // Preserve the producer's coordinates, even when two fields are byte-identical.
        let i = 0;
        for (const place of declared.places) {
          for (const [from, to] of place.ranges) {
            const range = source.ranges[i++];
            if (!range || added[range.message]?.placed !== place.message || from !== range.from || to !== range.to) throw new Error("stale");
          }
        }
        if (!i || i !== source.ranges.length || !!source.whole === !!declared.atHand ||
          (source.material.mode === "required" && !source.whole)) throw new Error("unknown");
      }
      // An item handed to a stretch again takes the name of an older copy gone from the window; a name the window holds otherwise is that thing.
      // One that takes the place of the copy before it (`replaces`) leaves that copy for the `replaced` line at the next request.
      const held = this.#things.get(declared.name);
      if (held && (declared.source || held.source)) throw new Error("conflict");
      // One whose copies add keeps the copy before it, under an `earlier:` name of its own.
      const earlier = held !== undefined && declared.adds === true && (declared.replaces === true || declared.hash !== undefined);
      const replaces = held !== undefined && !earlier && declared.replaces === true && held.state !== "gone";
      if (held !== undefined && !replaces && !earlier && !(declared.hash !== undefined && held.state === "gone")) continue;
      if (held !== undefined) this.#things.delete(declared.name);
      if (replaces) this.#replacing.push(held);
      if (earlier) this.#earlier(held);
      const places = declared.places.flatMap((place) => {
        const home = byMessage.get(place.message);
        return home === undefined || place.ranges.length === 0 ? [] : [{ home, ranges: place.ranges }];
      });
      if (places.length === 0) continue;
      const text = places
        .flatMap((place) => place.ranges.map(([start, end]) => textOf(place.home.placed).slice(start, end)))
        .join("\n\n");
      // One given at hand is let go from the first, its line the at-hand line, or the door's where it came past the door.
      const thing: Thing = { name: declared.name, kind: declared.kind, what: declared.what ?? {}, since, text, tokens: tokensOf(text, later ? this.#d.ratio() : this.#laidAt), state: declared.atHand !== undefined ? "let_go" : "carried", places, ...(declared.piece !== undefined ? { piece: declared.piece } : {}), ...(declared.atHand !== undefined ? { atHand: declared.atHand } : {}), ...(declared.atHand !== undefined && declared.line !== undefined ? { door: declared.line } : {}), ...(declared.hash !== undefined ? { hash: declared.hash } : {}), ...(declared.adds === true ? { adds: true as const } : {}) };
      if (declared.source) {
        this.#checkSource(declared.source, text, declared.name);
        thing.source = declared.source;
        if (declared.atHand && declared.source.prior) thing.note = declared.source.prior.text;
      }
      this.#things.set(thing.name, thing);
      for (const place of places) place.home.things.push(thing);
    }
    // A thing whose text stands inside another's, in the same message, goes with it: it is let go
    // with it, and its own size counts in it. Of two with the very same text, the later one is inside.
    for (const home of added) {
      if (home.things.some(t => !t.source)) {
        if (home.things.some(t => t.source)) throw new Error("conflict");
        if (this.#d.checkSource && ["prompt", "briefing", "carry"].includes(home.part)) throw new Error("unknown");
      }
      home.things.forEach((thing, index) => {
        // Exact opening parts are independent even where their spans overlap.
        if (thing.source) return;
        const own = this.#rangesIn(thing, home);
        const same = (start: number, end: number): boolean => own.every(([s, e]) => s === start && e === end);
        thing.outer ??= home.things.find((other, at) => other !== thing && this.#rangesIn(other, home).some(([start, end]) => own.every(([s, e]) => start <= s && e <= end) && (at < index || !same(start, end))));
      });
    }
  }

  /**
   * Gives a thing of the window another name (`reply:<part>`: the newest answer that holds a part of
   * the reply's draft whole), by which every change, its line and its ledger row go from now on, and
   * what its row and line say beside what it is; the thing that bore the name before goes by its own
   * name again, and says `earlier` beside what it is. A thing not yet in the window (an answer before
   * the next request) takes the name when it comes.
   */
  name(alias: string, target: string, what: () => JsonObject, earlier: JsonObject): void {
    if (this.#things.get(alias)?.source || this.#things.get(target)?.source) return;
    const before = this.#aliases.get(alias);
    if (before !== undefined && before !== target) this.#named.set(before, { what: () => earlier });
    this.#aliases.set(alias, target);
    this.#named.set(target, { alias, what });
  }

  /** The thing a name names: another name's thing, `thinking:piece:<turn>` normalized to `thinking:<turn>`, else the name itself. */
  #resolve(name: string): string {
    const trimmed = name.trim();
    const aliased = this.#aliases.get(trimmed);
    if (aliased !== undefined && !this.#things.get(aliased)?.source && !this.#things.get(trimmed)?.source) return aliased;
    if (trimmed.startsWith("thinking:piece:")) {
      const normalized = `thinking:${trimmed.slice("thinking:piece:".length)}`;
      if (this.#things.has(normalized)) return normalized;
    }
    return trimmed;
  }

  /** What a thing is, with what its other name says beside it. */
  #whatOf(thing: Pick<Thing, "name" | "what">): JsonObject {
    const named = this.#named.get(thing.name);
    return named === undefined ? thing.what : { ...thing.what, ...named.what() };
  }

  #rangesIn(thing: Thing, home: Home): readonly (readonly [number, number])[] {
    return (thing.places ?? []).filter((place) => place.home === home).flatMap((place) => place.ranges);
  }

  /**
   * Where the agent's own work begins in `work`: after the last message its builder placed that
   * stands there. A fork starts from its caller's work with its own brief after it, so its caller's
   * calls are none of its own; every other agent's brief stands in its run's fixed context, and all
   * of its work is its own.
   */
  #ownFrom(work: readonly Message[]): number {
    let from = 0;
    for (const home of this.#homes) {
      if (home.made !== undefined || home.later === true) continue;
      const at = work.indexOf(home.current);
      if (at >= from) from = at + 1;
    }
    return from;
  }

  /**
   * Where a stretch named by its two calls lies in `work`, whole groups of calls: from the message
   * that makes its first call up to, and not with, what follows the last result of its last. It is
   * looked for in the agent's own work alone. `reversed` where its last call comes before its
   * first; undefined where the agent's own work holds no such calls.
   */
  #span(work: readonly Message[], first: string, last: string): [number, number] | "reversed" | undefined {
    const own = this.#ownFrom(work);
    const mine = own === 0 ? work : work.slice(own);
    const resolveCall = (ref: string): [number, number] | undefined => {
      const direct = groupOf(mine, ref);
      if (direct !== undefined) return direct;
      if (!CALL_NUMBER.test(ref)) return undefined;
      const allIds = mine.flatMap(callIds);
      const id = allIds[Number(ref) - 1];
      return id === undefined ? undefined : groupOf(mine, id);
    };
    const from = resolveCall(first);
    const to = resolveCall(last);
    if (from === undefined || to === undefined) return undefined;
    if (to[0] < from[0]) return "reversed";
    return [own + from[0], own + Math.max(from[1], to[1]) + 1];
  }

  /** What `messages` come to by pi-ai's estimate, at `ratio` (the window's ratio as it stands, unless given), each picture at `tokens.pictureTokens`. */
  #tokens(messages: readonly Message[], ratio = this.#d.ratio()): number {
    return promptTokens(messages as Message[], ratio, this.#d.pictureTokens());
  }

  /** The run's point before each request: the window's changes and rescue, with optional inner point (tests) or model room `{ window, reserve }`, plus hooks for Pi compaction adoption and fixed-context replacement. */
  point(inner?: RequestPoint | { window?: number; reserve: number }): RequestPoint {
    const checkable = inner !== undefined && "check" in inner ? inner : undefined;
    this.#inner = checkable;
    return {
      ...(inner?.window !== undefined ? { window: inner.window } : {}),
      reserve: inner?.reserve ?? 0,
      check: (request) => this.check(request),
      rescue: (request) => this.rescue(request),
      adopted: (fixed, work) => this.adopted(fixed, work),
      replaceFixed: (replaces, message) => this.replaceFixed(replaces, message),
      kept: () => this.#taken(),
    };
  }

  /** Rescue alone (for provider overflow or pre-compaction check): turns large answers into their door lines and reports whether the request now fits its room. */
  async rescue(request: PendingRequest): Promise<{ spans: readonly RequestSpan[]; fits: boolean } | undefined> {
    this.#seen(request);
    const { from, to } = request.context;
    const scene: Scene = { fixed: request.messages.slice(from, to), work: request.messages.slice(to) };
    const rescued = await this.#rescue(request, scene);
    if (rescued === undefined) return undefined;
    const after = [...request.messages.slice(0, from), ...scene.fixed, ...scene.work];
    const spans = [differ(request.messages.slice(from, to), scene.fixed, from, false), differ(request.messages.slice(to), scene.work, to, true)].filter((span): span is RequestSpan => span !== undefined);
    if (spans.length === 0) return undefined;
    const first = Math.min(...spans.map((span) => span.from));
    const cost = this.#tokens(after.slice(first));
    if (!rescued.done.quiet) {
      this.#d.trace.event(this.#d.agent, request.parent, { kind: "window", action: rescued.done.action, items: rescued.done.items, sparedTokens: rescued.done.spared, costTokens: cost } satisfies TraceEvent);
    }
    this.#last = { ...request, messages: after, context: { from, to: from + scene.fixed.length }, tokens: rescued.tokens };
    this.#keep(this.kept());
    this.#seenMoved = false;
    this.#sized = false;
    this.#unkept = false;
    return { spans, fits: rescued.fits };
  }

  /** Updates window state after Pi Durable's `CompactionEntry` replaced older work with a summary: marks summarized things `gone` (`left: "summary"`). */
  adopted(fixed: readonly Message[], work: readonly Message[]): void {
    const keptFixed = new Set(fixed);
    const keptWork = new Set(work);
    const keptCalls = new Set<string>();
    for (const message of work) if (message.role === "toolResult") keptCalls.add(message.toolCallId);
    const within = this.#within();
    const lost = new Set<Thing>();
    for (const thing of this.#things.values()) {
      if (thing.state === "gone") continue;
      if (thing.places !== undefined) {
        if (thing.places.some((place) => !keptFixed.has(place.home.current) && !keptWork.has(place.home.current))) lost.add(thing);
      } else if (thing.call !== undefined) {
        if (!keptCalls.has(thing.call.id)) lost.add(thing);
      } else if (thing.work?.line !== undefined) {
        if (!keptWork.has(thing.work.line)) lost.add(thing);
      } else if (thing.pieceRef !== undefined) {
        const present =
          thing.pieceRef.line !== undefined
            ? keptWork.has(thing.pieceRef.line)
            : thing.pieceRef.activeMessages !== undefined && thing.pieceRef.activeMessages.some((m) => keptWork.has(m));
        if (!present && !within.has(thing)) lost.add(thing);
      } else if (thing.sceneRef !== undefined) {
        if (thing.sceneRef.line !== undefined && !keptWork.has(thing.sceneRef.line)) lost.add(thing);
      }
    }
    // Any `thinking:` whose piece was summarized is also summarized, and any `scene:` whose pieces are all gone is summarized.
    for (const thing of this.#things.values()) {
      if (thing.state === "gone" || lost.has(thing)) continue;
      if (thing.thinkingRef !== undefined) {
        const piece = this.#things.get(thing.thinkingRef.pieceName);
        if (piece !== undefined && (piece.state === "gone" || lost.has(piece))) lost.add(thing);
      }
    }
    for (const thing of this.#things.values()) {
      if (thing.state === "gone" || lost.has(thing) || thing.sceneRef === undefined) continue;
      const allGone = thing.sceneRef.pieceNames.every((name) => {
        const piece = this.#things.get(name);
        return piece === undefined || piece.state === "gone" || lost.has(piece);
      });
      if (allGone) lost.add(thing);
    }
    for (let more = true; more; ) {
      more = false;
      for (const [thing, outer] of within) {
        const around = this.#things.get(outer);
        if (around === undefined || !lost.has(around) || lost.has(thing)) continue;
        lost.add(thing);
        more = true;
      }
    }
    for (const thing of lost) {
      thing.state = "gone";
      thing.left = "summary";
      delete thing.note;
      delete thing.places;
      delete thing.outer;
      delete thing.work;
      if (thing.call !== undefined) delete thing.call.line;
      if (thing.pieceRef !== undefined) {
        delete thing.pieceRef.activeMessages;
        delete thing.pieceRef.line;
      }
      if (thing.sceneRef !== undefined) delete thing.sceneRef.line;
    }
    for (const home of this.#homes) if (!keptFixed.has(home.current) && !keptWork.has(home.current)) home.things.length = 0;
    if (lost.size > 0) this.#keep(this.kept());
  }

  /** Updates the window's home when a fixed-context message (e.g. `session:carry`) is replaced by earlier-turns compaction. */
  replaceFixed(replaces: Message, message: Message): void {
    const home = this.#homes.find((candidate) => candidate.current === replaces);
    // Refuse before changing the binding, even on a joined home or during replay.
    if (this.#homes.some(h => (h.current === replaces || h.placed === replaces) &&
      h.things.some(t => t.source?.whole || t.source?.material.mode === "required"))) throw new Error("stale");
    if (home === undefined || home.things.length !== 1 || home.things[0]?.state !== "carried") return;
    const thing = home.things[0];
    if (thing.source) {
      thing.state = "gone";
      thing.left = "summary";
      delete thing.places;
      home.things.length = 0;
      this.#keep(this.kept());
      return;
    }
    const text = textOf(message);
    home.placed = message;
    home.current = message;
    delete home.cuts;
    thing.places = [{ home, ranges: [[0, text.length]] }];
    thing.text = text;
    thing.tokens = tokensOf(text, this.#d.ratio());
    this.#keep(this.kept());
  }

  /** Keeps what the window keeps whole, after each change put in place: by its deps where they keep it themselves, else held for its run's point to take (`RequestPoint.kept`), which its loop keeps in its conversation's record, the newest over what was held (`sizesOnly` where every change held was only of the sizes of answers come in, `KeptWindow.sizes`). */
  #keep(state: KeptWindow, sizesOnly = false): void {
    if (this.#d.keep !== undefined) {
      this.#d.keep(state, sizesOnly);
      return;
    }
    const at = this.#d.at?.();
    this.#toKeep = { state: structuredClone(state) as unknown as JsonObject, sizesOnly: sizesOnly && (this.#toKeep?.sizesOnly ?? true), ...(at !== undefined ? { at } : {}) };
  }

  /** What the window kept since it was last taken, taken out. */
  #taken(): KeptHeld | undefined {
    const held = this.#toKeep;
    this.#toKeep = undefined;
    return held;
  }

  /**
   * Before a request: the results that came since are things of the window; then what was asked
   * since the last request is put in place, and the run's own point is asked of the request as that
   * leaves it, what it puts in place followed; all of it one step. The spans that make the request
   * so, at most one in the fixed context and one in the agent's work.
   */
  async check(request: PendingRequest): Promise<readonly RequestSpan[] | undefined> {
    this.#checkSources();
    this.#accepted.clear();
    if (this.#d.checkSource && this.#homes.some(home =>
      !home.cuts && !home.made && home.things.some(t => t.source && t.atHand))) throw new Error("unknown");
    this.#seen(request);
    await this.#reopened();
    const { from, to } = request.context;
    const scene: Scene = { fixed: request.messages.slice(from, to), work: request.messages.slice(to) };
    // Bind earlier pieces (`piece:`, `scene:`, `thinking:`) to `scene.work` once on the first request of the stretch, reconciling any restored let-go state and `sizes.thinkingCrosses: false`.
    if (!this.#pastBound) {
      this.#pastBound = true;
      this.#bindPast(scene);
    }
    // What was brought back after the work, found where the work holds it first; where it does not, it is brought back again with what is queued.
    const replacedBacks = this.#backs.length === 0 ? [] : await this.#refindBacks(scene);
    const queued = this.#queued;
    this.#queued = [];
    // What earlier stretches were handed, found where it stands first: an older copy of an item handed again leaves in the same step.
    const replaced = [...replacedBacks, ...(this.#pending.length === 0 ? [] : await this.#refind(scene)), ...(this.#replacing.length === 0 ? [] : await this.#replaceOld(scene))];
    if (this.#restored.size > 0) await this.#restoredLetGo(scene);
    // A copy let go that took its `earlier:` name: its message made again, its line naming it so.
    const renamed = this.#renamed.size > 0 && (await this.#reshown(scene));
    const done = [...replaced, ...(queued.length === 0 ? [] : await this.#putAll(queued, scene, request.call - 1))];
    this.#told(queued, request.parent);
    const news = await this.#news(scene);
    const shifted = queued.length > 0 || news || replaced.length > 0 || renamed;
    const changed = [...request.messages.slice(0, from), ...scene.fixed, ...scene.work];
    const ratio = this.#d.ratio();
    const before: PendingRequest = !shifted ? request : { ...request, messages: changed, context: { from, to: from + scene.fixed.length }, tokens: request.tokens + this.#tokens(changed, ratio) - this.#tokens(request.messages, ratio) };
    // Where it would still not fit, or its provider refused it as too long, its largest answers are turned into their lines first; only then is older work summarized.
    const rescued = await this.#rescue(before, scene);
    if (rescued !== undefined) done.push(rescued.done);
    const moved = shifted || rescued !== undefined;
    const after = [...request.messages.slice(0, from), ...scene.fixed, ...scene.work];
    // The run's own point sees the request as the changes leave it, so a compaction it still needs goes in the same step. A refusal the rescue answered is answered: the request it sees is the rescued one, at its count.
    const { refused: _refused, ...unrefused } = before;
    const asked: PendingRequest = rescued === undefined ? before : { ...(rescued.fits ? unrefused : before), messages: after, tokens: rescued.tokens };
    const inner = await this.#inner?.check(asked);
    const compacted = inner !== undefined && inner.length > 0;
    if (compacted) this.#followed(asked, inner);
    const now = compacted ? spliced(asked, inner, (messages) => this.#tokens(messages)) : asked;
    // What the request holds from here, for what the window says of it until the next.
    this.#checkSources();
    this.#last = now;
    if (!moved) {
      if (compacted || this.#seenMoved || this.#sized || this.#unkept) this.#keep(this.kept(), !compacted && !this.#seenMoved && !this.#unkept);
      this.#seenMoved = false;
      this.#sized = false;
      this.#unkept = false;
      return inner;
    }
    const spans = [differ(request.messages.slice(from, to), now.messages.slice(from, now.context.to), from, false), differ(request.messages.slice(to), now.messages.slice(now.context.to), to, true)].filter((span): span is RequestSpan => span !== undefined);
    if (spans.length > 0) {
      const first = Math.min(...spans.map((span) => span.from));
      let cost = this.#tokens(now.messages.slice(first));
      for (const step of done) {
        if (step.quiet) continue;
        this.#d.trace.event(this.#d.agent, request.parent, { kind: "window", action: step.action, items: step.items, sparedTokens: step.spared, costTokens: cost } satisfies TraceEvent);
        // The next call writes again from the first change on once, whatever the changes of the step.
        cost = 0;
      }
    }
    this.#keep(this.kept());
    this.#seenMoved = false;
    this.#sized = false;
    this.#unkept = false;
    return spans.length > 0 ? spans : undefined;
  }

  /** Puts each change asked in place in `scene`, one after another: what each did, for the trace. */
  async #putAll(queued: readonly Change[], scene: Scene, calls: number): Promise<Done[]> {
    const words = await this.#d.words();
    this.#words = words;
    this.#checkSources();
    return queued.flatMap(change => {
      const done = this.#put(change, scene, words, calls);
      if (change.op === "let_go" && change.call && change.note && done[0]?.action === "note") {
        const thing = this.#things.get(change.name);
        if (thing?.source) this.#accepted.set(thing, { call: change.call, text: change.note });
      }
      return done;
    });
  }

  /**
   * The rescue (release 3.2.2's means, section 2.3; its context's section 5.3): where a request would
   * not fit its model's window less the reserve, or its provider refused it as too long, the largest
   * answers of the agent's own calls it holds, the largest first and of two of a size the newer, are
   * let go, each as its door's line (`WindowDeps.rescue`), until it fits: counted by the provider's
   * own count where its refusal gives one, else at the connection's ratio; refused, at least one goes.
   * The agent is told which, in one message after its work, and each comes back by its name. Where
   * the model's window is not known, the most its refusal names stands as the window for that request
   * (`refusedTokens`); where the refusal says only how far past its most the request went, it fits
   * once that much and the reserve go; where it names none of these, one answer goes at each refusal,
   * the largest first, and the request is sent again. Gives what was done, the request's tokens as it
   * then stands (scaled to the provider's own count, where its refusal gave one), and whether it then
   * fits (where no window is known, it is sent to see); undefined where nothing was turned.
   */
  async #rescue(request: PendingRequest, scene: Scene): Promise<{ done: Done; tokens: number; fits: boolean } | undefined> {
    const rescue = this.#d.rescue;
    if (rescue === undefined) return undefined;
    const refused = request.refused !== undefined;
    const named = refused ? refusedTokens(request.refused ?? "") : {};
    const window = request.window !== undefined && request.window > 0 ? request.window : named.maximum;
    // Past its most by so much, and no more said: it fits once that much and the reserve go, by this count.
    const past = named.count === undefined && named.past !== undefined ? request.tokens - named.past - request.reserve : undefined;
    const room = window === undefined ? past : Math.min(window - request.reserve, past ?? Number.POSITIVE_INFINITY);
    if (!refused && (room === undefined || request.tokens <= room)) return undefined;
    // The provider's count of what it refused, where it said: what this count falls short of it by holds for what is left.
    const counted = named.count;
    const scale = refusedScale(counted, request.tokens);
    const ratio = this.#d.ratio();
    let tokens = request.tokens;
    const within = this.#within();
    const answers = [...this.#things.values()].filter((thing) => thing.call !== undefined && thing.state === "carried" && !within.has(thing) && resultAt(scene.work, thing.call.id) >= 0).sort((a, b) => b.tokens - a.tokens || b.since - a.since);
    const words = await this.#d.words();
    const items: WindowItem[] = [];
    const files: { name: string; path: string }[] = [];
    let spared = 0;
    for (const thing of answers) {
      // Refused, at least one goes; with no window known, one at each refusal.
      if (room === undefined ? items.length > 0 : scaledTokens(tokens, scale) <= room && !(refused && items.length === 0)) break;
      const call = thing.call!;
      const pictures = call.result.role === "toolResult" ? call.result.content.filter((part): part is ImageContent => part.type === "image") : [];
      const line = await rescue.line({ callId: call.id, tool: call.tool, args: argumentsOf(scene.work, call.id) }, thing.text, { tokens: thing.tokens, pictures }, scale);
      // An answer no line would be true of stays as it is (among them one whose pictures could not all be kept), and so does one whose line spares nothing.
      if (line === undefined || tokensOf(line.text, ratio) >= thing.tokens) continue;
      thing.door = line.text;
      const put = this.#put({ op: "let_go", name: thing.name, quiet: true }, scene, words, request.call - 1)[0];
      if (put === undefined) {
        delete thing.door;
        continue;
      }
      tokens -= put.spared;
      spared += put.spared;
      items.push({ id: thing.name, tokens: thing.tokens });
      files.push({ name: thing.name, path: line.path });
    }
    if (items.length === 0) return undefined;
    const told = await rescue.told(files);
    if (told !== undefined && told.trim() !== "") {
      scene.work.push(madeAs({ role: "user", content: told, timestamp: this.#d.trace.clock.now() } as Message, "reminder"));
      tokens += tokensOf(told, ratio);
    }
    const scaled = scaledTokens(tokens, scale);
    return { done: { action: "rescued", items, spared, quiet: false }, tokens: scaled, fits: room === undefined || scaled <= room };
  }

  /** Each shared window held open before a restart, read again as the agent may read it now, to open as it stands; one it may no longer read is held open no more. */
  async #reopened(): Promise<void> {
    if (!this.#queued.some((change) => change.op === "reopen")) return;
    const resolved: Change[] = [];
    for (const change of this.#queued) {
      if (change.op !== "reopen") resolved.push(change);
      else {
        const shared = this.#d.shared;
        const read = await shared?.read(this.#d.agent, change.name);
        if (shared !== undefined && read !== undefined && "ok" in read) resolved.push({ op: "open", name: change.name, view: read.ok, role: shared.role(this.#d.agent, change.name), seen: change.seen, quiet: true });
      }
    }
    this.#queued = resolved;
  }

  /** Tells the trace of each shared window opened or closed at this request (not one opened again after a restart). */
  #told(queued: readonly Change[], parent: PendingRequest["parent"]): void {
    for (const change of queued) {
      if (change.op === "open" && change.quiet !== true) this.#d.trace.event(this.#d.agent, parent, { kind: "window_changed", window: change.name, life: change.view.life, op: "opened" });
      if (change.op === "close") this.#d.trace.event(this.#d.agent, parent, { kind: "window_changed", window: change.name, life: change.life, op: "closed" });
    }
  }

  /**
   * What others changed in each shared window it holds open since it last looked, put after its work
   * in one message (`.prompts/window-changed.md`): whether there was any. What it changed itself is
   * seen and not shown; all of it counts as seen.
   */
  async #news(scene: Scene): Promise<boolean> {
    const shared = this.#d.shared;
    if (shared === undefined || this.#opened.size === 0) return false;
    const me = whoOf(this.#d.agent);
    const windows: JsonObject[] = [];
    for (const [name, open] of this.#opened) {
      const changes = await shared.since(name, open.seen);
      if (changes.length === 0) continue;
      open.seen = Math.max(open.seen, ...changes.map((change) => change.to));
      this.#seenMoved = true;
      const others = changes.filter((change) => change.by !== me);
      if (others.length > 0) windows.push({ name, life: open.life, changes: others.map(changeFields) });
    }
    if (windows.length === 0) return false;
    const text = (await this.#d.words()).changed?.({ windows }) ?? "";
    if (text.trim() === "") return false;
    scene.work.push(madeAs({ role: "user", content: text, timestamp: this.#d.trace.clock.now() } as Message, "brief"));
    return true;
  }

  /**
   * The results in the agent's own work that are not yet things of the window, each from the call
   * before this request on; a result's text is its parts of text one under another (its answer, then
   * each report), and its size is what the request counts for it (the one count: its pictures at
   * `tokens.pictureTokens`). What the agent started from is not its own: a fork's window holds none
   * of its caller's results.
   */
  #seen(request: PendingRequest): void {
    this.#last = request;
    const work = request.messages.slice(request.context.to);
    for (const message of work.slice(this.#ownFrom(work))) {
      if (message.role !== "toolResult") continue;
      const name = `call:${message.toolCallId}`;
      if (this.#things.has(name)) continue;
      const text = messageText(message);
      const saved = this.#restored.get(name);
      const kept = saved?.text;
      this.#restored.delete(name);
      // The work holds the line it stood as when it was let go: let go there, whole again from what was kept.
      if (saved !== undefined && (saved.unreadable === true || (kept !== undefined && kept !== text))) {
        const result = kept === undefined ? message : ({ ...message, content: [{ type: "text", text: kept }] } as Message);
        this.#things.set(name, { name, kind: "call", what: saved.what, since: saved.since, text: kept ?? text, tokens: saved.tokens, state: "let_go", ...(saved.note !== undefined ? { note: saved.note } : {}), ...(saved.door !== undefined ? { door: saved.door } : {}), ...unreadableOf(saved), call: { id: message.toolCallId, tool: message.toolName, result, line: message } });
        continue;
      }
      // One let go by the rescue that the work holds whole again (a session's file keeps each answer as it was first read): the let-go asked again lays its door's line.
      // Its size is the one it was first counted at, where the window was made again with it; else it is counted now, and kept.
      const size = saved?.tokens ?? this.#sizes.get(name);
      this.#sizes.delete(name);
      if (size === undefined) this.#sized = true;
      this.#things.set(name, { name, kind: "call", what: { tool: message.toolName }, since: request.call - 1, text, tokens: size ?? this.#tokens([message]), state: "carried", ...(saved?.door !== undefined ? { door: saved.door } : {}), call: { id: message.toolCallId, tool: message.toolName, result: message } });
    }
  }

  /**
   * What the run's own point put in place: what it made afresh in the fixed context is the thing in
   * its new message; what it summarized is gone, with everything that stood inside a stretch let go
   * whose line went, however deep (a stretch let go inside another).
   */
  #followed(request: PendingRequest, spans: readonly RequestSpan[]): void {
    for (const span of spans) {
      const replaced = request.messages.slice(span.from, span.to);
      if (span.to <= request.context.to && replaced.length === 1 && span.messages.length === 1) {
        const home = this.#homes.find((candidate) => candidate.current === replaced[0]);
        const message = span.messages[0];
        if (home !== undefined && message !== undefined && home.things.length === 1 && !home.things[0]?.source && home.things[0]?.state === "carried") {
          const thing = home.things[0];
          const text = textOf(message);
          home.placed = message;
          home.current = message;
          delete home.cuts;
          thing.places = [{ home, ranges: [[0, text.length]] }];
          thing.text = text;
          thing.tokens = tokensOf(text, this.#d.ratio());
          continue;
        }
      }
      const gone = new Set(replaced);
      // What stood inside a stretch let go goes with it, and so does what stood inside that.
      const within = this.#within();
      const lost = new Set<Thing>();
      for (const thing of this.#things.values()) {
        if (thing.state === "gone") continue;
        const where = thing.places?.some((place) => gone.has(place.home.current)) === true || (thing.call !== undefined && thing.places === undefined && [...gone].some((message) => message.role === "toolResult" && message.toolCallId === thing.call?.id)) || (thing.work?.line !== undefined && thing.places === undefined && gone.has(thing.work.line));
        if (where) lost.add(thing);
      }
      for (let more = true; more; ) {
        more = false;
        for (const [thing, outer] of within) {
          const around = this.#things.get(outer);
          if (around === undefined || !lost.has(around) || lost.has(thing)) continue;
          lost.add(thing);
          more = true;
        }
      }
      // A thing gone is its text by its name, kept to come back after the work: no line stands for it, and a stretch is no stretch of the work any more.
      for (const thing of lost) {
        thing.state = "gone";
        thing.left = "summary";
        delete thing.note;
        delete thing.places;
        delete thing.outer;
        delete thing.work;
        if (thing.call !== undefined) delete thing.call.line;
      }
      for (const home of this.#homes) if (gone.has(home.current)) home.things.length = 0;
    }
  }

  /**
   * The ledger as of the agent's last request: every thing in the order it came into the window
   * (what its builder placed, then earlier pieces/scenes/thinking, then each result as it came, a
   * stretch of work from when it is let go or held as text), with the request's size and the
   * breakdown of work currently under way (`underWay`).
   */
  ledger(): { rows: LedgerRow[]; tokens: number; underWay: WorkBreakdown } {
    this.#checkSources();
    const last = this.#last;
    const calls = last?.call ?? 0;
    const within = this.#within();
    const rows: LedgerRow[] = [];
    // The copies of an item whose copies add go together where the first of them comes, the earlier oldest first, then the newest.
    const copies = new Map<string, Thing[]>();
    for (const thing of this.#things.values()) {
      const base = EARLIER.exec(thing.name)?.[2] ?? thing.name;
      copies.set(base, [...(copies.get(base) ?? []), thing]);
    }
    const order = (thing: Thing): number => Number(EARLIER.exec(thing.name)?.[1] ?? Number.MAX_SAFE_INTEGER);
    const listed = new Set<string>();
    const things = [...this.#things.values()].flatMap((thing) => {
      const base = EARLIER.exec(thing.name)?.[2] ?? thing.name;
      if (listed.has(base)) return [];
      listed.add(base);
      return [...(copies.get(base) ?? [thing])].sort((a, b) => order(a) - order(b));
    });
    for (const thing of things) {
      // What stands inside a thing let go, a stretch of work or the text that holds its own, is not in the request, whatever its own state.
      const inside = within.get(thing) ?? this.#letGoAround(thing);
      rows.push({
        name: this.#named.get(thing.name)?.alias ?? thing.name,
        kind: thing.kind,
        what: this.#whatOf(thing),
        tokens: thing.tokens,
        age: Math.max(0, calls - thing.since),
        // At hand only while its line stands: one a compaction summarized or a handoff left is gone, and listed so.
        state: inside !== undefined ? "inside" : thing.atHand !== undefined && thing.state !== "gone" ? "at_hand" : thing.state,
        ...(thing.note !== undefined ? { note: thing.note } : {}),
        ...(thing.left !== undefined && thing.state === "gone" ? { left: thing.left } : {}),
        ...(inside !== undefined ? { within: inside } : {}),
      });
    }
    const work = last === undefined ? [] : last.messages.slice(last.context.to);
    const currentFrom = this.#currentWorkFrom(work);
    const underWay = breakdownOf(work.slice(currentFrom), this.#d.ratio(), this.#d.pictureTokens());
    return { rows, tokens: last?.tokens ?? 0, underWay };
  }

  /** Where the current stretch's own work begins in `work`: immediately after the agent's own start (`#ownFrom`, skipping a fork's caller's work) and any active earlier piece or scene. */
  #currentWorkFrom(work: readonly Message[]): number {
    let from = this.#ownFrom(work);
    for (const thing of this.#things.values()) {
      if (thing.pieceRef !== undefined) {
        if (thing.pieceRef.line !== undefined) {
          const at = work.indexOf(thing.pieceRef.line);
          if (at >= from) from = at + 1;
        }
        if (thing.pieceRef.activeMessages !== undefined) {
          for (const m of thing.pieceRef.activeMessages) {
            const at = work.indexOf(m);
            if (at >= from) from = at + 1;
          }
        }
      }
      if (thing.sceneRef?.line !== undefined) {
        const at = work.indexOf(thing.sceneRef.line);
        if (at >= from) from = at + 1;
      }
    }
    return from;
  }

  /** Largest carried things currently held in the window, largest first (for `window.over` / `window.largest` rule facts). */
  largest(limit = 8): { name: string; tokens: number }[] {
    const within = this.#within();
    const out: { name: string; tokens: number }[] = [];
    for (const thing of this.#things.values()) {
      if (thing.state !== "carried" || thing.tokens <= 0) continue;
      if (within.has(thing) || this.#letGoAround(thing) !== undefined) continue;
      out.push({ name: this.#named.get(thing.name)?.alias ?? thing.name, tokens: thing.tokens });
    }
    out.sort((a, b) => b.tokens - a.tokens || a.name.localeCompare(b.name));
    return out.slice(0, limit);
  }

  /** Human-readable summary of held things with their token sizes, for `scene_closed` (`{{things}}`). */
  heldSummary(): string {
    const within = this.#within();
    const items: { name: string; tokens: number }[] = [];
    for (const thing of this.#things.values()) {
      if (thing.state !== "carried" || thing.tokens <= 0) continue;
      if (within.has(thing) || this.#letGoAround(thing) !== undefined) continue;
      items.push({ name: this.#named.get(thing.name)?.alias ?? thing.name, tokens: thing.tokens });
    }
    if (items.length === 0) return "nothing";
    return items.map((item) => `${item.name} (${item.tokens} tokens)`).join(", ");
  }

  /** Active (not yet compacted/summarized) earlier pieces in oldest-first order, with their current held tokens and Pi entry bounds (for the net). */
  activePieces(): { name: string; turn: string; tokens: number; firstEntryId?: number; lastEntryId?: number }[] {
    const ratio = this.#d.ratio();
    const out: { name: string; turn: string; tokens: number; firstEntryId?: number; lastEntryId?: number }[] = [];
    for (const thing of this.#things.values()) {
      if (thing.pieceRef === undefined || thing.state === "gone") continue;
      const messages = thing.pieceRef.line !== undefined ? [thing.pieceRef.line] : (thing.pieceRef.activeMessages ?? thing.pieceRef.original);
      out.push({
        name: thing.name,
        turn: thing.pieceRef.turn,
        tokens: this.#tokens(messages, ratio),
        ...(thing.pieceRef.firstEntryId !== undefined ? { firstEntryId: thing.pieceRef.firstEntryId } : {}),
        ...(thing.pieceRef.lastEntryId !== undefined ? { lastEntryId: thing.pieceRef.lastEntryId } : {}),
      });
    }
    return out;
  }

  /** Each thing that stands inside a stretch, piece, or scene of work let go, with that outer thing's name. */
  #within(): Map<Thing, string> {
    const within = new Map<Thing, string>();
    for (const outer of this.#things.values()) {
      if (outer.state !== "let_go") continue;
      if (outer.sceneRef !== undefined) {
        const pieceSet = new Set(outer.sceneRef.pieceNames);
        const callSet = new Set<string>();
        for (const pname of pieceSet) {
          const piece = this.#things.get(pname);
          if (piece !== undefined && piece.state !== "gone") {
            within.set(piece, outer.name);
            for (const m of piece.pieceRef?.original ?? []) if (m.role === "toolResult") callSet.add(m.toolCallId);
          }
        }
        for (const thing of this.#things.values()) {
          if (thing === outer || thing.state === "gone" || within.has(thing)) continue;
          if (thing.thinkingRef !== undefined && pieceSet.has(thing.thinkingRef.pieceName)) within.set(thing, outer.name);
          else if (thing.places === undefined && thing.call !== undefined && callSet.has(thing.call.id)) within.set(thing, outer.name);
        }
        continue;
      }
      if (outer.pieceRef !== undefined) {
        const callSet = new Set<string>();
        for (const m of outer.pieceRef.original) if (m.role === "toolResult") callSet.add(m.toolCallId);
        for (const thing of this.#things.values()) {
          if (thing === outer || thing.state === "gone" || within.has(thing)) continue;
          if (thing.thinkingRef !== undefined && thing.thinkingRef.pieceName === outer.name) within.set(thing, outer.name);
          else if (thing.places === undefined && thing.call !== undefined && callSet.has(thing.call.id)) within.set(thing, outer.name);
        }
        continue;
      }
      if (outer.work === undefined) continue;
      const held = new Set(outer.work.original);
      for (const thing of this.#things.values()) {
        if (thing === outer || thing.state === "gone") continue;
        const there = thing.places?.some((place) => held.has(place.home.current)) === true || (thing.places === undefined && thing.call !== undefined && outer.work.original.some((message) => message.role === "toolResult" && message.toolCallId === thing.call?.id)) || (thing.places === undefined && thing.work?.line !== undefined && held.has(thing.work.line));
        if (there) within.set(thing, outer.name);
      }
    }
    return within;
  }

  /** A thing's text whole, as it came into the window, whatever stands in its place now: what a start the agent makes can be handed by its name. */
  text(name: string): string | undefined {
    const thing = this.#things.get(this.#resolve(name));
    // This synchronous attachment lookup has no authenticated recipient. A
    // caller's marker, alias or encompassing work range cannot confer access.
    if (thing?.source || (this.#d.checkSource && (!thing ||
      ["work", "piece", "scene", "thinking", "prompt", "lore", "briefing", "carry"].includes(thing.kind) ||
      thing.places?.some(place => place.home.things.some(other => other.source))))) return undefined;
    return this.#ownText(name);
  }

  #ownText(name: string): string | undefined {
    const thing = this.#things.get(this.#resolve(name));
    if (thing !== undefined) return thing.text;
    const stretch = stretchOf(name);
    const work = this.#last?.messages.slice(this.#last.context.to);
    if (stretch === undefined || work === undefined) return undefined;
    const span = this.#span(work, stretch.first, stretch.last);
    return span === undefined || span === "reversed" ? undefined : stretchText(work.slice(span[0], span[1]));
  }

  /**
   * The message that holds a thing as itself, where it is carried whole and its builder placed it:
   * what a compaction may make afresh. A message of the window's own making (a handoff's fresh
   * window, what brought a thing back after the work) is none: it holds the agent's note and the
   * other things it keeps too.
   */
  carried(name: string): Message | undefined {
    const thing = this.#things.get(this.#resolve(name));
    if (thing && this.#d.checkSource && ["prompt", "lore", "briefing", "carry"].includes(thing.kind)) return undefined;
    const home = thing?.places?.[0]?.home;
    return !thing?.source && thing?.state === "carried" && home !== undefined && home.made === undefined &&
      home.current === home.placed && !home.things.some(other => other.source) ? home.current : undefined;
  }

  /**
   * Whether a thing stands whole in the agent's requests from its next one on, what it asked since
   * its last request counted, the last change standing: carried with nothing it stands inside let
   * go, or kept by a handoff it asked. Undefined where the window holds no such thing; but an entry
   * of the lore (`lore:<id>`) the window found no place for stands somewhere in the prompt, so it is
   * not whole there where nothing of the prompt the agent was given is: false then.
   */
  keeps(name: string): boolean | undefined {
    const thing = this.#things.get(this.#resolve(name));
    if (thing === undefined) {
      const slices = [...this.#things.values()].filter((other) => other.kind === "prompt");
      return name.trim().startsWith("lore:") && slices.length > 0 && slices.every((slice) => this.keeps(slice.name) === false) ? false : undefined;
    }
    const asked = (at: Thing): boolean | undefined => {
      let whole: boolean | undefined;
      for (const change of this.#queued) if (change.op !== "handoff" && change.name === at.name) whole = change.op === "bring_back";
      return whole;
    };
    // A handoff asked keeps whole what it names, each as its later changes leave it; nothing stands inside another after it.
    const handoff = this.#queued.findLastIndex((change) => change.op === "handoff");
    if (handoff >= 0) {
      let whole = (this.#queued[handoff] as Extract<Change, { op: "handoff" }>).keep.includes(thing.name);
      for (const change of this.#queued.slice(handoff + 1)) if (change.op !== "handoff" && change.name === thing.name) whole = change.op === "bring_back";
      return whole;
    }
    if (this.#within().has(thing)) return false;
    for (let at: Thing | undefined = thing; at !== undefined; at = at.outer) if (!(asked(at) ?? at.state === "carried")) return false;
    return true;
  }

  /**
   * What a message the window put in place of one its builder placed holds, by part: each thing
   * still carried whole in it by its own part, its line and the rest by the message's own.
   */
  describe(message: Message): Described | undefined {
    const home = this.#homes.find((candidate) => candidate.current === message && (candidate.current !== candidate.placed || candidate.things.some(thing => thing.source)));
    if (home === undefined) return undefined;
    const count = countRanges();
    const pieces: PartSize[] = home.things.flatMap((thing) => {
      if (thing.piece === undefined || thing.outer !== undefined || !this.#shown(thing)) return [];
      const own = this.#rangesIn(thing, home).reduce((chars, [start, end]) => chars + (thing.source ? count(start, end) : end - start), 0);
      const less = home.things.filter((inner) => inner.outer === thing && inner.state === "let_go").reduce((chars, inner) => chars + this.#rangesIn(inner, home).reduce((sum, [start, end]) => sum + (end - start), 0), 0);
      return [{ part: thing.piece.part, name: thing.piece.name, chars: Math.max(0, own - less) }];
    });
    return { part: home.part, ...(home.partName !== undefined ? { name: home.partName } : {}), pieces };
  }

  /** Whether a thing's text stands whole where it was placed: carried, and no thing it stands inside let go. */
  #shown(thing: Thing): boolean {
    for (let at: Thing | undefined = thing; at !== undefined; at = at.outer) if (at.state !== "carried") return false;
    return true;
  }

  /**
   * What the host asked a turn to start with let go (`TurnRequest.letGo`), put in place in the
   * messages the agent starts from, before its first request: those messages as they then are.
   */
  async start(names: readonly string[], context: readonly Message[]): Promise<Message[]> {
    this.#checkSources();
    const wanted = names.filter((name) => this.#things.get(name.trim())?.state === "carried");
    if (wanted.length === 0) return [...context];
    const words = await this.#d.words();
    this.#checkSources();
    const scene: Scene = { fixed: [...context], work: [] };
    const done = wanted.flatMap((name) => this.#put({ op: "let_go", name: name.trim() }, scene, words, 0));
    for (const step of done) this.#d.trace.event(this.#d.agent, undefined, { kind: "window", action: step.action, items: step.items, sparedTokens: step.spared, costTokens: 0 });
    this.#keep(this.kept());
    return scene.fixed;
  }

  /**
   * The text of the handoff asked last and not yet put in place, as its message will hold it (the
   * agent's note and the things it keeps whole, `.prompts/window-kept.md`): what the call that asked
   * it hands its agent's work to, as its engine's own handoff. None where none is asked.
   */
  handedText(): string | undefined {
    this.#checkSources();
    const change = this.#queued.findLast((one) => one.op === "handoff");
    if (change?.op !== "handoff" || change.quiet === true) return undefined;
    if (change.text !== undefined) return change.text;
    const words = this.#words;
    return words === undefined ? undefined : this.#laid(words, change.note, change.keep.flatMap((name) => this.#keptOf(name))).text;
  }

  /**
   * What the agent asks in one call (`window`), checked against its window as its last request had
   * it and the changes asked since: each waits for its next request, and the answer says what it
   * spares on each later call and what the next call writes again. Each change is tried, in the
   * order the next request puts them in place, on a copy of the last request as the changes before
   * it leave it: what it is refused for, and what it spares, are what it will do there, the sizes
   * the trace's `window` record gives. The window is as it was after.
   */
  async ask(asked: WindowAsk, callId: string): Promise<Asked> {
    const words = await this.#d.words();
    this.#words = words;
    this.#checkSources();
    const last = this.#last;
    const ratio = this.#d.ratio();
    const calls = last?.call ?? 0;
    const messages = last?.messages ?? [];
    const scene: Scene = { fixed: messages.slice(last?.context.from ?? 0, last?.context.to ?? 0), work: messages.slice(last?.context.to ?? 0) };
    const pending = new Set(this.#queued.flatMap((change) => (change.op === "handoff" ? [] : [change.name])));
    const changes: ChangeOutcome[] = [];
    const queued: Change[] = [];
    let handoff: Asked["handoff"];
    let spared = 0;
    // The first message, of the request's fixed context and work, that the changes of this call put another in place of.
    let first: number | undefined;
    const lineTokens = (thing: Pick<Thing, "name" | "kind" | "what" | "tokens">, note: string | undefined): number => tokensOf(this.#line(words, thing, note), ratio);
    const restore = this.#held();
    try {
      for (const change of this.#queued) this.#put(change, scene, words, calls);
      /** Puts a change in place on the copy, as the next request will: what it did, or undefined where it changes nothing. */
      const tried = (change: Change): Done | undefined => {
        const before = [...scene.fixed, ...scene.work];
        const done = this.#put(change, scene, words, calls)[0];
        if (done === undefined) return undefined;
        const after = [...scene.fixed, ...scene.work];
        let at = 0;
        while (at < before.length && at < after.length && before[at] === after[at]) at += 1;
        first = Math.min(first ?? at, at);
        spared += done.spared;
        queued.push(change);
        if (change.op !== "handoff") pending.add(change.name);
        return done;
      };
      for (const { name: written, note } of asked.letGo) {
        // What is asked by another name (`reply:<part>`) is the thing that name names now, and is answered by the name asked.
        const shown = written.trim();
        const name = this.#resolve(shown);
        const refused = (why: Refusal, within?: string): void => void changes.push({ op: "let_go", name: shown, ok: false, why, ...(within !== undefined ? { within } : {}) });
        if (pending.has(name)) {
          refused("twice");
          continue;
        }
        const thing = this.#things.get(name);
        const stretch = thing === undefined ? stretchOf(name) : undefined;
        if (stretch !== undefined) {
          const span = this.#span(scene.work, stretch.first, stretch.last);
          if (span === "reversed") {
            refused("reversed");
            continue;
          }
          if (span === undefined) {
            const around = this.#letGoOver(stretch.first) ?? this.#letGoOver(stretch.last);
            refused(around !== undefined ? "inside" : "unknown", around);
            continue;
          }
        } else if (thing === undefined || thing.state === "gone") {
          refused("unknown");
          continue;
        } else {
          const outer = this.#within().get(thing) ?? this.#letGoAround(thing);
          if (outer !== undefined) {
            refused("inside", outer);
            continue;
          }
          if (thing.state === "let_go") {
            refused("already");
            continue;
          }
        }
        const done = tried({ op: "let_go", name, call: callId, ...(note !== undefined ? { note } : {}) });
        const letGo = this.#things.get(name);
        if (done === undefined || letGo === undefined) {
          refused("unknown");
          continue;
        }
        changes.push({ op: "let_go", name: shown, ok: true, tokens: done.spared + (letGo.thinkingRef !== undefined ? 0 : lineTokens(letGo, note)), spared: done.spared, ...(note !== undefined ? { note: true as const } : {}) });
      }
      for (const written of asked.bringBack) {
        const shown = written.trim();
        const name = this.#resolve(shown);
        const refused = (why: Refusal, within?: string): void => void changes.push({ op: "bring_back", name: shown, ok: false, why, ...(within !== undefined ? { within } : {}) });
        const thing = this.#things.get(name);
        if (pending.has(name)) {
          refused("twice");
          continue;
        }
        if (thing === undefined) {
          refused("unknown");
          continue;
        }
        const outer = this.#within().get(thing) ?? this.#letGoAround(thing);
        if (outer !== undefined) {
          refused("inside", outer);
          continue;
        }
        if (thing.state === "carried") {
          refused("not_let_go");
          continue;
        }
        // Its text was kept and cannot be read back: nothing whole is there to bring.
        if (thing.unreadable === true) {
          refused("unreadable");
          continue;
        }
        // Where its place is gone, or it stands at hand, it comes after the agent's work so far, laid out with its name, whole (its at-hand line stays untouched in place); else in its place, what stands let go inside it still its line.
        const after = thing.state === "gone" || thing.atHand !== undefined;
        const line = after || thing.thinkingRef !== undefined ? 0 : lineTokens(thing, thing.note);
        const still = after ? [] : this.#stillIn(thing);
        const tokens = thing.tokens;
        const done = tried({ op: "bring_back", name });
        if (done === undefined) {
          refused("unknown");
          continue;
        }
        changes.push({ op: "bring_back", name: shown, ok: true, tokens: after ? tokens : line - done.spared, spared: done.spared, ...(after ? { after: true as const } : {}), ...(still.length > 0 ? { still } : {}) });
      }
      if (asked.handoff !== undefined) {
        const required = [...this.#things.values()].filter(t => t.source?.whole).map(t => t.name);
        const keep = [...new Set([...asked.handoff.keep.map((name) => name.trim()), ...required])];
        // A name is kept where the window can give its text whole: a thing of it, or a stretch of the agent's own work.
        const known = keep.filter((name) => this.#ownText(name) !== undefined);
        handoff = { keep: known, unknown: keep.filter((name) => !known.includes(name)) };
        const change: Extract<Change, { op: "handoff" }> = { op: "handoff", note: asked.handoff.note, keep: known.map((name) => this.#resolve(name)), after: callId };
        if (tried(change) !== undefined && scene.fixed[0] !== undefined) change.text = textOf(scene.fixed[0]);
      }
    } finally {
      restore();
    }
    // What the next call writes again: everything from the first change on, as the changes leave it.
    const following = first === undefined ? 0 : this.#tokens([...scene.fixed, ...scene.work].slice(first), ratio);
    this.#queued.push(...queued);
    const weights = this.#d.weights();
    return { changes, ...(handoff !== undefined ? { handoff } : {}), spared, saved: Math.round(spared * weights.cached), following, cost: Math.round(following * weights.write), queued: queued.length > 0 };
  }

  /**
   * The window's own state as it stands, and what puts it back: which things it holds, each one's
   * fields and each message's, and the handoff made. A change tried on a copy of the request
   * (`ask`) changes them as it would at the next request; this undoes it.
   */
  #held(): () => void {
    const things = [...this.#things];
    const fields = things.map(([, thing]) => ({
      thing,
      own: { ...thing },
      call: thing.call !== undefined ? { ...thing.call } : undefined,
      work: thing.work !== undefined ? { ...thing.work } : undefined,
      pieceRef: thing.pieceRef !== undefined ? { ...thing.pieceRef, ...(thing.pieceRef.activeMessages !== undefined ? { activeMessages: [...thing.pieceRef.activeMessages] } : {}) } : undefined,
      sceneRef: thing.sceneRef !== undefined ? { ...thing.sceneRef, pieceNames: [...thing.sceneRef.pieceNames] } : undefined,
      thinkingRef: thing.thinkingRef !== undefined ? { ...thing.thinkingRef } : undefined,
    }));
    const homes = this.#homes.map((home) => ({ home, own: { ...home, ...(home.frozen !== undefined ? { frozen: [...home.frozen] } : {}) }, things: [...home.things] }));
    const handed = this.#handedAfter;
    const opened = [...this.#opened].map(([name, open]) => [name, { ...open }] as const);
    return () => {
      this.#things.clear();
      for (const [name, thing] of things) this.#things.set(name, thing);
      for (const { thing, own, call, work, pieceRef, sceneRef, thinkingRef } of fields) {
        refill(thing, own);
        if (thing.call !== undefined && call !== undefined) refill(thing.call, call);
        if (thing.work !== undefined && work !== undefined) refill(thing.work, work);
        if (thing.pieceRef !== undefined && pieceRef !== undefined) refill(thing.pieceRef, pieceRef);
        if (thing.sceneRef !== undefined && sceneRef !== undefined) refill(thing.sceneRef, sceneRef);
        if (thing.thinkingRef !== undefined && thinkingRef !== undefined) refill(thing.thinkingRef, thinkingRef);
      }
      for (const { home, own, things: held } of homes) {
        refill(home, own);
        home.things.splice(0, home.things.length, ...held);
      }
      this.#homes.splice(0, this.#homes.length, ...homes.map(({ home }) => home));
      this.#handedAfter = handed;
      this.#opened.clear();
      for (const [name, open] of opened) this.#opened.set(name, open);
    };
  }

  /** The stretch let go whose line stands where the call `id` was, the outermost where one is inside another: what a stretch over that call stands inside. */
  #letGoOver(id: string): string | undefined {
    let around: Thing | undefined;
    for (const thing of this.#things.values()) if (thing.state === "let_go" && thing.work?.original.some((message) => callIds(message).includes(id)) === true) around = thing;
    if (around === undefined) return undefined;
    const within = this.#within();
    for (let outer = within.get(around); outer !== undefined; outer = within.get(around)) {
      const next = this.#things.get(outer);
      if (next === undefined) break;
      around = next;
    }
    return around.name;
  }

  /**
   * What stays let go inside a thing brought back in its place, each its line there: in a stretch,
   * each thing let go that stands in it; in a text, each thing let go whose text stands in it with
   * nothing let go between them.
   */
  #stillIn(thing: Thing): string[] {
    if (thing.work !== undefined || thing.pieceRef !== undefined || thing.sceneRef !== undefined) {
      return [...this.#within()].flatMap(([inner, outer]) => (outer === thing.name && inner.state === "let_go" ? [inner.name] : []));
    }
    const still: string[] = [];
    for (const inner of this.#things.values()) {
      if (inner === thing || inner.state !== "let_go") continue;
      for (let at = inner.outer; at !== undefined; at = at.outer) {
        if (at === thing) {
          still.push(inner.name);
          break;
        }
        if (at.state !== "carried") break;
      }
    }
    return still;
  }

  /** What a thing kept by a handoff is laid out as: its name and its text whole. */
  #keptOf(name: string): { name: string; text: string }[] {
    const text = this.#ownText(name);
    return text === undefined ? [] : [{ name, text }];
  }

  /**
   * A note and things whole as `.prompts/window-kept.md` lays them out, with where each thing's text
   * stands there: a handoff's fresh window, or a thing brought back where its place was gone. What
   * the layout leaves out of them follows what it lays out, each whole, plain and one after another,
   * so that what is kept is kept whatever the layout; with no layout, that is all of it.
   */
  #laid(words: WindowWords, note: string | undefined, things: readonly { name: string; text: string }[]): { text: string; at: Map<string, [number, number]> } {
    // Locate each protected field in the template before substituting its
    // bytes. Identical titles, notes and other bodies cannot claim its span,
    // and trimming the template cannot trim source whitespace.
    const protectedText = new Map<string, string>();
    if (things.some(t => this.#things.get(t.name)?.source)) {
      things = things.map(({ name, text }) => {
        if (protectedText.has(name)) throw new Error("conflict");
        protectedText.set(name, text);
        return { name, text: randomUUID() };
      });
    }
    const noteMarker = protectedText.size && note?.trim() ? randomUUID() : undefined;
    let text = words.kept({ ...(note !== undefined ? { note: noteMarker ?? note } : {}), ...(things.length > 0 ? { things: things.map((thing) => ({ ...thing })) } : {}) }) ?? "";
    const at = new Map<string, [number, number]>();
    const taken: [number, number][] = [];
    const lacking: { name?: string; text: string }[] = [];
    const sought = note?.trim() ?? "";
    if (noteMarker) {
      // Even a one-character note may occur inside a protected placeholder.
      const found = text.indexOf(noteMarker);
      if (found !== text.lastIndexOf(noteMarker)) throw new Error("conflict");
      if (found < 0) lacking.push({ text: sought });
      else text = text.slice(0, found) + note + text.slice(found + noteMarker.length);
    } else if (sought !== "") {
      const found = placeIn(text, sought, 0, taken);
      if (found >= 0) taken.push([found, found + sought.length]);
      else lacking.push({ text: sought });
    }
    let from = 0;
    for (const thing of things) {
      const whole = thing.text.trim();
      if (protectedText.size && text.indexOf(whole) !== text.lastIndexOf(whole)) throw new Error("conflict");
      const found = whole === "" ? -1 : placeIn(text, whole, from, taken);
      if (found < 0) {
        lacking.push({ name: thing.name, text: whole });
        continue;
      }
      at.set(thing.name, [found, found + whole.length]);
      taken.push([found, found + whole.length]);
      from = found + whole.length;
    }
    for (const piece of lacking) {
      if (piece.text !== "") text = `${text.trimEnd()}${text.trim() === "" ? "" : "\n\n"}${piece.text}`;
      if (piece.name !== undefined) at.set(piece.name, [text.length - piece.text.length, text.length]);
    }
    if (protectedText.size) {
      let delta = 0;
      for (const [name, [start, end]] of [...at].sort((a, b) => a[1][0] - b[1][0])) {
        const body = protectedText.get(name)!;
        const from = start + delta;
        text = text.slice(0, from) + body + text.slice(end + delta);
        at.set(name, [from, from + body.length]);
        delta += body.length - (end - start);
      }
    }
    return { text, at };
  }

  /** The line that stands in a thing's place while it is let go: what it was, its size and the call that brings it back, or with the agent's note. */
  #line(words: WindowWords, thing: Pick<Thing, "name" | "kind" | "what" | "tokens" | "atHand" | "door">, note: string | undefined): string {
    // One that came past the door, at hand or turned into its line by the rescue: the door's line, unless the agent let it go again with a note of its own.
    if (thing.door !== undefined && note === undefined) return thing.door;
    const fields: JsonObject = { name: this.#named.get(thing.name)?.alias ?? thing.name, tokens: thing.tokens, ...this.#whatOf(thing), [thing.kind]: true, ...(note !== undefined ? { note } : {}) };
    // Given at hand and never brought back: the at-hand line, which says whether it changed since the agent last held it.
    if (thing.atHand !== undefined && note === undefined) return words.line("at_hand", { ...fields, ...(thing.atHand.changed === true ? { changed: true } : {}) }) ?? "";
    return words.line(note !== undefined ? "note_line" : "line", fields) ?? "";
  }

  /** Puts one change in place in `scene`, as the request stands after the changes before it: what it did, for the trace. */
  #put(change: Change, scene: Scene, words: WindowWords, calls: number): Done[] {
    if (change.op === "handoff") return this.#handoff(change, scene, words);
    if (change.op === "open") return this.#openIn(change, scene, words);
    if (change.op === "close") {
      this.#drop(change.name, scene);
      this.#opened.delete(change.name);
      return [];
    }
    if (change.op === "reopen") return [];
    const thing = this.#things.get(change.name) ?? (change.op === "let_go" ? this.#stretch(change.name, scene, calls) : undefined);
    if (thing === undefined) return [];
    const quiet = change.quiet === true;
    const before = this.#tokens([...scene.fixed, ...scene.work]);
    const measure = (action: Done["action"]): Done[] => [{ action, items: [{ id: thing.name, tokens: thing.tokens }], spared: before - this.#tokens([...scene.fixed, ...scene.work]), quiet }];
    if (change.op === "let_go") {
      if (thing.state !== "carried") return [];
      if (thing.source?.whole) return [];
      if (thing.places !== undefined) {
        thing.state = "let_go";
        if (change.note !== undefined) thing.note = change.note;
        if (!this.#render(thing.places, scene, words)) {
          thing.state = "carried";
          delete thing.note;
          return [];
        }
        return measure(change.note !== undefined ? "note" : "let_go");
      }
      if (thing.call !== undefined) {
        const at = resultAt(scene.work, thing.call.id);
        if (at < 0) return [];
        thing.state = "let_go";
        if (change.note !== undefined) thing.note = change.note;
        const result = thing.call.result as ToolResultMessage;
        thing.call.line = { ...result, content: [{ type: "text", text: this.#line(words, thing, change.note) }] } as Message;
        scene.work[at] = thing.call.line;
        return measure(change.note !== undefined ? "note" : "let_go");
      }
      if (thing.work !== undefined) {
        const span = this.#span(scene.work, thing.work.first, thing.work.last);
        if (span === undefined || span === "reversed") {
          this.#things.delete(thing.name);
          return [];
        }
        const [start, end] = span;
        thing.state = "let_go";
        if (change.note !== undefined) thing.note = change.note;
        thing.work.original = scene.work.slice(start, end);
        thing.work.line = madeAs({ role: "user", content: this.#line(words, thing, change.note), timestamp: this.#d.trace.clock.now() } as Message, "summary");
        scene.work.splice(start, end - start, thing.work.line);
        return measure(change.note !== undefined ? "note" : "let_go");
      }
      if (thing.pieceRef !== undefined) {
        const active = thing.pieceRef.activeMessages;
        if (active === undefined || active.length === 0) return [];
        const indices = active.map((m) => scene.work.indexOf(m)).filter((i) => i >= 0);
        if (indices.length === 0) return [];
        const start = Math.min(...indices);
        const end = Math.max(...indices) + 1;
        thing.state = "let_go";
        if (change.note !== undefined) thing.note = change.note;
        thing.pieceRef.line = madeAs({ role: "user", content: this.#line(words, thing, change.note), timestamp: this.#d.trace.clock.now() } as Message, "summary");
        scene.work.splice(start, end - start, thing.pieceRef.line);
        delete thing.pieceRef.activeMessages;
        return measure(change.note !== undefined ? "note" : "let_go");
      }
      if (thing.sceneRef !== undefined) {
        const presentIndices: number[] = [];
        const members = thing.sceneRef.pieceNames.map((n) => this.#things.get(n)).filter((t): t is Thing => t !== undefined && t.pieceRef !== undefined);
        for (const piece of members) {
          const ref = piece.pieceRef!;
          if (ref.line !== undefined) {
            const at = scene.work.indexOf(ref.line);
            if (at >= 0) presentIndices.push(at);
          } else if (ref.activeMessages !== undefined) {
            for (const m of ref.activeMessages) {
              const at = scene.work.indexOf(m);
              if (at >= 0) presentIndices.push(at);
            }
          }
        }
        if (presentIndices.length === 0) return [];
        const unique = [...new Set(presentIndices)].sort((a, b) => a - b);
        thing.state = "let_go";
        if (change.note !== undefined) thing.note = change.note;
        thing.sceneRef.line = madeAs({ role: "user", content: this.#line(words, thing, change.note), timestamp: this.#d.trace.clock.now() } as Message, "summary");
        // Group contiguous index runs and splice from right to left, placing the scene line in the earliest run.
        const runs: [number, number][] = [];
        for (const idx of unique) {
          const last = runs.at(-1);
          if (last !== undefined && last[1] === idx) last[1] = idx + 1;
          else runs.push([idx, idx + 1]);
        }
        for (let r = runs.length - 1; r >= 0; r -= 1) {
          const [s, e] = runs[r]!;
          if (r === 0) scene.work.splice(s, e - s, thing.sceneRef.line);
          else scene.work.splice(s, e - s);
        }
        for (const piece of members) {
          delete piece.pieceRef!.activeMessages;
          delete piece.pieceRef!.line;
        }
        return measure(change.note !== undefined ? "note" : "let_go");
      }
      if (thing.thinkingRef !== undefined) {
        const piece = this.#things.get(thing.thinkingRef.pieceName);
        const active = piece?.pieceRef?.activeMessages;
        if (active === undefined || active.length === 0) return [];
        let changed = false;
        const nextActive = active.map((m) => {
          const stripped = stripThinking(m);
          if (stripped === m) return m;
          const at = scene.work.indexOf(m);
          if (at >= 0) {
            scene.work[at] = stripped;
            changed = true;
          }
          return stripped;
        });
        if (!changed) return [];
        piece!.pieceRef!.activeMessages = nextActive;
        thing.state = "let_go";
        if (change.note !== undefined) thing.note = change.note;
        delete thing.thinkingRef.broughtBack;
        return measure(change.note !== undefined ? "note" : "let_go");
      }
      return [];
    }
    // Brought back: after the work so far where its place is gone or it stands at hand (leaving its at-hand line untouched in place), laid out with its name; else whole where its line stands; made again after a restart, where its message stood.
    if (thing.state === "gone" || (thing.state === "let_go" && thing.atHand !== undefined)) {
      if (thing.atHand !== undefined && thing.places !== undefined) {
        let first = true;
        for (const place of thing.places) {
          const cuts: Cut[] = [];
          for (const [start, end] of place.ranges) {
            cuts.push({ start, end, text: first ? this.#line(words, thing, thing.note) : "", owner: thing.name });
            first = false;
          }
          place.home.frozen = [...(place.home.frozen ?? []), ...cuts];
          const at = place.home.things.indexOf(thing);
          if (at >= 0) place.home.things.splice(at, 1);
        }
      }
      const laid = this.#laid(words, undefined, [{ name: thing.name, text: thing.text }]);
      const message = madeAs({ role: "user", content: laid.text, timestamp: this.#d.trace.clock.now() } as Message, "brief");
      const after = change.quiet === true ? change.after : scene.work.flatMap(callIds).at(-1);
      const home: Home = { placed: message, current: message, part: "brief", things: [thing], made: "back", ...(after !== undefined ? { after } : {}) };
      if (change.quiet === true) {
        // After the results of the call it came after (at the work's start, where that call is not there), and after what came back there before it.
        const group = after === undefined ? undefined : groupOf(scene.work, after);
        let at = group === undefined ? 0 : group[1] + 1;
        while (at < scene.work.length && this.#homes.some((other) => other.made === "back" && other.current === scene.work[at])) at += 1;
        scene.work.splice(at, 0, message);
      } else scene.work.push(message);
      this.#homes.push(home);
      thing.state = "carried";
      delete thing.note;
      delete thing.left;
      delete thing.atHand;
      delete thing.door;
      thing.places = [{ home, ranges: [laid.at.get(thing.name) ?? [0, laid.text.length]] }];
      delete thing.outer;
      if (thing.call !== undefined) delete thing.call.line;
      return measure("restore");
    }
    if (thing.state !== "let_go") return [];
    if (thing.places !== undefined) {
      thing.state = "carried";
      const note = thing.note;
      const atHand = thing.atHand;
      const door = thing.door;
      delete thing.note;
      delete thing.atHand;
      delete thing.door;
      if (!this.#render(thing.places, scene, words)) {
        thing.state = "let_go";
        if (note !== undefined) thing.note = note;
        if (atHand !== undefined) thing.atHand = atHand;
        if (door !== undefined) thing.door = door;
        return [];
      }
      return measure("restore");
    }
    if (thing.call !== undefined) {
      const at = resultAt(scene.work, thing.call.id);
      if (at < 0) return [];
      thing.state = "carried";
      delete thing.note;
      delete thing.call.line;
      delete thing.door;
      scene.work[at] = thing.call.result;
      return measure("restore");
    }
    if (thing.work?.line !== undefined) {
      const at = scene.work.indexOf(thing.work.line);
      if (at < 0) return [];
      thing.state = "carried";
      delete thing.note;
      scene.work.splice(at, 1, ...this.#again(thing.work.original, words));
      delete thing.work.line;
      // A stretch is a thing of the window only while it is let go.
      this.#things.delete(thing.name);
      return measure("restore");
    }
    if (thing.pieceRef?.line !== undefined) {
      const at = scene.work.indexOf(thing.pieceRef.line);
      if (at < 0) return [];
      thing.state = "carried";
      delete thing.note;
      const restored = this.#againPiece(thing, words);
      scene.work.splice(at, 1, ...restored);
      thing.pieceRef.activeMessages = restored;
      delete thing.pieceRef.line;
      return measure("restore");
    }
    if (thing.sceneRef?.line !== undefined) {
      const at = scene.work.indexOf(thing.sceneRef.line);
      if (at < 0) return [];
      thing.state = "carried";
      delete thing.note;
      const restored: Message[] = [];
      for (const pname of thing.sceneRef.pieceNames) {
        const piece = this.#things.get(pname);
        if (piece?.pieceRef === undefined || piece.state === "gone") continue;
        if (piece.state === "let_go") {
          piece.pieceRef.line = madeAs({ role: "user", content: this.#line(words, piece, piece.note), timestamp: this.#d.trace.clock.now() } as Message, "summary");
          delete piece.pieceRef.activeMessages;
          restored.push(piece.pieceRef.line);
        } else {
          const pieceMsgs = this.#againPiece(piece, words);
          piece.pieceRef.activeMessages = pieceMsgs;
          delete piece.pieceRef.line;
          restored.push(...pieceMsgs);
        }
      }
      scene.work.splice(at, 1, ...restored);
      delete thing.sceneRef.line;
      return measure("restore");
    }
    if (thing.thinkingRef !== undefined) {
      const piece = this.#things.get(thing.thinkingRef.pieceName);
      const active = piece?.pieceRef?.activeMessages;
      if (piece?.pieceRef === undefined || active === undefined || active.length === 0) return [];
      const origAssistants = piece.pieceRef.original.filter((m) => m.role === "assistant");
      let aIdx = 0;
      let changed = false;
      const nextActive = active.map((m) => {
        if (m.role !== "assistant") return m;
        const orig = origAssistants[aIdx];
        aIdx += 1;
        if (orig === undefined || orig === m) return m;
        const at = scene.work.indexOf(m);
        if (at >= 0) {
          scene.work[at] = orig;
          changed = true;
        }
        return orig;
      });
      if (!changed) return [];
      piece.pieceRef.activeMessages = nextActive;
      thing.state = "carried";
      delete thing.note;
      thing.thinkingRef.broughtBack = true;
      return measure("restore");
    }
    return [];
  }

  /** A stretch of work named by its calls, a thing of the window from when it is let go. */
  #stretch(name: string, scene: Scene, calls: number): Thing | undefined {
    const stretch = stretchOf(name);
    if (stretch === undefined) return undefined;
    const span = this.#span(scene.work, stretch.first, stretch.last);
    if (span === undefined || span === "reversed") return undefined;
    const held = scene.work.slice(span[0], span[1]);
    const text = stretchText(held);
    const since = this.#things.get(`call:${stretch.first}`)?.since ?? calls;
    const thing: Thing = { name: name.trim(), kind: "work", what: { from: stretch.first, to: stretch.last }, since, text, tokens: this.#tokens(held), state: "carried", work: { first: stretch.first, last: stretch.last, original: held } };
    this.#things.set(thing.name, thing);
    return thing;
  }

  /** Messages of a piece brought back whole from Pi's immutable entry log: preserves any inner let-go call lines and respects whether `thinking:<turn>` is currently let go. */
  #againPiece(piece: Thing, words: WindowWords): Message[] {
    const ref = piece.pieceRef;
    if (ref === undefined) return [];
    const thinkingName = piece.name.startsWith("piece:") ? `thinking:${piece.name.slice("piece:".length)}` : `thinking:${ref.turn}`;
    const thinkingLetGo = this.#things.get(thinkingName)?.state === "let_go";
    return this.#again(ref.original, words).map((m) => (thinkingLetGo ? stripThinking(m) : m));
  }

  /**
   * Reconciles earlier pieces (`piece:`, `scene:`, `thinking:`) with `scene.work` once on a stretch's
   * first request. On Pi Durable, previously written `rph.window` edits are already reflected in
   * `scene.work`; binding detects them without emitting duplicate edits, preserving prompt caches.
   * Where `sizes.thinkingCrosses === false`, any earlier piece whose thinking is still present in
   * `scene.work` (and was not explicitly brought back) is quietly let go before the first request.
   */
  #bindPast(scene: Scene): void {
    const insideLetGoScene = new Set<string>();
    // 1. Bind scenes let go in an earlier stretch.
    for (const thing of this.#things.values()) {
      if (thing.sceneRef === undefined || thing.state === "gone") continue;
      const saved = this.#restoredPast.get(thing.name);
      if (saved?.state !== "let_go") continue;
      const targetHash = saved.at?.message;
      const lineMsg =
        targetHash !== undefined
          ? scene.work.find((m) => m.role === "user" && hashOf(textOf(m)) === targetHash)
          : undefined;
      if (lineMsg !== undefined) {
        thing.state = "let_go";
        if (saved.note !== undefined) thing.note = saved.note;
        thing.sceneRef.line = lineMsg;
        for (const pname of thing.sceneRef.pieceNames) insideLetGoScene.add(pname);
      } else {
        this.#queued.push({ op: "let_go", name: thing.name, ...(saved.note !== undefined ? { note: saved.note } : {}), quiet: true });
      }
    }
    // 2. Bind each earlier piece to its live messages or its already-stored let-go line in `scene.work`.
    for (const thing of this.#things.values()) {
      if (thing.pieceRef === undefined || thing.state === "gone") continue;
      const saved = this.#restoredPast.get(thing.name);
      if (insideLetGoScene.has(thing.name)) {
        if (saved?.state === "let_go") {
          thing.state = "let_go";
          if (saved.note !== undefined) thing.note = saved.note;
        }
        continue;
      }
      const range = thing.pieceRef.range;
      if (range === undefined) continue;
      const live = scene.work.slice(range[0], range[1]);
      if (live.length === 0) continue;
      if (
        saved?.state === "let_go" &&
        live.length === 1 &&
        live[0]?.role === "user" &&
        (saved.at === undefined || hashOf(textOf(live[0])) === saved.at.message)
      ) {
        thing.state = "let_go";
        if (saved.note !== undefined) thing.note = saved.note;
        thing.pieceRef.line = live[0];
      } else {
        thing.pieceRef.activeMessages = [...live];
        if (saved?.state === "let_go") {
          this.#queued.push({ op: "let_go", name: thing.name, ...(saved.note !== undefined ? { note: saved.note } : {}), quiet: true });
        }
      }
    }
    // 3. Bind each `thinking:<turn>` item and enforce `sizes.thinkingCrosses === false` at piece boundaries.
    for (const thing of this.#things.values()) {
      if (thing.thinkingRef === undefined || thing.state === "gone") continue;
      const saved = this.#restoredPast.get(thing.name);
      if (saved?.broughtBack === true) thing.thinkingRef.broughtBack = true;
      const piece = this.#things.get(thing.thinkingRef.pieceName);
      const active = piece?.pieceRef?.activeMessages;
      if (active !== undefined) {
        if (!hasThinking(active)) {
          // Already stripped in Pi's `view.contributions`: reflect state without emitting a redundant edit.
          thing.state = "let_go";
          if (saved?.note !== undefined) thing.note = saved.note;
        } else if (saved?.state === "let_go") {
          this.#queued.push({ op: "let_go", name: thing.name, ...(saved.note !== undefined ? { note: saved.note } : {}), quiet: true });
        } else if (this.#d.thinkingCrosses === false && thing.thinkingRef.broughtBack !== true) {
          this.#queued.push({ op: "let_go", name: thing.name, quiet: true });
        }
      } else if (saved?.state === "let_go") {
        thing.state = "let_go";
        if (saved.note !== undefined) thing.note = saved.note;
      }
    }
  }

  /** Messages of a stretch brought back, as its things now stand: a result let go stays its line, one carried is itself. */
  #again(messages: readonly Message[], words: WindowWords): Message[] {
    return messages.map((message) => {
      if (message.role === "toolResult") {
        const thing = this.#things.get(`call:${message.toolCallId}`);
        if (thing?.call !== undefined && thing.places === undefined) return thing.state === "let_go" ? (thing.call.line ?? message) : thing.call.result;
      }
      const home = this.#homes.find((candidate) => candidate.current === message || candidate.placed === message);
      return home === undefined ? message : this.#rendered(home, words);
    });
  }

  /** Puts each message that holds a thing's places, made again as its things now stand, where it stands in `scene`. False where none of them is in the request. */
  #render(places: readonly Place[], scene: Scene, words: WindowWords): boolean {
    let any = false;
    for (const home of new Set(places.map((place) => place.home))) {
      const list = scene.fixed.includes(home.current) ? scene.fixed : scene.work.includes(home.current) ? scene.work : undefined;
      if (list === undefined) continue;
      const at = list.indexOf(home.current);
      list[at] = this.#remade(home, words);
      any = true;
    }
    return any;
  }

  /** What a message made again from what was placed puts in its text, in order: each frozen cut and each thing let go in it (and not inside another let go) its line where its text was. */
  #cutsOf(home: Home, words: WindowWords): Cut[] {
    const cuts: Cut[] = [...(home.frozen ?? [])];
    for (const thing of home.things) {
      if (thing.state !== "let_go" || (thing.outer !== undefined && !this.#shown(thing.outer))) continue;
      let first = true;
      for (const place of thing.places ?? []) {
        for (const [start, end] of place.ranges) {
          if (place.home === home) cuts.push({ start, end, text: first ? this.#line(words, thing, thing.note) : "", owner: thing.name });
          first = false;
        }
      }
    }
    // cutText advances over the union while emitting each overlapping pointer.
    return cuts.sort((a, b) => a.start - b.start);
  }

  /** Makes a home's message again as its things now stand, as its requests carry it from now on: the message, which is its current one. */
  #remade(home: Home, words: WindowWords): Message {
    const cuts = this.#cutsOf(home, words);
    home.cuts = cuts;
    home.current = this.#rendered(home, words, cuts);
    return home.current;
  }

  /** A message made again from what was placed, each thing let go in it (and not inside another let go) a line where its text was. */
  #rendered(home: Home, words: WindowWords, cuts = this.#cutsOf(home, words)): Message {
    if (cuts.length === 0) return home.placed;
    const message = cutMessage(home.placed, cuts);
    this.#d.copied?.(home.placed, message);
    const made = madeOf(home.placed);
    if (made !== undefined) madeAs(message, made);
    return message;
  }

  /**
   * A handoff: one message in place of everything after the opening block, the agent's note and the
   * things it keeps whole; every other thing is gone from the window, to come back after it. Made
   * again after a restart (`quiet`), it goes in place of the work up to its own call alone, as it
   * did in the run that asked it: what came after that stands as it stood, and stays as it was in
   * the window.
   */
  #handoff(change: Extract<Change, { op: "handoff" }>, scene: Scene, words: WindowWords): Done[] {
    const before = this.#tokens([...scene.fixed, ...scene.work]);
    const kept = change.keep.flatMap((name) => this.#keptOf(name));
    const laid = this.#laid(words, change.note, kept);
    const message = madeAs({ role: "user", content: laid.text, timestamp: this.#d.trace.clock.now() } as Message, "brief");
    const home: Home = { placed: message, current: message, part: "brief", things: [], made: "handoff" };
    const at = change.quiet === true ? groupOf(scene.work, change.after) : undefined;
    const stays = change.quiet === true ? scene.work.slice(at === undefined ? 0 : at[1] + 1) : [];
    const after = new Set(stays.flatMap((message_) => (message_.role === "toolResult" ? [message_.toolCallId] : [])));
    // What came after it stays as it was: the results there, and each thing placed in a message there (what a later stretch of a standing session was handed), with its message.
    const staying = new Set(stays);
    const stayingHomes = this.#homes.filter((one) => staying.has(one.current));
    for (const thing of this.#things.values()) {
      if (thing.places === undefined && thing.call !== undefined && after.has(thing.call.id)) continue;
      if (thing.places !== undefined && thing.places.length > 0 && thing.places.every((place) => staying.has(place.home.current))) continue;
      delete thing.places;
      delete thing.outer;
      // A stretch that leaves the window is its text by its name, and no stretch of the work any more.
      delete thing.work;
      if (thing.call !== undefined) delete thing.call.line;
      if (thing.state === "gone" && thing.left !== undefined) continue;
      thing.state = "gone";
      thing.left = "handoff";
      delete thing.note;
    }
    for (const { name, text } of kept) {
      const range = laid.at.get(name);
      if (range === undefined) continue;
      const thing = this.#things.get(name) ?? this.#keptStretch(name, text);
      thing.state = "carried";
      delete thing.left;
      thing.places = [{ home, ranges: [range] }];
      home.things.push(thing);
    }
    for (const home_ of this.#homes) if (!staying.has(home_.current)) home_.things.length = 0;
    this.#homes.length = 0;
    this.#homes.push(home, ...stayingHomes);
    // What the handoff was asked in, so a run that goes on after a restart drops what came before it.
    this.#handedAfter = { note: change.note, keep: [...change.keep], after: change.after };
    scene.fixed.splice(0, scene.fixed.length, message);
    scene.work.splice(0, scene.work.length, ...stays);
    const items = kept.map(({ name }) => ({ id: name, tokens: this.#things.get(name)?.tokens ?? 0 }));
    return [{ action: "handoff", items, spared: before - this.#tokens([...scene.fixed, ...scene.work]), quiet: change.quiet === true }];
  }

  /** A stretch of work a handoff keeps by its name, as a thing of the window. */
  #keptStretch(name: string, text: string): Thing {
    const stretch = stretchOf(name);
    const thing: Thing = { name, kind: "work", what: stretch !== undefined ? { from: stretch.first, to: stretch.last } : {}, since: this.#last?.call ?? 0, text, tokens: tokensOf(text, this.#d.ratio()), state: "carried" };
    this.#things.set(name, thing);
    return thing;
  }

  /** The name of the thing let go that a thing's text stands inside, in the same message, where there is one. */
  #letGoAround(thing: Thing): string | undefined {
    for (let at = thing.outer; at !== undefined; at = at.outer) if (at.state === "let_go") return at.name;
    return undefined;
  }

  /**
   * What was let go before the window was made again (a restart, a later stretch of a standing
   * session) and was not found as it stood. A stretch of work whose line the work holds, found by
   * what that line was when it was kept (its hash), never by its words made again: let go there,
   * its text and size as kept, brought back whole from what was kept, laid as one message. One whose
   * calls the work still holds is let go again as it was. A stretch, or a call's result, that the
   * work holds neither whole nor as its line is gone, its text kept, to come back after the work:
   * nothing kept is dropped because a line does not match.
   */
  async #restoredLetGo(scene: Scene): Promise<void> {
    const words = await this.#d.words();
    this.#words = words;
    for (const [name, saved] of this.#restored) {
      const unreadable = unreadableOf(saved);
      const text = saved.text ?? (saved.unreadable === true ? "" : undefined);
      if (text === undefined) continue;
      if (saved.kind === "call") {
        // Its result in the work was found already (`#seen`), whole or as its line.
        if (scene.work.some((message) => message.role === "toolResult" && `call:${message.toolCallId}` === name)) continue;
      } else {
        const range = stretchOf(name);
        if (range === undefined) continue;
        const kept = saved.at?.message;
        // Kept by a build before the line's hash was kept: by its line as the words make it now.
        const line = kept === undefined ? this.#line(words, { name, kind: "work", what: saved.what, tokens: saved.tokens }, saved.note) : undefined;
        const message = scene.work.find((one) => one.role === "user" && (kept !== undefined ? hashOf(textOf(one)) === kept : textOf(one) === line));
        if (message !== undefined) {
          this.#restored.delete(name);
          const original = madeAs({ role: "user", content: [{ type: "text", text }], timestamp: (message as Message).timestamp } as Message, "brief");
          this.#things.set(name, { name, kind: "work", what: saved.what, since: saved.since, text, tokens: saved.tokens, state: "let_go", ...(saved.note !== undefined ? { note: saved.note } : {}), ...unreadable, work: { first: range.first, last: range.last, original: [original], line: message } });
          continue;
        }
        // The work holds its calls: the let-go asked again puts it in place.
        if (this.#span(scene.work, range.first, range.last) !== undefined) {
          this.#restored.delete(name);
          continue;
        }
      }
      this.#restored.delete(name);
      if (!this.#things.has(name)) this.#things.set(name, { name, kind: saved.kind, what: saved.what, since: saved.since, text, tokens: saved.tokens, state: "gone", ...(saved.left !== undefined ? { left: saved.left } : {}), ...unreadable });
    }
  }

  /**
   * The things brought back after the work that the window was made again with: each found in the
   * work by what its message was when it was kept (the hash of its whole text, and of what stood
   * where the thing stood), a thing of that message again, carried or let go as it was left. The
   * work a standing session's next stretch goes on from, and a seat's, holds that message. Where
   * the work does not (a session's file keeps none of the window's own messages), it is brought back
   * again after the call its message stood after, as it was, and let go again where it was.
   */
  async #refindBacks(scene: Scene): Promise<Done[]> {
    const backs = this.#backs;
    this.#backs = [];
    const words = await this.#d.words();
    this.#words = words;
    const taken = new Set<number>();
    const done: Done[] = [];
    for (const saved of backs) {
      const at = saved.at;
      const copy = saved.source ? this.#d.sourceCopy?.(saved.source, scene.work) ?? "unknown" : undefined;
      if (copy === "unknown") throw new Error("unknown");
      const index = copy === "absent" || at === undefined ? -1 : scene.work.findIndex((message, place) => (!copy || copy === message) && !taken.has(place) && message.role === "user" && hashOf(textOf(message)) === at.message && hashOf(textOf(message).slice(at.start, at.end)) === at.hash);
      const message = scene.work[index];
      if (copy && copy !== "absent" && !message) throw new Error("stale");
      if (at === undefined || message === undefined) {
        if (!this.#things.has(saved.name) && (saved.text !== undefined || saved.unreadable === true)) this.#things.set(saved.name, { name: saved.name, kind: saved.kind, ...(saved.source ? { source: saved.source } : {}), what: saved.what, since: saved.since, text: saved.text ?? "", tokens: saved.tokens, state: "gone", ...(saved.hash !== undefined ? { hash: saved.hash } : {}), ...unreadableOf(saved) });
        this.#queued.push({ op: "bring_back", name: saved.name, quiet: true, ...(saved.back?.after !== undefined ? { after: saved.back.after } : {}) });
        if (saved.state === "let_go") this.#queued.push({ op: "let_go", name: saved.name, ...(saved.note !== undefined ? { note: saved.note } : {}), quiet: true });
        continue;
      }
      taken.add(index);
      // The message as it was laid: a thing let go in it whole again behind its line.
      const letGo = saved.state === "let_go" && saved.text !== undefined;
      const placed = letGo && saved.text !== undefined ? cutMessage(message, [{ start: at.start, end: at.end, text: saved.text }]) : message;
      const range: [number, number] = letGo && saved.text !== undefined ? [at.start, at.start + saved.text.length] : [at.start, at.end];
      if (placed !== message) {
        const mark = madeOf(message);
        if (mark !== undefined) madeAs(placed, mark);
        this.#d.copied?.(message, placed);
      }
      const home: Home = { placed, current: message, part: "brief", things: [], made: "back", ...(saved.back?.after !== undefined ? { after: saved.back.after } : {}), ...(letGo ? { cuts: [{ owner: saved.name, start: range[0], end: range[1], text: textOf(message).slice(at.start, at.end) }] } : {}) };
      const thing: Thing = { name: saved.name, kind: saved.kind, ...(saved.source ? { source: saved.source } : {}), what: saved.what, since: saved.since, text: saved.text ?? textOf(message).slice(at.start, at.end), tokens: saved.tokens, state: letGo ? "let_go" : "carried", places: [{ home, ranges: [range] }], ...(saved.note !== undefined && letGo ? { note: saved.note } : {}), ...(saved.door !== undefined && letGo ? { door: saved.door } : {}), ...(saved.hash !== undefined ? { hash: saved.hash } : {}), ...unreadableOf(saved) };
      this.#homes.push(home);
      const existing = this.#things.get(saved.name);
      // A newer copy of an item handed to a standing session's next stretch: one whose copies add keeps this one under `earlier:`; any other replaces it for good.
      if (existing !== undefined && existing.hash !== undefined && saved.hash !== undefined && existing.hash !== saved.hash) {
        if (existing.adds === true) {
          home.things.push(thing);
          this.#earlier(thing);
        } else {
          const replaced = this.#replaceIn(home, [{ thing, range }], scene, words);
          if (replaced !== undefined) done.push(replaced);
        }
        continue;
      }
      this.#things.delete(saved.name);
      this.#things.set(saved.name, thing);
      home.things.push(thing);
    }
    return done;
  }

  /**
   * Where an item handed to a stretch stands in the message that holds it as its requests carry it,
   * its text or its line: the message's time, the stretch of its text, and the hash of what stands
   * there. Undefined where that cannot be said (a thing inside another let go).
   */
  #sentAt(thing: Thing, home: Home): KeptThing["at"] {
    const range = this.#rangesIn(thing, home)[0];
    if (range === undefined) return undefined;
    const cuts = home.current === home.placed ? [] : home.cuts;
    if (cuts === undefined) return undefined;
    const moved = movedBy(cuts, range[0], range[1]);
    if (moved === undefined) return undefined;
    const sent = textOf(home.current);
    return { message: hashOf(sent), start: moved[0], end: moved[1], hash: hashOf(sent.slice(moved[0], moved[1])) };
  }

  /**
   * The items earlier stretches of a standing session were handed, found in the work this one goes
   * on from where its window kept them standing: each message by its time and what stands where each
   * of its items stood. Each found is a thing of the window again, in the state it was left in, the
   * text of one let go whole again behind its line. A copy of an item whose newer copy this stretch
   * was handed leaves: the `replaced` line in its place for good, and the trace told. One not found
   * is gone, to come back after the work where its text was kept, and is dropped where it was not.
   */
  async #refind(scene: Scene): Promise<Done[]> {
    const pending = this.#pending;
    this.#pending = [];
    const words = await this.#d.words();
    this.#words = words;
    // Each message by the hash of its whole text as it was kept, which no other message's time or text can stand in for.
    const byMessage = new Map<string, KeptThing[]>();
    for (const saved of pending) {
      const at = saved.at;
      if (at === undefined) continue;
      byMessage.set(at.message, [...(byMessage.get(at.message) ?? []), saved]);
    }
    const hashes = new Map<Message, string>();
    const hashOfMessage = (message: Message): string => {
      let hash = hashes.get(message);
      if (hash === undefined) {
        hash = hashOf(textOf(message));
        hashes.set(message, hash);
      }
      return hash;
    };
    const taken = new Set<number>();
    const done: Done[] = [];
    for (const [whole, saved] of byMessage) {
      const index = scene.work.findIndex((message, at) => !taken.has(at) && message.role === "user" && hashOfMessage(message) === whole && saved.every((one) => one.at !== undefined && hashOf(textOf(message).slice(one.at.start, one.at.end)) === one.at.hash));
      if (index >= 0) taken.add(index);
      const message = scene.work[index];
      if (message === undefined) {
        for (const one of saved) {
          if ((one.text !== undefined || one.unreadable === true) && !this.#things.has(one.name)) this.#things.set(one.name, { name: one.name, kind: one.kind, what: one.what, since: one.since, text: one.text ?? "", tokens: one.tokens, state: "gone", ...unreadableOf(one) });
        }
        continue;
      }
      // The message as it was laid: each thing let go in it whole again behind its line.
      const ordered = [...saved].sort((a, b) => (a.at?.start ?? 0) - (b.at?.start ?? 0));
      const behind: Cut[] = ordered.flatMap((one) => (one.state === "let_go" && one.text !== undefined && one.at !== undefined ? [{ start: one.at.start, end: one.at.end, text: one.text }] : []));
      const placed = behind.length === 0 ? message : cutMessage(message, behind);
      if (placed !== message) {
        const mark = madeOf(message);
        if (mark !== undefined) madeAs(placed, mark);
        this.#d.copied?.(message, placed);
      }
      // What stands in the message in place of each thing let go in it: its line, as it was made, whatever the words are now.
      const cuts: Cut[] = ordered.flatMap((one) => {
        const range = one.state === "let_go" && one.text !== undefined && one.at !== undefined ? movedBy(behind, one.at.start, one.at.end) : undefined;
        return range === undefined || one.at === undefined ? [] : [{ start: range[0], end: range[1], text: textOf(message).slice(one.at.start, one.at.end) }];
      });
      const home: Home = { placed, current: message, part: "brief", things: [], later: true, ...(cuts.length > 0 ? { cuts } : {}) };
      const old: { thing: Thing; range: readonly [number, number] }[] = [];
      for (const one of ordered) {
        const range = one.at === undefined ? undefined : movedBy(behind, one.at.start, one.at.end);
        if (range === undefined) continue;
        const text = one.state === "let_go" && one.text !== undefined ? one.text : textOf(placed).slice(range[0], range[1]);
        const thing: Thing = { name: one.name, kind: one.kind, what: one.what, since: one.since, text, tokens: one.tokens, state: one.state === "let_go" ? "let_go" : "carried", places: [{ home, ranges: [range] }], ...(one.note !== undefined ? { note: one.note } : {}), ...(one.door !== undefined && one.state === "let_go" ? { door: one.door } : {}), ...unreadableOf(one), ...(one.atHand !== undefined ? { atHand: one.atHand } : {}), ...(one.hash !== undefined ? { hash: one.hash } : {}), ...(one.piece !== undefined ? { piece: one.piece } : {}), ...(one.adds === true ? { adds: true as const } : {}) };
        const newer = this.#things.get(one.name);
        // A newer copy of it was handed to this stretch: one whose copies add stays where it was laid, a thing of its own; any other is the copy before it, and leaves.
        if (newer !== undefined && newer.adds !== true) old.push({ thing, range });
        else {
          home.things.push(thing);
          if (newer !== undefined) this.#earlier(thing);
          else this.#things.set(one.name, thing);
        }
      }
      this.#homes.push(home);
      if (old.length === 0) continue;
      const replaced = this.#replaceIn(home, old, scene, words);
      if (replaced !== undefined) done.push(replaced);
    }
    return done;
  }

  /**
   * A copy of an item whose copies add, as a newer copy is placed: it stops being the newest and
   * takes a name of its own, `earlier:<n>:<name>`, n given once for that name and never again. Its
   * text and its place stay as they are; one let go has its line made again under that name at the
   * next request.
   */
  #earlier(thing: Thing): void {
    const n = this.#earlierNext.get(thing.name) ?? 1;
    this.#earlierNext.set(thing.name, n + 1);
    const name = `earlier:${n}:${thing.name}`;
    if (this.#things.get(thing.name) === thing) this.#things.delete(thing.name);
    thing.name = name;
    this.#things.set(name, thing);
    const home = thing.places?.[0]?.home;
    if (thing.state === "let_go" && home !== undefined) this.#renamed.add(home);
  }

  /** Each message a copy let go in took its `earlier:` name in, made again where it stands in `scene`: whether any was. */
  async #reshown(scene: Scene): Promise<boolean> {
    const words = await this.#d.words();
    this.#words = words;
    let any = false;
    for (const home of this.#renamed) {
      const list = scene.fixed.includes(home.current) ? scene.fixed : scene.work.includes(home.current) ? scene.work : undefined;
      if (list === undefined) continue;
      list[list.indexOf(home.current)] = this.#remade(home, words);
      any = true;
    }
    this.#renamed.clear();
    return any;
  }

  /**
   * The copies of items handed again since the last request (`place`), each the `replaced` line
   * where it stood, for good: what each step did, for the trace.
   */
  async #replaceOld(scene: Scene): Promise<Done[]> {
    const replacing = this.#replacing;
    this.#replacing = [];
    const words = await this.#d.words();
    this.#words = words;
    const byHome = new Map<Home, { thing: Thing; range: readonly [number, number] }[]>();
    for (const thing of replacing) {
      const home = thing.places?.[0]?.home;
      const range = home === undefined ? undefined : this.#rangesIn(thing, home)[0];
      if (home === undefined || range === undefined) continue;
      byHome.set(home, [...(byHome.get(home) ?? []), { thing, range }]);
    }
    return [...byHome].flatMap(([home, old]) => this.#replaceIn(home, old, scene, words) ?? []);
  }

  /**
   * Each copy of an item handed again, the `replaced` line where it stood, for good: in its home's
   * message as placed, each other thing there moved by it, the message made again as its things
   * stand and put where it stands in `scene`. What it did, for the trace; nothing where the request
   * does not hold that message.
   */
  #replaceIn(home: Home, old: readonly { thing: Thing; range: readonly [number, number] }[], scene: Scene, words: WindowWords): Done | undefined {
    const list = scene.fixed.includes(home.current) ? scene.fixed : scene.work.includes(home.current) ? scene.work : undefined;
    if (list === undefined || old.length === 0) return undefined;
    const index = list.indexOf(home.current);
    const before = this.#tokens([...scene.fixed, ...scene.work]);
    const lines: Cut[] = old.map(({ thing, range }) => ({ start: range[0], end: range[1], text: words.line("replaced", { name: thing.name, tokens: thing.tokens }) ?? "" })).sort((a, b) => a.start - b.start);
    const gone = new Set(old.map(({ thing }) => thing));
    home.things.splice(0, home.things.length, ...home.things.filter((thing) => !gone.has(thing)));
    for (const thing of home.things) {
      const range = this.#rangesIn(thing, home)[0];
      const moved = range === undefined ? undefined : movedBy(lines, range[0], range[1]);
      if (moved !== undefined) thing.places = [{ home, ranges: [moved] }];
    }
    if (home.frozen !== undefined) {
      home.frozen = home.frozen.flatMap((cut) => {
        const moved = movedBy(lines, cut.start, cut.end);
        return moved === undefined ? [] : [{ start: moved[0], end: moved[1], text: cut.text }];
      });
    }
    const placed = cutMessage(home.placed, lines);
    const mark = madeOf(home.placed);
    if (mark !== undefined) madeAs(placed, mark);
    this.#d.copied?.(home.placed, placed);
    home.placed = placed;
    list[index] = this.#remade(home, words);
    const after = this.#tokens([...scene.fixed, ...scene.work]);
    return { action: "replaced", items: old.map(({ thing }) => ({ id: thing.name, tokens: thing.tokens })), spared: before - after, quiet: false };
  }

  /**
   * What is let go or gone, and what is carried whole in a message the window made (a handoff's
   * fresh window, what brought a thing back after the work), each with its text, in the order the
   * things came into the window; and the handoff made: what a window made after a restart puts back
   * in place. A thing brought back after the work keeps the call whose results it came after.
   */
  kept(): KeptWindow {
    this.#checkSources();
    const things: KeptThing[] = [];
    for (const thing of this.#things.values()) {
      const home = thing.places?.[0]?.home;
      // An item handed to a stretch, in the work where it was laid: kept by where it stands there, its text only where the work does not hold it whole.
      const handed = thing.hash !== undefined && thing.state !== "gone" && home !== undefined && home.later === true && home.made === undefined ? home : undefined;
      // A stretch, piece, or scene of work let go, by the line that stands for it, so a later window finds it there whatever the words are then.
      const line = thing.state === "let_go" ? (thing.work?.line ?? thing.pieceRef?.line ?? thing.sceneRef?.line) : undefined;
      // A thing brought back after the work, by where its message stands, so a later window finds that message rather than laying another.
      const back = home?.made === "back" && thing.state !== "gone" ? home : undefined;
      const at = handed !== undefined ? this.#sentAt(thing, handed) : line !== undefined ? { message: hashOf(textOf(line)), start: 0, end: textOf(line).length, hash: hashOf(textOf(line)) } : back !== undefined ? this.#sentAt(thing, back) : undefined;
      const pastRef = thing.pieceRef !== undefined || thing.sceneRef !== undefined || thing.thinkingRef !== undefined;
      const keepThinkingBack = thing.thinkingRef?.broughtBack === true && thing.state === "carried";
      if (!thing.source && thing.state === "carried" && at === undefined && !keepThinkingBack && (home?.made === undefined || home.made === "open")) continue;
      // Past pieces/scenes/thinking come from Pi's immutable entry log on each stretch: keep their state only when let go, explicitly brought back, or brought back after work.
      if (pastRef && thing.state === "gone") continue;
      things.push({
        name: thing.name,
        kind: thing.kind,
        ...(thing.source ? { source: thing.source } : {}),
        what: thing.what,
        // An item handed to a stretch and held whole is found by where it stands, its text not kept; past pieces/scenes/thinking are restored from Pi's entry log (no need to duplicate their transcript in `KeptWindow`); one brought back after the work keeps its text, for a work that holds none of the window's own messages.
        ...((handed !== undefined && thing.state === "carried" && at !== undefined) || (pastRef && back === undefined) ? {} : thing.unreadable === true ? { unreadable: true as const, ...(thing.textHash !== undefined ? { textHash: thing.textHash } : {}) } : { text: thing.text }),
        tokens: thing.tokens,
        since: thing.since,
        state: thing.state,
        ...(thing.note !== undefined ? { note: thing.note } : {}),
        ...(thing.left !== undefined ? { left: thing.left } : {}),
        ...(home?.made === "back" ? { back: home.after !== undefined ? { after: home.after } : {} } : {}),
        ...(thing.hash !== undefined ? { hash: thing.hash } : {}),
        ...(at !== undefined ? { at } : {}),
        ...((handed !== undefined || thing.source) && thing.atHand !== undefined ? { atHand: thing.atHand } : {}),
        ...(handed !== undefined && thing.piece !== undefined ? { piece: thing.piece } : {}),
        ...(thing.adds === true ? { adds: true as const } : {}),
        // A custom line (the rescue's door, or another's hand `let_go_by`): laid again after a restart, whatever the work comes back holding.
        ...(thing.door !== undefined && thing.state === "let_go" ? { door: thing.door } : {}),
        ...(thing.thinkingRef?.broughtBack === true ? { broughtBack: true as const } : {}),
      });
    }
    // Each answer carried whole, by the size it was counted at, so a window made again lists it the same.
    const sizes = Object.fromEntries([...this.#things.values()].filter((thing) => thing.kind === "call" && thing.state === "carried" && thing.call !== undefined).map((thing) => [thing.name, thing.tokens]));
    return { things, ...(this.#handedAfter !== undefined ? { handoff: this.#handedAfter } : {}), ...(this.#opened.size > 0 ? { opened: [...this.#opened].map(([name, open]) => ({ name, seen: open.seen })) } : {}), ...(this.#earlierNext.size > 0 ? { earlier: Object.fromEntries(this.#earlierNext) } : {}), ...(Object.keys(sizes).length > 0 ? { sizes } : {}) };
  }

  /**
   * A window made again after a restart, from what was kept: the handoff made, each thing brought
   * back after the work where its message stood, and each thing let go, are put in place again at
   * its first request, quietly (they were told when they were made). A thing whose text the work
   * the restart goes on from may no longer hold (one gone, one the handoff keeps, one brought back
   * after the work) is a thing of the window again, gone, its text kept.
   */
  #restore(kept: KeptWindow): void {
    for (const [name, next] of Object.entries(kept.earlier ?? {})) this.#earlierNext.set(name, next);
    for (const [name, tokens] of Object.entries(kept.sizes ?? {})) this.#sizes.set(name, tokens);
    if (kept.handoff !== undefined) this.#queued.push({ op: "handoff", note: kept.handoff.note, keep: kept.handoff.keep, after: kept.handoff.after, quiet: true });
    for (const open of kept.opened ?? []) this.#queued.push({ op: "reopen", name: open.name, seen: open.seen });
    const handed = new Set(kept.handoff?.keep ?? []);
    for (const saved of kept.things) {
      const placed = this.#things.get(saved.name);
      if (this.#d.checkSource && !saved.source && ["prompt", "lore", "briefing", "carry"].includes(saved.kind)) throw new Error("unknown");
      if (saved.source || placed?.source) {
        if (!saved.source || !saved.text || saved.unreadable || (saved.back && !saved.at)) throw new Error("unknown");
        this.#checkSource(saved.source, saved.text, saved.name);
        if (saved.source.whole && saved.state !== "carried") throw new Error("stale");
        if (placed && (!isDeepStrictEqual(placed.source, saved.source) || placed.text !== saved.text)) throw new Error("stale");
        if (placed) {
          placed.tokens = saved.tokens;
          if (saved.state === "gone" || saved.back || handed.has(saved.name)) {
            this.#things.delete(saved.name);
          } else {
            if (!!saved.atHand !== !!placed.atHand || saved.note !== placed.note) throw new Error("stale");
            if (saved.atHand) continue;
          }
        } else if (saved.state !== "gone" && !saved.back && !handed.has(saved.name)) throw new Error("unknown");
      }
      // Past pieces/scenes/thinking (`piece:`, `scene:`, `thinking:`) are reconciled against Pi's `view.contributions` in `#bindPast`.
      if ((saved.kind === "piece" || saved.kind === "scene" || saved.kind === "thinking") && saved.back === undefined) {
        this.#restoredPast.set(saved.name, saved);
        continue;
      }
      // A thing brought back after the work, kept with where its message stood: found there at the first request, and brought back again only where the work does not hold that message.
      if (saved.back !== undefined && saved.at !== undefined && saved.state !== "gone" && !handed.has(saved.name)) {
        this.#backs.push(saved);
        continue;
      }
      // An item an earlier stretch was handed, where it stands in the work: found there at the first request.
      if (saved.at !== undefined && saved.hash !== undefined && saved.state !== "gone" && saved.back === undefined && !handed.has(saved.name)) {
        this.#pending.push(saved);
        continue;
      }
      if ((saved.state === "gone" || saved.back !== undefined || handed.has(saved.name)) && !this.#things.has(saved.name) && (saved.text !== undefined || saved.unreadable === true)) {
        this.#things.set(saved.name, { name: saved.name, kind: saved.kind, ...(saved.source ? { source: saved.source } : {}), what: saved.what, since: saved.since, text: saved.text ?? "", tokens: saved.tokens, state: "gone", ...(saved.state === "gone" && saved.left !== undefined ? { left: saved.left } : {}), ...(saved.hash !== undefined ? { hash: saved.hash } : {}), ...unreadableOf(saved) });
      }
      if (saved.back !== undefined) this.#queued.push({ op: "bring_back", name: saved.name, quiet: true, ...(saved.back.after !== undefined ? { after: saved.back.after } : {}) });
      if (saved.state === "let_go" && (saved.kind === "call" || saved.kind === "work") && (saved.text !== undefined || saved.unreadable === true)) this.#restored.set(saved.name, saved);
      if (saved.state === "let_go") this.#queued.push({ op: "let_go", name: saved.name, ...(saved.note !== undefined ? { note: saved.note } : {}), quiet: true });
    }
  }

  /**
   * A shared window opened: one message after the work laying it out as it was read, a thing for
   * it whole with a thing inside it for each part and one for its conversation, in place of what held
   * it before.
   */
  #openIn(change: Extract<Change, { op: "open" }>, scene: Scene, words: WindowWords): Done[] {
    this.#drop(change.name, scene);
    const { view } = change;
    const laid = laidOut(view, change.role, (fields) => words.kept(fields));
    const message = madeAs({ role: "user", content: laid.text, timestamp: this.#d.trace.clock.now() } as Message, "brief");
    const home: Home = { placed: message, current: message, part: "brief", things: [], made: "open", window: change.name };
    const since = this.#last?.call ?? 0;
    const room = { room: change.name, life: view.life };
    const thingAt = (name: string, what: JsonObject, [start, end]: [number, number], outer?: Thing): Thing => {
      const text = laid.text.slice(start, end);
      return { name, kind: "window", what, since, text, tokens: tokensOf(text, this.#d.ratio()), state: "carried", places: [{ home, ranges: [[start, end]] }], ...(outer !== undefined ? { outer } : {}) };
    };
    const whole = thingAt(`window:${change.name}`, room, [0, laid.text.length]);
    const inner = [...laid.parts].map(([part, range]) => thingAt(`window:${change.name}/${part}`, { ...room, room_part: part }, range, whole));
    if (laid.said !== undefined) inner.push(thingAt(`window:${change.name}#said`, { ...room, conversation: true }, laid.said, whole));
    for (const thing of [whole, ...inner]) {
      this.#things.set(thing.name, thing);
      home.things.push(thing);
    }
    scene.work.push(message);
    this.#homes.push(home);
    this.#opened.set(change.name, { seen: change.seen, life: view.life });
    return [];
  }

  /** What held a shared window opened leaves the request and the window: its message, and each thing of it not held elsewhere (by a handoff). */
  #drop(name: string, scene: Scene): void {
    const held = this.#homes.filter((home) => home.made === "open" && home.window === name);
    for (const home of held) {
      const at = scene.work.indexOf(home.current);
      if (at >= 0) scene.work.splice(at, 1);
      this.#homes.splice(this.#homes.indexOf(home), 1);
    }
    for (const thing of [...this.#things.values()]) {
      if (thing.kind !== "window" || thing.what["room"] !== name) continue;
      if (thing.places === undefined || thing.places.every((place) => held.includes(place.home))) this.#things.delete(thing.name);
    }
  }
}

/** A change of a shared window as `.prompts/window-changed.md` lays it out: who, the part and its edits' old and new text or its text whole, an amendment's reason, the lines said, the members added and removed. */
function changeFields(change: WindowChange): JsonObject {
  return {
    by: change.by,
    ...(change.part !== undefined ? { part: change.part } : {}),
    ...(change.edits !== undefined ? { edited: true, edits: change.edits.map((edit): JsonObject => ("text" in edit ? { text: edit.text } : { old: edit.old, new: edit.new, ...(edit.all ? { all: true } : {}) })) } : {}),
    ...(change.text !== undefined ? { rewritten: true, text: change.text } : {}),
    ...(change.reason !== undefined ? { amended: true, reason: change.reason } : {}),
    ...(change.said !== undefined ? { said: change.said.map((line) => ({ from: line.from, text: line.text })) } : {}),
    ...(change.members !== undefined
      ? { members: true, ...(change.members.add !== undefined ? { added: change.members.add.map((member) => ({ who: member.who, as: member.as, [member.as]: true })) } : {}), ...(change.members.remove !== undefined ? { removed: change.members.remove } : {}) }
      : {}),
  };
}
