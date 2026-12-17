// What RPH offers its host (Appendix A `Harness`): answer a turn, hear that a turn left the path,
// talk with an agent, and the pages' ways in (jobs, sessions, rules, the live view, usage,
// definitions, models). `createHarness` builds one over an environment.

import type { AgentRef, Effort, RunScope, Scope, Usage, UserScope } from "./common";
import type { Environment, TelemetryStore } from "./environment";
import type { RuleFiring } from "./events";
import type { LayerLevel, SkillMode } from "./files";
import type { ModelsApi, ToolsAs } from "./models";
import type { AgentOperation, CarryProgress, SeatUnkept, StretchBegan, TraceDelta, TraceRecord } from "./trace";
import type { JobPage, JobQuery } from "./store";
import type { Carry, LimitHit, ReplySink, ResumableTurn, ResumePoint, SessionBeginPoint, TurnOutcome, TurnRequest } from "./turn";
import type { ListedFact } from "./facts";
import type { JsonObject, JsonSchema, JsonValue } from "./json";
import type { PromptMapApi } from "./prompt";
import type { ExternalApi, SwitchState } from "./switches";
import type { ApprovalAnswer } from "./approvals";
import type { WatchesApi } from "./watches";
import type { ArtifactsApi, ContractsApi, ContractWorkflowView } from "./contracts";
import type { CommandReceipt, CommandResult, Control, ForgetStandingResult, HoldReason, JobQuestionTarget, JobTarget, LiveCommand, PlayerAsk, RetryResult, RunOnChange, TalkCloseTarget, WaitRecord } from "./controls";
import type { EvidenceApi, Id, OwnerScope, Ref, ReleaseCut, Revision, SourceNote, TrustedChatScope, TrustedRunScope, TrustedScope } from "./evidence";
import type { Page, PageRequest, ReadBudget, ReadRange, TalkEntrySummary, TalkField, TalkHead, Unavailable, WindowHead, WindowPage, WindowRow } from "./reads";
import type { WorkApi, WorkRef } from "./work";
import type { ApprovalTarget } from "./approvals";

/** §5.resiliency. Bound to the authenticated host and user across all their seats. */
export interface HostUserScope extends UserScope {
  readonly host: Id;
  readonly principal: Id;
  readonly grant: Ref;
  readonly generation: Id;
}

export type ActivitySnapshot =
  | { state: "idle"; uncheckpointed: 0; pendingWrites: 0; unresolved: 0 }
  | { state: "busy"; uncheckpointed: number; pendingWrites: number; unresolved: number }
  | { state: "unknown"; reason: "unavailable" | "unresolved" | "stale" | "closed" | "forbidden" };

// ---------------------------------------------------------------- approvals

/**
 * What an answer did: reached the question that waited (its call goes on), or found it `settled` (answered already,
 * or taken down) or `unknown` (no such question), or was refused as the harness has closed, or is closing (`closed`):
 * the question still waits, and is told again once its run is taken up after the next open.
 */
export type ApprovalDelivery = { answered: true } | { answered: false; why: "settled" | "unknown" | "closed" };

/** The user's word on a question a call waits on (`ApprovalsPort.asked`), from whichever client he gave it in. */
export interface ApprovalsApi {
  decide?(scope: OwnerScope, control: Control, target: ApprovalTarget, answer: ApprovalAnswer): Promise<{ delivery: ApprovalDelivery; receipt: CommandReceipt }>;
  /**
   * His word on the question of `id`, as `ApprovalAsk.id` gave it. The host authenticates the sender: the harness
   * checks only that the question is his. A question kept across a restart is answered the same way.
   */
  answer(user: string, id: string, answer: ApprovalAnswer): Promise<ApprovalDelivery>;
}

// ---------------------------------------------------------------- jobs

/**
 * Where a job stands (§13.5): waiting for a place, held by the owner while it waits, running, held
 * at the point its start named to ask him whether to go on, ended with its report, failed,
 * cancelled, cut off because its turn left the path, or found running after a restart.
 */
export type JobState = "queued" | "held" | "running" | "asking" | "done" | "failed" | "cancelled" | "off-path" | "interrupted";

/**
 * Who ended a job before its agent was done (§13.5): an agent, by its `job_cancel`, with the run it
 * worked in; the person, by his own press; or RPH itself, and why: a limit of his reached (the job's
 * `limit` says which), the turn that started it left the path, the host stopping RPH (`stopping`: a
 * running job its next start does not take up, `Harness.close`), or a restart that found it cut
 * off and did not take it up.
 */
export type JobStopper = { by: "agent"; agent: AgentRef; run: string } | { by: "user" } | { by: "engine"; reason: "limit" | "off-path" | "stopping" | "restart" };

/** A job as the Jobs page lists it. */
export interface JobView {
  target?: JobTarget;
  work?: WorkRef;
  /** Selected at admission, independent of later changes to groups. */
  memberIds?: Id[];
  id: string;
  /** The definition its agent runs as. */
  agent: string;
  /** What it was asked to do. */
  brief: string;
  state: JobState;
  /** Its chat, its own session, and the turn that started it, where one did (§13.5: tied to the turn). */
  scope: RunScope;
  /** Nothing starts a job but an agent's `job_start` or the user (§13.5). */
  startedBy: AgentRef | "user";
  /** The session it was started in: the session of the agent that started it (a job's own session, for a job a job started), or the one the user's start named. A forget of that session takes the job with it. Absent from a record an earlier build kept, and from a job the user started for no session. */
  startedIn?: string;
  started: number;
  ended?: number;
  /** What it has spent so far, its own agents' alone, kept at the end of each of its calls, so an interrupted job shows what it spent. */
  usage: Usage;
  /** What its limits had counted when it was last kept: its own agents' spend, with what the pieces its words woke and the jobs its agents started spent. A job gone on with counts its limits on from it. Absent from a record an earlier build kept, where `usage` stands for it. It never holds a `cost`: a limit reads calls and tokens alone, and what the job's own agents cost is in `usage`. */
  counted?: Usage;
  /** What its agent last wrote, kept as it writes: its report once it ended, or for an interrupted job what it had done. */
  report?: string;
  /** For a job that ended at one of the user's limits (§10.11): which. It ends with what it has. */
  limit?: LimitHit;
  /** For a job that was ended before its agent was done (cancelled, at a limit, off the path, interrupted): who ended it. */
  stoppedBy?: JobStopper;
  /** The attachments its start named, by name, kept with the rest of its start (agent, brief, limits, the turn in `scope`) so a job that waited can wait again after a restart. */
  attach?: string[];
  /** The purpose its start named (`for`), and the names of its definition's list for it that its start left out (`leave`), kept with the rest of its start. */
  for?: string;
  leave?: string[];
  /** The character its agent plays, by name, as its start named it (`plays`); kept so a job started again, or waiting again after a restart, plays it too. */
  plays?: string;
  /** The standing session its agent ran as, where its definition stands (`standing: true`): the job's run is that session's stretch. */
  key?: string;
  /** True where this job is work owed (`JobsApi.owe`, or begun by `say` with `for: "owed"`), tied to its turn (`scope.turn`). */
  owed?: true;
  /** The limits of its own its start gave. */
  limits?: JobLimits;
  /** What its agent was not given: the names in `attach` nobody could find (§4.8). */
  missing?: string[];
  /** Each write it made, its sub-agents' included, in order, so an interrupted job shows what it had done. */
  wrote?: JobWrite[];
  /** For a job the owner started again (§13.5): the job it repeats, whose agent, brief, attachments and limits it has. */
  repeats?: string;
  /** For a job that asks (state `asking`): the ask point it reached, and the tokens it had spent when it did, counted as `JobLimits.tokens` is. */
  asks?: { at: number; tokens: number; target?: JobQuestionTarget };
  /** What the owner gave it beyond its limits by carrying it on, each added up over every time he did: each adds to the limit it names, its run counting on from what it had spent (`time`: seconds of the run that goes on). */
  more?: JobLimits;
  /** For a tag check (C-20): the connection it measures, by id. Its `agent` is `tag-check`, the part whose turns it plays. */
  check?: { connection: string };
  /** What its start said becomes of it if RPH stops while it is under way and starts again (`JobStart.afterRestart`), kept as given. */
  afterRestart?: "interrupted";
  /** For a job a restart cut off that could not be gone on with because its session's database could not be opened: why, as the code and its data. It is kept as interrupted. */
  unkept?: SeatUnkept;
}

/**
 * A tag check's record for one of his connections (§10.7 l.1285, §14 l.1563; C-20): the simple turns
 * it played on the connection under the shipped reply contract, how many came back with the reply and
 * the intent record each in its tags, against the count the tag form needs (`reply.check.kept`), and
 * the form that set for the connection (`connections.<connection>.reply.form` in his global config, his to
 * change after; `set` false where the file could not be written). The newest check of each stands.
 */
export interface TagCheck {
  /** The connection's id, and its name when the check ran. */
  connection: string;
  name: string;
  /** The model that answered. */
  model: string;
  tried: number;
  kept: number;
  needed: number;
  form: "tags" | "two-step";
  set: boolean;
  /** When it ended. */
  at: number;
  /** The job that ran it. */
  job: string;
}

/** A write a job made: the tool, the lane it writes to where it names one, and the first line of the tool's own answer. */
export interface JobWrite {
  tool: string;
  lane?: string;
  line: string;
}

/**
 * Limits of one job's own run (§10.11), beside the user's `jobs.run` settings: each holds only where
 * it is tighter than the setting's, so a start can tighten what the settings allow and never loosen
 * it. Each is a whole number above 0; absent leaves the setting's alone.
 */
export interface JobLimits {
  /** Model calls across every agent of the job's run. */
  calls?: number;
  /** Tokens sent, cached ones included, across every agent of the job's run: each in full. */
  tokensIn?: number;
  /** Tokens written across every agent of the job's run: each in full. */
  tokensOut?: number;
  /**
   * Tokens sent and written together, counted as the day's job tokens are: a token read again from
   * a provider's cache at the weight the setting `limits.cachedWeight` gives (a tenth of one by
   * default), every other token in full. The record of a job it stopped gives that count.
   */
  tokens?: number;
  /** Seconds of the job's run, as `jobs.run.seconds` is written. */
  time?: number;
  /**
   * Tokens, counted as `tokens` is, at which the job is held, not ended, and the owner is asked
   * whether to go on (R-31; bootstrap's 200,000): its state is `asking` until he answers. The
   * point is the owner's word and is no limit: the other limits hold as they did.
   */
  askAt?: number;
}

/** A job the user starts: the definition its agent runs as, what to do, what it is given by name, the character its agent plays, and limits of its own. A job held to one of them ends with what it has, and its record says which (`JobView.limit`). */
export interface JobStart {
  memberIds?: Id[];
  agent: string;
  brief: string;
  attach?: string[];
  /** The character its agent plays, by name, as `delegate`'s `plays` names one: an agent of the character definition acts for that character. */
  plays?: string;
  /** The purpose the start names (`for`), which hands its agent the definition's list for it in place of `given:`, and the names of that list it leaves out (`leave`), as `job_start` takes them; a purpose the definition does not have hands `given:`. */
  for?: string;
  leave?: string[];
  limits?: JobLimits;
  /**
   * What becomes of the job if RPH stops while it is under way (queued, held, running or asking)
   * and starts again. Absent: as the setting `durable.resumeJobs` says. `"interrupted"`: it never
   * goes on or waits again by itself: it is listed as interrupted, with Resume, and its task in its
   * database is ended, so nothing of it runs. For a host whose own record of the job, or what its
   * tools need of it, does not outlast the process. Kept on the job (`JobView.afterRestart`).
   */
  afterRestart?: "interrupted";
}

/** A piece of a standing session's work begun as work owed, tied to a turn (`JobsApi.owe`, 4.45 (c)). */
export interface OwedStart {
  /** The standing definition (`standing: true`). */
  agent: string;
  /** What is owed: laid before the session as its waking words. */
  brief: string;
  /** The purpose for its definition's list (`purposes:`); defaults to `"owed"`. */
  for?: string;
  /** Names of that list to leave out. */
  leave?: string[];
  /** Attachments handed with the brief. */
  attach?: string[];
  /** The character its agent plays, where it plays one. */
  plays?: string;
  /** Limits of its own, where any. */
  limits?: JobLimits;
  /** What becomes of it if RPH stops while it is under way (`"interrupted"` overrides `durable.resumeJobs`). */
  afterRestart?: "interrupted";
}

/** The owner's two switches over all of his jobs (today's Jobs page): none may start; every job held. Kept in the host's store, so a restart keeps them. */
export interface JobSwitches {
  /** Jobs switched off: no job may start, by an agent's `job_start` or by the owner; those waiting keep waiting. */
  off: boolean;
  /** All jobs held: each running one waits at its next call, and none starts, until he lets them go. */
  held: boolean;
}

/**
 * A count of jobs in a day (§10.11), as `jobs.perDay` holds the user to it: the jobs RPH let start
 * over the window (one it refused is never counted, one cancelled still is), of every connection, or
 * on one connection's own count (`connections.<connection>.jobs.perDay`); with the most the settings
 * allow over that window.
 */
export interface JobDayCount {
  /** Jobs started over the window. */
  count: number;
  /** The window counted over, in milliseconds back from now: the last 24 hours. */
  window: number;
  /** The most the settings allow over the window, at the levels asked for; null where none is set. */
  max: number | null;
  /** For a connection's own count: the connection, by the settings key it was asked by (its id or name). */
  connection?: string;
}

/** The owner's answer to a job that asks: go on, with the point it asks at next (none: it asks no more), or end it with what it has. */
export type JobAnswer = { go: "on"; askAt?: number } | { go: "end" };

/** How a job that is gone on with goes on (`JobsApi.resume`), each absent as it stood: its first agent's connection, model and effort for the rest of its run, a point of its work to go back to (`ResumePoint.call`), and more of its limits, added to what it had. */
export interface JobResumeOptions {
  connection?: string;
  model?: string;
  effort?: Effort;
  from?: number;
  more?: JobLimits;
}

/**
 * Why no job was started, or why a control did nothing (§3.4: no sentence of RPH's own reaches a
 * person): the fact with its numbers, which the host words from its own file.
 */
export type JobRefusal =
  /** The owner switched jobs off. */
  | { refused: "off" }
  /** The day's count of jobs, of every job or of those on one connection, is reached. */
  | { refused: "day-count"; max: number; value: number; connection?: string }
  /** What jobs sent and wrote in the day counts as `value` tokens, and the setting allows `max`. */
  | { refused: "day-tokens"; max: number; value: number }
  /** A limit of the start is not a whole number above 0. */
  | { refused: "limit"; limit: keyof JobLimits; value: number }
  /** No agent definition by this name, or no model for it to run on. */
  | { refused: "agent"; agent: string }
  /** The user has no job by this id. */
  | { refused: "no-job"; id: string }
  /** The job is not in a state the control applies to. */
  | { refused: "state"; id: string; state: JobState; applies: JobState[] }
  /** The job did not stop at one of its own limits, so more of one would not let it go on. */
  | { refused: "not-at-limit"; id: string }
  /** His job-start hook kept the job from starting (§5.4 "Hooks"): the hook, and its reason in its own words. */
  | { refused: "hook"; hook: string; reason: string }
  /** A tag check, or a job gone on with (`resume`), named none of his connections. */
  | { refused: "connection"; connection: string }
  /** A tag check's part is missing, switched off or not as it needs: `tag-check` holds no turn, or `reply-contract` names no tags. */
  | { refused: "part"; part: "tag-check" | "reply-contract" }
  /** A job gone on with named a point its work does not hold (`JobResumeOptions.from`). */
  | { refused: "point"; id: string; call: number }
  /** The lead's start is larger than its model's window less the room kept for the answer: the two sizes in tokens. */
  | { refused: "too-large"; agent: string; start: number; room: number };

/**
 * The Jobs page's way to the jobs (§13.5). Each member names the user it acts for, and a job is found
 * only under its own user's name, so no user reads or stops another's job by its id (READINGS R-52).
 * After a restart (a crash, or the host's own stop, `Harness.close`), on its user's first call
 * here: a job the store holds as running or asking goes on where its database holds it, where the
 * host gives the `durable` port and `durable.resumeJobs` is on (its start not saying `afterRestart:
 * "interrupted"`), told as queued and then running (one that asked still asks), its trace's
 * `resumed` saying `after: "restart"`; any other is kept as interrupted, with what it had done and
 * spent, and told. One that was only waiting is queued again from its kept start (§13.5). A list is
 * such a call, so it is listed so. A host that wants that done at its start, as before, calls `list`
 * for each user it knows. Between a stop and the next start the store holds a job that goes on as it
 * stood: running (or asking), with no `ended`.
 */
export interface JobsApi {
  /** The user's jobs a page at a time, the latest started first: only that page is read (`JobQuery`). */
  list(filter: { user: string } & JobQuery): Promise<JobPage>;
  /** The user's job; undefined when he has none by that id. */
  get(user: string, id: string): Promise<JobView | undefined>;
  /** The user's two switches over all his jobs. */
  switches(user: string): Promise<JobSwitches>;
  /**
   * The count of jobs in a day the user is held to, with its window and its limit as the settings
   * at `scope` give it (a chat's levels, or the shared ones for the user alone); with `connection`
   * (a connection's id or name, as its settings key), that connection's own count and limit.
   */
  dayCount(scope: Scope | UserScope, connection?: string): Promise<JobDayCount>;
  /**
   * The user starts a job, or learns why none was started. Code never does (§13.5). Called only
   * from the owner's own presses, or by the agent the owner talks with, on his word in a talk (C-5,
   * C-24). A scope with a chat starts a job of that chat; one that
   * names only the user starts a job of no chat (C-23: the Build page's model jobs), whose files are
   * the shipped and global levels and whose session sits at the user's level.
   */
  start(scope: Scope | UserScope, start: JobStart): Promise<JobView | JobRefusal>;
  /**
   * Begins a piece of a standing session's work as work owed, tied to `scope.turn` (4.45 (c)):
   * listed with the jobs, paused, resumed and stopped as a job is, counted toward `jobs.atOnce`
   * (one piece per standing session at a time), and gone on with by itself after a restart.
   */
  owe(scope: Scope & { turn: string }, start: OwedStart): Promise<JobView | JobRefusal>;
  /** Stops the user's job; undefined when he has none by that id. Owner's presses only, or the agent the owner talks with, on his word in a talk (C-24). */
  cancel(user: string, id: string): Promise<JobView | undefined>;
  /** Sets either switch, or both, and answers how they stand. A job that waits starts only while neither is on. Owner's presses only, or the agent the owner talks with, on his word in a talk (C-24). */
  setSwitches(user: string, change: Partial<JobSwitches>): Promise<JobSwitches>;
  /** Holds a job that waits for a place: it keeps its place and does not start until let go. Owner's presses only, or the agent the owner talks with, on his word in a talk (C-24). */
  hold(user: string, id: string): Promise<JobView | JobRefusal>;
  /** Lets a held job that waits go on waiting. Owner's presses only, or the agent the owner talks with, on his word in a talk (C-24). */
  letGo(user: string, id: string): Promise<JobView | JobRefusal>;
  /** Starts an interrupted, failed or cancelled job again, as a new job with the same agent, brief, attachments and limits, that names the one it repeats. Owner's presses only, or the agent the owner talks with, on his word in a talk (C-24). */
  again(user: string, id: string): Promise<JobView | JobRefusal>;
  /**
   * A job that stopped at one of its own limits goes on from its own session, where it stood, with
   * more of each limit `more` names, added to what it had. Owner's presses only, or the agent the
   * owner talks with, on his word in a talk (C-24).
   */
  carryOn(user: string, id: string, more: JobLimits): Promise<JobView | JobRefusal>;
  /**
   * A job that was interrupted, failed or was cancelled goes on from the last call its own session
   * holds, the same job, with what it had done and spent: on another connection, model or effort for
   * its first agent, from an earlier point of its work (what its tools wrote after it stands), or
   * with more of its limits, as `options` say. Owner's presses only, or the agent the owner talks
   * with, on his word in a talk (C-24).
   */
  resume(user: string, id: string, options?: JobResumeOptions): Promise<JobView | JobRefusal>;
  /** What of a job that was interrupted, failed or was cancelled can be gone on with: its first agent's whole answers as points, and whether its work is whole (false: rebuilt without its thinking). A read. */
  resumable(user: string, id: string): Promise<{ points: ResumePoint[]; whole: boolean } | JobRefusal>;
  /** The owner's answer to a job that asks: it goes on in its own session, or ends with what it has. Owner's presses only, or the agent the owner talks with, on his word in a talk (C-24). */
  answer(user: string, id: string, answer: JobAnswer): Promise<JobView | JobRefusal>;
  /**
   * Starts a tag check of one of his connections, by id or name (C-20): a job that plays the turns of
   * `.prompts/tag-check.md` on it, each a fresh simple turn under the shipped reply contract in its tag
   * form, counts those whose reply and intent record came back in their tags, keeps the record, and
   * sets the connection's form from it. Owner's presses only, or the agent the owner talks with, on
   * his word in a talk (C-24).
   */
  tagCheck(user: string, connection: string): Promise<JobView | JobRefusal>;
  /** The newest tag check of each of his connections that had one, for the Connections page. */
  tagChecks(user: string): Promise<TagCheck[]>;
}

// ---------------------------------------------------------------- sessions

/**
 * Who started a run that is a session of its own (S-5, §13.4): the agent and tool call that started
 * it, in the session and turn they worked in; or the owner, for a job he started.
 */
export type SessionParent = { session?: string; turn?: string; agent: string; call: string } | { owner: true };

/**
 * A session (§11): one scene of the story, or one agent's run (§13.4: each sub-agent, job and talk
 * thread is a session of its own), as a file of entries in a tree.
 */
export interface SessionView {
  id: string;
  user: string;
  chat: string;
  /** What it is (S-5): a scene's, a sub-agent's run, a job's run, a talk thread, or a standing session (its root, with its database, keyed by `key`). */
  kind: "scene" | "agent" | "job" | "talk" | "standing";
  /** For a standing session: its key (`character:c-12`, `gm`). */
  key?: string;
  /** For an agent's, a job's or a talk's: what started it (S-5). */
  parent?: SessionParent;
  /** For an agent's, a job's or a talk's: the agent's definition. */
  agent?: string;
  /** An agent's run whose turn has left the path (a swipe, a delete): its file is kept, and a branch reads it where it was played. */
  offPath?: true;
  state: "open" | "closed";
  opened: number;
  /** The turn that closed it; closing belongs to that turn (§11). For the owner's own close, the chat's newest turn when he closed it, after which the closing hangs. */
  closedBy?: string;
  /** The closing that stands was the owner's own (S-3): his `reopen` takes it back. */
  by?: "user";
  /** For a closed session: when the closing that stands was written, in milliseconds since 1970. */
  closedAt?: number;
  /**
   * For a closed session, what closed it: the owner's own close (`user`); the host closing a scene's
   * session at a turn (`turn`, its scene changing there; `closedBy` names the turn); the host's own
   * close, of no turn (`host`); the end of the run an agent's or a talk's session belonged to (`run`);
   * the end of a job's run (`job`). A compaction never closes a session.
   */
  closedHow?: "user" | "turn" | "host" | "run" | "job";
  /** The session and turn it was forked from, for a branch (§10.10). */
  from?: { chat: string; session: string; turn: string };
  /** Something of it works now in this process (a run of it or of an agent beneath it, or a read of it): its folder must be left where it is until it is no longer live. */
  live?: true;
  /**
   * An earlier build kept its root session in a database of its own, which its chat's database could
   * not carry yet (`seat_uncarried`, with the cause whole): its earlier turns are read once it is
   * carried, which is tried again once the earlier database has changed, and once at each start. Its
   * new turns are kept. Or one the earlier build wrote to again after it was carried
   * (`seat_carried_in_part`): the lines it gained were carried, and what else it gained was not. Or,
   * for a host that reads alone, why it cannot be read now (`seat_carry_pending`, `seat_held`).
   */
  unkept?: SeatUnkept;
  /** Turns played in it. */
  turns: number;
  /** A compaction the host asked for (`compact`), waiting for the session's next turn. */
  compactAsked?: true;
  /** On `close`'s answer alone: his session-close hook kept it open (§5.4 "Hooks"), the hook and its reason in its own words, which the page that closed it shows. */
  held?: { hook: string; reason: string };
  /** On `close`'s answer alone: what his session-close hooks added, which the host puts after the scene summary the next session opens with. */
  hooked?: string;
}

export interface SessionsApi {
  /** Address the source and reader explicitly, including at a branch cut. */
  notes?(scope: TrustedChatScope, reader: Id, refs: readonly Ref[], request: PageRequest): Promise<Page<SourceNote>>;
  /** Standing-key deletion requires a current incarnation. Root forget is a separate operation. */
  forgetStanding?(user: string, chat: string, key: string, expectedIncarnation: Id, control?: Control, owner?: OwnerScope): Promise<ForgetStandingResult>;
  incarnation?(scope: TrustedChatScope, key: Id): Promise<Id | undefined>;
  /**
   * Opens the session `scope.session` (a scene opens, §11), starting from `summary`: the summary
   * the previous scene's session closed with.
   */
  open(scope: Scope, opening?: { summary?: string }): Promise<SessionView>;
  /**
   * The host's word on the summary an open session opens with from then on (S-6, §11), given after it
   * opened: a scene before's summary written or corrected later. The newest given stands, in every
   * mode and beside a compaction's summary, from the next turn that starts; the summary it already
   * opens with writes nothing; an empty one, none.
   */
  opensWith(scope: Scope, summary: string): Promise<SessionView>;
  /**
   * Closes it, as the work of `scope.turn` (§11: if that turn is swiped or deleted, the session is
   * open again). With `by: "user"`, the owner's own close (S-3): hung after `scope.turn`, the chat's
   * newest turn on the path, so a swipe or delete of that turn takes it back; owner's presses only,
   * or the agent the owner talks with, on his word in a talk (C-24). Without a turn, the host's own
   * close, which holds on every path.
   */
  close(scope: Scope, how?: { by: "user" }): Promise<SessionView>;
  /** Takes back the owner's own closing that stands (S-4, his Undo, §10.10); a turn's closing stands until its turn leaves the path. Owner's presses only, or the agent the owner talks with, on his word in a talk (C-24). */
  reopen(scope: Scope): Promise<SessionView>;
  /** A branch (§10.10): `to` starts as `from` stood at `from.turn`. */
  fork(from: Scope & { turn: string }, to: Scope): Promise<SessionView>;
  /** Compacts it at the start of its next turn, on the user's word (§11). */
  compact(scope: Scope): Promise<SessionView>;
  get(scope: Scope): Promise<SessionView | undefined>;
  /**
   * A page of the chat's sessions, in the order opened (S-7): `sessions.page` of them unless `limit`
   * asks for fewer or more, from after the session `after` names; `next`, where the next page starts,
   * while more are left. The index needs no session files. While restoring a lost index, an
   * empty slice with a continuation advances the repair before the first ordered results.
   */
  list(user: string, chat: string, page?: { after?: string; limit?: number }): Promise<{ sessions: SessionView[]; next?: string }>;
  /** What the session's next turn would carry in mode `carry` (S-8, §14 Sessions): block 3 as it would go, laid out by the carried part; empty where it would carry nothing. */
  carried(scope: Scope, carry: Carry): Promise<string>;
  /** Each compaction of the session, in the order written (S-8): its summary, the turn that wrote it, what it stands for, why, its sizes, and whether it still stands. */
  compactions(scope: Scope): Promise<CompactionView[]>;
  /** Undoes a summary (S-8, R-38's "Undo the summary"): from the next turn the turns it stood for are carried whole again, until a later compaction; the file keeps both. Owner's presses only, or the agent the owner talks with, on his word in a talk (C-24). */
  uncompact(scope: Scope, id: string): Promise<CompactionView[]>;
  /**
   * A consistent copy of a store (a database), for a backup: written whole to `to`, a path the host
   * names in a folder that is there, where nothing is yet; a plain SQLite database (no `-wal` beside
   * it) that opens as the store did, holding every commit made before the copy began and nothing of
   * one made after. `owner` names the store as `DurablePort` places it: a chat's (`{ user, chat }`),
   * a root session's of no chat (`{ user, session }`), or an earlier build's of a root session, by its
   * earlier place (`{ user, chat?, session, earlier: true }`, `DurablePort.earlier`), which is copied
   * as it is and never written. Where this process holds a chat's or a root session's open (a turn,
   * a job or a talk works on it, or it waits out `durable.idleSeconds`), the copy is made through
   * that connection between two of its commits: a commit under way finishes first, and every run of
   * the chat waits at its next commit while the copy is written, which takes about as long as reading
   * the store once. Where nothing holds it, the file is opened for the copy alone, and a seat asked
   * for meanwhile waits for the copy to end. A store that is not there answers `none`, and none is
   * made for it; so does every store where the host gives no `durable` port. Another process holding
   * the store refuses it with `seat_held` (`SeatHeld`): a store open in a process is copied by asking
   * that process.
   */
  copyStore(owner: { user: string; chat: string } | { user: string; session: string } | { user: string; chat?: string; session: string; earlier: true }, to: string): Promise<StoreCopy>;
  /** The chat's standing sessions, from their records, none read whole. */
  standing(user: string, chat: string): Promise<StandingView[]>;
  /** Current Pi standing index, in creation order. Continue with next even if every visited row was a gap. */
  standingPage(user: string, chat: string, request?: Pick<PageRequest, "limit" | "bytes" | "cursor" | "signal">): Promise<StandingPage>;
  /** Revalidate one exact key. Absent or unavailable returns undefined. Neither read grants control. */
  standingSummary(user: string, chat: string, key: string, signal?: AbortSignal): Promise<StandingSummary | undefined>;
  /**
   * The chat's earlier databases and what became of each (task 4.112): each root session an earlier
   * build kept in a database of its own, carried into the chat's database or not yet and why. A read;
   * it opens the chat's database, which carries what is not carried yet. None where the host gives no
   * place for databases.
   */
  earlier(user: string, chat: string): Promise<EarlierStore[]>;
  /**
   * Takes the session out of its chat's database (task 4.112), with the sessions whose root it is and
   * every job any of them started (`JobView.startedIn`), with each job's own session, however deep:
   * every conversation the harness made for their work and everything those own, and every record
   * kept for them or a turn of theirs, through pi durable; what a branch made from it stands on stays.
   * What is taken is overwritten, and the database is rewritten whole and its log folded, so neither
   * the file nor its log holds it (`rewrite`). An earlier build's database of any of them, carried or
   * not, is recorded forgotten and never carried again (`EarlierStore.state`); the answer names each
   * by path (`earlier`), which the host removes or tells the user of. What the harness kept for them
   * through the host's store goes too (their jobs' records, a talk's record, their place in the chat's
   * index, their roots, the turns they played, the rules' memory no other session stands on), and the
   * host is told (`TurnEvents.forgotten`); spend stays. The files of the tree are the host's to
   * remove: the answer names each folder of them that holds what was taken (`folders`). Refused while
   * anything of the chat is at work (`working`, with the chat's sessions at work); a prune tries again
   * later. With `plan`, what it would take, and nothing taken. Where an earlier build's database of it
   * stands uncarried, the answer says so (`uncarried`), whatever else it says. Owner's presses only,
   * and his retention settings.
   */
  forget(scope: Scope, how?: { plan: true }): Promise<ForgetView>;
  /**
   * Compacts the chat's database whole (`VACUUM`), giving back every page what was forgotten left,
   * and makes one made before give back its room as it goes. Every agent of the chat waits while it
   * runs, so it is refused while any of them works (`working`). Owner's presses only.
   */
  compactStore(user: string, chat: string): Promise<CompactView>;
  /** The stretches recorded under `turn`, session by session: who lived that turn. */
  stretches(user: string, chat: string, turn: string): Promise<StretchView[]>;
  /**
   * Sets a sub-turn begin/fork point for ONE session (a standing session by key, or the scene's lead)
   * for a new attempt `scope.turn` (4.90 / RPE 4.75 `play_carry`): forks that session's conversation
   * at the exact entry recorded at `point` and withdraws any untaken `rph.said` inbox words queued
   * after that point.
   */
  beginAt(scope: Scope & { turn: string }, target: { lead: true } | { standing: string }, point: SessionBeginPoint): Promise<BeginAtResult>;
  /** Reads the release point recorded when `scope.turn`'s reply went out; undefined if no release was recorded for `scope.turn`. */
  releasePoint(scope: Scope & { turn: string }): Promise<TurnReleasePoint | undefined>;
  /**
   * Word from the host that a scene has closed (4.51 (d) / 4.55 (c)): for every standing session of
   * the chat with `sizes.tellAtSceneEnd` that lived work in `scene` (defaulting to `ChatPort.scene`
   * or `scope.session`) and has not yet been shown `scene_closed` for it, `scene_closed` is laid once
   * at its next piece.
   */
  sceneClosed(scope: Scope, scene?: string): Promise<void>;
  /** Reads what standing session `key` currently holds in its Pi conversation window, largest item first (4.48 (d), Sessions page). */
  holding(user: string, chat: string, key: string): Promise<StandingWindowView | undefined>;
  /** Lets named items of standing session `key`'s window go as the player, writing durable Pi edits without calling any model (4.48 (d), Sessions page). */
  letGo(user: string, chat: string, key: string, items: readonly { name: string; note?: string }[], options?: { why?: string }): Promise<StandingLetGoResult>;
  /** Hands standing session `key` off to a fresh window with a note (Pi `pi.reset`) as the player, calling no model (4.48 (d), Sessions page). */
  handoff(user: string, chat: string, key: string, handoff: { note: string; keep?: readonly string[]; why?: string }): Promise<StandingHandoffResult>;
}

/** One item held in a standing session's window (`SessionsApi.holding`, 4.48 (d)). */
export interface HeldWindowItem {
  rev?: Revision;
  source?: Ref;
  name: string;
  kind: string;
  /** Human-readable description of what the item is (rendered from `.prompts/window.md`). */
  what: string;
  /** Full size of the item in tokens. */
  tokens: number;
  state: "carried" | "let_go" | "at_hand";
  /** Size in tokens of the replacement line when `state` is `"let_go"` or `"at_hand"`. */
  line?: number;
  note?: string;
}

/** What a standing session currently holds in its Pi conversation window (`SessionsApi.holding`, 4.48 (d)). */
export interface StandingWindowView {
  incarnation?: Id;
  rev?: Revision;
  key: string;
  tokens: number;
  count: number;
  tellTokens?: number;
  atWork: boolean;
  on?: string;
  lastTidyAt?: number;
  /** Timestamp of the latest `letGo` or `handoff` by another's hand on this standing session. */
  lastHandAt?: number;
  /** Held items, largest first. */
  items: HeldWindowItem[];
}

/** Outcome of letting named items go for a standing session by another's hand (`SessionsApi.letGo`, 4.48 (d)). */
export type StandingLetGoResult =
  | { ok: true; key: string; names: string[]; tokens: number }
  | { ok: false; why: "no_session" | "not_held"; name?: string };

/** Outcome of handing off a standing session by another's hand (`SessionsApi.handoff`, 4.48 (d)). */
export type StandingHandoffResult =
  | { ok: true; key: string; kept: string[] }
  | { ok: false; why: "no_session" | "not_held"; name?: string };

/** Entry cursors and turn-window watermarks recorded when a turn's reply went out (`SessionsApi.releasePoint`, task 4.90). */
export interface TurnReleasePoint {
  cut?: ReleaseCut;
  turn: string;
  at: number;
  lead?: { conversation: number; entry: number };
  standing: Record<string, { conversation: number; entry: number; stretch?: string }>;
  /** Highest change number (`n`) per turn-owned window (`outline`, `play/...`, `sandbox`, `told`) at reply release. */
  windows: Record<string, number>;
  /** Ids of queued `rph.said` submissions already present at reply release, by conversation id string. */
  queuedSaid?: Record<string, string[]>;
}

/** What `SessionsApi.beginAt` applied: the targeted session, the entry id forked at, and how many untaken `rph.said` inbox words queued after that point were cut. */
export interface BeginAtResult {
  target: "lead" | string;
  applied: boolean;
  entry?: number;
  cutWords: number;
}

/**
 * What `SessionsApi.forget` took, or with `plan` would take (`done: false`): how many conversations
 * and entries, and the bytes they held in the chat's database. Or refused: the chat at work
 * (`working`, its sessions at work and the jobs at work by their ids, which a host stops), nothing
 * of the session anywhere (`none`), a store that cannot forget (`unsupported`), another process
 * holding the chat's database past the wait for it (`held`, the seat's own code: `seat_held`, with
 * the database's path), or the removal that could not begin or commit (`unwritten`, with the
 * failure's own words, from beneath; the chat's database in use). `kept`: the forget's note was
 * kept before the failure, so the forget stands and is finished when the chat's database next
 * opens; without it, nothing was taken and nothing will be. `earlier`: the paths of the earlier builds' databases that still hold records of
 * the session, which the forget does not touch (none once they are gone). `uncarried`: an earlier
 * build's database of the session stands uncarried, which a host's prune shows before it removes
 * the session's folder.
 */
export type ForgetView =
  | ForgetTaken
  | { session: string; refused: "working"; sessions: string[]; jobs: string[] }
  | { session: string; refused: "none"; earlier: string[]; uncarried?: SeatUnkept }
  | { session: string; refused: "unsupported" }
  | { session: string; refused: "held"; code: "seat_held"; path: string }
  | { session: string; refused: "unwritten"; cause: string; kept?: true };

/** What a forget took, or with `plan` would take (`done: false`). */
export interface ForgetTaken {
  session: string;
  conversations: number;
  entries: number;
  bytes: number;
  done: boolean;
  /** Every session the forget takes: the one asked, the sessions whose root it is, and the own sessions of every job they started, however deep. */
  sessions: string[];
  /** Every job the forget takes, by its id: each job those sessions started, a job's job among them; their records go from the host's store. */
  jobs: string[];
  /** Every folder of the tree that holds files of what the forget takes, by the path the host's `FilesPort.places` gave for it; the harness removes none of them, and a host removes exactly these and the `files`. */
  folders: string[];
  /** Every file of the tree that belongs to what the forget takes and lies in a folder that stays, by its path as the host's `FilesPort.find` gives it: named only where the harness knows by its records who wrote it (an agent's transcripts, saved reads, gap checks and answers kept whole, in the turn's folder of the run it was a piece of). The harness removes none of them, and a host removes exactly these with the `folders`. */
  files: string[];
  /** Every folder of the tree that stays and may still hold files of what the forget takes that it could not attribute to it for certain (a file whose name another writer that stays writes under too, one of a call a session that stays stands on, or one an earlier build wrote that no record names), by the path the host gave: none of their files is named, and the host removes none of them. */
  unattributed: string[];
  earlier: string[];
  /** The chat's database rewritten whole, so that no page keeps a word of what was taken: how long it took in milliseconds, and the database's size with its log before and after. Absent from a plan, from a forget that took nothing out of the database, and where the rewrite could not be made yet (`unfolded`). */
  rewrite?: { ms: number; before: number; after: number };
  /** What was taken is out of the chat's database, and its file and log are not yet rewritten and folded: the rewrite or the fold could not be made (a full disk among the causes); tried again when the chat's database next closes, at the next forget or press of the chat, and at its next open, until it is made. */
  unfolded?: true;
  uncarried?: SeatUnkept;
}

/** What `SessionsApi.compactStore` did: the chat's database's size before and after, each its file with its log (`-wal`) beside it, so that a log folded by the press counts in what it gave back; or refused, the chat at work, or no database. */
export type CompactView = { bytes: { before: number; after: number } } | { refused: "working"; sessions: string[]; jobs: string[] } | { refused: "none" };

/** An earlier build's database of one of the chat's root sessions (`SessionsApi.earlier`). */
export interface EarlierStore {
  /** The root session whose database it was, the sessions whose lines it held, and the standing keys it held. */
  session: string;
  sessions: string[];
  keys: string[];
  /** Its path, and its size when it was last read. */
  path: string;
  bytes: number;
  /** Carried into the chat's database (when, in milliseconds since 1970), and where an earlier build wrote to it again after, carried in part (`inPart`, `seat_carried_in_part`); where its lines name a chat other than the one whose folder it lies in (a folder copied under a new chat's id), that chat (`namedChat`), a fact told and not acted on: it is carried as this chat's all the same. Or not yet: why, as the code and its data, tried again once the earlier database has changed, and once at each start. Or its session was forgotten (when): it is never carried again. */
  state: { carried: number; inPart?: SeatUnkept; namedChat?: string } | { uncarried: SeatUnkept } | { forgotten: number } | EarlierDuplicate;
}

/** Another database of the root `of` (a copy of its folder left beside it, say), which is carried in its place; this one was left as it lies and is never carried, and the host may show it and remove it. `written`: when it was last written (in milliseconds since 1970), the later of its file and its log, beside its size (`bytes`). */
export interface EarlierDuplicate {
  duplicate: { of: string; written: number };
}

/** What `SessionsApi.copyStore` did: the copy's size in bytes, or that there is no such store. */
export type StoreCopy = { copied: true; bytes: number } | { copied: false; reason: "none" };

/** How a standing session's stretch ended, or that it is at work (`working`); `cut`: a restart cut it off, its work kept. */
export type StretchStatus = "working" | "done" | "asked" | "limit" | "stopped" | "failed" | "cut";

/** One stretch of a standing session, as its record keeps it. */
export interface StretchView {
  key: string;
  stretch: string;
  /** The turn it is recorded under. */
  turn: string;
  cause: StretchBegan["cause"];
  status: StretchStatus;
  began: number;
  ended?: number;
  /** Where it failed, whatever caused it: its cause, whole, as its record keeps it. */
  error?: string;
}

/** §5.3. Compare both opaque values and the current authorized selection before a press. */
export interface StandingSummary {
  key: string;
  session: string;
  state: StandingView["state"];
  incarnation: string;
  rev: string;
}

export interface StandingPage {
  items: StandingSummary[];
  /** Visited rows for which no safe summary could be read. */
  gaps: number;
  next?: string;
  unavailable?: Unavailable;
}

/** A standing session of a chat (`SessionsApi.standing`). */
export interface StandingView {
  key: string;
  /** Its root session's id, which its database is placed by (`DurablePort.file`). */
  session: string;
  definition: string;
  /** The host's id of the character or group it plays, where it plays one. */
  plays?: string;
  state: "idle" | "working" | "waiting" | "listening" | "paused";
  /** Stretches recorded, on every line. */
  stretches: number;
  /** Its newest stretch on the chat's line at its head that has ended, whole; `error`, where it failed, its cause, whole, as its record keeps it. */
  last?: { stretch: string; turn: string; job?: string; status: StretchStatus; began: number; ended?: number; usage: Usage; words: string; error?: string };
  /** The tokens of its own work at that stretch's last request, and its model's window (null: not known). */
  window?: { tokens: number; of: number | null };
  /** Words no stretch took that stand on the chat's line at its head. */
  waiting: { words: number; payloads: number };
  /** It is held in this process now, which it is only while it is at work, waited on, or being given words. */
  live?: true;
  /**
   * The last open of its database that failed, as the code and its data, held in this process (the
   * database cannot hold it) and cleared when an open of it succeeds. A session listed with it is
   * listed from what this process knows of it: its counts are those it could read, none where it
   * read nothing.
   */
  unkept?: SeatUnkept;
}

/** A standing session at work in a run (`RunView.sessions`). */
export interface SessionAtWork {
  key: string;
  /** Its stretch's agent's handle in this run. */
  agent: string;
  agentLane?: string;
  tier?: string;
  state: "working" | "waiting" | "listening" | "paused";
  /** The stretch's id. */
  stretch: string;
  /** When its stretch began. */
  since: number;
}

// ---------------------------------------------------------------- shared windows

/** One line spoken into a shared window's conversation (`SharedWindowView.conversation`). */
export interface WindowConversationLine {
  source?: Ref;
  /** Monotonic id assigned to the line within its window (`l1`, `l2`, …); absent on lines kept by an earlier build. */
  id?: string;
  from: string;
  text: string;
  at: number;
  turn: string;
}

/**
 * A shared window as it stands on the line of the scope's turn (a turn's window: that turn's; at the
 * chat's head where the scope names none). Each `by` and `from` is a session's or a lead's key, a
 * helper's handle, or `owner`.
 */
export interface SharedWindowView {
  name: string;
  life: "turn" | "scene" | "chat";
  /** Made as one where what is done carries much, so that a piece woken through it runs on its purpose's weighty profile (`RunAs.weighty`). */
  weighty?: true;
  /**
   * Each a session's key written `@<key>`, a definition's name (its every agent), or `*` (every agent
   * of the chat). Words said into the window go to its owner and its writers; a reader sees them as
   * part of the window, with what changed since it last looked, and is never woken by them.
   */
  members: { owner: string; writers: string[]; readers: string[] };
  /** Locked whole; null where it is not. */
  lock: { by: string; at: number } | null;
  parts: {
    name: string;
    order: number;
    /** Locked alone, where the window is not locked whole. */
    lock?: { by: string; at: number };
    /** Every version, oldest first, each whole; an amendment of a locked part with its owner's reason. */
    versions: { version: number; by: string; at: number; turn: string; text: string; reason?: string }[];
  }[];
  conversation: WindowConversationLine[];
  /** The windows inside it, by their names. */
  inside: string[];
}

/** Options for carrying turn-owned shared windows from an earlier attempt onto another turn (`WindowsApi.carry`). */
export interface CarryWindowsOptions {
  /** If present, require the matching complete cut. Never fall back to a later snapshot. */
  cut?: ReleaseCut;
  /**
   * Point of `from.turn` to snapshot the windows at:
   * - `"release"` (default): as each window stood when `from.turn`'s reply went out (post-reply writes excluded; falls back to all lines of `from.turn` if no release mark exists).
   * - `"latest"`: every line currently standing in `from.turn`'s windows.
   * - `{ at: number }`: lines with `at <= options.at`.
   */
  asOf?: "release" | "latest" | { at: number };
  /** Optional subset of carryable window names (`outline`, `play`, `play/<name>`, `sandbox`, `told`; `reply` is always excluded). */
  names?: string[];
}

/** Result of `WindowsApi.carry`: carried window names and any skipped names. */
export interface CarriedWindowsView {
  unavailable?: Unavailable;
  carried: string[];
  skipped: string[];
}

export interface WindowsApi {
  head?(scope: TrustedChatScope, name: string, budget?: ReadBudget): Promise<WindowHead | { unavailable: Unavailable }>;
  page?(scope: TrustedChatScope, name: string, revision: Revision, section: WindowRow["section"], request: PageRequest): Promise<WindowPage>;
  /** A shared window read whole, as the line of `scope.turn` stands (at the chat's head where it names none); undefined where there is none of that name. A read: it changes nothing. */
  read(scope: Scope, name: string): Promise<SharedWindowView | undefined>;
  /**
   * Carries turn-owned shared windows (`outline`, `play/<name>` with everything inside it,
   * `sandbox`, `told`; never `reply`) from an earlier attempt `from.turn` onto `to.turn` as they
   * stood at `options.asOf` (default: when `from.turn`'s reply went out), readable on `to.turn`
   * by their names and members while leaving `from.turn`'s own copies intact (4.90 / RPE 4.75).
   */
  carry(from: Scope & { turn: string }, to: Scope & { turn: string }, options?: CarryWindowsOptions): Promise<CarriedWindowsView>;
}

/** A compaction as the Sessions page shows it (S-8). */
export interface CompactionView {
  /** Its entry's id in the session file: what `uncompact` names. */
  id: string;
  /** The turn whose work it was. */
  turn: string;
  summary: string;
  at: number;
  /** What it summarized: the session's earlier turns, or a run's own older calls. */
  of: "turns" | "run";
  /** The turns it stands for (of earlier turns), oldest first; empty where the entry was written before they were kept. */
  turns: string[];
  reason?: "would-not-fit" | "background" | "refused" | "asked" | "fold";
  /** The request's size as counted, before and after, in tokens. */
  before?: number;
  after?: number;
  /** Whether it still stands on the session's path: on it, not undone, and no turn it stood for left since. A run's own summary stands for nothing a later turn carries. */
  stands: boolean;
  /** The owner undid it. */
  undone?: true;
}

// ---------------------------------------------------------------- rules

/** How a rule is triggered (§5.4): always on; a pattern; a question to a judging model; a moment, alone or with a fact; a moment whose command answers yes or no (C5); an interval. */
export type RuleTrigger = "always" | "pattern" | "question" | "moment" | "command" | "interval";

/** A rule as the Rules page lists it. */
export interface RuleView {
  name: string;
  /** What it is called in a person's words, its header's `title:`; absent where its file gives none. */
  title?: string;
  path: string;
  level: LayerLevel;
  /** Its header's description; empty for a `broken` rule whose header does not give one. */
  description: string;
  /** Who it is for: every agent, or the definitions it names; none for a `broken` rule whose header does not say. */
  agents: "all" | string[];
  /** How it is triggered; absent for a `broken` rule whose header does not say. */
  trigger?: RuleTrigger;
  /** A `command` rule's command line, as written, and where it stands as the host's switches say (C5): one that waits does nothing. */
  command?: { runs: string; state: SwitchState };
  /** In force now. */
  inForce: boolean;
  /**
   * Why not: switched off; a file its `needs:` names is not in force (§5.4); it is one of the
   * examples under `examples/`, where nothing is in force (§5.4); its header or text does not
   * parse; or, for a question rule, its question cannot be put (`judge` says what is missing).
   */
  why?: "off" | "needs" | "example" | "broken" | "judge";
  /** For a question rule that cannot be asked (§5.4, §17.2): the judging model's part is missing or switched off (`part`), names no `yes:` (`yes`), or the connection that judges is none of his (`connection`). */
  judge?: "part" | "yes" | "connection";
  /** For a question rule in force where a classifier is named for rules' questions (`rules.classifier.*`) and cannot answer them: its part is missing or switched off (`part`), its connection is none of his (`connection`), its connection's provider classifies nothing (`classifies_none`), or its model is none of that provider's classifiers (`unknown_model`). Its questions go to the judging model, and the rule stays in force. */
  classifier?: "part" | "connection" | "classifies_none" | "unknown_model";
  /** The farther files of the same name it replaces (§5.2). */
  replaces: { level: LayerLevel; path: string }[];
  /** The skills whose whole text follows its own (`skills:`), by name; absent where it names none. */
  skills?: string[];
}

/** A rule run against a past turn: whether it would have fired, and on what. */
export interface RuleTest {
  rule: string;
  turn: string;
  fired: boolean;
  firings: RuleFiring[];
}

export interface RulesApi {
  /** Every rule of the chat's stack, in force or not. */
  list(scope: Scope): Promise<RuleView[]>;
  /**
   * Switches a rule on or off at the chat's or the global level (C-10, Appendix A): the `stack.off` list of
   * that level's config file, written through the file port on the owner's word (his own press: it
   * is on `OWNER_ONLY`). A rule switched off at a farther level stays off whatever a nearer one says.
   * The rule as it then stands; undefined when no rule has the name.
   */
  switch(scope: Scope, rule: string, on: boolean, level: "chat" | "global"): Promise<RuleView | undefined>;
  /**
   * Runs one rule, as it reads now, against a past turn's record (§5.4: "the Rules page can run any
   * rule against a past turn"), and writes nothing (C-10): a pattern against each message, thinking,
   * tool call and result of the agents it names in that turn and against its reply; a moment's fact
   * as of that turn; an interval by the turn's count in its session; a question put to the judging
   * model about each recorded message, shown in the live view. Whether it would have fired, and each
   * firing with what matched. A rule of no such name rejects in words.
   */
  test(scope: Scope, rule: string, turn: string): Promise<RuleTest>;
  /** Every fact a rule can name (§5.4 "Facts"), RPH's own and the host's, each with what it counts, its groups and its fields; a host fact named like one of RPH's is marked, and told to the log. */
  facts(scope: Scope): Promise<ListedFact[]>;
}

// ---------------------------------------------------------------- the chat's own parts

/** Which of the chat's own layered files `parts` reads (C17): a prompt part (`.prompts/`), a tool's description (`.tools/<name>.md`), or a skill. Definitions, rules and notes have members of their own. */
export type PartFileKind = "prompt" | "tool" | "skill";

/** A layered file as the chat's levels give it: the nearest level's. */
export interface PartRead {
  kind: PartFileKind;
  name: string;
  /** The file's whole text, header and body. */
  text: string;
  path: string;
  level: LayerLevel;
  /** In force: not switched off (`stack.off`), and it reads whole. */
  inForce: boolean;
  /** Why not, where it is not. */
  why?: "off" | "broken";
}

/** A part rendered (C17, C-12): the fields it takes, its text with the values given, and what keeps it from reading. */
export interface PartPreview {
  /** Every field it names, put in or tested, in the order first named; of a part of lines, every line's. */
  fields: string[];
  /** Its render; absent where the text does not parse. A part of lines renders as its lines, `name: text`, one a line. */
  text?: string;
  /** The fields it put in that had no value. */
  missing: string[];
  /** Why the text does not read, or what of it is shown as written, each with its line. */
  problems: { line?: number; message: string }[];
}

/**
 * The chat's own layered parts (C17, C-12): read as the levels give them, rendered, previewed from a
 * draft, and the values each was last rendered with for an agent of the chat. Reads only: nothing
 * here changes which level wins. A skill is read and never rendered (it has no fields).
 */
export interface PartsApi {
  /** The file of that kind and name as the chat's levels give it; undefined when no level has one. */
  read(scope: Scope, kind: PartFileKind, name: string): Promise<PartRead | undefined>;
  /** A part in force rendered with the values given; undefined when none is in force. */
  render(scope: Scope, kind: "prompt" | "tool", name: string, fields: JsonObject): Promise<PartPreview | undefined>;
  /** A part's text, as saved (no `text`) or as drafted, rendered with `fields`, else with the values it was last rendered with for an agent of this chat. */
  preview(scope: Scope, kind: "prompt" | "tool", name: string, text?: string, fields?: JsonObject): Promise<PartPreview>;
  /** The values the part was last rendered with for an agent of this chat (a part of lines: each line's, by its name); undefined before it ever was. */
  lastFields(scope: Scope, kind: "prompt" | "tool", name: string): Promise<JsonObject | undefined>;
  /** Keeps `fields` as a part's last values in this chat, for a part the host renders itself (RPE's world-state layout), where `lastFields` reads them. */
  keep(scope: Scope, kind: "prompt" | "tool", name: string, fields: JsonObject): Promise<void>;
}

// ---------------------------------------------------------------- the live view

/** A run going on now. */
export interface RunView {
  /** Missing on older hosts. Only a verified empty list means there are no open asks. */
  asking?: PlayerAsk[];
  generation?: Id;
  rev?: Revision;
  holds?: HoldReason[];
  waits?: WaitRecord[];
  run: string;
  /** Where it works; a piece's run names the turn it is tagged with (`turn`), so a host finds a turn's pieces among the runs whose scope names that turn. */
  scope: RunScope;
  /**
   * A turn's run, a job's, a talk's, or a piece of a standing session's work (`stretch`): every piece
   * is a run of its own, whoever woke it (the turn's lead, a job, a talk, another piece or the owner's
   * words), but the piece of the session a job's agent stands for, which is that job's run.
   */
  what: "turn" | "job" | "talk" | "stretch";
  agents: AgentRef[];
  started: number;
  /** Whether it is held now: by the owner's pause, by all jobs held, or by a job that asks; after a restart too. */
  held: boolean;
  /** The standing sessions at work in this run now, each once: a piece's run lists its own session, a job's run the session its agent stands for; a turn's run lists none. Empty where none. */
  sessions: SessionAtWork[];
  /** What it waits on now: the carry of its chat's earlier databases, as far as it is, or a process that reads its chat's database alone (`HeldWait`), and since when it waits. Absent where it waits on none. */
  waiting?: RunWait;
}

/** What a run waits on before its next request, or what one of its calls waits on, as the chat's record keeps it. */
export type WaitOn =
  /** A restart cut it; it goes on when the host goes on with its turn (`TurnRequest.resume`), when its session is told words (`LiveApi.tell`), or, for a job's run and work owed, by itself. */
  | { on: "taken-up" }
  /** Held by the owner's pause, by every job held, or by a job at its ask point. */
  | { on: "hold"; reason: "paused" | "all" | "asking" }
  /** A place among the chat's agents at once (`limits.chat.agentsAtOnce`). */
  | { on: "place" }
  /** A call that waits for words: what it said, the helpers it started, or what it listens for. */
  | { on: "answer"; call: string; tool: string; from: string[] }
  /** A call that waits for the user's word on an approval (`ApprovalsPort.asked`). */
  | { on: "approval"; call: string; id: string };

/** A run, or a call of it, that waits; read from the chat's record, in any process, after a restart too. */
export interface WaitView {
  run: string;
  scope: RunScope;
  what: RunView["what"];
  agent: AgentRef;
  wait: WaitOn;
  /** When it began to wait, in milliseconds since 1970. */
  since: number;
}

/** A run that waits on the carry of its chat's earlier databases (`CarryProgress`), since `since` (milliseconds since 1970): shaped as one more thing a run waits on. */
export type CarryWait = { on: "carry"; since: number } & CarryProgress;

/** A run whose open of its chat's database waits for another process that has it open to let it go, since `since` (milliseconds since 1970), for up to `durable.readerWaitMs`; then it is refused as held (`seat_held`). */
export type HeldWait = { on: "held"; since: number };

/** What a run waits on now. */
export type RunWait = CarryWait | HeldWait;

/** Which runs to follow: a user's, one chat's, or one run. */
export interface LiveFilter {
  user: string;
  chat?: string;
  run?: string;
}

/**
 * What the live view is sent: every event, and the text of model calls as it streams; and, last, to
 * a listener cut off for falling behind (C29), how many items it had not taken. A listener is sent
 * its items in turn, the next once a promise it returns settles; one that has left more of a run's
 * items untaken than that run's setting `live.backlog` allows is cut off, so no run waits on it.
 */
export type LiveItem = { type: "event"; record: TraceRecord } | { type: "delta"; scope: RunScope; delta: TraceDelta } | { type: "cut"; behind: number };

export interface LiveApi {
  /** Durable owner commands. Check the mandate and exact target again at the effect. */
  command?<C extends LiveCommand>(scope: OwnerScope, control: Control, variant: C): Promise<CommandResult<C>>;
  receipt?(scope: OwnerScope, op: Id): Promise<CommandReceipt | undefined>;
  waitRecords?(scope: TrustedScope, request: PageRequest): Promise<Page<WaitRecord>>;
  pauseLane?(user: string, chat: string, lane: string, control?: Control, owner?: OwnerScope): Promise<boolean>;
  letGoLane?(user: string, chat: string, lane: string, control?: Control, owner?: OwnerScope): Promise<boolean>;
  stopLane?(user: string, chat: string, lane: string, control?: Control, owner?: OwnerScope): Promise<boolean>;
  answer?(user: string, run: string, agent: string, call: string, text: string, control?: Control, owner?: OwnerScope): Promise<boolean>;
  retry?(user: string, run: string, agent: string, control?: Control, owner?: OwnerScope): Promise<RetryResult>;
  runOn?(user: string, run: string, agent: string, on: RunOnChange, control?: Control, owner?: OwnerScope): Promise<boolean>;
  /** The user's runs going on now. */
  running(user: string): RunView[];
  /** Sends every item of the runs that match, as it happens. The returned function stops it. */
  subscribe(filter: LiveFilter, listener: (item: LiveItem) => void): () => void;
  /** Holds the user's run, every agent of it at its next call (C-19). False: he has no such run going on, or it was held already by his pause. Settles once the pause is kept where it outlasts a restart (a job's run's). Owner's presses only, or the agent the owner talks with, on his word in a talk (C-24). */
  pause(user: string, run: string): Promise<boolean>;
  /** Lets his pause of the run go; false where there was none. Settles once a pause kept past a restart is gone. Owner's presses only, or the agent the owner talks with, on his word in a talk (C-24). */
  letGo(user: string, run: string): Promise<boolean>;
  /** Says something to the run's main agent, which hears it at its next call as the owner's words and the trace shows it (C-19); false: he has no such run, or the words are empty. Owner's presses only, or the agent the owner talks with, on his word in a talk (C-24). */
  say(user: string, run: string, words: string): boolean;
  /**
   * The owner's words, as `say` puts words: `to` as `say` writes it (`@<key>`, `@<definition>:<words>`,
   * or a shared window's name: those of the chat's turn at work, its scenes' and its own). To a
   * session: into its inbox, waking it unless `wake` is false, before it at its next request where
   * `urgent` and it is at work; between turns they are recorded under the chat's newest turn, so a
   * swipe of that reply takes them back. Into a window: a line of its conversation, and to its owner
   * and writer sessions as payloads unless `wake`. `session` and `turn` say where they are said, in
   * place of the chat's head: in that session (whose windows are found), recorded under that turn,
   * and the stretch they wake tagged with it; also in a process that has played no turn of the chat.
   * Answers what became of them (`at-work`: heard at its next request; `inbox`: taken at its next
   * stretch; `woken`: a stretch begun; `window`: said into the window), false where `to` names no
   * standing session and no window (no window is found where neither `session` nor the chat's head
   * names a session); settles once they are stored. Owner's presses only.
   */
  tell(user: string, chat: string, to: string, words: string, options?: { wake?: boolean; urgent?: boolean; session?: string; turn?: string; purpose?: string; leave?: string[] }): Promise<"at-work" | "inbox" | "woken" | "window" | false>;
  /** Holds one standing session: its agent waits before its next request, a stretch begun meanwhile before its first, each emitting `paused`, and the call-level `resumed` when let go. False where it was held already or there is no such session. Settles once the hold is kept past a restart. Owner's presses only. */
  pauseSession(user: string, chat: string, key: string): Promise<boolean>;
  /** Lets his hold of one standing session go; false where there was none. Settles once the hold kept past a restart is gone. Owner's presses only. */
  letGoSession(user: string, chat: string, key: string): Promise<boolean>;
  /**
   * Stops the stretch of one session under way, and what it started; and its piece that a restart or a
   * close left parked in its database, opening the database where no seat of this process has it open.
   * Its inbox and its work so far stay. Answers once the stop has reached each: false where nothing of
   * the session was at work or parked. Owner's presses only.
   */
  stopSession(user: string, chat: string, key: string): Promise<boolean>;
  /**
   * Holds every piece of work tagged with `turn` in `chat` (whether or not `Harness.answer` for
   * `turn` is still open): the turn's run if open, standing session pieces tagged with `turn`, and
   * work owed tied to `turn` (not non-owed jobs' pieces). False where `turn` was held already.
   * Settles once the hold is kept past a restart.
   */
  pauseTurn(user: string, chat: string, turn: string): Promise<boolean>;
  /** Lets the hold on every piece tagged with `turn` in `chat` go; false where there was none. Settles once the hold kept past a restart is gone. */
  letGoTurn(user: string, chat: string, turn: string): Promise<boolean>;
  /**
   * Stops every piece of work tagged with `turn` in `chat` (whether or not `Harness.answer` is
   * still open), reaching each piece's own helpers through Pi Durable and keeping everything
   * recorded before it stopped. With `only: "owed"`, stops only work owed tied to `turn` (and its
   * helpers, leaving independent standing sessions its words woke to finish). With `atNextRequest:
   * true`, lets any call in flight finish and stops each piece and its helpers before their next
   * request. Also stops parked runs of `turn` on the chat's seat. Answers true where anything was
   * stopped or told to stop.
   */
  stopTurn(user: string, chat: string, turn: string, options?: { only?: "owed"; atNextRequest?: boolean }): Promise<boolean>;
  /** Holds a job's run and every piece that job's run caused (whether or not the job's own run is still open). False where it was held already or the user has no such job. Settles once the hold is kept past a restart. */
  pauseJob(user: string, job: string): Promise<boolean>;
  /** Lets the hold on a job's run and every piece it caused go; false where there was none. Settles once the hold kept past a restart is gone. */
  letGoJob(user: string, job: string): Promise<boolean>;
  /** Everything of the user's that waits now, of one chat where `chat` is given: what a host shows as waiting, and reads to learn whether anything of a chat is at work. A read: it changes nothing and takes nothing up. */
  waiting(user: string, chat?: string): Promise<WaitView[]>;
}

// ---------------------------------------------------------------- usage

/**
 * What one run spent, in all and by agent; and `operations`, the same counts split by what the
 * agents' calls were for (`agent_started.operation`), each in the order its first agent's work ended.
 * An agent whose start named none counts in no operation. Absent for a run kept before RPH split
 * them. `connections`: its calls' spend by the connection that carried each (its name: the one
 * `call_started.connection` names, or the stand-in `connection_stand_in` names where one carried it)
 * and the model that served it, a warm read's and a picture's among them, in the order each first
 * ended; absent for a run kept before RPH split it so.
 */
export interface RunUsage {
  run: string;
  total: Usage;
  agents: { agent: AgentRef; usage: Usage }[];
  operations?: { operation: AgentOperation; usage: Usage }[];
  connections?: { connection: string; model: string; usage: Usage }[];
}

/** How full an agent's context is (the window gauge): tokens it holds, its model's window, and the room kept for its answer. */
export interface WindowGauge {
  used: number;
  window: number;
  reserve: number;
}

export interface UsageApi {
  /** A run's calls and tokens, to the user whose run it is: asked by another user, or for a run that was never one, it answers undefined (§16: one user never reaches another's). */
  run(user: string, run: string): Promise<RunUsage | undefined>;
  /**
   * What the user's agents spent over the last 24 hours, turns and jobs alike: what the daily cap of
   * every agent counts (§10.11). Asked for `"jobs"`, his jobs' agents' alone: what the jobs' daily
   * cap (`jobs.tokensPerDay`) counts. Asked for `"embeddings"`, his requests for vectors (a search by
   * meaning's), which no cap counts: each request that went out a call, a try that failed and one
   * refused for its length among them, with its provider's count of its tokens where its answer gave
   * one (else, for vectors that came, the estimate it was sent under, and for a failure nothing), and
   * its cost at the price he entered for the embedding model (else none: unpriced).
   */
  day(user: string, of?: "jobs" | "embeddings"): Promise<Usage>;
  /** An agent's gauge, by its handle, while its run lasts. */
  window(scope: Scope, agent: string): Promise<WindowGauge | undefined>;
}

// ---------------------------------------------------------------- definitions

/**
 * An agent's limits as a definition's header and the settings write them (§5.4; §2.1 point 5):
 * `time` and `callTime` in seconds. Each absent is no limit of its own.
 */
export interface DefinitionLimitsView {
  calls?: number;
  tokensIn?: number;
  tokensOut?: number;
  time?: number;
  callTokensIn?: number;
  callTokensOut?: number;
  callTime?: number;
  toolRounds?: number;
  toolsPerAnswer?: number;
  toolsAtOnce?: number;
  messages?: number;
}

/**
 * Where a key of an agent's definition is set (`4.01-definitions.md`, sections 2.1 and 3.1): the key
 * as its file writes it (`effort`, `limits.calls`, `tools.say`, `given."story:brief"`; a whole file's
 * header field under the key that stands for it, `model:` as `connection`), its file, the file's level
 * and the key's line. A key of the user's that a whole-file definition keeps from standing (section
 * 8.2) is listed too, not in force, with that file's path as `heldBy`.
 */
export interface DefinitionKeySource {
  key: string;
  path: string;
  level: LayerLevel;
  line?: number;
  /** The value or state set at this place (`true`, `"high"`, `"held"`, `"yes"`, `~` as `null`). */
  value?: JsonValue;
  heldBy?: string;
}

/**
 * One part of an agent's prompt as its stack holds it (section 3.3): `agents/<name>` for a whole file's
 * body, `agents/<name>/<part>` for a part of its folder (`agents/gm/identity`), with its file, the
 * file's level and its SHA-256. A part of the user's that a whole-file definition keeps from standing
 * (section 8.2) is listed too, not in force, with that file's path as `heldBy`.
 */
export interface DefinitionPartView {
  part: string;
  path: string;
  level: LayerLevel;
  hash: string;
  heldBy?: string;
}

/** An agent definition as the Files page shows it (§5.4), and where it came from. */
export interface DefinitionView {
  name: string;
  description: string;
  /** The file it is read from: its whole file; for a folder, its own `agent.yml` at the nearest level that has one, else its nearest part. */
  path: string;
  level: LayerLevel;
  /** The farther files of the same name it replaces. */
  replaces: { level: LayerLevel; path: string }[];
  off: boolean;
  /** Its prompt's parts, in the order its agents get them, then each part a whole file keeps from standing. Absent where it is read from one whole file alone, which `path` names. */
  parts?: DefinitionPartView[];
  /** Where each of its keys in force is set, and each key of the user's a whole file keeps from standing. Absent where it is read from one whole file alone. */
  sources?: DefinitionKeySource[];
  /** Its connection profile's name and effort, as its header says. */
  model?: string;
  effort?: Effort;
  /** Its limits, as its header's `limits:` sets them; absent where it sets none. */
  limits?: DefinitionLimitsView;
  /** How its tools are offered, as its header says (`tools_as:`); absent: auto. */
  toolsAs?: ToolsAs;
  /** Its fixed tools, the instruction files it reads, and what it is given at the start of a run. */
  tools: string[];
  reads: string[];
  given: string[];
  /**
   * What it is handed for each purpose a start may name (`purposes:`), each by name as written; a
   * start that names none, or one not here, is handed `given`. Absent where its header has none.
   */
  purposes?: Record<string, string[]>;
  /** The profiles its agent may start (`starts:`, series 1.2's plan, its section 7.3), each by its definition's name. Absent where its header has no such line: it may start any. A whole file's alone: a folder's rights are its keys (`permissions.yml`'s `start`), which `sources` names. */
  starts?: string[];
  /** The definition its `write_reply` hands the prose to, as its header names it (§10.6, C8). Absent when it names none: code names no writer of its own. */
  writer?: string;
  /** Its tier and lane as its header names them (`tier:`, `lane:`); absent where it names none. Code refuses nothing by either. */
  tier?: string;
  lane?: string;
  /** Its header's `standing:`: its agents are standing sessions of the chat, keyed by what they play. Absent where it does not stand. */
  standing?: true;
  /** Its header's `speaks:`: the sessions and windows its agents may speak to (`@character:*`, `@gm`, a window's name). Absent: every session, and every window it is a member of. A whole file's alone: a folder's rights are its keys (`permissions.yml`'s `speak`), which `sources` names. */
  speaks?: string[];
  /** The families of tools its search does not reach (`out_of_reach:`). */
  outOfReach: string[];
}

/**
 * How an agent is run (`4.01-definitions.md`, section 4): a piece of its own standing session's work,
 * a helper started for one piece of work, a copy of its caller, a job's first agent, a helper inside a
 * job, one call to answer a question about a source, or the agent the user talks with.
 */
export type AgentWay = "session" | "helper" | "fork" | "job" | "job-helper" | "reader" | "talk";

/**
 * One run of an agent, as its definition and what it runs on are resolved for it
 * (`4.01-definitions.md`, sections 3.1, 3.2 and 4): how it is run, the more particular way first (a
 * job whose first agent is a piece of a standing session is `["session", "job"]`); what it is for;
 * whether it plays the user's own character; its session's key; whether it was woken through a
 * window made weighty, so that its purpose's `weightyProfile` is read; and a connection given
 * outright (a resumed run's, `calls.refusalFallback`'s), which stands before every other source of
 * its connection. Every part absent: the general run, which reads the files' general keys alone.
 */
export interface RunAs {
  ways?: readonly AgentWay[];
  purpose?: string;
  playsUser?: true;
  session?: string;
  weighty?: true;
  connection?: string;
}

/**
 * Where one of what an agent runs on comes from (Q5; `4.01-definitions.md`, section 3.2): a
 * connection given outright; a key of the agent's files, with where it is set; a profile; the
 * connection's effort setting; the user's default connection; the connection's own; the provider's.
 * `setting` and `definition` are what the order of today answers with in a comparison
 * (`DefinitionsApi.compare`), and nothing else.
 */
export type RunSource =
  /** The connection given outright (`RunAs.connection`): a resumed run's, or `calls.refusalFallback`'s (connection only). */
  | { by: "given" }
  /** A key of the agent's files (its key with its section, `as.job.effort`; its file, level and line), and whether that is ours: the shipped level, or a whole file read in its place. */
  | { by: "key"; source: DefinitionKeySource; ours: boolean }
  /**
   * A profile, by its row that named the value: the profile in force (`profile`), or the one a
   * section names (`section`: `session.<key>`, `as.job`, `for.<purpose>`), its row as a selector (the
   * definition's name, `lane:<lane>`, `tier:<tier>`, `*`), and the row's file and line where it is a
   * folder's (absent in the order of today, whose rows are a config file's table).
   */
  | { by: "profile"; profile: string; selector: string; section?: string; path?: string; line?: number }
  /** `connections.<connection>.effort` (effort only). */
  | { by: "connection-setting" }
  /** The order of today alone: `agents.<definition>.connection`, `.model` or `.effort`, or another per-agent key of a config file, at the nearest level that sets it. */
  | { by: "setting" }
  /** The order of today alone: the definition's header, or ours as the files stand now. */
  | { by: "definition" }
  /** The user's default connection, where nothing names one (connection only). */
  | { by: "default" }
  /** The connection's own model or effort. */
  | { by: "connection" }
  /** Nothing set anywhere: the provider's own (effort only). */
  | { by: "provider" };

/**
 * What a definition runs on, resolved among the user's connections for the scope it is listed for
 * (C28), as the Agents page shows it, in the general run, each of the three by the one order: a
 * section's key and profile, the user's own files, the profile in force, `connections.<connection>.effort`
 * (effort only), ours, the user's default connection and the connection's own.
 */
export interface DefinitionRun {
  /** The connection it runs on, by name or id; `default`, or none named, his default. Null where none is there. */
  connection: { id: string; name: string } | null;
  /** The model it is sent on that connection: one its files or a profile name, else the connection's own; null where none names one, or no connection resolves and none is named. */
  model: string | null;
  /** The effort it thinks at: its files', else the profile's, else its connection's setting (`connections.<connection>.effort`), else ours, else its connection's own; null for its provider's own default. */
  effort: Effort | null;
  /** The level its model is sent for `effort`: the same, or the nearest the model has where it has none so high (a model with no `max` is sent `high`); null where the provider's own default stands, or no connection resolves. */
  sent: Effort | null;
  /** The limits it is held to, by its files (`~` lifting ours); absent where none holds. */
  limits?: DefinitionLimitsView;
  /** Where each of the three comes from. */
  from: { connection: RunSource; model: RunSource; effort: RunSource };
  /** The profile in force for the scope it is listed for; null where none is named, or the name is no profile. */
  profile: string | null;
}

/**
 * What an agent runs on in one run, each value with where it comes from: its connection (as named,
 * and as found among the user's connections), model, effort, cache lifetime, sampling, limits, jobs at
 * once and skills. A limit's value null is no limit; a skill keyed `*` is every skill not named. A
 * value nothing sets is absent.
 */
export interface RunsOnResolved {
  connection: { named: string | null; value: { id: string; name: string } | null; from: RunSource };
  model: { value: string | null; from: RunSource };
  effort: { value: Effort | null; from: RunSource };
  cacheRetention?: { value: "none" | "short" | "long" | "auto"; from: RunSource };
  deferred?: { value: "on" | "off" | null; from: RunSource };
  sampling: Record<string, { value: number; from: RunSource }>;
  limits: Partial<Record<keyof DefinitionLimitsView, { value: number | null; from: RunSource }>>;
  jobsAtOnce?: { value: number; from: RunSource };
  skills: Record<string, { mode: SkillMode; from: RunSource }>;
  /** What the agent is laid in this run (`4.01-definitions.md`, section 8.1): whether it is enabled, its instruction reads, opening items, given items, and pins. */
  laid?: {
    enabled: boolean;
    reads: string[];
    opening: string[];
    given: string[];
    pins: string[];
  };
  /** The profile in force; null where none is named, or the name is no profile. */
  profile: string | null;
}

/** What an agent runs on in one run by the order of today and by the one order, and each value that differs, by its key under the agent as its files write it (`connection`, `effort`, `limits.calls` in seconds as written, `sampling.temperature`, `skills.tides`), absent on a side as null. */
export interface RunsOnCompared {
  agent: string;
  run: RunAs;
  today: RunsOnResolved;
  now: RunsOnResolved;
  differ: { key: string; today: JsonValue; now: JsonValue }[];
}

/**
 * A key of a config file that is no longer read and that the host's record does not hold with its
 * value (`FilesPort.carried`): where it lives now, or why it has no place (`4.01-definitions.md`,
 * section 8.1). A host's carry writes its places and records it; the harness says the same keys in
 * words, at their lines, among a scope's problems.
 */
export interface UnreadKey {
  level: LayerLevel;
  /** The config file, in the agents' view, and the key's line there. */
  path: string;
  line?: number;
  key: readonly string[];
  value: JsonValue;
  /** Where a carry writes it, at the same level: each a file under the agents' folder (or, with `profile`, under that profile's folder), a key there with its section, and the value written. Absent where it has none. */
  places?: readonly { file: string; key: string; value: JsonValue; profile?: string }[];
  /** Why it has no place, or (`agent`) what of it has none: `entry`, `never`, `level` (not read at this level; `levels` those it was read from, absent where no level's config file was ever read for it, the agents' own files alone), `lead` (a profile for the lead's own session, where the lead is no standing agent), `refused` (a value its setting does not take, by the check the settings were read with: not carried, so it no longer hides what a farther level sets for it), `agent` (a whole agent's entry: its model and effort, set at a farther level, have no form). */
  none?: "entry" | "never" | "level" | "lead" | "refused" | "agent";
  levels?: readonly LayerLevel[];
}

/** A definition in force for a scope, as `definitions.list` gives it: with what it runs on. */
export interface ListedDefinition extends DefinitionView {
  runsOn: DefinitionRun;
}

/**
 * What an agent's requests carry as its fixed list (§6.8, Appendix D.1), as `definitions.declared`
 * gives it: each tool's name, description and schema exactly as declared, and the whole's size in
 * tokens as the model layer counts a call's tools; `most` is the
 * user's `tools.fixedTokens`, and a list over it is marked where it shows (nothing is refused).
 */
export interface DeclaredTools {
  tools: { name: string; description: string; parameters: JsonSchema }[];
  tokens: number;
  most: number;
}

/** A tool the registry holds for a scope, as `definitions.tools` lists it (C-T14): its name, its family, and whose it is: RPH's own, the host's, or his own from a manifest (C3). */
export interface RegisteredTool {
  name: string;
  family: string;
  from: "rph" | "host" | "owner";
}

/**
 * What an agent definition's body may name (§5.4). Its instructions are a template, and a sub-agent's
 * run (one `delegate` starts, a job's agent, the writer `write_reply` starts) fills it with these
 * fields and no others when it starts: `agent`, its handle this run (`gm-1`); `definition`, its
 * definition's name; `plays`, the character it plays as the agent that started it named it
 * (`delegate`'s `plays`, absent when it plays none). A body that names anything else is reported on
 * the Files page and has it put in empty. A lead's body is filled with none of them: its opening
 * block holds for the whole session, and its handle is new each turn.
 */
export interface BodyFields {
  agent: string;
  definition: string;
  plays?: string;
}

/**
 * Why a part an agent's definition names is left out of its stack: no file at any level; switched
 * off; nothing in it but headings and comments; its header or text does not parse; or a file its
 * `needs:` names is not in force.
 */
export type StackLeft = "missing" | "off" | "empty" | "broken" | "needs";

/**
 * What a part of an agent's opening block is (§5.2, §10.2): its definition; an instruction file; an
 * always-on rule; the reply contract (a lead's); the guide of a family of tools it holds; a held
 * tool's description, which its declaration carries in the cached front; the skills' index; what
 * its definition's `opening:` names, as the host answered when the session opened; the workflows'
 * index; or a workflow the briefing is handed whole for a situation that holds.
 */
export type StackPartKind = "definition" | "instruction" | "rule" | "contract" | "guide" | "description" | "skills" | "given" | "workflows" | "workflow";

/**
 * One part of what an agent gets (§5.2): which part, the file it came from, and whether it sits in the
 * opening block or comes with the briefing. A part left out is listed too, with why, so the Files
 * page says so. Every part is listed, in the order the agent gets them: the opening's, then the
 * briefing's.
 */
export interface StackPart {
  kind: StackPartKind;
  /** Its name as `stack.off` lists name it: `agents/<name>` (a part of a definition's folder `agents/<name>/<part>`), an instruction file's name (`TURN`), `rules/<name>`, `prompts/reply-contract`, `tools/<family or tool>`, `prompts/skills`, `workflows/<name>`; for `given`, the item as `opening:` writes it. */
  part: string;
  /** The file it came from; for a part left out as `missing`, where it would be; for `given`, the definition that names it. */
  path: string;
  level: LayerLevel;
  /** SHA-256 of the file (for `given`, of its text), lower-case hex; absent for a part left out as `missing`. */
  hash?: string;
  /** Where it sits, or for a part left out, where it would. */
  where: "opening" | "briefing";
  /** Why it is left out; absent for a part in the stack. */
  left?: StackLeft;
  /** Its text as the agent gets it (a held tool's description as declared); absent when left out, and for `given` outside a session. */
  text?: string;
  /** For a part the briefing is handed: the situations that add it (`swipe`, `regenerate`; an always-on rule's `turns:`; a workflow's `situations:`). */
  situations?: string[];
}

/** A phase of a workflow (its header's `phases:`): its name, its one line, and the skills it gives whole when it is entered. */
export interface WorkflowPhase {
  name: string;
  line: string;
  /** The skills the phase gives whole when it is entered. */
  skills?: string[];
}

/** A workflow in force for a scope (its file `<workflows>/<name>.md`, the nearest of its name), as `definitions.workflows` gives it. */
export interface WorkflowView {
  /** Its file's name. */
  name: string;
  path: string;
  level: LayerLevel;
  /** The farther files of the same name it replaces. */
  replaces: { level: LayerLevel; path: string }[];
  /** When it fits: listed in the index, chosen by the agent. Absent: never listed. */
  when?: string;
  /** The situations that hand it to the briefing whole. Absent: none. */
  situations?: string[];
  phases: WorkflowPhase[];
  /** Every field of its header as written, a host's own among them (`modes:`). */
  header: JsonObject;
}

/** One part of what an agent is handed (`Handed.opening.parts`), counted. */
export interface HandedPart {
  kind: StackPartKind;
  part: string;
  path: string;
  level: LayerLevel;
  where: "opening" | "briefing";
  /** For a part the briefing is handed: the situations that add it. Such a part is not counted in the opening. */
  situations?: string[];
  chars: number;
  tokens: number;
}

/** One tool of an agent's fixed list, counted. */
export interface HandedTool {
  name: string;
  family: string;
  /** Its declaration (name, description, schema) as JSON. */
  chars: number;
  tokens: number;
}

/** What an agent is handed before it does anything, as a run starting now would hand it, counted as the runner counts a call. */
export interface Handed {
  agent: string;
  /** Each part of the opening block in order, and the block whole as `call_started.openingTokens` counts it. */
  opening: { parts: HandedPart[]; chars: number; tokens: number };
  /** The fixed list as declared now, each tool and the whole as `call_started.toolTokens` counts it; `most` is `tools.fixedTokens`. */
  tools: { list: HandedTool[]; chars: number; tokens: number; most: number };
  /** opening.tokens + tools.tokens. */
  total: number;
  /** For a lead whose session in the scope is open: what its kept opening block and declared list come to, which its runs send until Apply now or a new session. */
  kept?: { opening: number; tools: number };
}

/**
 * A run of an agent in a way or for a purpose its files have no section for (`4.01-definitions.md`,
 * section 4): it ran on its general keys. Listed by `DefinitionsApi.generalRuns` for the Agents page.
 */
export interface GeneralRunView {
  agent: string;
  run: RunAs;
  missing: { ways?: AgentWay[]; purpose?: string };
  at: number;
  scope: RunScope;
  startedBy: AgentRef | "user" | "host";
}

export interface DefinitionsApi {
  effectiveWorkflows?(scope: TrustedChatScope): Promise<ContractWorkflowView[]>;
  /** The definitions for a scope, each with what it runs on among the scope's user's connections (C28), resolved for `run` where given. */
  list(scope: Scope, run?: RunAs): Promise<ListedDefinition[]>;
  /** The exact stack an agent will get, and where each part came from (§5.2), resolved for `options.run` where given. */
  stack(scope: Scope, agent: string, options?: { situations?: readonly string[]; run?: RunAs }): Promise<StackPart[]>;
  /**
   * "Apply now" (R-119), the owner's own press (C-24): at the press, every lead's opening block of the
   * scope's session is made afresh from the files as they stand, the definition's tool list and
   * `given:` included, and kept in the session file as its newest; the first run of each that starts
   * after it takes that block, and a run already going keeps the block it started with to its end.
   * Held over a restart. A lead whose block cannot be made at the press has its old block put out of
   * force, and its next run makes it. A session with no block yet is left as it is.
   */
  apply(scope: Scope): Promise<void>;
  /**
   * What `agent`'s requests carry as its fixed list for a scope, built as a run builds it: for a lead
   * whose session is open (when no `run` is given), the list as the session opened it; else its
   * definition's list for `run` as the registry holds it now, with tools closed by its rights omitted.
   * With its size in tokens.
   */
  declared(scope: Scope, agent: string, run?: RunAs): Promise<DeclaredTools>;
  /** Every tool the registry holds for a scope, built as a run builds it (RPH's own and the host's, a host tool under one of RPH's names left out), each name once, in name order (C-T14). A read. */
  tools(scope: Scope): Promise<RegisteredTool[]>;
  /**
   * How each skill in force stands before each definition's agents at a scope (series 1.2.1's
   * design of agents, item 5): a definition by a skill, its mode, what says so, and the rules in
   * force for that definition that name the skill. What the Agents page draws its grid from. A read.
   */
  skills(scope: Scope): Promise<DefinitionSkill[]>;
  /** Every workflow in force for a scope, by name. A read. */
  workflows(scope: Scope): Promise<WorkflowView[]>;
  /** What `agent` is handed before it does anything, for a scope (and `run`, where given), counted. A read. */
  handed(scope: Scope, agent: string, run?: RunAs): Promise<Handed>;
  /** Every run in `scope` whose agent's files had no section for its way or purpose and fell back to its general keys (`4.01-definitions.md`, section 4). A read. */
  generalRuns(scope: Scope | UserScope): Promise<GeneralRunView[]>;
  /**
   * What `agent` runs on in one run (`run`; the general run where absent), its skills and its limits,
   * by the order of today (`agents.<definition>.*`, the profiles' tables and `standing.<key>.profile`
   * of the scope's config files, over the agent's files as they stand now) and by the one order of its
   * files (`4.01-definitions.md`, sections 3.1, 3.2 and 8.1), and where the two differ. A read.
   */
  compare(scope: Scope, agent: string, run?: RunAs): Promise<RunsOnCompared>;
  /**
   * `compare` for every agent of the scope, in every run in which either order reads a source of its
   * own: the general run; each way; each session key a config file's `standing.<key>.profile` or a
   * `session.<key>` section names, alone and as a job's; each purpose and `playing.user` a section of
   * the agent's `config.yml` or `skills.yml` names, and a purpose's run that is weighty where its
   * section names a `weightyProfile`; and each of those on the connection `calls.refusalFallback`
   * names, where it names one. How many runs were compared, and each that differs. A read.
   */
  compareAll(scope: Scope | UserScope): Promise<{ compared: number; differing: RunsOnCompared[] }>;
  /** Every per-agent key the scope's config files set that is no longer read and that the host has not carried (`FilesPort.carried`), each with where it lives now. A read. */
  unread(scope: Scope | UserScope): Promise<UnreadKey[]>;
}

/** How one skill stands before one definition's agents at a scope, as a run reads it. */
export interface DefinitionSkill {
  definition: string;
  skill: string;
  mode: SkillMode;
  /**
   * What says so, the first that names it by the one order (`4.01-definitions.md`, section 3.1): the
   * skill's own entry at any level and folder, then `*` at any; else nothing, and the skill is
   * `listed`. `setting` is an entry of the user's own `skills.yml`, `header` one of ours (the shipped
   * level's, or a whole file's `skills:` read in its place). `entry` is the skill's name or `*`;
   * `level`, `path` and `line` are those of the file and the entry that decide it.
   */
  from: { by: "setting"; entry: string; level: LayerLevel; path: string; line?: number } | { by: "header"; entry: string; level: LayerLevel; path: string; line?: number } | { by: "default" };
  /** The rules in force for the definition whose `skills:` names the skill: each puts it before the agent when it fires, whatever its mode. */
  rules: { name: string; path: string; level: LayerLevel; trigger: RuleTrigger }[];
  /** For a definition whose fixed list holds `workflow`: the phases of workflows in force that give the skill whole. */
  phases: { workflow: string; phase: string; path: string; level: LayerLevel }[];
}

// ---------------------------------------------------------------- what a model call was sent

/** One message of a kept request, as it was sent: its role, its text, and the block RPH placed it as (`opening`, `prompt`, `briefing`, …), none for the run's own conversation. */
export interface KeptMessage {
  role: string;
  text: string;
  block?: string;
}

/** A message of a rebuilt request: as it was sent, and, where its text was kept as a place in a file of the turn's folder, that file, as a path in the agents' view. */
export interface RebuiltMessage extends KeptMessage {
  file?: string;
}

/**
 * A kept request rebuilt from the turn's folder (§5.3 l.495, §17.1 l.1764): every message as it was
 * sent, in order, each with the file its text points into where it points into one; each tool
 * declared with the file its description came from (none for a host's tool); and whether what was
 * rebuilt is what was sent (`same`, by the hash the file keeps).
 */
export interface RebuiltRequest {
  messages: RebuiltMessage[];
  tools: { name: string; file?: string }[];
  same: boolean;
}

/**
 * Something RPH finds wrong with one of the files it reads (an agent definition, a rule, a part, a
 * skill, a level's config, a tool's manifest, `mcp.json`, a level's `hooks.yml`), in words a user can
 * act on: the file as a path in the agents' view, its level, its line where one can be named, and
 * what to change. A problem never stops a turn: the file, or what of it does not read, is left out.
 */
export interface FileProblem {
  path: string;
  level?: LayerLevel;
  /** The line of the file, counted from 1. */
  line?: number;
  message: string;
}

/** A thing the harness keeps in memory that can grow with play: its name in plain words, how many, and the characters of their text where that is counted (null where it is not). */
export interface KeptCount {
  name: string;
  count: number;
  chars: number | null;
}

// ---------------------------------------------------------------- talks (§13.4; the Assistant)

/** A talk thread (`Harness.talk`): one talk session, of a chat or of no chat, with an agent. */
export interface TalkView {
  session: string;
  /** The chat it is of; none for a thread of no chat. */
  chat?: string;
  /** The agent its first message talked with, by its definition. */
  agent: string;
  /** When its first message came, in milliseconds since 1970. */
  opened: number;
  /** When it was last written to or worked on. */
  last: number;
  /** Closed by `TalksApi.close`; a message to it opens it again. */
  state: "open" | "closed";
  /** The run going on in it in this process (`RunView.run`, `what: "talk"`), which a page follows in `live`; none while it is idle. */
  run?: string;
  /** The first line of its first message, as a page lists it. */
  first: string;
}

/**
 * One entry of a thread, read from the work its database keeps: the user's message (one given while
 * the agent worked marked `steer` or `followUp`, as it joined; one no run took, `unanswered`: it was
 * stopped before its run took it, or the run failed or was cut off first, and the thread's next run
 * takes it first, with it in view; one not sent to the agent, `tooLarge`: the request it began came to
 * `size` tokens, past its model's room of `room`, and no run takes it), the agent's answer with its
 * thinking (`error` where the answer ended in a failure or was stopped), or one of its tool calls with
 * its arguments and its answer (`error` where the call failed or was cut off; `answer` is empty while
 * it runs). `agent` is the thread's agent, by its definition (`AgentRef.id` is it too). `id` is the
 * entry's own, and a page of entries starts before one (`TalksApi.read`). Every message the user sent
 * is an entry, whatever its run did.
 */
export type TalkEntry = { id: string; at: number } & (
  | { kind: "user"; text: string; steer?: true; followUp?: true; unanswered?: true; tooLarge?: { size: number; room: number } }
  | { kind: "agent"; agent: AgentRef; text: string; thinking?: string; error?: true }
  | { kind: "tool"; agent: AgentRef; call: string; tool: string; arguments: JsonValue; answer: string; error?: true }
);

export interface TalksApi {
  /** Local host startup only. Take up one exact interrupted Talk with a stored,
   * undelivered message. Recheck the owner's selection through claim. The
   * promise covers the run and final save, even after storage. */
  recover?(scope: RunScope, run: string, agent: string, sink: ReplySink, current: () => boolean): Promise<void>;
  /** One owner-authorized history batch outside the read path. Resume while indexing. */
  backfill?(scope: TrustedRunScope, signal?: AbortSignal): Promise<"ready" | Unavailable>;
  /** Authenticated owner press against the observed head. Leave any reply running. */
  closeThread?(scope: OwnerScope & TrustedRunScope, control: Control, target: TalkCloseTarget): Promise<CommandReceipt>;
  /** Recover under the same authenticated intent, without selecting a new head. */
  closeReceipt?(scope: OwnerScope & TrustedRunScope, op: Id): Promise<CommandReceipt | undefined>;
  head?(scope: TrustedRunScope, budget?: ReadBudget): Promise<TalkHead | { unavailable: Unavailable }>;
  heads?(user: string, where: { chat: string | null; scope: TrustedScope }, request: PageRequest): Promise<Page<TalkHead>>;
  page?(scope: TrustedRunScope, request: PageRequest): Promise<Page<TalkEntrySummary>>;
  entryRange?(scope: TrustedRunScope, id: Id, field: TalkField, revision: Revision, from: number, to: number, budget?: ReadBudget): Promise<ReadRange>;
  /** A page of the user's threads of the chat `where.chat` names, or of no chat (`null`), newest opened first: `talk.page` of them unless `limit` asks for fewer or more, from after the thread `after` names; `next` while more are left. */
  list(user: string, where: { chat: string | null }, page?: { after?: string; limit?: number }): Promise<{ talks: TalkView[]; next?: string }>;
  /** The thread; undefined where no message opened it. */
  get(scope: RunScope): Promise<TalkView | undefined>;
  /** A page of the thread's entries, oldest first: the newest `talk.entriesPage` of them unless `limit` asks for fewer or more, ending before the entry `before` names; `before`, where the page before starts, while earlier ones are left. None for a thread no message opened. */
  read(scope: RunScope, page?: { before?: string; limit?: number }): Promise<{ entries: TalkEntry[]; before?: string }>;
  /** Stops the thread's run and waits for it to end: true where one was going on, or a restart cut one off and nothing has run in the thread since. It needs no signal, so it works after a restart. */
  stop(scope: RunScope): Promise<boolean>;
  /** Closes the thread (its session too, as the owner's close): it stays listed, and its next message opens it again. Its run, if one goes on, goes on. */
  close(scope: RunScope): Promise<TalkView>;
}

// ---------------------------------------------------------------- the harness

export interface Harness {
  /** Synchronous, under the host admission barrier. Absence or unknown blocks idle shutdown. */
  activity?(scope: HostUserScope): ActivitySnapshot;
  /** During migration, absence means unavailable. No implicit delegation or contract exemption. */
  work?: WorkApi;
  evidence?: EvidenceApi;
  artifacts?: ArtifactsApi;
  contracts?: ContractsApi;
  /** What the harness keeps in memory now that can grow with play, each by its name: for a host's page of what its process holds. Counting walks only the harness's own maps. */
  kept(): KeptCount[];
  /**
   * Answers one turn. The reply goes to `sink` as it is written, ending at release with `finish`.
   * Where the lead's definition stands (`standing: true`), the turn's message wakes a piece of that
   * standing session on the chat's seat (going on from its own work from turn to turn), and `answer`
   * resolves at the reply's release while the lead's piece continues to its close and other pieces
   * tagged with the turn work on; the host is told again (`turn_settled` on the trace and
   * `TurnEvents.settled`) once every piece tagged with the turn has ended. Where the lead does not
   * stand, it runs in the turn's own run, resolving once that run and its agents have ended; each
   * piece of a standing session's work its words wake is a run of its own, tagged with the turn
   * (`StretchBegan.turn`), which may work on after the turn's run has ended and is not waited for.
   * Anything a piece tagged with the turn writes in the turn's folder after release is kept as
   * writes before release are. The signal stops the turn's work while `answer` is open; after
   * `answer` returns, `LiveApi.stopTurn`, `pauseTurn` and `letGoTurn` reach every piece tagged with
   * the turn.
   */
  answer(req: TurnRequest, sink: ReplySink, signal: AbortSignal): Promise<TurnOutcome>;
  /**
   * The newest run of the scope's session (`scope.session`) when it ended unfinished (failed after its
   * tries, stopped, at one of the turn's limits, cut off by a restart) and can be gone on with
   * (`TurnRequest.resume`); none when it cannot (`resume.turns` off, its turn left the path, a later
   * run of the session let it go, a run of the session is under way, older than `resume.keepHours`).
   * A read: it changes nothing, and nothing goes on by itself.
   */
  resumable(scope: Scope): Promise<ResumableTurn | undefined>;
  /**
   * The host: this turn is off the path (swiped away, deleted, or dropped by the host because it kept
   * nothing of it: a stop before the reply's first word, a failure). Its work is cancelled, its jobs
   * too, and a session it closed is open again (§11, §13.5). Nothing else tells RPH a turn is gone: a
   * turn's own end, stopped or failed, leaves its jobs running. The stretches of standing sessions it
   * caused are stopped; what was said under it stays, off every line without it.
   */
  turnLeft(scope: Scope): Promise<void>;
  /**
   * The host: this turn, an earlier attempt, is shown again (a swipe flipped back, on an earlier
   * reply too). It is on the path again in the place of the other attempts at its place, which are
   * off it, and the turns that followed them follow it: later turns carry it where they carried the
   * attempt it replaces (§6.3, §11).
   */
  turnShown(scope: Scope): Promise<void>;
  /**
   * The user talks with an agent (the assistant, or one kept alive past the reply, §13.4); its answer goes to `sink`.
   * `scope.session` is the thread, which the host picks, and its first message opens it. A thread of a chat
   * (`Scope`) reads every level of that chat; a thread of no chat (`UserSessionScope`, a world built before any chat
   * exists) is kept at the user's level as a job of no chat is, and reads the shipped and global levels. Each
   * message that finds the thread's agent idle is a run of its own (`what: "talk"` in `live`, as `TalkView.run`
   * names it while it lasts), whose answer and thinking go to `sink`. A message to a thread at work joins that
   * work as `talk.whileBusy` says (a steer at its next call, or a follow-up once it would end), and settles once
   * it is stored, its answer being part of the run's; one the work ended before taking is a run of its own after,
   * its answer to its own `sink`. A run a restart cut off is ended when its thread's database is next opened, and
   * the thread takes its next message. The harness has `talk` where the host gives each root session a database
   * (`Environment.durable`), which keeps the thread's work; `talk` is absent until the harness has it: a host asks
   * whether it is there and offers what depends on it only then. Nothing stands in for a missing one.
   * `stored` is called once when this message is durably admitted, never on failure to store it.
   * It does not say that the message has been answered or change when the call settles.
   */
  talk?(scope: RunScope, agent: string, message: string, sink: ReplySink, signal?: AbortSignal, options?: { purpose?: string; stored?(): void }): Promise<void>;
  /** The user's talk threads, there whenever `talk` is. */
  talks?: TalksApi;
  /** Jobs and sessions are always there (Appendix A): a host offers them without asking. */
  jobs: JobsApi;
  sessions: SessionsApi;
  /** The chat's shared windows, read whole: always there. */
  windows: WindowsApi;
  /** The user's word on the questions RPH's calls wait on: always there. */
  approvals: ApprovalsApi;
  rules: RulesApi;
  live: LiveApi;
  watches: WatchesApi;
  usage: UsageApi;
  definitions: DefinitionsApi;
  models: ModelsApi;
  /** The prompt map as the Prompt page shows and edits it (C-9): RPH makes the owner's edits and keeps them when the map is learned again. Its edits are the owner's presses only, or the agent the owner talks with, on his word in a talk (C-24). */
  promptMap: PromptMapApi;
  /** Everything a scope's files name that runs a command or calls out, with where each stands (C3): what the pages and `rpe allow` list as waiting. */
  external: ExternalApi;
  /** The chat's own layered parts, for the Prompts page and its preview (C17). */
  parts: PartsApi;
  /**
   * An agent's kept request (the file its `call_started` names, C-17) rebuilt exactly as it was sent,
   * from the pointers into the turn's files it holds; undefined when there is no such file.
   */
  rebuildRequest(scope: Scope, file: string): Promise<RebuiltRequest | undefined>;
  /**
   * Every problem RPH finds in the files it reads for a scope (the Files page): a file that does not
   * read, a field it does not know, a name that finds no file. A file that does not parse at all,
   * whose hooks or rules are then none, is among them. With a scope of no chat, the shipped and
   * global levels' alone. A read: it changes nothing.
   */
  problems(scope: Scope | UserScope): Promise<FileProblem[]>;
  /**
   * The telemetry the harness keeps of the scope's session (`scope.session`), as Pi's reader of it: its
   * runs, agents, Pi's phases and every model call, with their times, tokens and cost and no text, kept
   * `telemetry.keepDays`. What a seat still holds to be stored is stored before each read. None where
   * the host gave its own (`Environment.telemetry`), and where nothing of the session is kept (at
   * `telemetry.keepDays` 0 none is). A read: it changes nothing.
   */
  telemetry(scope: RunScope): Promise<TelemetryStore | undefined>;
  /**
   * Stops RPH in order and waits for what it keeps to be written; an orderly stop loses no more than a
   * crash. A turn's, a talk's and a standing session's piece's run under way on a database is left where
   * it stands, as a restart leaves it, never stopped: a model call under way is cut, the run is kept
   * parked in its database, and the next open lists it (`LiveApi.waiting`, `resumable` with `parked:
   * true`) and takes it up whole (`TurnRequest.resume`, the thread's next message, the session's next
   * words). A turn's caller is told `closed` (its outcome `failed`, `ReplyError.code` `closed`, with
   * the lead's last text), and so is a talk's sink; never waited for to an answer. A run the owner
   * stopped stays stopped; one on a seat in memory, or not yet at work, is stopped. A running or asking
   * job whose run is on its root session's database, with `durable.resumeJobs` on and its start not
   * saying `afterRestart: "interrupted"`, is left as a crash leaves it, cleanly: its run stopped where
   * it stands, its database closed, its record kept as it stood (running, or asking with its
   * question), nothing told; the next start takes it up (`JobsApi`). Any other running job is kept as
   * interrupted (§13.5), stopped by `stopping`. A job that only waited is kept queued, and queued again
   * at the next start.
   *
   * From the moment `close` is called nothing new starts. A turn asked (`answer`) and a talk asked
   * (`talk`) start nothing and are told `closed`, as one the close left is. `live.tell`, and
   * `jobs.start`, `again`, `carryOn`, `resume`, `answer` and `tagCheck`, start nothing and fail at once
   * with `HarnessClosed` (from `rp-harness/helpers`; `code` `harness_closed`, `entry` the member's
   * name as written here: `live.tell`, `jobs.start`). A read of the jobs takes up nothing a restart
   * left: it answers as the host's store keeps them. His word to a question is refused as `closed`
   * (`ApprovalDelivery`). Once its close has begun, no session's database is opened for new work;
   * once it has resolved, none is opened at all and none is held: a read that would open one fails
   * with `HarnessClosed` (`entry` `database`), and a stop (`talks.stop`, `live.stopSession`) answers
   * false, as nothing is at work. Every other read answers as before.
   */
  close(): Promise<void>;
}

/** What a host may set when it builds a harness that is neither a port nor one of the user's settings. */
export interface HarnessOptions {
  /** Makes RPH's own ids (agents' handles, jobs, runs, session entries); random UUIDs when absent. A test gives a counter so a run repeats exactly. */
  ids?: () => string;
}

/** Builds a harness over a host's environment. */
export type CreateHarness = (env: Environment, options?: HarnessOptions) => Harness;
