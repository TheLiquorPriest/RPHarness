// A standing session's life (release 1.2.2's design, section 6; build 3's section 2.0): the agents of
// a chat that live across turns, each keyed by what it is (`character:c-12`, `gm`), with its work on
// a seat of its own (`SessionRecord`), an inbox, and stretches. What is said to a session is stored
// in its inbox before anything else happens to it. An idle session that is said words that wake
// begins a stretch at once: a fresh run of its agent on its own work, recorded under the turn that
// caused it, made by a team of its cause's (`CauseRun.team`), given what waits for it on its line,
// laid out by `.prompts/inbox.md`. It works one stretch at a time, and the next begins when one ends
// and waking words wait on its line. Words to it at work wait for its next stretch, or, urgent, go
// before it at its next request. Nothing here starts by a timer or by itself: a stretch begins
// because something was said to the session, and after a restart the next words go on from the
// work as it was cut.
//
// A say that waits is answered once by the stretch that took its words, with the words that stretch
// ends with, or early where the one waited on speaks back meanwhile; the answer an early end passed
// over comes later as words said to the waiter, as the answer to a say that did not wait does. A
// cause (a turn's run, a job's, the owner's words) is settled once every stretch it caused, through
// every session those woke, has ended and no waking words of it wait.
//
// This process holds a session only while it is at work: a stretch of it at work or being begun,
// words being given to it or waking it, its last words on their way back, or a say waiting on it.
// At rest it is let go, its seat closed where nothing else holds it, and the next words open it
// again. A listing reads each session's record and holds none of it.
//
// When the harness closes, no stretch begins after, each at work is stopped where it stands and its
// end recorded, and the close waits for everything begun here that no caller waits for (a session's
// stretches, a run of the owner's words to its end, an answer given back, words kept): nothing of it
// writes after the close.
import type { AgentRef, CallFailureKind, ChatPort, ForgetAnswer, JsonValue, Log, NamesPort, RunOutcome, Scope, SessionAtWork, StandingView, StorePort, StretchView, TraceEvent } from "../contract";
import type { WindowLife } from "../windows/api";
import { chatSegment, keySegment } from "../keys";
import type { Guidance } from "../files/api";
import type { Holds } from "../jobs/hold";
import { emptyUsage } from "../loop/budget";
import { PlaceLine } from "../loop/line";
import type { AgentRunner, Work } from "../loop/runner";
import type { CauseHandle, CauseIds, CauseRun, Heard, InboxItem, LineOf, Resolved, Say, SayAnswer, SessionKey, SessionRecord, SessionRecords, Speaker, StandingApi, StretchRecord, StretchStatus } from "./api";
import { joined } from "../agents/attachments";
import { entryOf, heardEntry, INBOX_PART, inboxText, speakerId } from "./inbox";
import { lines } from "../harness/means";

/** A run of its own for a stretch the owner's words alone woke (`run_started {run: "stretch"}`): a cause, which the harness ends once it is settled and its `run_ended` traced. */
export interface OwnerRun extends CauseRun {
  /** The run is over: its trace is flushed, the live view told, its writes waited for. */
  end(): Promise<void>;
}

/** What the standing sessions of a process are made with (RPH 3.6 gives each). */
export interface StandingDeps {
  /** The chat port: the line a stretch follows (`line`), the chat a branch was made from (`source`). */
  chat: Pick<ChatPort, "line" | "source">;
  /** What a call's `plays` names (`played`), and the names nearest one it finds nobody for (`near`); without `played`, no call that names one reaches a standing session. */
  names?: Pick<NamesPort, "played" | "near">;
  /** The host store: the chat's standing keys (`standing/<chat>/keys`), and the words said to a lead while no run of it works (`standing/<chat>/<key>/inbox`). */
  store: StorePort;
  now(): number;
  ids(): string;
  log: Log;
  /** The records of the sessions, each on its own seat; none where the host gives no `durable` port, and then no call reaches a standing session. */
  records?: SessionRecords;
  /** The guidance for a scope: whether a definition stands, and `.prompts/inbox.md`. */
  guidance(scope: Scope): Pick<Guidance, "definition" | "part">;
  /**
   * The chat at its head: the session of its newest scene, and its newest turn on its line (none
   * where it has played none). The owner's words between turns are recorded under that turn
   * (`InboxItem.turn`), so a swipe of that reply takes them back; a stretch no turn caused (the
   * owner's words, a job of no turn) is recorded under it (`StretchBegan.turn`).
   */
  head(user: string, chat: string): Promise<{ session: string; turn?: string }>;
  /** A run of its own for a stretch the owner's words alone woke, with the user's limits on a job's run, recorded under `scope.turn`. */
  ownerRun(scope: Scope & { turn: string }, key: SessionKey, definition: string): Promise<OwnerRun>;
  /** Records of the host's word that belong to no run at work: a run of their own, numbered from 1, with no agent, told to the host's trace and the chat's live view. */
  hostWord(scope: Scope, events: readonly TraceEvent[]): void;
  /** The owner's hand on runs and on sessions apart (the live hub's). */
  holds: Holds;
  /** The model layer told a stretch's session ended, as a sub-agent's is, so no warm read runs between its stretches; one its maker keeps warm after it (`MadeStretch.warmAfter`) is that maker's to end. */
  ended?(user: string, session: string): void;
}

/** The turn of words said before the chat played any: on every line, before every turn. */
const BEFORE_ANY = "";

/** The notices a stretch begun again at the owner's press is told by (`.prompts/notices.md`, `tried_again`). */
const NOTICES_PART = "notices";

/** A key's safe form, for a handle: every character outside `[A-Za-z0-9_-]` written `-`. */
function safeKey(key: SessionKey): string {
  return key.replace(/[^A-Za-z0-9_-]/g, "-");
}

/** The definition a key is of, and the id it plays where it plays one. */
function splitKey(key: SessionKey): { definition: string; plays?: string } {
  const colon = key.indexOf(":");
  return colon < 0 ? { definition: key } : { definition: key.slice(0, colon), plays: key.slice(colon + 1) };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** A cause as this process keeps it: its run, what of it waits and what of it works. */
interface CauseState {
  readonly run: CauseRun;
  readonly handle: CauseHandle;
  /** Waking words it caused that no stretch took yet. */
  readonly pending: Set<string>;
  /** Stretches at work that took words of it, or that it began. */
  readonly stretches: Set<Stretch>;
  /** How many stretches of each session it began: a handle names one stretch. */
  readonly nth: Map<SessionKey, number>;
  stopped: boolean;
  /** Its run is over: it was settled once, and what its run caused is ended (`settled`); nothing begins for it after. */
  over: boolean;
}

/** A stretch at work. */
interface Stretch {
  readonly id: string;
  readonly key: SessionKey;
  readonly turn: string;
  readonly began: number;
  /** The cause that began it, whose team made it. */
  readonly cause: CauseState;
  /** Every cause it counts to: the one that began it, and those of the words it took. */
  readonly causes: Set<CauseState>;
  readonly session: string;
  ref?: AgentRef;
  runner?: AgentRunner;
  work?: Work;
  stopped: boolean;
  /** The items it took, in the order taken. */
  readonly took: InboxItem[];
  /** Who it answers when it ends: the speakers of the words it took that woke it or that someone waits on, by id. */
  readonly callers: Map<string, Speaker>;
  /** The speakers whose words woke it, by id. */
  readonly wokenBy: Set<string>;
  /** Its place in the chat's line, while it holds one. */
  place?: (() => void) | undefined;
}

/** A waking item no stretch took yet, as this process knows it. */
interface Waking {
  from: string;
  owner: boolean;
  turn: string;
  cause?: CauseState;
}

/** A standing session of a chat, as this process holds it. */
interface Session {
  readonly key: SessionKey;
  readonly definition: string;
  readonly session: string;
  plays?: { id: string; name: string };
  readonly record: Promise<SessionRecord>;
  stretch?: Stretch;
  /** Its stretches are being begun one after another. */
  pumping: boolean;
  readonly waking: Map<string, Waking>;
  /** Says of its agent that wait now, and what they wait on (keys). */
  waits: number;
  readonly waitingOn: Map<string, number>;
  listening: number;
  /** Its last words on their way back to those it answers: it is not idle until they are given. */
  answering: number;
  /** Words being given to it now, until its record holds them. */
  giving: number;
  /** The items a stretch that failed before its input was laid gave back and were woken again for once: a second such failure leaves them waiting. */
  readonly again: Set<string>;
  /** The owner's press to go on after its stretch failed for good (`again`): the next stretch is begun for it, counted to its cause, with no words needed. */
  retry?: Retry;
}

/** A stretch begun again at the owner's press after one failed for good: the cause it counts to, the speakers the failed stretch answered, how the failed one's call failed, and the item its cause waits on until the stretch begins. */
interface Retry {
  readonly cause: CauseState;
  readonly callers: ReadonlyMap<string, Speaker>;
  readonly failure: CallFailureKind | "harness";
  readonly id: string;
}

/** A stretch that failed for good while its cause works, by its run and its agent's handle: what the owner's press to go on (`again`) begins again. */
interface Failed {
  readonly user: string;
  readonly chat: string;
  readonly key: SessionKey;
  readonly callers: ReadonlyMap<string, Speaker>;
  readonly failure: CallFailureKind | "harness";
}

/** Words to a lead or a helper, which have no record: as heard, and whether they would wake. */
interface Mail {
  heard: Heard;
  wake: boolean;
}

/** A turn's lead while its run works. */
interface Lead {
  readonly key: SessionKey;
  readonly ref: AgentRef;
  readonly runner: AgentRunner;
  readonly cause: CauseState | undefined;
  readonly scope: Scope & { turn: string };
  readonly mail: Mail[];
}

/** A say that waits. */
interface Waiter {
  readonly from: string;
  /** What it waits on: a key, or a window. */
  readonly target: string;
  readonly window?: string;
  readonly items: Set<string>;
  /** For a window: each member its words woke, with its answer once it gave one. */
  readonly members: Map<SessionKey, { by: SessionKey; stretch: string; status: StretchStatus; words: string } | undefined>;
  done: boolean;
  readonly resolve: (answer: SayAnswer) => void;
  readonly answer: Promise<SayAnswer>;
}

/** Words said into a window in this process: for `listen` of its members that are not sessions. */
interface WindowLine {
  id: string;
  from: Speaker;
  text: string;
  turn: string;
  urgent: boolean;
  at: number;
  /** Delivered into these sessions' inboxes, by key: they hear it there. */
  readonly delivered: Set<string>;
  readonly heardBy: Set<string>;
}

/** One chat's standing sessions, leads and helpers at work, and what waits between them. */
interface ChatState {
  readonly user: string;
  readonly chat: string;
  readonly sessions: Map<SessionKey, Session>;
  readonly leads: Map<SessionKey, Lead>;
  readonly helpers: Map<string, Mail[]>;
  readonly waiters: Set<Waiter>;
  readonly windows: Map<string, WindowLine[]>;
  /** What `plays` each routed key names. */
  readonly named: Map<SessionKey, { id: string; name: string }>;
  /** The owner's records of words that woke a stretch, traced in that stretch's run once it begins. */
  readonly untold: Map<string, TraceEvent[]>;
  /** Without the host's line: each turn in the order first met. */
  readonly met: Map<string, number>;
  /** Every session key this process has met in the chat (spoken to, or listed), and every turn's lead's key once its run worked here, held or not: what the owner may pause. */
  readonly known: Set<SessionKey>;
  /** Keys being forgotten now (`forget`): a record asked for meanwhile opens once the forget is done, as the key's first. */
  readonly forgetting: Map<SessionKey, Promise<void>>;
  places?: PlaceLine;
}

/** Words as `#deliver` takes them. */
interface Words {
  scope: Scope;
  from: Speaker;
  text: string;
  attached: { name: string; text: string }[];
  wake: boolean;
  urgent: boolean;
  turn: string;
  window?: string;
  purpose?: string;
  leave?: string[];
  cause?: CauseState;
  waiter?: Waiter;
  /** Already heard by the one it goes to (its wait ended on it). */
  heard?: boolean;
  /** An answer coming back: it ends no wait early. */
  answer?: boolean;
}

/** Words kept for a lead between its runs. */
type StoredWord = Heard & { wake: boolean };

export class Standing implements StandingApi {
  readonly #d: StandingDeps;
  readonly #chats = new Map<string, ChatState>();
  readonly #causes = new Map<string, CauseState>();
  /** The cause of each waking item no stretch took. */
  readonly #itemCause = new Map<string, CauseState>();
  /** Settles when anything of any session changes, and is replaced then. */
  #changed = Promise.withResolvers<void>();
  /** The harness closed: no stretch begins, and a listen gives back what it has. */
  #closed = false;
  /** What was begun here that no caller waits for, until it ends: `close` waits for each. */
  readonly #going = new Set<Promise<unknown>>();
  /** The stretches that failed for good while their causes work, by their run and then their agent's handle. */
  readonly #failed = new Map<string, Map<string, Failed>>();

  constructor(deps: StandingDeps) {
    this.#d = deps;
  }

  // ---------------------------------------------------------------- routing

  async route(scope: Scope, definition: string, plays: string | undefined, caller: AgentRef): Promise<{ key: SessionKey; plays?: { id: string; name: string } } | undefined> {
    const routed = await this.#resolved(scope, definition, plays);
    return routed === undefined || !("key" in routed) || routed.key === caller.key ? undefined : routed;
  }

  resolve(scope: Scope, definition: string, plays: string | undefined): Promise<Resolved> {
    return this.#resolved(scope, definition, plays);
  }

  async #resolved(scope: Scope, definition: string, plays: string | undefined): Promise<Resolved> {
    if (this.#d.records === undefined) return undefined;
    const found = await this.#d.guidance(scope).definition(definition);
    if (found?.standing !== true) return undefined;
    if (plays === undefined) return { key: definition };
    const names = this.#d.names;
    if (names?.played === undefined) return undefined;
    const named = await names.played(scope, plays, definition);
    if (named === undefined) {
      const near = await names.near?.(scope, definition, plays);
      return { nobody: true, ...(near !== undefined && near.length > 0 ? { near } : {}) };
    }
    const key = `${definition}:${named.id}`;
    this.#chat(scope.user, scope.chat).named.set(key, named);
    return { key, plays: named };
  }

  /**
   * The key words go to: one at work, met as it is written, or already resolved; a name of whom a
   * session plays, the key of whom the host finds for it; one the host finds nobody for, itself where
   * its record is already kept, else nobody, with the names nearest it the host gives, so that no
   * session is made for it.
   */
  async #keyOf(chat: ChatState, scope: Scope, key: SessionKey): Promise<{ key: SessionKey } | { nobody: true; near?: string[] }> {
    if (chat.leads.has(key) || chat.helpers.has(key) || chat.sessions.has(key) || chat.named.has(key)) return { key };
    const { definition, plays } = splitKey(key);
    if (plays === undefined) return { key };
    const resolved = await this.#resolved(scope, definition, plays);
    if (resolved === undefined) return { key };
    if ("key" in resolved) return { key: resolved.key };
    return (await this.#d.records?.exists(scope, key)) === true ? { key } : resolved;
  }

  /** A shared window's member as written, as the window keeps it: `@<definition>:<name>` of a definition that stands, as the key of whom the host finds for it, or nobody, with the nearest names it gives; anything else as written. */
  async member(scope: Scope, who: string): Promise<{ who: string } | { nobody: true; near?: string[] }> {
    if (!who.startsWith("@")) return { who };
    const { definition, plays } = splitKey(who.slice(1).trim());
    if (plays === undefined) return { who };
    const resolved = await this.#resolved(scope, definition.trim(), plays.trim());
    if (resolved === undefined) return { who };
    return "key" in resolved ? { who: `@${resolved.key}` } : resolved;
  }

  /** The key the owner's `to` names (`@<key>`, `@<definition>:<words>`, routed as a call's `plays` is): a standing session, or a lead's definition; none where it names neither. */
  async ownerKey(user: string, chat: string, to: string): Promise<SessionKey | undefined> {
    if (!to.startsWith("@")) return undefined;
    const at = to.slice(1).trim();
    const head = await this.#d.head(user, chat);
    const scope: Scope = { user, chat, session: head.session, ...(head.turn !== undefined ? { turn: head.turn } : {}) };
    const { definition, plays } = splitKey(at);
    const routed = await this.#resolved(scope, definition, plays);
    if (routed !== undefined) return "key" in routed ? routed.key : undefined;
    return (await this.#target(this.#chat(user, chat), at, scope)) !== undefined ? at : undefined;
  }

  // ---------------------------------------------------------------- saying and listening

  async say(say: Say): Promise<SayAnswer> {
    const chat = this.#chat(say.scope.user, say.scope.chat);
    const fromId = speakerId(say.from);
    if ("helper" in say.from && !chat.helpers.has(fromId)) chat.helpers.set(fromId, []);
    const cause = this.#causeOf(chat, say);
    const turn = say.scope.turn ?? (await this.#d.head(chat.user, chat.chat)).turn ?? BEFORE_ANY;
    let to = say.to;
    if (typeof to === "string") {
      const found = await this.#keyOf(chat, say.scope, to);
      if ("nobody" in found) return { kind: "off", why: "no-session" };
      to = found.key;
    }
    const waiter = say.wait ? this.#waiter(chat, fromId, typeof to === "string" ? to : to.window, typeof to === "string" ? undefined : to.window) : undefined;
    const words: Words = { scope: say.scope, from: say.from, text: say.text, attached: say.attached, wake: say.wake, urgent: say.urgent, turn, ...(say.purpose !== undefined ? { purpose: say.purpose } : {}), ...(say.leave !== undefined ? { leave: say.leave } : {}), ...(cause !== undefined ? { cause } : {}), ...(waiter !== undefined ? { waiter } : {}) };
    let given: { id: string; became: "at-work" | "inbox" | "woken" } | undefined;
    let nobody: { who: SessionKey; near?: string[] }[] = [];
    try {
      if (typeof to === "string") {
        given = await this.#deliver(chat, to, words);
        if (given === undefined) {
          this.#unwait(chat, waiter);
          return { kind: "off", why: "no-session" };
        }
      } else {
        const into = await this.#intoWindow(chat, to.window, to.hear, words, say.wait);
        nobody = into.nobody;
        if (into.reached === 0) {
          // Given to no member: every name found nobody, the answer is that alone; else, waited for, that no member was woken. Nobody is waited on.
          if (nobody.length > 0) {
            this.#unwait(chat, waiter);
            return { kind: "off", why: "no-session", nobody };
          }
          if (waiter !== undefined) {
            this.#unwait(chat, waiter);
            return { kind: "window", window: to.window, answers: [] };
          }
        }
        given = into;
      }
    } catch (error) {
      // Words that could not be given are waited on by nobody: the speaker is told of the failure, and no wait is left behind it.
      this.#unwait(chat, waiter);
      throw error;
    }
    const unfound = nobody.length > 0 ? { nobody } : {};
    if (waiter === undefined) return { kind: "given", item: given.id, became: given.became, ...unfound };
    return { ...(await this.#waitOn(chat, say.from, waiter, say.signal)), ...unfound };
  }

  /** A wait taken back before it was waited on: it ends, and is gone from the chat's waits. */
  #unwait(chat: ChatState, waiter: Waiter | undefined): void {
    if (waiter === undefined) return;
    waiter.done = true;
    chat.waiters.delete(waiter);
  }

  /**
   * Words into a window: a line of it for those who listen to it, and to each session of `hear` but the
   * speaker; a wait on another member's words there ends on these where they ask back, or where that
   * wait woke nobody. Each name is looked up first, and every member found is put on the wait at once,
   * before any is given the words, so that no member's stretch ends the wait before the others are on
   * it. A name that finds nobody is given nothing, and comes back with the names nearest it.
   */
  async #intoWindow(chat: ChatState, window: string, hear: readonly SessionKey[], words: Words, wait: boolean): Promise<{ id: string; became: "at-work" | "inbox" | "woken"; reached: number; nobody: { who: SessionKey; near?: string[] }[] }> {
    const fromId = speakerId(words.from);
    const line: WindowLine = { id: this.#d.ids(), from: words.from, text: words.text, turn: words.turn, urgent: words.urgent, at: this.#d.now(), delivered: new Set(), heardBy: new Set([fromId]) };
    let lines = chat.windows.get(window);
    if (lines === undefined) chat.windows.set(window, (lines = []));
    lines.push(line);
    const endedFor = new Set<string>();
    for (const other of chat.waiters) {
      if (other.done || other.window !== window || other.from === fromId) continue;
      if (!wait && other.members.size > 0) continue;
      endedFor.add(other.from);
      this.#finish(other, { kind: "asked", by: fromId, words: words.text, window });
    }
    // A member written by a name goes to the session of whom the host finds for it, once; one it finds nobody for, to none.
    const members = new Map<SessionKey, "lead" | "helper" | "session" | "stored">();
    const nobody: { who: SessionKey; near?: string[] }[] = [];
    for (const named of new Set(hear)) {
      const found = await this.#keyOf(chat, words.scope, named);
      if ("nobody" in found) {
        nobody.push({ who: named, ...(found.near !== undefined ? { near: found.near } : {}) });
        continue;
      }
      if (found.key === fromId || members.has(found.key)) continue;
      const kind = await this.#target(chat, found.key, words.scope);
      if (kind === undefined) nobody.push({ who: named });
      else members.set(found.key, kind);
    }
    const waiter = words.waiter !== undefined && words.wake ? words.waiter : undefined;
    if (waiter !== undefined) for (const [key, kind] of members) if (kind === "session" && !endedFor.has(key)) waiter.members.set(key, undefined);
    let became: "at-work" | "inbox" | "woken" = "inbox";
    for (const key of members.keys()) {
      const got = await this.#deliver(chat, key, { ...words, window, ...(endedFor.has(key) ? { heard: true } : {}) });
      if (got === undefined) {
        // Gone between its lookup and its words: it is waited on no more.
        if (waiter?.members.get(key) === undefined) waiter?.members.delete(key);
        continue;
      }
      line.delivered.add(key);
      if (got.became === "woken" || (became === "inbox" && got.became === "at-work")) became = got.became;
    }
    if (waiter !== undefined && !waiter.done && waiter.members.size > 0 && [...waiter.members.values()].every((one) => one !== undefined)) this.#finish(waiter, { kind: "window", window, answers: [...waiter.members.values()].map((one) => one!) });
    this.#pulse();
    return { id: line.id, became, reached: line.delivered.size, nobody };
  }

  /** A say that waits, registered before its words go anywhere, so no stretch can end before it is known. */
  #waiter(chat: ChatState, from: string, target: string, window: string | undefined): Waiter {
    const { promise, resolve } = Promise.withResolvers<SayAnswer>();
    const waiter: Waiter = { from, target, ...(window !== undefined ? { window } : {}), items: new Set(), members: new Map(), done: false, resolve, answer: promise };
    chat.waiters.add(waiter);
    return waiter;
  }

  #finish(waiter: Waiter, answer: SayAnswer): void {
    if (waiter.done) return;
    waiter.done = true;
    waiter.resolve(answer);
    this.#pulse();
  }

  /** Waits for a say's answer; a session at work waiting is `waiting`, and gives back its place in the chat's line while it waits. */
  async #waitOn(chat: ChatState, from: Speaker, waiter: Waiter, signal: AbortSignal): Promise<SayAnswer> {
    const session = "key" in from ? chat.sessions.get(from.key) : undefined;
    const targets = waiter.window === undefined ? [waiter.target] : [...waiter.members.keys()];
    const working = session?.stretch;
    if (session !== undefined && working !== undefined) {
      session.waits += 1;
      for (const target of targets) session.waitingOn.set(target, (session.waitingOn.get(target) ?? 0) + 1);
      this.#away(working);
      this.#pulse();
    }
    const stop = Promise.withResolvers<SayAnswer>();
    const onAbort = (): void => stop.resolve({ kind: "off", why: "stopped" });
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
    try {
      return await Promise.race([waiter.answer, stop.promise]);
    } finally {
      signal.removeEventListener("abort", onAbort);
      waiter.done = true;
      chat.waiters.delete(waiter);
      if (session !== undefined && working !== undefined) {
        session.waits -= 1;
        for (const target of targets) {
          const left = (session.waitingOn.get(target) ?? 1) - 1;
          if (left > 0) session.waitingOn.set(target, left);
          else session.waitingOn.delete(target);
        }
        await this.#back(chat, working);
      }
      // A session no longer waited on, and at rest, is let go.
      for (const target of targets) {
        const waited = chat.sessions.get(target);
        if (waited !== undefined) this.#rest(chat, waited);
      }
      this.#pulse();
    }
  }

  async waiting<T>(scope: Scope, who: Speaker, work: Promise<T>): Promise<T> {
    const chat = this.#chats.get(chatKey(scope.user, scope.chat));
    const session = "key" in who ? chat?.sessions.get(who.key) : undefined;
    const working = session?.stretch;
    if (chat === undefined || session === undefined || working === undefined) return work;
    session.waits += 1;
    this.#away(working);
    this.#pulse();
    try {
      return await work;
    } finally {
      session.waits -= 1;
      await this.#back(chat, working);
      this.#pulse();
    }
  }

  async listen(listen: { scope: Scope; who: Speaker; cause?: CauseHandle; from?: SessionKey[]; until?: SessionKey[]; windows?: string[]; signal: AbortSignal }): Promise<Heard[]> {
    const chat = this.#chat(listen.scope.user, listen.scope.chat);
    const whoId = speakerId(listen.who);
    if ("helper" in listen.who && !chat.helpers.has(whoId)) chat.helpers.set(whoId, []);
    const session = "key" in listen.who ? chat.sessions.get(listen.who.key) : undefined;
    const working = session?.stretch;
    const cause = listen.cause !== undefined ? this.#causes.get(listen.cause.ids.run) : (working?.cause ?? chat.leads.get(whoId)?.cause);
    if (session !== undefined && working !== undefined) {
      session.listening += 1;
      this.#away(working);
      this.#pulse();
    }
    try {
      for (;;) {
        if (listen.signal.aborted || this.#closed) return [];
        const changed = this.#changed.promise;
        const found = await this.#unheard(chat, listen.who, whoId, listen.from, listen.windows ?? []);
        if (listen.until !== undefined && listen.until.length > 0) {
          if (listen.until.every((key) => this.#idle(chat, key))) return await this.#hear(chat, listen.who, whoId, found, cause);
        } else if (found.length > 0) {
          return await this.#hear(chat, listen.who, whoId, found, cause);
        } else if (!this.#busyFor(chat, whoId, cause)) {
          return [];
        }
        await this.#until(changed, listen.signal);
      }
    } finally {
      if (session !== undefined && working !== undefined) {
        session.listening -= 1;
        await this.#back(chat, working);
        this.#pulse();
      }
    }
  }

  /** What was said to `who` that it has not heard: its inbox on its stretch's line (a session's) or its mail (a lead's, a helper's), and the lines of the windows given said by others, from those `from` names. */
  async #unheard(chat: ChatState, who: Speaker, whoId: string, from: readonly string[] | undefined, windows: readonly string[]): Promise<{ heard: Heard; item?: InboxItem; mail?: Mail; line?: WindowLine }[]> {
    const out: { heard: Heard; item?: InboxItem; mail?: Mail; line?: WindowLine }[] = [];
    const named = (speaker: Speaker): boolean => from === undefined || from.length === 0 || from.includes(speakerId(speaker));
    const session = "key" in who ? chat.sessions.get(who.key) : undefined;
    const working = session?.stretch;
    if (session !== undefined && working !== undefined) {
      const record = await session.record;
      for (const item of await record.waiting(this.#lineOf(chat, working.session, working.turn))) {
        if (named(item.from)) out.push({ heard: heardOf(item), item });
      }
    }
    const mail = chat.leads.get(whoId)?.mail ?? chat.helpers.get(whoId);
    for (const one of mail ?? []) if (named(one.heard.from)) out.push({ heard: one.heard, mail: one });
    for (const window of windows) {
      for (const line of chat.windows.get(window) ?? []) {
        if (line.delivered.has(whoId) || line.heardBy.has(whoId) || !named(line.from)) continue;
        out.push({ heard: { item: line.id, from: line.from, text: line.text, turn: line.turn, window, urgent: line.urgent, at: line.at }, line });
      }
    }
    return out;
  }

  /** Takes what `listen` found: marked heard where it was kept, and traced on the hearer's record. */
  async #hear(chat: ChatState, who: Speaker, whoId: string, found: readonly { heard: Heard; item?: InboxItem; mail?: Mail; line?: WindowLine }[], cause: CauseState | undefined): Promise<Heard[]> {
    const session = "key" in who ? chat.sessions.get(who.key) : undefined;
    const working = session?.stretch;
    const items = found.flatMap((one) => (one.item !== undefined ? [one.item] : []));
    if (session !== undefined && working !== undefined && items.length > 0) {
      await (await session.record).take(
        items.map((item) => item.id),
        working.id,
      );
      for (const item of items) this.#took(chat, session, working, item);
    }
    const mail = chat.leads.get(whoId)?.mail ?? chat.helpers.get(whoId);
    for (const one of found) {
      if (one.mail !== undefined && mail !== undefined) mail.splice(mail.indexOf(one.mail), 1);
      one.line?.heardBy.add(whoId);
    }
    const lead = chat.leads.get(whoId);
    const on = working !== undefined && working.ref !== undefined ? { trace: working.cause.run.trace, ref: working.ref } : lead !== undefined ? (lead.cause !== undefined ? { trace: lead.cause.run.trace, ref: lead.ref } : undefined) : "helper" in who && cause !== undefined ? { trace: cause.run.trace, ref: who.helper } : undefined;
    for (const { heard, item } of found) on?.trace.event(on.ref, undefined, heardEvent(heard, item?.wake ?? true, "listen"));
    this.#pulse();
    return found.map((one) => one.heard);
  }

  /** Whether a session is idle: no stretch of it at work, none being begun, no waking words of it waiting in this process. */
  #idle(chat: ChatState, key: SessionKey): boolean {
    const session = chat.sessions.get(key);
    return session === undefined || (session.stretch === undefined && !session.pumping && session.waking.size === 0 && session.answering === 0 && session.retry === undefined);
  }

  /**
   * Whether a stretch the listener's own words woke is at work: directly, or through the stretches
   * those woke; for a lead or a job's first agent, any stretch of its cause. A stretch that is
   * listening, or waiting in a say on one that is, is not at work.
   */
  #busyFor(chat: ChatState, whoId: string, cause: CauseState | undefined): boolean {
    const found = new Set([whoId]);
    const marked = new Set<Session>();
    for (let grew = true; grew; ) {
      grew = false;
      for (const session of chat.sessions.values()) {
        if (marked.has(session) || session.key === whoId) continue;
        const woken = [...(session.stretch?.wokenBy ?? []), ...[...session.waking.values()].map((one) => one.from)];
        const ofCause = cause !== undefined && (session.stretch?.causes.has(cause) === true || [...session.waking.values()].some((one) => one.cause === cause));
        if ((session.stretch === undefined && !session.pumping) || !(ofCause || woken.some((id) => found.has(id)))) continue;
        marked.add(session);
        found.add(session.key);
        grew = true;
      }
    }
    return [...marked].some((session) => !this.#resting(chat, session, new Set()));
  }

  /** Whether a session at work is not at work for `listen`: it listens, or waits in a say on sessions that all are not. */
  #resting(chat: ChatState, session: Session, seen: Set<Session>): boolean {
    if (session.listening > 0) return true;
    if (session.waits === 0 || seen.has(session)) return false;
    seen.add(session);
    const on = [...session.waitingOn.keys()];
    return on.length > 0 && on.every((key) => {
      const other = chat.sessions.get(key);
      return other !== undefined && other.stretch !== undefined && this.#resting(chat, other, seen);
    });
  }

  // ---------------------------------------------------------------- delivering words

  /** Who a key reaches: a lead at work, a helper that spoke, a standing session, a lead's definition between its runs; none. */
  async #target(chat: ChatState, key: SessionKey, scope: Scope): Promise<"lead" | "helper" | "session" | "stored" | undefined> {
    if (chat.leads.has(key)) return "lead";
    if (chat.helpers.has(key)) return "helper";
    if (chat.sessions.has(key)) return "session";
    const { definition, plays } = splitKey(key);
    const found = await this.#d.guidance(scope).definition(definition);
    if (found === undefined) return undefined;
    if (found.standing === true) return this.#d.records !== undefined ? "session" : undefined;
    return plays === undefined ? "stored" : undefined;
  }

  /**
   * Gives words to whoever `key` reaches, stored before anything else happens to them, and says what
   * became of them: heard at its next request (`at-work`), taken at its next stretch (`inbox`), a
   * stretch begun (`woken`). Undefined where `key` reaches nobody.
   */
  async #deliver(chat: ChatState, key: SessionKey, words: Words, untold?: TraceEvent[]): Promise<{ id: string; became: "at-work" | "inbox" | "woken" } | undefined> {
    const kind = await this.#target(chat, key, words.scope);
    if (kind === undefined) return undefined;
    const fromId = speakerId(words.from);
    // The one it goes to waits on its speaker: the words end that wait, and are heard there.
    let heard = words.heard === true;
    if (words.answer !== true && words.window === undefined) {
      for (const waiter of chat.waiters) {
        if (waiter.done || waiter.window !== undefined || waiter.from !== key || waiter.target !== fromId) continue;
        heard = true;
        this.#finish(waiter, { kind: "asked", by: fromId, words: words.text });
      }
    }
    if (kind === "session") return await this.#toSession(chat, key, words, heard, untold);
    const at = this.#d.now();
    const one: Mail = { heard: { item: this.#d.ids(), from: words.from, text: words.text, turn: words.turn, ...(words.window !== undefined ? { window: words.window } : {}), urgent: words.urgent, at }, wake: words.wake };
    words.waiter?.items.add(one.heard.item);
    if (kind === "stored") {
      await this.#d.store.update({ user: chat.user }, leadInbox(chat.chat, key), (current) => [...storedWords(current), { ...one.heard, wake: one.wake }] as unknown as JsonValue);
      this.#told(chat, words.scope, untold);
      return { id: one.heard.item, became: "inbox" };
    }
    const lead = kind === "lead" ? chat.leads.get(key) : undefined;
    if (heard) {
      if (lead?.cause !== undefined) lead.cause.run.trace.event(lead.ref, undefined, heardEvent(one.heard, one.wake, "listen"));
    } else if (lead !== undefined && words.urgent && lead.runner.tell(inboxText(await this.#inboxPart(words.scope), [heardEntry(one.heard)]), "steer")) {
      if (lead.cause !== undefined) {
        for (const event of untold ?? []) lead.cause.run.trace.host(event);
        untold = undefined;
        lead.cause.run.trace.event(lead.ref, undefined, heardEvent(one.heard, one.wake, "request"));
      }
    } else {
      (lead?.mail ?? chat.helpers.get(key))?.push(one);
    }
    this.#told(chat, words.scope, untold);
    this.#pulse();
    return { id: one.heard.item, became: "at-work" };
  }

  /** Words to a session, given while it counts them as being given (`Session.giving`): it is live meanwhile. */
  async #toSession(chat: ChatState, key: SessionKey, words: Words, heard: boolean, untold: TraceEvent[] | undefined): Promise<{ id: string; became: "at-work" | "inbox" | "woken" }> {
    const session = this.#session(chat, key);
    session.giving += 1;
    try {
      return await this.#give(chat, session, words, heard, untold);
    } finally {
      session.giving -= 1;
      this.#rest(chat, session);
    }
  }

  async #give(chat: ChatState, session: Session, words: Words, heard: boolean, untold: TraceEvent[] | undefined): Promise<{ id: string; became: "at-work" | "inbox" | "woken" }> {
    const key = session.key;
    const record = await session.record;
    const item = await record.give({
      to: key,
      from: words.from,
      text: words.text,
      attached: words.attached,
      turn: words.turn,
      wake: words.wake,
      urgent: words.urgent,
      ...(words.window !== undefined ? { window: words.window } : {}),
      ...(words.purpose !== undefined ? { purpose: words.purpose } : {}),
      ...(words.leave !== undefined ? { leave: words.leave } : {}),
      ...(words.cause !== undefined ? { cause: words.cause.run.ids } : {}),
    });
    words.waiter?.items.add(item.id);
    const working = session.stretch;
    if (working !== undefined && working.ref !== undefined && (heard || (words.urgent && working.runner?.working === true))) {
      // Heard at once: through the wait it ended, or put before the agent at its next request.
      await record.take([item.id], working.id);
      this.#took(chat, session, working, item);
      if (!heard) working.runner!.tell(inboxText(await this.#inboxPart(words.scope), [entryOf(item, this.#waited(chat, item.id))]), "steer");
      const trace = working.cause.run.trace;
      for (const event of untold ?? []) trace.host(event);
      trace.event(working.ref, undefined, heardEvent(heardOf(item), item.wake, heard ? "listen" : "request"));
      this.#pulse();
      return { id: item.id, became: "at-work" };
    }
    let became: "at-work" | "inbox" | "woken" = session.listening > 0 ? "at-work" : "inbox";
    if (words.wake) {
      session.waking.set(item.id, { from: speakerId(words.from), owner: "owner" in words.from, turn: item.turn, ...(words.cause !== undefined ? { cause: words.cause } : {}) });
      if (words.cause !== undefined) {
        words.cause.pending.add(item.id);
        this.#itemCause.set(item.id, words.cause);
      }
      if (session.stretch === undefined && !session.pumping) {
        became = "woken";
        if (untold !== undefined) chat.untold.set(item.id, untold);
        untold = undefined;
        this.#pump(chat, session);
      }
    }
    this.#told(chat, words.scope, untold);
    this.#pulse();
    return { id: item.id, became };
  }

  /** The owner's records of words that woke no stretch: a run of the host's word. */
  #told(chat: ChatState, scope: Scope, untold: readonly TraceEvent[] | undefined): void {
    if (untold !== undefined && untold.length > 0) this.#d.hostWord({ ...scope, user: chat.user, chat: chat.chat }, untold);
  }

  /** Whether someone waits on an item now. */
  #waited(chat: ChatState, item: string): boolean {
    for (const waiter of chat.waiters) if (!waiter.done && waiter.items.has(item)) return true;
    return false;
  }

  /** The cause words are said under: the one the call names, else the speaker's stretch's or lead's. */
  #causeOf(chat: ChatState, say: Say): CauseState | undefined {
    if (say.cause !== undefined) return this.#causes.get(say.cause.ids.run);
    if ("key" in say.from) return chat.sessions.get(say.from.key)?.stretch?.cause ?? chat.leads.get(say.from.key)?.cause;
    return undefined;
  }

  // ---------------------------------------------------------------- stretches

  /** Begins the session's stretches one after another while waking words wait for it. */
  #pump(chat: ChatState, session: Session): void {
    if (session.stretch !== undefined || session.pumping) return;
    session.pumping = true;
    this.#hold(
      (async () => {
        try {
          for (;;) {
            if (this.#closed) return;
            const pick = this.#pick(session);
            if (pick === undefined) return;
            await this.#stretch(chat, session, pick);
          }
        } catch (error) {
          this.#d.log.error("A standing session's stretch could not be begun; its words wait in its inbox.", { user: chat.user, chat: chat.chat, key: session.key, error: errorText(error) });
        } finally {
          session.pumping = false;
          this.#rest(chat, session);
          this.#pulse();
        }
      })(),
    );
  }

  /** What the next stretch is caused by: the owner's press to go on after a failure, else the oldest waking words of a cause still at work, else the owner's; words of a cause that ended wait for the next words. */
  #pick(session: Session): { cause: CauseState; retry?: Retry } | { owner: true } | undefined {
    const retry = session.retry;
    if (retry !== undefined) {
      if (!retry.cause.stopped && !retry.cause.run.signal.aborted) return { cause: retry.cause, retry };
      this.#unretry(session);
    }
    let owner = false;
    for (const [id, waking] of session.waking) {
      if (waking.cause !== undefined && !waking.cause.stopped && !waking.cause.run.signal.aborted) return { cause: waking.cause };
      if (waking.owner) owner = true;
      else this.#unwake(session, id);
    }
    return owner ? { owner: true } : undefined;
  }

  /** The owner's press to go on no longer waits: its stretch began, or its cause stopped. */
  #unretry(session: Session): void {
    const retry = session.retry;
    if (retry === undefined) return;
    session.retry = undefined;
    retry.cause.pending.delete(retry.id);
  }

  /** An item no longer counts as waking in this process: a stretch took it, or it waits off the line or for its cause's next words. */
  #unwake(session: Session, item: string): void {
    session.waking.delete(item);
    const cause = this.#itemCause.get(item);
    if (cause === undefined) return;
    cause.pending.delete(item);
    this.#itemCause.delete(item);
  }

  /** One stretch, from its start on its line to its end and its answers. */
  async #stretch(chat: ChatState, session: Session, pick: { cause: CauseState; retry?: Retry } | { owner: true }): Promise<void> {
    const record = await session.record;
    const turn = "cause" in pick ? (pick.cause.run.ids.turn ?? (await this.#d.head(chat.user, chat.chat)).turn ?? BEFORE_ANY) : ((await this.#d.head(chat.user, chat.chat)).turn ?? BEFORE_ANY);
    const line = this.#lineOf(chat, record.session, turn);
    const items = await record.waiting(line);
    const onLine = new Set(items.map((item) => item.id));
    for (const id of [...session.waking.keys()]) if (!onLine.has(id)) this.#unwake(session, id);
    const retry = "cause" in pick ? pick.retry : undefined;
    if (!items.some((item) => item.wake) && retry === undefined) return;
    const scope: Scope & { turn: string } = { user: chat.user, chat: chat.chat, session: record.session, turn };
    // The host is asked with no turn where the stretch's is before any turn: the chat has played none.
    const asked: Scope = turn === BEFORE_ANY ? { user: chat.user, chat: chat.chat, session: record.session } : scope;
    let cause: CauseState;
    let owner: OwnerRun | undefined;
    if ("cause" in pick) cause = pick.cause;
    else {
      owner = await this.#d.ownerRun(scope, session.key, session.definition);
      this.cause(owner);
      cause = this.#causes.get(owner.ids.run)!;
    }
    const run = cause.run;
    const begun = await record.begin({ turn, cause: owner !== undefined ? { owner: true } : run.ids, line, took: items.map((item) => item.id) });
    await record.take(
      items.map((item) => item.id),
      begun.record.id,
    );
    const stretch: Stretch = { id: begun.record.id, key: session.key, turn, began: begun.record.began, cause, causes: new Set([cause]), session: record.session, stopped: false, took: [], callers: new Map(), wokenBy: new Set() };
    // Begun again at the owner's press: what it ends with goes to those the failed stretch answered, as words said to them.
    if (retry !== undefined) {
      this.#unretry(session);
      for (const [id, from] of retry.callers) stretch.callers.set(id, from);
    }
    cause.stretches.add(stretch);
    session.stretch = stretch;
    // Begun as the harness closed: it ends stopped before its agent works. A stretch that ends before its input is laid, so, or by a stop, a failure or a kill, gives back the items it took here to the inbox (`SessionRecord.end`), where the next stretch takes them.
    if (this.#closed) this.#stopStretch(stretch);
    // How each item woke the session, should a failure before its input give it back to be tried again.
    const wakings = new Map(items.flatMap((item) => (session.waking.has(item.id) ? [[item.id, session.waking.get(item.id)!] as const] : [])));
    for (const item of items) this.#took(chat, session, stretch, item);
    this.#pulse();
    let status: StretchStatus = "failed";
    let words = "";
    let failure: string | undefined;
    let broke: CallFailureKind | "harness" | undefined;
    let ended: StretchRecord["status"] | undefined;
    let outcome: RunOutcome | undefined;
    const team = run.team(session.key);
    try {
      if (chat.places !== undefined) stretch.place = await chat.places.take(run.signal, () => undefined);
      const nth = (cause.nth.get(session.key) ?? 0) + 1;
      cause.nth.set(session.key, nth);
      const plays = session.plays ?? (await this.#plays(chat, asked, session));
      const purposed = items.findLast((item) => item.wake && item.purpose !== undefined);
      // The earliest of the items it begins with that wakes: who it answers a question to.
      const waker = items.find((item) => item.wake);
      const made = await team.make({
        definition: session.definition,
        key: session.key,
        session: record.session,
        ...(plays !== undefined ? { plays } : {}),
        handle: nth > 1 ? `${safeKey(session.key)}-${nth}` : safeKey(session.key),
        loop: begun.loop,
        ...(purposed?.purpose !== undefined ? { purpose: purposed.purpose } : {}),
        ...(purposed?.leave !== undefined ? { leave: purposed.leave } : {}),
        stretch: { first: begun.first, ...(begun.since !== undefined ? { since: begun.since } : {}), ...(begun.sinceAt !== undefined ? { sinceAt: begun.sinceAt } : {}) },
        held: begun.held,
        rules: { fired: begun.fired, ...(begun.older === true ? { older: true } : {}), fire: (key) => void record.fired(stretch.id, [key]).catch((error: unknown) => this.#d.log.warn("A rule given to a standing session could not be kept with its record; a later stretch may be given it again.", { key: session.key, stretch: stretch.id, error: errorText(error) })) },
        window: { ...(begun.window !== undefined ? { kept: begun.window } : {}), keep: (kept) => record.keepWindow(stretch.id, kept) },
        ...(waker !== undefined && !("owner" in waker.from) ? { woke: { from: waker.from, ...(waker.window !== undefined ? { window: waker.window } : {}) } } : {}),
      });
      if (!("runner" in made)) {
        words = made.content.map((part) => (part.type === "text" ? part.text : "")).join("");
        await record.end(stretch.id, "failed", { usage: emptyUsage(), words, ...(words !== "" ? { error: words } : {}) });
        ended = "failed";
        if (owner !== undefined) outcome = { status: "failed", released: false, usage: emptyUsage() };
        return;
      }
      stretch.ref = made.ref;
      stretch.runner = made.runner;
      const { trace } = run;
      if (owner !== undefined) trace.event(made.ref, undefined, { kind: "run_started", run: "stretch", lead: session.definition });
      for (const item of items) {
        for (const event of chat.untold.get(item.id) ?? []) trace.host(event);
        chat.untold.delete(item.id);
      }
      const usage = emptyUsage();
      // What it is handed is part of its work: laid in its input, before its inbox's words, and recorded as handed, so the stretches after it on its line hold it there and are not handed it again. The record counts it held only while the work holds that input: a stop or a kill before the input is laid leaves it held by nothing, and the words it took go back to the inbox as it ends.
      // Begun again at the owner's press: the notice that says so, after what it is handed and the words it took.
      const again = retry === undefined ? undefined : lines(await this.#d.guidance(asked).part(NOTICES_PART))?.line("tried_again", { kind: retry.failure, ...(retry.failure === "harness" ? { harness: true } : {}) });
      const input = stretch.stopped ? undefined : joined([made.handed, items.length > 0 ? inboxText(await this.#inboxPart(asked), items.map((item) => entryOf(item, this.#waited(chat, item.id)))) : "", again ?? ""]);
      // Its input is its first message, what it is handed in it things of its window.
      const first = input === undefined ? undefined : made.input !== undefined ? { messages: [await made.input(input)] } : { message: input };
      if (first !== undefined && !stretch.stopped) await record.handed(stretch.id, made.items);
      if (first === undefined || stretch.stopped) status = "stopped";
      else {
        // Begun and heard where its input is laid, in the same step: a stretch stopped before it is never shown to have heard the words it gives back.
        const woke = items.filter((item) => item.wake).length;
        trace.event(made.ref, undefined, {
          kind: "stretch_began",
          stretch: { id: stretch.id, key: session.key, turn, cause: begun.record.cause, ...(begun.record.base !== undefined ? { base: begun.record.base } : {}), ...(begun.record.replayed.length > 0 ? { replayed: begun.record.replayed } : {}), took: { words: woke, payloads: items.length - woke } },
        });
        for (const item of items) trace.event(made.ref, undefined, heardEvent(heardOf(item), item.wake, "start"));
        if (retry !== undefined) trace.event(made.ref, undefined, { kind: "tried_again", call: 1, how: "again" });
        stretch.work = made.runner.start(first, { given: made.given, sent: made.sent, ...(purposed?.purpose !== undefined ? { for: purposed.purpose } : {}) });
        const done = await stretch.work.done;
        status = stretch.stopped ? "stopped" : done.status;
        words = done.text !== "" ? done.text : (done.worked?.wrote ?? "");
        Object.assign(usage, done.usage);
        // A stretch that failed keeps its cause whole: on its record, in the outcome of the owner's run that caused it, and in the log; never in its words, which go back to whoever spoke to it.
        if (status === "failed" && done.error !== undefined && done.error !== "") {
          failure = done.error;
          this.#d.log.error("A standing session's stretch failed.", { user: chat.user, chat: chat.chat, key: session.key, stretch: stretch.id, error: failure });
        }
        if (status === "failed") broke = done.failure === "model" ? (done.broke?.failure ?? "other") : "harness";
        if (owner !== undefined) outcome = { status: status === "done" || status === "asked" ? "no-reply" : status, released: false, ...(done.limit !== undefined ? { limit: done.limit } : {}), ...(status === "failed" ? { error: { code: done.failure === "model" ? "provider" : "failed", ...(failure !== undefined ? { detail: failure } : {}), ...(done.broke !== undefined ? { broke: done.broke } : {}) } } : {}), usage: done.usage };
      }
      const tokens = made.runner.windowSize().tokens;
      await record.end(stretch.id, status, { usage, words, ...(failure !== undefined ? { error: failure } : {}), window: { tokens, of: made.runner.modelWindow() ?? null } });
      ended = status;
      if (made.warmAfter !== true) this.#d.ended?.(chat.user, record.session);
    } catch (error) {
      words = errorText(error);
      this.#d.log.error("A standing session's stretch failed.", { user: chat.user, chat: chat.chat, key: session.key, stretch: stretch.id, error: words });
      if (ended === undefined) await record.end(stretch.id, "failed", { usage: emptyUsage(), words, error: words }).catch(() => undefined);
      status = "failed";
      broke = "harness";
      if (owner !== undefined) outcome ??= { status: "failed", released: false, usage: emptyUsage() };
    } finally {
      await team.over().catch((error: unknown) => this.#d.log.warn("A standing session's stretch's helpers did not end cleanly.", { key: session.key, stretch: stretch.id, error: errorText(error) }));
      stretch.place?.();
      stretch.place = undefined;
      session.stretch = undefined;
      for (const one of stretch.causes) one.stretches.delete(stretch);
      // A stretch that failed before its input was laid gave its words back: those that woke it wake the session again, once, and are answered by the stretch that takes them; never against a stop of it or a close.
      if ((ended ?? status) === "failed" && stretch.work === undefined && !stretch.stopped && !this.#closed) this.#again(session, stretch, wakings);
      // One that failed for good with its agent at work, while its cause works, is the owner's to begin again (`again`).
      else if ((ended ?? status) === "failed" && stretch.ref !== undefined && broke !== undefined && !cause.stopped && !cause.over) {
        const of = this.#failed.get(cause.run.ids.run) ?? new Map<string, Failed>();
        of.set(stretch.ref.id, { user: chat.user, chat: chat.chat, key: session.key, callers: new Map(stretch.callers), failure: broke });
        this.#failed.set(cause.run.ids.run, of);
      }
      this.#answer(chat, session, stretch, ended ?? status, words);
      this.#pulse();
      if (owner !== undefined) this.#hold(this.#ownerEnded(owner, cause, stretch.ref, outcome ?? { status: "failed", released: false, usage: emptyUsage() }));
    }
  }

  /**
   * Wakes the session again, once, for the words a stretch that failed before its input was laid gave
   * back: each that woke it and was not woken again so before. They leave the stretch's answers, so
   * whoever said them is answered by the stretch that takes them; words woken again once already wait.
   */
  #again(session: Session, stretch: Stretch, wakings: ReadonlyMap<string, Waking>): void {
    const again = new Set<string>();
    for (const [id, waking] of wakings) {
      if (session.again.has(id) || (waking.cause !== undefined && (waking.cause.stopped || waking.cause.run.signal.aborted))) continue;
      session.again.add(id);
      again.add(id);
      session.waking.set(id, waking);
      if (waking.cause !== undefined) {
        waking.cause.pending.add(id);
        this.#itemCause.set(id, waking.cause);
      }
    }
    if (again.size === 0) return;
    const kept = stretch.took.filter((item) => !again.has(item.id));
    stretch.took.splice(0, stretch.took.length, ...kept);
    for (const id of [...stretch.callers.keys()]) if (!kept.some((item) => speakerId(item.from) === id)) stretch.callers.delete(id);
  }

  /** A run of the owner's words is over once it is settled: its `run_ended`, then its end. */
  async #ownerEnded(owner: OwnerRun, cause: CauseState, ref: AgentRef | undefined, outcome: RunOutcome): Promise<void> {
    try {
      await cause.handle.settled();
      if (ref !== undefined) owner.trace.event(ref, undefined, { kind: "run_ended", outcome });
    } finally {
      await owner.end().catch((error: unknown) => this.#d.log.error("A standing session's run of the owner's words could not be ended.", { run: owner.ids.run, error: errorText(error) }));
    }
  }

  /** What a session plays, by the id its key names, where the host names it. */
  async #plays(chat: ChatState, scope: Scope, session: Session): Promise<{ id: string; name: string } | undefined> {
    const { definition, plays } = splitKey(session.key);
    if (plays === undefined) return undefined;
    const named = chat.named.get(session.key) ?? (await this.#d.names?.played?.(scope, plays, definition));
    if (named !== undefined) session.plays = named;
    return named;
  }

  /** A stretch took an item: it no longer wakes, its speaker is answered where it woke the stretch or is waited on, and its cause counts the stretch. */
  #took(chat: ChatState, session: Session, stretch: Stretch, item: InboxItem): void {
    stretch.took.push(item);
    const cause = this.#itemCause.get(item.id);
    this.#unwake(session, item.id);
    const from = speakerId(item.from);
    if (item.wake) stretch.wokenBy.add(from);
    if (!("owner" in item.from) && item.window === undefined && (item.wake || this.#waited(chat, item.id))) stretch.callers.set(from, item.from);
    const of = cause ?? (item.cause !== undefined ? this.#causes.get(item.cause.run) : undefined);
    if (of !== undefined) {
      stretch.causes.add(of);
      of.stretches.add(stretch);
    }
  }

  /**
   * A stretch ended: each caller answered once, by the wait on its words where one waits, else by
   * its last words said to it; each member of a window whose words it took counted to that wait.
   */
  #answer(chat: ChatState, session: Session, stretch: Stretch, status: StretchStatus, words: string): void {
    const answer = { by: session.key, stretch: stretch.id, status, words };
    const back = new Map<string, Speaker>();
    for (const item of stretch.took) {
      if (item.window === undefined) continue;
      for (const waiter of chat.waiters) {
        if (waiter.window !== item.window || !waiter.items.has(item.id)) continue;
        if (waiter.done) {
          if (waiter.from !== speakerId(item.from)) continue;
          back.set(waiter.from, item.from);
          continue;
        }
        if (!waiter.members.has(session.key)) continue;
        waiter.members.set(session.key, answer);
        if ([...waiter.members.values()].every((one) => one !== undefined)) this.#finish(waiter, { kind: "window", window: item.window, answers: [...waiter.members.values()].map((one) => one!) });
      }
    }
    for (const [id, from] of stretch.callers) {
      const waiting = [...chat.waiters].filter((waiter) => !waiter.done && waiter.from === id && waiter.window === undefined && stretch.took.some((item) => waiter.items.has(item.id)));
      if (waiting.length === 0) back.set(id, from);
      for (const waiter of waiting) this.#finish(waiter, { kind: "answered", ...answer });
    }
    const ref = stretch.ref;
    if (ref === undefined || words.trim() === "") return;
    const scope: Scope = { user: chat.user, chat: chat.chat, session: stretch.session, turn: stretch.turn };
    for (const id of back.keys()) {
      session.answering += 1;
      this.#hold(
        this.#deliver(chat, id, { scope, from: { key: session.key, agent: ref }, text: words, attached: [], wake: false, urgent: false, turn: stretch.turn, cause: stretch.cause, answer: true })
          .catch((error: unknown) => this.#d.log.error("A standing session's last words could not be given back to whoever spoke to it.", { key: session.key, to: id, error: errorText(error) }))
          .finally(() => {
            session.answering -= 1;
            this.#rest(chat, session);
            this.#pulse();
          }),
      );
    }
  }

  /** A stretch that waits on another gives back its place in the chat's line. */
  #away(stretch: Stretch): void {
    stretch.place?.();
    stretch.place = undefined;
  }

  /** A stretch that waited takes a place again before it goes on. */
  async #back(chat: ChatState, stretch: Stretch): Promise<void> {
    if (chat.places === undefined || stretch.place !== undefined || chat.sessions.get(stretch.key)?.stretch !== stretch) return;
    stretch.place = await chat.places.take(stretch.cause.run.signal, () => undefined);
  }

  // ---------------------------------------------------------------- causes

  cause(run: CauseRun): CauseHandle {
    const existing = this.#causes.get(run.ids.run);
    if (existing !== undefined) return existing.handle;
    const handle: CauseHandle = {
      ids: run.ids,
      settled: () => this.#settled(state),
      stop: () => this.#stopCause(state),
    };
    const state: CauseState = { run, handle, pending: new Set(), stretches: new Set(), nth: new Map(), stopped: false, over: false };
    this.#causes.set(run.ids.run, state);
    if (run.signal.aborted) state.stopped = true;
    else run.signal.addEventListener("abort", () => this.#stopCause(state), { once: true });
    return handle;
  }

  /** Settles once nothing of the cause works or waits; its run then ends, so nothing is begun for it after, and no stretch of it that failed is begun again. */
  async #settled(state: CauseState): Promise<void> {
    for (;;) {
      const changed = this.#changed.promise;
      if (state.stretches.size === 0 && (state.stopped || state.pending.size === 0)) break;
      await changed;
    }
    state.over = true;
    this.#failed.delete(state.run.ids.run);
  }

  /**
   * The owner's press to go on after a standing session's stretch counted to `run` failed for good
   * (`LiveApi.retry`): its next stretch is begun, counted to the same cause, from where its work
   * stood, told why by `.prompts/notices.md`'s `tried_again`; what it ends with goes to those the
   * failed stretch answered. False where no stretch of that agent failed so, or its run is over.
   */
  again(run: string, agent: string): boolean {
    const failed = this.#failed.get(run)?.get(agent);
    const cause = this.#causes.get(run);
    if (failed === undefined || cause === undefined || cause.stopped || cause.over || cause.run.signal.aborted || this.#closed) return false;
    const chat = this.#chat(failed.user, failed.chat);
    const session = this.#session(chat, failed.key);
    if (session.retry !== undefined) return false;
    this.#failed.get(run)?.delete(agent);
    session.retry = { cause, callers: failed.callers, failure: failed.failure, id: this.#d.ids() };
    cause.pending.add(session.retry.id);
    this.#pump(chat, session);
    this.#pulse();
    return true;
  }

  #stopCause(state: CauseState): void {
    state.stopped = true;
    for (const stretch of state.stretches) if (stretch.cause === state) this.#stopStretch(stretch);
    for (const item of [...state.pending]) {
      for (const chat of this.#chats.values()) {
        for (const session of [...chat.sessions.values()]) {
          if (!session.waking.has(item)) continue;
          this.#unwake(session, item);
          this.#rest(chat, session);
        }
      }
    }
    for (const chat of this.#chats.values()) {
      for (const session of [...chat.sessions.values()]) {
        if (session.retry?.cause !== state) continue;
        this.#unretry(session);
        this.#rest(chat, session);
      }
    }
    this.#pulse();
  }

  #stopStretch(stretch: Stretch): void {
    stretch.stopped = true;
    stretch.work?.stop();
  }

  // ---------------------------------------------------------------- the lead

  lead(scope: Scope & { turn: string }, ref: AgentRef, runner: AgentRunner, cause: CauseHandle): { waiting(): Promise<Heard[]>; end(): void } {
    const chat = this.#chat(scope.user, scope.chat);
    const key = ref.key ?? ref.definition;
    const lead: Lead = { key, ref, runner, cause: this.#causes.get(cause.ids.run), scope, mail: [] };
    chat.leads.set(key, lead);
    // The owner may pause a turn's lead by its key, at work or between its runs: the next run's lead waits before its first request.
    chat.known.add(key);
    this.#pulse();
    return {
      waiting: async () => {
        const store = this.#d.store;
        const stored = storedWords(await store.get({ user: chat.user }, leadInbox(chat.chat, key)));
        if (stored.length === 0) return [];
        const places = await this.#lineOf(chat, scope.session, scope.turn)(stored.map((word) => word.turn));
        const taken = stored.filter((_, at) => places[at] !== null);
        if (taken.length === 0) return [];
        const ids = new Set(taken.map((word) => word.item));
        await store.update({ user: chat.user }, leadInbox(chat.chat, key), (current) => {
          const left = storedWords(current).filter((word) => !ids.has(word.item));
          return left.length > 0 ? (left as unknown as JsonValue) : undefined;
        });
        for (const word of taken) lead.cause?.run.trace.event(ref, undefined, heardEvent(word, word.wake, "start"));
        return taken.map(({ wake: _wake, ...heard }) => heard);
      },
      end: () => {
        if (chat.leads.get(key) !== lead) return;
        chat.leads.delete(key);
        for (const waiter of chat.waiters) if (!waiter.done && waiter.target === key && waiter.window === undefined) this.#finish(waiter, { kind: "off", why: "left" });
        if (lead.mail.length > 0) {
          const kept = lead.mail.map(({ heard, wake }) => ({ ...heard, wake }));
          this.#hold(
            this.#d.store
              .update({ user: chat.user }, leadInbox(chat.chat, key), (current) => [...storedWords(current), ...kept] as unknown as JsonValue)
              .catch((error: unknown) => this.#d.log.error("Words said to a lead its run did not hear could not be kept for its next run.", { chat: chat.chat, key, error: errorText(error) })),
          );
        }
        this.#pulse();
      },
    };
  }

  // ---------------------------------------------------------------- places, views, controls

  chatPlaces(user: string, chat: string, size: number): PlaceLine {
    const state = this.#chat(user, chat);
    if (state.places === undefined) state.places = new PlaceLine(size);
    else if (state.places.size !== size) state.places.resize(size);
    return state.places;
  }

  /** Each of the chat's sessions as its record stands, read and not held: one this process does not hold now is opened for the read and let go after it; `live` only for one at work, waited on, or being given words now. */
  async views(user: string, chat: string): Promise<StandingView[]> {
    if (this.#d.records === undefined) return [];
    const state = this.#chat(user, chat);
    const known = await this.#keys(user, chat);
    // The chat's line at its head, asked in its newest scene's session: a host keeps its chat's turns by the sessions it was asked them in.
    const line = this.#lineOf(state, (await this.#d.head(user, chat)).session, undefined);
    const out: StandingView[] = [];
    for (const [key, about] of Object.entries(known)) {
      state.known.add(key);
      const { session, stretches, waiting } = await this.#read(state, key, async (record) => {
        const [stretches, waiting] = await Promise.all([record.stretches(), record.waiting(line)]);
        return { session: record.session, stretches, waiting };
      });
      const places = await line(stretches.map((stretch) => stretch.turn));
      let last: { stretch: StretchRecord; place: number } | undefined;
      stretches.forEach((stretch, at) => {
        const place = places[at];
        if (place === null || place === undefined || stretch.status === "working") return;
        if (last === undefined || place > last.place || (place === last.place && stretch.began >= last.stretch.began)) last = { stretch, place };
      });
      const words = waiting.filter((item) => item.wake).length;
      const newest = last?.stretch;
      // As it stands once the read is done: it may have been woken meanwhile.
      const held = state.sessions.get(key);
      out.push({
        key,
        session,
        definition: about.definition,
        ...(about.plays !== undefined ? { plays: about.plays } : {}),
        state: this.#stateOf(user, chat, key, held),
        stretches: stretches.length,
        ...(newest !== undefined
          ? { last: { stretch: newest.id, turn: newest.turn, ...("job" in newest.cause && newest.cause.job !== undefined ? { job: newest.cause.job } : {}), status: newest.status, began: newest.began, ...(newest.ended !== undefined ? { ended: newest.ended } : {}), usage: newest.usage ?? emptyUsage(), words: newest.words ?? "", ...(newest.error !== undefined ? { error: newest.error } : {}) } }
          : {}),
        ...(newest?.window !== undefined ? { window: newest.window } : {}),
        waiting: { words, payloads: waiting.length - words },
        ...(held !== undefined && this.#busy(state, held) ? { live: true as const } : {}),
      });
    }
    return out;
  }

  async stretches(user: string, chat: string, turn: string): Promise<StretchView[]> {
    if (this.#d.records === undefined) return [];
    const state = this.#chat(user, chat);
    const out: StretchView[] = [];
    for (const key of Object.keys(await this.#keys(user, chat))) {
      for (const stretch of await this.#read(state, key, (record) => record.stretches())) {
        if (stretch.turn !== turn) continue;
        out.push({ key, stretch: stretch.id, turn: stretch.turn, cause: stretch.cause, status: stretch.status, began: stretch.began, ...(stretch.ended !== undefined ? { ended: stretch.ended } : {}), ...(stretch.error !== undefined ? { error: stretch.error } : {}) });
      }
    }
    return out;
  }

  /** Reads a session's record: the one this process holds, or one opened for the read alone and let go after it, so a look holds nothing. */
  async #read<T>(state: ChatState, key: SessionKey, read: (record: SessionRecord) => Promise<T>): Promise<T> {
    const held = state.sessions.get(key);
    if (held !== undefined) return read(await held.record);
    const records = this.#d.records!;
    const scope: Scope = { user: state.user, chat: state.chat, session: records.sessionOf(key) };
    const record = await records.open(scope, key, () => this.#ancestors(scope, key));
    try {
      return await read(record);
    } finally {
      // Unless words reached it meanwhile and it is held now.
      if (!state.sessions.has(key)) await record.letGo();
    }
  }

  atWork(run: string): SessionAtWork[] {
    const out: SessionAtWork[] = [];
    for (const chat of this.#chats.values()) {
      for (const session of chat.sessions.values()) {
        const stretch = session.stretch;
        if (stretch?.ref === undefined || stretch.cause.run.ids.run !== run) continue;
        const state = this.#stateOf(chat.user, chat.chat, session.key, session);
        out.push({
          key: session.key,
          agent: stretch.ref.id,
          ...(stretch.ref.agentLane !== undefined ? { agentLane: stretch.ref.agentLane } : {}),
          ...(stretch.ref.tier !== undefined ? { tier: stretch.ref.tier } : {}),
          state: state === undefined || state === "idle" ? "working" : state,
          stretch: stretch.id,
          since: stretch.began,
        });
      }
    }
    return out;
  }

  /** Where a session stands now: held by the owner (its own pause, or its lane's while a stretch of it works), listening, waiting in a say, working; idle where none of these, or where this process holds none of it. */
  #stateOf(user: string, chat: string, key: SessionKey, session: Session | undefined): StandingView["state"] {
    if (this.#d.holds.sessionHeld(user, chat, key)) return "paused";
    const lane = session?.stretch?.ref?.agentLane;
    if (lane !== undefined && this.#d.holds.laneHeld(user, chat, lane)) return "paused";
    if (session?.stretch === undefined) return "idle";
    if (session.listening > 0) return "listening";
    return session.waits > 0 ? "waiting" : "working";
  }

  /** Whether a session is at work: a stretch of it at work or being begun, words of it waking or being given, its last words on their way back, or a say waiting on it. */
  #busy(chat: ChatState, session: Session): boolean {
    if (session.stretch !== undefined || session.pumping || session.retry !== undefined || session.waking.size > 0 || session.answering > 0 || session.giving > 0 || session.waits > 0 || session.listening > 0) return true;
    for (const waiter of chat.waiters) if (!waiter.done && (waiter.target === session.key || waiter.members.has(session.key))) return true;
    return false;
  }

  /** A session at rest is let go: this process holds nothing of it, and its seat is closed where nothing else holds it; the next words open it again. */
  #rest(chat: ChatState, session: Session): void {
    if (chat.sessions.get(session.key) !== session || this.#busy(chat, session)) return;
    chat.sessions.delete(session.key);
    this.#hold(session.record.then((record) => record.letGo()));
  }

  async tell(user: string, chat: string, named: SessionKey, words: string, options: { wake?: boolean; urgent?: boolean } = {}): Promise<"at-work" | "inbox" | "woken" | false> {
    if (words.trim() === "") return false;
    const state = this.#chat(user, chat);
    const head = await this.#d.head(user, chat);
    const scope: Scope = { user, chat, session: head.session, ...(head.turn !== undefined ? { turn: head.turn } : {}) };
    const found = await this.#keyOf(state, scope, named);
    if ("nobody" in found) return false;
    const key = found.key;
    const wake = options.wake ?? true;
    const urgent = options.urgent ?? false;
    const spoke: TraceEvent = { kind: "spoke", to: key, text: words, wait: false, wake, urgent, from: "owner" };
    const got = await this.#deliver(state, key, { scope, from: { owner: true }, text: words, attached: [], wake, urgent, turn: head.turn ?? BEFORE_ANY }, [spoke]);
    return got?.became ?? false;
  }

  /** The owner's words said into a window (`LiveApi.tell`), after the window took them (`SharedWindows.say` by the owner): to the sessions of `hear` as payloads unless `wake`, and traced as a run of the host's word. */
  async tellWindow(user: string, chat: string, window: string, life: WindowLife, hear: readonly SessionKey[], words: string, options: { wake?: boolean; urgent?: boolean } = {}): Promise<"window"> {
    const state = this.#chat(user, chat);
    const head = await this.#d.head(user, chat);
    const scope: Scope = { user, chat, session: head.session, ...(head.turn !== undefined ? { turn: head.turn } : {}) };
    const wake = options.wake ?? false;
    const urgent = options.urgent ?? false;
    this.#d.hostWord(scope, [
      { kind: "spoke", to: window, window: true, text: words, wait: false, wake, urgent, from: "owner" },
      { kind: "window_changed", window, life, op: "said", length: words.length, by: "owner" },
    ]);
    await this.#intoWindow(state, window, hear, { scope, from: { owner: true }, text: words, attached: [], wake, urgent, turn: head.turn ?? BEFORE_ANY }, false);
    return "window";
  }

  pause(user: string, chat: string, key: SessionKey): boolean {
    return this.#known(user, chat, key) && this.#d.holds.holdSession(user, chat, key);
  }

  letGo(user: string, chat: string, key: SessionKey): boolean {
    return this.#d.holds.letGoSession(user, chat, key);
  }

  stop(user: string, chat: string, key: SessionKey): boolean {
    const stretch = this.#chats.get(chatKey(user, chat))?.sessions.get(key)?.stretch;
    if (stretch === undefined) return false;
    this.#stopStretch(stretch);
    return true;
  }

  stopLane(user: string, chat: string, lane: string): boolean {
    let stopped = false;
    for (const session of this.#chats.get(chatKey(user, chat))?.sessions.values() ?? []) {
      const stretch = session.stretch;
      if (stretch?.ref?.agentLane !== lane) continue;
      this.#stopStretch(stretch);
      stopped = true;
    }
    return stopped;
  }

  async forget(user: string, chat: string, key: SessionKey): Promise<ForgetAnswer> {
    const records = this.#d.records;
    if (records === undefined) return { forgot: false, why: "none" };
    if (records.readOnly) return { forgot: false, why: "read-only" };
    const state = this.#chat(user, chat);
    const atWork = (): boolean => {
      const held = state.sessions.get(key);
      return state.forgetting.has(key) || state.leads.has(key) || (held !== undefined && this.#busy(state, held));
    };
    if (atWork()) return { forgot: false, why: "at-work" };
    const scope: Scope = { user, chat, session: records.sessionOf(key) };
    if ((await this.#keys(user, chat))[key] === undefined && !(await records.exists(scope, key))) return { forgot: false, why: "none" };
    if (atWork()) return { forgot: false, why: "at-work" };
    const { promise, resolve } = Promise.withResolvers<void>();
    state.forgetting.set(key, promise);
    try {
      // What waits in its inbox on any line goes with it: nobody waits on it, or it would be at work. A key listed with no record holds none.
      const waiting = (await records.exists(scope, key)) ? await this.#read(state, key, (record) => record.waiting(async (turns) => turns.map(() => 0))) : [];
      const words = waiting.filter((item) => item.wake).length;
      // Words that reached it while it was read begin with it as it stands: it is at work again.
      const held = state.sessions.get(key);
      if (held !== undefined && this.#busy(state, held)) return { forgot: false, why: "at-work" };
      if (held !== undefined) {
        state.sessions.delete(key);
        await (await held.record).letGo();
      }
      // Marked before the record goes, so a branch's source is never copied for the key again.
      await this.#d.store.update({ user }, chatForgotten(chat), (current) => [...new Set([...namesOf(current), key])]);
      if (!(await records.forget(scope, key))) return { forgot: false, why: "at-work" };
      await this.#d.store.update({ user }, chatKeys(chat), (current) => {
        const { [key]: _gone, ...kept } = keysOf(current);
        return kept as unknown as JsonValue;
      });
      state.known.delete(key);
      state.named.delete(key);
      this.#d.holds.letGoSession(user, chat, key);
      // Words that reached the key during the forget open it anew, as its first record, once the forget is done: it is known and listed again.
      const anew = state.sessions.get(key);
      if (anew !== undefined) {
        state.known.add(key);
        if (anew.plays !== undefined) state.named.set(key, anew.plays);
        await this.#remember(state, key, anew.definition, anew.plays?.id);
      }
      for (const agents of this.#failed.values()) for (const [agent, failed] of agents) if (failed.user === user && failed.chat === chat && failed.key === key) agents.delete(agent);
      this.#pulse();
      return { forgot: true, letGo: { words, payloads: waiting.length - words } };
    } finally {
      state.forgetting.delete(key);
      resolve();
    }
  }

  async turnLeft(scope: Scope): Promise<void> {
    const turn = scope.turn;
    if (turn === undefined) return;
    for (const cause of this.#causes.values()) {
      const at = cause.run.scope;
      if (at.user === scope.user && at.chat === scope.chat && cause.run.ids.turn === turn) this.#stopCause(cause);
    }
    const chat = this.#chats.get(chatKey(scope.user, scope.chat));
    for (const session of [...(chat?.sessions.values() ?? [])]) {
      if (session.stretch?.turn === turn) this.#stopStretch(session.stretch);
      for (const [id, waking] of [...session.waking]) if (waking.turn === turn) this.#unwake(session, id);
      this.#rest(chat!, session);
    }
    this.#pulse();
  }

  /** Whether a key is a session this process has met or a lead it holds. */
  #known(user: string, chat: string, key: SessionKey): boolean {
    const state = this.#chats.get(chatKey(user, chat));
    return state !== undefined && (state.known.has(key) || state.leads.has(key));
  }

  // ---------------------------------------------------------------- the registry

  #chat(user: string, chat: string): ChatState {
    const key = chatKey(user, chat);
    let state = this.#chats.get(key);
    if (state === undefined) {
      state = { user, chat, sessions: new Map(), leads: new Map(), helpers: new Map(), waiters: new Set(), windows: new Map(), named: new Map(), untold: new Map(), met: new Map(), known: new Set(), forgetting: new Map() };
      this.#chats.set(key, state);
    }
    return state;
  }

  /** A session of the chat, its record opened at the first words (copied from the nearest chat it was branched from where this one has none), a stretch a restart cut settled. */
  #session(chat: ChatState, key: SessionKey): Session {
    const known = chat.sessions.get(key);
    if (known !== undefined) return known;
    const records = this.#d.records;
    if (records === undefined) throw new Error("No standing session is kept where the host gives no durable port.");
    const { definition } = splitKey(key);
    const sessionId = records.sessionOf(key);
    const scope: Scope = { user: chat.user, chat: chat.chat, session: sessionId };
    const record = (async () => {
      // A key being forgotten opens once the forget is done, as the key's first record.
      await chat.forgetting.get(key);
      const opened = await records.open(scope, key, () => this.#ancestors(scope, key));
      await opened.settle();
      return opened;
    })();
    const plays = chat.named.get(key);
    const session: Session = { key, definition, session: sessionId, ...(plays !== undefined ? { plays } : {}), record, pumping: false, waking: new Map(), waits: 0, waitingOn: new Map(), listening: 0, answering: 0, giving: 0, again: new Set() };
    chat.sessions.set(key, session);
    // Its key is kept for the chat once: a session met again after it was let go is listed already.
    const met = chat.known.has(key);
    chat.known.add(key);
    record.catch(() => {
      if (chat.sessions.get(key) === session) chat.sessions.delete(key);
    });
    this.#hold(record);
    if (!met) this.#hold(this.#remember(chat, key, definition, plays?.id));
    return session;
  }

  /**
   * The chats this one was branched from, nearest first, whose database for `key` a first open may
   * copy: none where the owner forgot the key here; and the walk ends at a chat on the way that forgot
   * it, which is the last given (what it made of the key since is its own), so a source further back
   * never brings a forgotten session back.
   */
  async #ancestors(scope: Scope, key: SessionKey): Promise<string[]> {
    const out: string[] = [];
    const source = this.#d.chat.source;
    const forgot = async (chat: string): Promise<boolean> => namesOf(await this.#d.store.get({ user: scope.user }, chatForgotten(chat))).includes(key);
    if (source === undefined || (await forgot(scope.chat))) return out;
    for (let at = scope.chat; ; ) {
      const from = await source.call(this.#d.chat, { ...scope, chat: at });
      if (from === undefined || from.chat === scope.chat || out.includes(from.chat)) return out;
      out.push(from.chat);
      if (await forgot(from.chat)) return out;
      at = from.chat;
    }
  }

  /** Keeps the chat's standing keys, so its sessions are listed whether or not this process opened them. */
  async #remember(chat: ChatState, key: SessionKey, definition: string, plays: string | undefined): Promise<void> {
    try {
      await this.#d.store.update({ user: chat.user }, chatKeys(chat.chat), (current) => {
        const known = keysOf(current);
        if (known[key] !== undefined && (plays === undefined || known[key].plays === plays)) return current;
        return { ...known, [key]: { definition, ...(plays !== undefined ? { plays } : {}) } } as unknown as JsonValue;
      });
    } catch (error) {
      this.#d.log.warn("A chat's list of its standing sessions could not be kept.", { chat: chat.chat, key, error: errorText(error) });
    }
  }

  async #keys(user: string, chat: string): Promise<Record<string, { definition: string; plays?: string }>> {
    return keysOf(await this.#d.store.get({ user }, chatKeys(chat)));
  }

  /** Each turn's place on the line of `scope.turn` (the chat's head where none), as a stretch reads it: what the chat's shared windows are read by, so a window and a session follow one line. */
  line(scope: Scope): LineOf {
    return this.#lineOf(this.#chat(scope.user, scope.chat), scope.session, scope.turn);
  }

  /** Each turn's place on the line of `turn` (the chat's head where none), from the host where it says; else every turn stands, in the order first met. Words said before any turn stand on every line, before all. */
  #lineOf(chat: ChatState, session: string, turn: string | undefined): LineOf {
    const port = this.#d.chat.line;
    return async (turns) => {
      const asked = turns.filter((one) => one !== BEFORE_ANY);
      let places: (number | null)[];
      if (port !== undefined) places = asked.length > 0 ? await port.call(this.#d.chat, { user: chat.user, chat: chat.chat, session, ...(turn !== undefined && turn !== BEFORE_ANY ? { turn } : {}) }, asked) : [];
      else {
        if (turn !== undefined && turn !== BEFORE_ANY && !chat.met.has(turn)) chat.met.set(turn, chat.met.size);
        places = asked.map((one) => {
          if (!chat.met.has(one)) chat.met.set(one, chat.met.size);
          return chat.met.get(one)!;
        });
      }
      let at = 0;
      return turns.map((one) => (one === BEFORE_ANY ? -1 : (places[at++] ?? null)));
    };
  }

  async #inboxPart(scope: Scope) {
    return await this.#d.guidance(scope).part(INBOX_PART);
  }

  #pulse(): void {
    const changed = this.#changed;
    this.#changed = Promise.withResolvers<void>();
    changed.resolve();
  }

  /**
   * The harness closes: no stretch begins after; each at work is stopped where it stands, and ends
   * as a stop ends it, recorded `stopped`; each say still waiting is answered as stopped, and each
   * listen gives back what it has. Resolves once all of it, and everything begun here that no caller
   * waits for, has ended. Asked again, it stops what began meanwhile and waits for that too (the
   * harness asks again once its turns' and jobs' ends have given their last words).
   */
  async close(): Promise<void> {
    this.#closed = true;
    for (const chat of this.#chats.values()) {
      for (const session of chat.sessions.values()) if (session.stretch !== undefined) this.#stopStretch(session.stretch);
      for (const waiter of chat.waiters) this.#finish(waiter, { kind: "off", why: "stopped" });
    }
    this.#pulse();
    while (this.#going.size > 0) await Promise.allSettled([...this.#going]);
  }

  /** Work begun here that no caller waits for: `close` waits for it. */
  #hold(work: Promise<unknown>): void {
    const going = work.then(
      () => undefined,
      () => undefined,
    );
    this.#going.add(going);
    void going.then(() => this.#going.delete(going));
  }

  async #until(changed: Promise<void>, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return;
    const { promise, resolve } = Promise.withResolvers<void>();
    const onAbort = (): void => resolve();
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      await Promise.race([changed, promise]);
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  }
}

function chatKey(user: string, chat: string): string {
  return JSON.stringify([user, chat]);
}

/** The store key of a chat's standing keys: the chat's id and a session's key are written as key segments (`src/keys.ts`), whatever they hold. */
function chatKeys(chat: string): string {
  return `standing/${chatSegment(chat)}/keys`;
}

/** The store key of the keys the owner forgot in a chat (`forget`): none of them is copied from a branch's source again. */
function chatForgotten(chat: string): string {
  return `standing/${chatSegment(chat)}/forgotten`;
}

function namesOf(value: JsonValue | undefined): string[] {
  return Array.isArray(value) ? value.filter((one): one is string => typeof one === "string") : [];
}

function leadInbox(chat: string, key: SessionKey): string {
  return `standing/${chatSegment(chat)}/${keySegment(key)}/inbox`;
}

function keysOf(value: JsonValue | undefined): Record<string, { definition: string; plays?: string }> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as unknown as Record<string, { definition: string; plays?: string }>) : {};
}

function storedWords(value: JsonValue | undefined): StoredWord[] {
  return Array.isArray(value) ? (value as unknown as StoredWord[]) : [];
}

function heardOf(item: InboxItem): Heard {
  return { item: item.id, from: item.from, text: item.text, turn: item.turn, ...(item.window !== undefined ? { window: item.window } : {}), urgent: item.urgent, at: item.at };
}

function heardEvent(heard: Heard, wake: boolean, taken: "start" | "request" | "listen"): TraceEvent {
  return { kind: "heard", item: heard.item, from: speakerId(heard.from), text: heard.text, wake, urgent: heard.urgent, ...(heard.window !== undefined ? { window: heard.window } : {}), taken };
}

export type { CauseIds };
