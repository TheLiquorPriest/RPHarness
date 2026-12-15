// What a host gives RPH: its environment (Appendix A). RPE is one host; the folder host is another.
//
// The host verifies authority and facts. Effective workflow declarations specify requirements.
// Outside calls (§16) need a switched-on transport or restricted Pi Durable Shell.

import type { Shell } from "@earendil-works/pi-durable/env";
import type { AuthorityLease, AuthorityPort } from "./authority";
export type * from "./authority";
import type { ContractsPort } from "./contracts";
import type { Control, ForgetStandingResult, HeldTarget, JobQuestionTarget, JobTarget, OwnerCandidate, RunOnChange } from "./controls";
import type { EvidencePort, Id, TrustedRunScope, TrustedScope } from "./evidence";
import type { WorkPort } from "./work";
import type { Switchable } from "./switches";
import type { ApprovalTarget, ApprovalsPort } from "./approvals";
import type { ChatPort } from "./chat";
import type { AgentRef, Clock, Log, RunScope, Scope } from "./common";
import type { TurnEvents } from "./events";
import type { FactsPort } from "./facts";
import type { FilesPort } from "./files";
import type { JsonObject } from "./json";
import type { LorePort } from "./lore";
import type { ModelsPort } from "./models";
import type { PromptPort } from "./prompt";
import type { StorePort } from "./store";
import type { Searcher, StoresPort, WebSearchPort } from "./stores";
import type { SwitchesPort } from "./switches";
import type { ToolsPort } from "./tools";
import type { TracePort } from "./trace";
import type { TelemetryContext } from "@earendil-works/pi-telemetry";

/** Pi's telemetry context (`@earendil-works/pi-telemetry`): the host's own, given at the opening (`Environment.telemetry`). */
export type { TelemetryContext, TelemetryStore } from "@earendil-works/pi-telemetry";

/** Server-approved transport only. Recheck the exact switch, policy and rights for each call. */
export interface OutsideRequest {
  scope: TrustedRunScope;
  agent: AgentRef;
  op: Id;
  signal: AbortSignal;
  maxBytes: number;
  timeoutMs: number;
}

export interface WebFetchPort {
  switchable: Switchable & { kind: "http-tool" };
  fetch(request: OutsideRequest, url: string): Promise<{ status: number; text: string; truncated: boolean }>;
}

/** A restricted Pi Shell for createBashTool. No fallback to the host machine shell. */
export interface BashPort {
  switchable: Switchable & { kind: "command-tool" };
  restricted(request: OutsideRequest): Promise<{ shell: Shell; root: string } | undefined>;
}

export type LiveSelector =
  | { kind: "lane" | "turn"; chat: string; id: string }
  | { kind: "session"; chat: string; id: string; incarnation: string }
  | { kind: "run" | "job"; id: string; generation: string };
export interface LiveSelection {
  id: string; run: string; generation: string; scope: RunScope; agent: AgentRef;
  kind: "lead" | "stretch" | "helper" | "job" | "talk";
  incarnation?: string; ownedBy?: string; tag?: string; job?: string;
}
export interface LiveObservation extends Omit<Control, "op" | "expectedRev"> {
  generation: string; rev: string; target: string; members: readonly LiveSelection[];
  job?: JobTarget | JobQuestionTarget; approval?: ApprovalTarget; items?: readonly HeldTarget[];
  exhausted?: { checkpoint: string };
}
export interface LiveAuthority {
  /** After durable reservation, cancel the selected lead's adapter once.
   * Confirm only the independently approved turn, while current still holds. */
  cancelLead?(input: {
    candidate: OwnerCandidate;
    selected: readonly LiveSelection[];
    lead: LiveSelection & { kind: "lead"; tag: string };
    current(): boolean;
  }): Promise<{ confirmedTurn: string; cancelled: true } | undefined>;
  /** Abort before address reuse. A restart of the same selector retains its lifetime. */
  activation(scope: TrustedScope, selector?: LiveSelector): { lifetime: string; signal: AbortSignal } | undefined;
  /** Complete bounded selection pinned by the independently acquired command lease. */
  head(): LiveObservation | undefined;
  /** Compare with the enrolled producer or verified recovery. Locators grant no authority. */
  actor(run: string, agent: AgentRef): {
    /** An independently acquired evidence record lease held until retirement. */
    lease: AuthorityLease;
    member: LiveSelection;
    /** Read the opaque attempt only under this actor lease. Unregister on release. */
    observe(read: () => Promise<string | undefined>): () => void;
    /** Revalidate the original mandate and destination synchronously at deferred use. */
    approved(candidate: OwnerCandidate, on?: Required<RunOnChange>): boolean;
  } | undefined;
}

/** Verify the current human press or explicit mandate at the server boundary.
 * Legacy positional calls need the same authenticated request context. */
export interface OwnerPort {
  live?: LiveAuthority;
  /** Host only. Hold the complete membership and dependencies until release.
   * Both current checks are synchronous and perform no I/O. */
  retirement?: {
    pin(candidate: OwnerCandidate): Promise<{
      key: string;
      rev: string;
      aliases: readonly string[];
      current(): "ready" | Extract<ForgetStandingResult, { forgot: false }>["why"];
      release(): void;
    } | undefined>;
    /** Resolve the exact accepted command and original writer under exclusive
     * authenticated inventory. These locators confer no rights. */
    recover(user: string, chat: string, op: string): Promise<{
      candidate: OwnerCandidate;
      root: string;
      store: string;
      current(): boolean;
      release(): void;
    } | undefined>;
  };
  authorize(candidate: OwnerCandidate, phase: "admission" | "effect"): Promise<boolean>;
}

export interface Environment {
  authority?: AuthorityPort;
  owner?: OwnerPort;
  work?: WorkPort;
  evidence?: EvidencePort;
  contracts?: ContractsPort;
  webFetch?: WebFetchPort;
  bash?: BashPort;
  /** The host's name (`rpe`, `folder`), in traces and logs. */
  readonly id: string;
  /** The host's version, in traces and logs. */
  readonly version: string;
  /** The jailed file tree, in its three kinds; where guidance is loaded from (§5). */
  files: FilesPort;
  /** History: read, search; hidden and summarized messages marked. */
  chat: ChatPort;
  /** Entries from every source the host has: read, search, what activated. */
  lore: LorePort;
  /** The raw layout of each assembled prompt; where prompt maps are kept. RPH finds the slices, inside `answer()`. */
  prompt: PromptPort;
  /** Databanks, the chat application's memory, summaries. */
  stores?: StoresPort;
  /** The host's own tools. */
  tools: ToolsPort;
  /** What `gap_check` searches besides chat and lore; none is a fine answer. */
  searchers: Searcher[];
  /** The web searcher `web_search` goes through; `web_search` is held without it too, and answers that it is off until one is on. */
  web?: WebSearchPort;
  /** Named facts of the moment that rules may test and the briefing may show. */
  facts: FactsPort;
  /** Where the model layer's connections and secrets are kept. */
  models: ModelsPort;
  /** Small durable state: jobs, approvals, token counts. */
  store: StorePort;
  /** Everything RPH does, as events. */
  trace: TracePort;
  /** RPH tells the host what happened. */
  events: TurnEvents;
  /** The user's Auto / Confirm / Never per lane, and the user's answer when it is Confirm. Without it, every lane is Auto. */
  approvals?: ApprovalsPort;
  /** Whether each thing that runs a command or calls out is switched on from the host's own command line (§16). Without it, every such thing is off. */
  switches?: SwitchesPort;
  /** What a person calls an agent, in the lines a person reads. Without it, an agent is named by its definition's name. */
  names?: NamesPort;
  /**
   * Where each chat's database is kept, and each root session's of no chat: with it, RPH runs its
   * agents on pi durable, each session and run kept once in Pi's entries and documents and going on
   * after RPH starts again. Without it, every agent and session runs on an in-memory seat for the
   * life of the harness instance and keeps no session past its close (earlier builds' `.jsonl`
   * session files are still read without modifying them).
   */
  durable?: DurablePort;
  /**
   * The host's own setting keys, as its `SettingDef.key` writes them (`turn.passConnection`), read from
   * the same config files as RPH's. A host's keys share groups with RPH's, so RPH, which logs each key
   * in a section of its own that names none of its settings, passes these over. Without it, every key
   * in RPH's sections that is not RPH's is logged.
   */
  readonly settingKeys?: readonly string[];
  /**
   * The host's own telemetry, Pi's context: every seat opens Pi with a context of the harness's own
   * over it, on which the harness's own spans (`rph.run` for each run, `rph.agent` for each run of an
   * agent's work, `rph.call` for a call of no run, ids alone) are made too,
   * Pi's traces of each agent's work linked to them and every model call a span of pi-ai's beneath,
   * with its tokens and cost and no text of anything: only what Pi's schemas and the harness's declare
   * reaches it, a failure as its code and its kind in the harness's terms, and no work waits on it (a
   * throw, a rejection or a silence of its loses that record alone). Without it, the harness keeps the same in a file
   * beside each database (`<database>.telemetry`, `telemetry.keepDays`), read by `Harness.telemetry`,
   * and for a seat in memory in memory while it is open.
   */
  telemetry?: TelemetryContext;
  /**
   * Optional per-purpose concurrency bound for jobs (`4.01-definitions.md`, task 4.49): asked when a
   * job is about to start, the host may name a group and its bound (`atOnce`), and a job past that
   * group's bound waits queued for a place just as one past `jobs.atOnce` does.
   */
  jobBound?(scope: RunScope, job: { agent: string; for?: string; plays?: string }): Promise<{ group: string; atOnce: number } | undefined> | { group: string; atOnce: number } | undefined;
  clock: Clock;
  log: Log;
}

/**
 * The place of a chat's database: every conversation of the chat's agents is in it, its scenes'
 * sessions, its standing sessions, its talks and its jobs with everything beneath them; and of a root
 * session of no chat (a job or a talk of no chat), which holds that session and everything beneath it.
 * A session is taken out of its chat's database by `SessionsApi.forget`, on the owner's word.
 */
export interface DurablePort {
  /** The absolute path of the database of chat `chat` of `user`, or of root session `session` of `user` of no chat, inside a folder of its own; its folder need not exist. */
  file(owner: { user: string; chat: string } | { user: string; session: string }): Promise<string>;
  /**
   * Where an earlier build kept the database of root session `session` of `user` (in `chat`, or of no
   * chat): the path `file` answered for that root session then. RPH reads it to carry it into the
   * chat's database and never writes it; nothing need be there.
   */
  earlier(owner: { user: string; chat?: string; session: string }): Promise<string>;
  /**
   * The root sessions of chat `chat` of `user` that an earlier build kept a database of, found where
   * they lie (each the session of a database at the place `earlier` names), whatever the host's store
   * says of them: RPH carries every one into the chat's database, and reads a session whose root the
   * store does not name under the root its database names. None where there are none.
   */
  earlierSessions(owner: { user: string; chat: string }): Promise<string[]>;
  /** Every database is opened to read alone (a host that only looks, such as a command line beside a running app): nothing is made or written, and one another process has open is refused with `seat_held`. A database an earlier build wrote is read only after a writer has opened it once: until then it is refused with `seat_behind`. */
  readOnly?: true;
}

/**
 * What a person calls an agent (§10.7): the fields that name it in the lines a person reads, the progress lines among them, as the
 * host names it in its own (its thinking block's headings, its pages). `nth` is which of the turn's agents of its definition, playing
 * the same, it is, counted from 1 in the order they were first named; a line has it as its own field `nth` where it is above 1.
 */
export interface NamesPort {
  agent(scope: Scope, agent: AgentRef, nth: number): JsonObject;
  /**
   * What `plays`, as an agent wrote it (a name or an id), names: a character or a group the host
   * keeps, its id and its name; none where the host knows none. `definition`, where the call names
   * one, is the definition that would play it, so a group named as a person is named is not taken
   * for that person. A standing session of a definition that plays one is keyed by the id. Without
   * it, no call that names `plays` reaches a standing session: it starts a one-off agent.
   */
  played?(scope: Scope, plays: string, definition?: string): Promise<{ id: string; name: string; user?: true; playedBy?: { definition: string; key: string }; membershipRev?: string } | undefined>;
  /**
   * The names the host holds for `definition` that are nearest to `name`, a name `played` found
   * nobody for, nearest first. Asked only then; its names go into the answer to whoever named
   * nobody. Without it, that answer carries no names.
   */
  near?(scope: Scope, definition: string, name: string): Promise<string[]>;
  /**
   * Whether a session that plays a person (`played`, its host id, name and definition) could read
   * the attachment named by `ref` itself (`4.01-means.md`, section 1.2): asked when words said to
   * that session carry attachments. `true`: it may be laid whole; `false`: it is not laid (only
   * its name is given, and the speaker is told); `undefined` (or absent): the harness decides by
   * its own rules (a shared window it is a member of, or a file inside its own agent folder).
   */
  canRead?(scope: Scope, played: { id: string; name: string; definition: string }, ref: string): Promise<boolean | undefined>;
}
