// The types shared windows are built on (release 1.2.2's design, section 6): named rooms whose life
// is a turn, a scene or the chat, with members (an owner, writers, readers), parts with versions, a
// conversation and a lock, kept as files through the files port and read as the line stands. Types
// only: the windows themselves (`src/windows/`), the tools that work on them, `say`, and the harness
// that puts them together meet here. A window is read whole in the contract's `SharedWindowView`.

import type { AgentRef, FilesPort, Log, Places, Receipt, Scope, SharedWindowView, ToolAdmission, TrustedChatScope } from "../contract/index";
import type { Moves } from "../files/moved";
import type { RunTrace } from "../loop/trace";
import type { PartEdit, ReplyDraft } from "../reply/draft";
import type { LineOf, SessionKey } from "../standing/api";
import type { ProcessWindows } from "./open";
import type { WindowRun } from "./shared";
import type { WindowOptions } from "./storage";

export type WindowLife = SharedWindowView["life"];

/** A member's role: the owner (its maker) changes members and amends what is locked; writers write and edit parts; readers read. Words said into a window go to its owner and writers; a reader sees them in the window, with what changed since it last looked. */
export type MemberRole = "owner" | "writer" | "reader";

/** who: "@<key>" a session; a definition's name, every agent of it; "*" every agent of the chat. */
export interface WindowMember {
  who: string;
  as: MemberRole;
}

export type SaidLine = SharedWindowView["conversation"][number];

/** Why a window refused a change, with its data; the words are the guidance's. `no_member`: a member named by a name the host finds nobody for (`who`, with the nearest names it gives, `near`). `released`: a part of the window `reply` written or mended after the turn's reply went out, answered as `reply_edit` answers it. `part_out`: a part of `reply` already released via `reply_release` with `through`. */
export type WindowRefusal = "no_window" | "exists" | "not_member" | "not_writer" | "not_owner" | "owner_stays" | "locked" | "no_part" | "unmatched" | "ambiguous" | "no_reason" | "no_member" | "released" | "part_out";

/** A committed receipt survives refusal of the subsequent view. Neither the
 * receipt nor its replay flag is a member grant or a new delivery request. */
export type WindowAnswer = { receipt?: Receipt; replay?: boolean } & ({ ok: SharedWindowView } |
  { refused: WindowRefusal | "stale" | "unavailable"; window: string; part?: string; owner?: string; times?: number; who?: string; near?: string[] });

/** What changed in a window between two of its versions, as one who last looked at `from` is shown it. */
export interface WindowChange {
  window: string;
  part?: string;
  from: number;
  to: number;
  by: string;
  edits?: PartEdit[];
  text?: string;
  said?: SaidLine[];
  reason?: string;
  members?: { add?: WindowMember[]; remove?: string[] };
}

/** The shared windows a run reaches. */
export interface SharedWindows {
  /** Bind the actual Pi tool checkpoint for direct and nested calls, never the JSON arguments. */
  forCall?(admission?: ToolAdmission): SharedWindows;
  /** One admitted destination, chosen before dispatch. Never infer creation from a failed read. */
  into?(by: AgentRef, name: string, part: string, text: string, life: WindowLife): Promise<WindowAnswer>;
  /** Recheck a first delivery after resolving attachments, before waking anyone. */
  delivery?(name: string, receipt: Receipt, by: AgentRef): Promise<boolean>;
  /** Admit a managed seat before the tool opens it into a context. */
  reopen?(by: AgentRef, name: string): Promise<WindowAnswer>;
  /** Makes a window, its maker its owner. `weighty`: what is done in it carries much, kept in its record, so that a piece woken through it runs on its purpose's weighty profile (`RunAs.weighty`, `4.01-definitions.md`, section 3.2). */
  make(by: AgentRef, name: string, made: { life: WindowLife; weighty?: true; members?: WindowMember[]; parts?: { name: string; text: string }[] }): Promise<WindowAnswer>;
  read(by: AgentRef, name: string): Promise<WindowAnswer>;
  /** The window, or one part, laid out as an agent is handed it (`.prompts/window-kept.md`); undefined where `reader` may not read it or there is none. */
  text(reader: AgentRef, name: string, part?: string): Promise<string | undefined>;
  write(by: AgentRef, name: string, part: string, change: PartEdit, reason?: string): Promise<WindowAnswer>;
  lock(by: AgentRef, name: string, part?: string): Promise<WindowAnswer>;
  /** The owner's alone; the owner stays (`owner_stays`). */
  members(by: AgentRef, name: string, change: { add?: WindowMember[]; remove?: string[] }): Promise<WindowAnswer>;
  /**
   * Into its conversation; `line`: monotonic id assigned to the line (`l1`, `l2`, …); `hear`: the
   * sessions its words go to, its owner and its writers that are sessions, never a reader and never
   * the speaker; `members`: the window's members as they stood when the line landed; `weighty`: set
   * where the window was made weighty. The user's words (`{ owner: true }`, through `LiveApi.tell`)
   * may be said into any window, member or not. A stock replay returns its
   * committed receipt with the delivery view unavailable, never fresh recipients.
   */
  say(by: AgentRef | { owner: true }, name: string, text: string): Promise<{ line: string; hear: SessionKey[]; members: SharedWindowView["members"]; weighty?: true; receipt?: Receipt; replay?: boolean } | WindowAnswer>;
  /** The owner of shared window `name` as it stands on the line, or undefined where there is no such window. */
  owner?(name: string): Promise<string | undefined>;
  role(agent: AgentRef, name: string): MemberRole | undefined;
  /** The names of the windows `agent` owns or writes, from each window's own record of its members as the line stands: those whose words reach it, which `listen` follows. */
  writes(agent: AgentRef): Promise<string[]>;
  /** Whether `targetKey` is currently a member (`owner`, `writers`, or `readers`, excluding wildcard `*`) of at least one shared window owned by `owner` (`sessions.*.own-table`, 4.48 (d)). */
  ownsMember?(owner: AgentRef, targetKey: SessionKey): Promise<boolean>;
  since(name: string, seen: number): Promise<WindowChange[]>;
  reply(): ReplyWindow;
  /** Settles once every change of the turn's reply draft under way, and of its window's record, has, whichever run made it. */
  settled(): Promise<void>;
  /** Synchronous snapshot of highest change number (`n`) per carryable turn-owned window (`outline`, `play/*`, `sandbox`, `told`; never `reply`) as of right now (RPE 4.75 release mark). */
  turnWatermarks(): Record<string, number>;
}

/** The reply draft's public members (`ReplyDraft`), unchanged, so the reply tools, `readDraft` and the desk read it as they read the draft. */
export type ReplyWindow = { [K in keyof ReplyDraft]: ReplyDraft[K] };

/** An earlier turn on the same line whose carryable turn-owned windows may be read by name (4.51). */
export interface EarlierTurnFolder {
  turn: string;
  folder: string;
  scope: Scope;
}

/** What a run's shared windows are opened with (`openWindows`). */
export interface OpenWindowsDeps {
  /** Matched host. File-only windows remain available through its read adapter. */
  stock?: WindowRun;
  matched?: boolean;
  files: FilesPort;
  scope: Scope;
  turn?: string;
  places(): Promise<Places>;
  line: LineOf;
  trace: RunTrace;
  track(write: Promise<unknown>): void;
  log: Log;
  draft?: readonly { name: string; order: number; text: string }[];
  /** The process's shared windows (made once a harness): one line of changes for each window's folder, and one state of a session's windows on one turn's line, whichever run reaches them. None: these windows have their own. */
  inProcess?: ProcessWindows;
  /** The names that moved, as whoever opens the windows read them (`FilesPort.moved`): a call that names a window by an old name is read as the new. None: no name moved. */
  moves?: Moves;
  /** Earlier turns on the same line, newest first, for read-only fallback on carryable turn windows (`outline`, `play/*`, `sandbox`, `told`; never `reply`, 4.51). */
  earlierTurns?: () => Promise<EarlierTurnFolder[]>;
  /** Resolves an agent's `windows.<name>` right (`4.01-definitions.md`, section 5): `"open"` for whole-file definitions, `"read" | "write" | "lent" | undefined` for folder definitions. */
  windowRight?(agent: AgentRef, window: string): Promise<"read" | "write" | "lent" | "open" | undefined>;
}

/** What reads a window whole outside any run (`Harness.windows.read`). */
export interface WindowReaderDeps {
  stock?: { options: WindowOptions; scope(scope: Scope): TrustedChatScope };
  files: FilesPort;
  places(scope: Scope): Promise<Places>;
  line(scope: Scope): LineOf;
  /** Earlier turns on `scope`'s line, newest first, for read-only fallback on carryable turn windows (`outline`, `play/*`, `sandbox`, `told`; never `reply`, 4.51). */
  earlierTurns?: (scope: Scope) => Promise<EarlierTurnFolder[]>;
}
