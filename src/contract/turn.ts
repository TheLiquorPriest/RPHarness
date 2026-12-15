// One request to answer (§10.1, §10.2), where its reply goes (§10.7), and how the lead's run ended.

import type { HistoryRange } from "./chat";
import type { AgentRef, Effort, Scope, Usage } from "./common";
import type { ContextBlock } from "./events";
import type { PromptMessage } from "./prompt";
import type { CallFailureKind } from "./trace";
import type { Basis, Id, Receipt, Ref, ScopeRef, Span } from "./evidence";
import type { FenceDecision } from "./contracts";
import type { WorkRef } from "./work";

/** What a generation asks for (§10.10): a new reply, another attempt at one, more of one, or a draft for the player's own character. */
export type TurnKind = "new" | "swipe" | "regenerate" | "continue" | "impersonate";

/**
 * How much of the session's earlier turns the lead's context holds (§11): what it did, given as
 * text and compacted when it outgrows its room; its record of each turn; or only the summary the
 * session opened with.
 */
export type Carry = "continuing" | "records" | "nothing";

/** Sampling by its usual names, as a preset sets it (§10.2 "Sampling and length"); each one absent is the connection's own. */
export interface Sampling {
  temperature?: number;
  top_p?: number;
  top_k?: number;
  min_p?: number;
  frequency_penalty?: number;
  presence_penalty?: number;
  repetition_penalty?: number;
  seed?: number;
  stop?: string[];
}

/**
 * Something that happened since the last turn (§10.10, §6.3), shown where the briefing's template
 * puts it. `text` is the host's, compiled from its own template; `kind` lets the template place it.
 * `edit`: a reply or an earlier message was edited (old and new text). `delete`: turns left the path.
 * `unplayed`: replies made without the host. `job`: a job finished, with what it changed. `awaiting`:
 * a change waits for the user. `restacked`: an earlier swipe was flipped, and later turns' changes
 * were applied again. `player-edit`: the user's own corrections. `saved-differs`: what the chat
 * application saved is not what was released. `cut-short`: part of a reply was saved. `swiped`:
 * another attempt of the newest reply is showing. `request`: something the user asked for outside
 * the chat (a panel, a page). `migrated`: the chat was carried over from an earlier system.
 */
export interface SinceItem {
  kind: "edit" | "delete" | "unplayed" | "job" | "awaiting" | "restacked" | "player-edit" | "saved-differs" | "cut-short" | "swiped" | "request" | "migrated";
  text: string;
  /** The turn it is about, where there is one. */
  turn?: string;
  /** The stretch of the chat it is about, where there is one. */
  range?: HistoryRange;
}

/**
 * A sub-turn begin point finer than a whole turn (`SessionsApi.beginAt`, `TurnRequest.beginAt`,
 * task 4.90 / RPE 4.75 `play_carry`): names an earlier turn and either `"release"` (the entry
 * cursor recorded when that turn's reply went out) or an explicit Pi conversation entry id.
 */
export interface SessionBeginPoint {
  /** The earlier turn whose record holds the point (e.g. a swiped attempt). */
  turn: string;
  /** `"release"` (as the session stood when `turn`'s reply went out) or an explicit entry id cursor. */
  at: "release" | number;
}

/** One request to answer. */
export interface TurnRequest {
  /** Trusted input and pinned workflow evidence for this particular attempt. */
  basis?: Basis;
  work?: WorkRef;
  /** Where the turn is played; `turn` is the turn being answered, made by the host before it asks (§10.1 step 4). */
  scope: Scope & { turn: string };
  /**
   * The turn this one follows; where the session forks for a swipe (§10.10). Left out: the host
   * keeps no tree, and the turn follows the session's latest turn. `null`: the turn follows no turn
   * of the session, as the first turn and every swipe of it do.
   */
  parent?: string | null;
  kind: TurnKind;
  /**
   * Whether the run owes the player a reply (§10.7): absent or true, it does; false for a run that
   * writes nothing into the chat (one asked for to settle a turn's records, say). A fact, and
   * nothing more: the rules read it as `reply.owed` (1 while a reply is owed and none has been
   * released), and it changes nothing of how the run ends: when the lead's message makes no tool call, and as its rules say.
   */
  owesReply?: boolean;
  /** Who the reply speaks as, in a group chat (§10.10). */
  speaker?: string;
  /** Which agent definition leads. */
  lead: string;
  /** The assembled prompt, in order, exactly as the chat application sent it (§10.2 block 2). */
  prompt: PromptMessage[];
  /** History the window left out of the prompt, and whether the host's record covers each stretch (§4.2). */
  leftOut?: HistoryRange[];
  /**
   * The host's parts of the briefing, compiled from its templates (world state, lore map, story
   * brief, the story so far, §10.2 block 4). RPH adds its own: prompt notices, the text of rules
   * due at a turn's start, files added for this turn, files changed since the session opened.
   */
  briefing: ContextBlock[];
  carry: Carry;
  /** What the player asked for with the composer's controls or a panel, as lines for the briefing (§10.3, §10.10). */
  asked?: string[];
  /** What happened since the last turn. */
  since: SinceItem[];
  /**
   * Situations the host names for this turn beside its kind and what happened since (RPE names `group`, `request`, `prefill`,
   * `no-premise`, `base-older`, `growth`). Each is a situation as the turn's kind and each since item's kind are: matched against
   * the config's `stack.added`, an always-on rule's `turns:`, and a workflow's `situations:`.
   */
  situations?: string[];
  /** The preset's prefill: the start of the reply the chat application puts in front of it (§10.2 "A prefilled start"). */
  prefill?: string;
  /** The preset's sampling, applied exactly to a narrator's call (§10.2). */
  presetSampling?: Sampling;
  /** The preset's longest reply, in tokens. */
  replyMaxTokens?: number;
  /**
   * Names of the lead's window (`lore:<id>`, `prompt:<marker>`, `briefing:<section>`, `given:<ref>`,
   * `carry`) the turn starts with already let go: each stands as its one line from the lead's first
   * request, as if the lead had let it go itself (a trace `window` record says so), and `bring_back`
   * returns it whole. A name the lead's window does not hold this turn (an entry that did not
   * activate) is passed over.
   */
  letGo?: string[];
  /**
   * The request goes on with the turn's last run, as it stood when it ended unfinished
   * (`Harness.resumable`), in place of starting the turn afresh: `scope.turn` names that turn, and
   * `kind` is the kind it was asked as. The fixed context is this request's, as the host sends it now.
   */
  resume?: ResumeOptions;
  /**
   * Optional sub-turn begin point for the lead on this attempt (4.90 / RPE 4.75 `play_carry`):
   * forks the lead's conversation at the exact entry cursor recorded at `beginAt` (cutting post-reply
   * work and untaken `rph.said` inbox words queued after that point).
   */
  beginAt?: SessionBeginPoint;
  /** The scene this turn belongs to (4.51 / 4.55 (c)); falls back to `ChatPort.scene` or `scope.session`. */
  scene?: string;
  /** Optional purpose for the lead's run (`RunAs.purpose`, e.g. `"turn"` or a host-named turn purpose). */
  purpose?: string;
}

/** Why a turn's run ended without finishing its work: a failure after its tries, a stop, one of the turn's limits, a restart that cut it off. */
export type HaltCause = "failed" | "stopped" | "limit" | "restart";

/** A whole answer of the lead's in the work a resume goes on with: a point the work can go back to. `call` counts the lead's whole answers in that work, from 1; `tools`, what the answer called. */
export interface ResumePoint {
  call: number;
  at: number;
  tools: string[];
}

/** More of the turn's own limits for the run that goes on (`limits.turn.*`), added to what they are. */
export interface TurnMore {
  calls?: number;
  tokensIn?: number;
  tokensOut?: number;
  toolRounds?: number;
  seconds?: number;
}

/** A turn's run that ended unfinished and can be gone on with. */
export interface ResumableTurn {
  scope: Scope & { turn: string };
  cause: HaltCause;
  /** For `failed`: the turn's error as it was given (for a refusal, `broke.failure` is `refused`). */
  error?: ReplyError;
  /** For `limit`: which. */
  limit?: LimitHit;
  /** When it ended; for `restart`, when it last wrote. */
  at: number;
  /** The lead's model calls in the work it goes on with, failed tries among them. */
  calls: number;
  /** What the turn's runs spent, every run of it, and their wall time in milliseconds. */
  usage: Usage;
  ms: number;
  /** The reply text the player was shown before it ended, "" for none. A resumable run never released its reply. */
  shown: string;
  /** The lead's definition, and the connection, model and effort its last run ran on. */
  lead: { definition: string; connection: string; model: string; effort?: Effort };
  /** Oldest first; the work goes on after the last of them unless a resume names another. */
  points: ResumePoint[];
  /** False: no session database holds the work, and it is rebuilt from the session file, without the lead's thinking. */
  whole: boolean;
  /** True: the run is kept as it stood, its calls waiting where they waited, its helpers and its questions among them, and going on takes it up whole. False: it ended, and going on rebuilds its work (`whole` says from what). */
  parked: boolean;
}

/** How a resumed run goes on. Each absent: as it stood. */
export interface ResumeOptions {
  /** The connection, by name or id, the lead's calls go on for the rest of the run, with that connection's model unless `model` names one. */
  connection?: string;
  /** A model on the lead's connection (or on `connection`). */
  model?: string;
  effort?: Effort;
  /** A point's `call`: the work goes back to just after that answer and its tools' results. What tools wrote after it stands. */
  from?: number;
  more?: TurnMore;
  /**
   * What the host does with the reply text the player was shown before the run ended: `keep`, its
   * sink adds to the message that holds it, and the lead goes on from the break as a retry within a
   * run does; `drop` (absent), the reply is written whole again.
   */
  shown?: "keep" | "drop";
}

/** Why a resume did not go on: nothing of the turn can be gone on with; it left the path or a later run of its session let it go; a run of its session is under way; no such point; a connection named none of his. */
export type ResumeRefusal = { refused: "none" } | { refused: "left" } | { refused: "running" } | { refused: "point"; call: number } | { refused: "connection"; connection: string };

/** Which ways a reply was released (§10.6, §10.7): the lead's own text in the reply tag; the plain text of a message of its own (the two-step form); the narrator's draft, or the narrator live; a finished file. */
export type ReleaseForm = "tags" | "message" | "narrator" | "narrator-live" | "file";

/** The reply's release, as the host is told it (once per generation). */
export interface Release {
  accepted?: Ref[];
  receipt?: Receipt;
  sources?: Ref[];
  /** The agent whose text was released, or who released a file. */
  by: AgentRef;
  form: ReleaseForm;
  /** For a file released: its path in the agents' view. */
  path?: string;
  /** The reply's length, in UTF-16 code units. */
  length: number;
  /** For the reply draft released (form `narrator`, RPH 1.2.1.3.05): its parts' names, in the order they were sent. */
  parts?: string[];
  /** The pictures drawn in this turn to go with the reply (4.106), by their paths in the agents' view, in the order they were drawn, those still there at the release. Absent: none. */
  pictures?: string[];
}

/**
 * A limit the user sets (§10.11): model calls, tokens in and out (tokens sent counting a token read
 * again from the cache at `limits.cachedWeight`), tokens sent and written together (`tokens`: the
 * jobs' tokens in the user's day), wall time, sub-agent depth and count (the sub-agents one turn's or
 * one job's run may start), and jobs started (§13.5) in the user's day, or by the agents of one
 * turn's or one job's run; and an agent's own controls (C-M3): its prompt on one call
 * (`callTokensIn`), its answer (`callTokensOut`) and its time (`callTime`), its answers that call
 * tools, its own and the turn's (`toolRounds`), the same tool call with the same arguments in a row
 * with nothing written between (`repeats`, the loop's count), and a connection's tokens in a minute
 * (`tokensPerMinute`).
 */
export type LimitName = "calls" | "tokensIn" | "tokensOut" | "tokens" | "time" | "depth" | "agents" | "jobs" | "callTokensIn" | "callTokensOut" | "callTime" | "toolRounds" | "repeats" | "tokensPerMinute";

/** A limit reached: which, over what (a turn, one agent, one job's run, the user's day: the daily caps, or one connection: its throttle), the limit and the count. */
export interface LimitHit {
  limit: LimitName;
  per: "turn" | "agent" | "job" | "day" | "connection";
  max: number;
  value: number;
  /** For a limit per agent: whose. */
  agent?: AgentRef;
  /** For a day's count of jobs on one connection, or a connection's throttle: which, by the name or id its setting gives. */
  connection?: string;
  /**
   * Set where the limit was not passed but too little was left under it for an answer: what was left,
   * `max` less `value` (`value` counting the next call's prompt, for `tokens`), was under the least
   * room an answer is given (`limits.minAnswerTokens`), so the next call was not made. That least
   * room, in tokens.
   */
  floor?: number;
}

/**
 * Why the reply failed, as facts: no reply was released (§10.7); a limit was reached; the model's
 * provider failed (`detail`: its own words); the signal stopped the turn; RPH itself failed; no
 * definition in force names the turn's lead (`no-definition`); or the connection's replies are marked
 * by tags and no reply contract in force names them (`no-tags`); or the application stopped in order
 * (its `close`, as an update stops it) while the run worked (`closed`): the run is kept parked as it
 * stood, as a restart keeps it, and going on with the turn takes it up whole (`Harness.resumable`
 * lists it with `parked: true`); a talk's run goes on at the thread's next message. The host says
 * it in its own words.
 */
export interface ReplyError {
  code: "no-reply" | "limit" | "provider" | "stopped" | "failed" | "no-definition" | "no-tags" | "hook" | "resume" | "closed";
  /** For `resume`: why the request's resume did not go on. Nothing of the turn ran. */
  resume?: ResumeRefusal;
  /** For `hook`: the turn-start hook that blocked the turn (§5.4 "Hooks"); `detail` is its reason, in its own words. */
  hook?: string;
  limit?: LimitHit;
  detail?: string;
  /**
   * For `no-definition` and `no-tags`: the name of the agent definition the turn named as its lead. `no-definition`: no
   * file in force for the chat defines it. `no-tags`: the connection's replies are marked by tags (§10.7) and no reply contract
   * in force names them. RPH words neither: the host does, from its own file. For `failed`, `detail` is the failure's own words, never an RPH sentence
   * written in code; for a run whose session file could not be written, it is the shipped line `session_unwritten` (`.prompts/tool-notices.md`),
   * naming the file and the host's reason; for one whose session's database could not be opened because its copy could not be made, is
   * behind this build's schema on a host that reads alone, or could not be brought to it, the shipped line `session_copy_failed`,
   * `session_behind` or `session_refused`, filled with its data (the code alone where the line is gone).
   */
  agent?: string;
  /**
   * For `no-reply`, `limit`, `stopped` and `closed`: the lead's last plain text outside any mark, trimmed: in
   * the tag form, every tagged part (the intent record, a reply) and what it holds taken out; in the
   * two-step form, the message's text as is. It is the last of its messages in the run that ended
   * whole with any such text; absent when none had any. A host's setting may send it in place of its
   * own line (§10.7).
   */
  text?: string;
  /**
   * For `provider`: what broke the lead's last call (`failure`, a kind of `CallFailureKind`) and how
   * many times that call was made, its retries among them (`tries`), where the harness sorted it. The
   * host says it in its own words, with `detail`. For `refused`, `detail` is the provider's own
   * explanation, `category` the category it gave where one reached RPH, and `connection` the
   * connection the last try was made on (the one for refusals, where the call went on there).
   */
  broke?: { failure: CallFailureKind; tries: number; category?: string; connection?: string };
}

/** One durable acceptance for an immutable part (including its separators).
 * Before forwarding a span the host verifies this decision and the exact bytes. */
export interface AcceptedPart {
  scope: ScopeRef;
  run: Id;
  generation: Id;
  work: WorkRef;
  part: Ref;
  order: number;
  decision: Extract<FenceDecision, { state: "committed" }>;
}

/**
 * Where the reply goes as it is written. `progress` lines go to the chat's thinking block (§10.7),
 * and with them, where the host takes it, the agents' thinking as the setting `progress.thinking`
 * lets it go there (`thinking`); `content` is the reply's text. It ends with exactly one `finish`,
 * at release, or one `error`; nothing follows.
 */
export interface ReplySink {
  progress(line: string): void;
  /**
   * A piece of an agent's thinking as its model writes it, in order with the progress lines, one stretch at a time: one agent's
   * call, whose pieces never come inside another's (a call that thinks while another's stretch is shown is held, then given whole
   * once that stretch ends). Absent: the host shows no thinking, and none is sent.
   */
  thinking?(piece: ThinkingPiece): void;
  /** Required on paired sinks. Await durable placement before the next span or finish.
   * Refusal or uncertain placement stops emission, with no fallback to content. */
  accepted?(part: AcceptedPart, span: Span, delta: string): Promise<"placed" | "duplicate" | "refused" | "uncertain">;
  /** Legacy sinks only. */
  content(delta: string): void;
  /** The reply is complete; `usage` is the turn's so far. The lead's run may go on after it (§10.9). */
  finish(usage: Usage): void;
  error(e: ReplyError): void;
}

/** A piece of an agent's thinking for the chat's thinking block: whose it is, its text, and whether it begins a stretch, which the host heads with its agent's name. */
export interface ThinkingPiece {
  agent: AgentRef;
  text: string;
  /** The first piece of a stretch, or the first after a progress line came between two of its pieces. */
  first: boolean;
}

/** How a run ended: its reply released; no reply; stopped by the signal; a limit; or a failure. */
export type RunStatus = "released" | "no-reply" | "stopped" | "limit" | "failed";

/** How the lead's run ended, with what every agent of it spent. */
export interface RunOutcome {
  status: RunStatus;
  /** Whether a reply was released, whatever happened after. */
  released: boolean;
  /** For `limit`: which. */
  limit?: LimitHit;
  /** For `failed`: what failed. */
  error?: ReplyError;
  usage: Usage;
}

/** What `answer` gives back once the lead's run is over: the outcome and the reply as released (empty with none). */
export interface TurnOutcome extends RunOutcome {
  reply: string;
  form?: ReleaseForm;
  /**
   * For a request that went on with the turn's last run (`TurnRequest.resume`): what it went on from,
   * and, where it went back to a point, the point and how many writes of tools after it stand. `from`:
   * `shown`, the request kept what was shown (`shown: "keep"`) and something was, so the run went on
   * from the break of that reply and all it sent the sink follows that text (an unsent draft is never
   * sent over it); `draft`, it did not, and the turn's unsent reply draft was the reply in hand it went
   * on from. `draft`: the parts of the turn's draft the run ended without sending, kept in the turn's
   * folder as the run's own draft.
   */
  resumed?: { after: HaltCause; back?: { call: number; writes: number }; from?: "shown" | "draft"; draft?: string[] };
}
