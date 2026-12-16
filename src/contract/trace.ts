// Everything RPH does, as events (Appendix A `trace`). The live view, the Turn page and every
// measurement are built from these: each agent's run as its own session, tied to the call that
// started it (§13.4), and nothing done that is not shown (§18.4: a piece is not done if its work
// cannot be watched).

import type { AgentRef, Effort, RunScope, Usage } from "./common";
import type { Id, Ref, Revision, ScopeRef } from "./evidence";
import type { WorkRef } from "./work";
import type { RuleFiring } from "./events";
import type { JobView } from "./harness";
import type { JsonValue } from "./json";
import type { PromptNotice } from "./prompt";
import type { ToolResult } from "./tools";
import type { HaltCause, LimitHit, Release, RunOutcome, Sampling, TurnKind } from "./turn";
import type { ApprovalAnswer, LanePermission } from "./approvals";
import type { Switchable, SwitchState } from "./switches";
import type { ClassifyFailure, DrawFailure } from "./models";

/**
 * Why a tool call never ran, as a fact on its end record (C1's note), so the record says why after
 * the words of the tool answers' file are gone: a limit spent before it started (R-194); a call past
 * the count of tool calls one answer may make (`answer`, that count); the thing it calls out to not
 * switched on for the user; its lane set to Never; the user's no, with his reason; a rule that held
 * it; or a permission or a rule that could not be asked (`error`, the failure's own words, for the
 * trace alone).
 */
export type CallRefusal =
  | { by: "limit"; hit: LimitHit }
  | { by: "answer"; max: number }
  | { by: "switch"; thing: Switchable; state: SwitchState }
  | { by: "never"; lane: string }
  | { by: "declined"; lane: string; reason?: string }
  | { by: "hold"; rule: string }
  | { by: "unasked"; error: string }
  /** A hook before the call blocked it (§5.4 "Hooks"): its name and its reason, which is the call's answer. */
  | { by: "hook"; hook: string; reason: string }
  /** A right in `permissions.yml` is closed to the calling agent for this tool (`4.01-definitions.md`, section 5). */
  | { by: "right"; right: string };

/**
 * A tool call a model made: the model's id for it, the tool, and its arguments. `began`: when the
 * model began writing it (pi's `toolcall_start`), by the host's clock, so the floor can take the
 * intent record's own time out of "first words" on a two-step connection (§17.1); absent where the
 * provider gave the call whole, with no start of its own.
 */
export interface ToolCallView {
  id: string;
  name: string;
  args: JsonValue;
  began?: number;
}

/**
 * The permission a call of a write or external tool ran under (§6.8: each lane is Auto, Confirm or
 * Never per chat): the lane its tier puts it under (`external` for a tool of the external tier,
 * whatever lane it names), the user's setting for that lane (Auto where the host has no approvals
 * port), and under Confirm the user's word on this call. So the host keeps, per turn, what ran under
 * which setting (Appendix B `approval`; the review card, one per turn).
 */
export interface CallPermission {
  lane: string;
  setting: LanePermission;
  /** Under Confirm: the user's word. */
  answer?: ApprovalAnswer;
}

/**
 * How an agent's run ended: by itself; with a question to the lead (`ask_author` ends the run and
 * the question returns through `delegate`, §13.3); at a limit; stopped; or failed.
 */
export type AgentStatus = "done" | "asked" | "limit" | "stopped" | "failed";

/**
 * What broke a model call that failed (§13.2), by whether making it again can help. Made again as
 * the settings say: `connection` (reset, refused, cut, its name not resolved, the stream ended
 * before the answer did), `timeout` (the answer went silent past `calls.silentAfterSeconds`, none
 * began within `calls.unansweredAfterSeconds` of the call's being sent, the request timed out), `overloaded` (the provider is busy or asks to slow down), `server` (a fault of
 * the provider's server), `other` (a failure nothing here names). Never made again, since trying
 * again cannot help or is not the engine's to decide: `credit` (no credit or quota left), `key` (a
 * key or sign-in refused), `invalid` (a request the provider calls invalid), `too-long` (a prompt
 * past the model's window: the run's point makes room instead), `unmade` (the call was never sent:
 * no key, a switch not on, bigger than the connection's minute). `refused` (the provider refused
 * the request under its own policy: Anthropic's stop reason `refusal`, a stop for content its
 * filters flagged, or words that say so) has settings of its own: it is made again as it is
 * `calls.refusalRetries` times, then, where `calls.refusalFallback` names a connection, on that one.
 * `restarted` (the host stopped while the call was in flight) is no failure of the connection: where
 * the run is taken up after the restart (a job's by itself, as `durable.resumeJobs` says; a turn's
 * gone on with, a talk's next message, a standing session's next words), the call is made again at
 * once, going on from what of the reply was shown, with no switch of its own and not counted against
 * `calls.retries`; a run cut off by restarts more times in a row than `durable.restartLimit` allows
 * ends. Each such call made again is a call against every limit.
 */
export type CallFailureKind = "connection" | "timeout" | "overloaded" | "server" | "other" | "credit" | "key" | "invalid" | "too-long" | "unmade" | "refused" | "restarted";

/**
 * Where in a model call it broke: before any of its answer came (`before`); while it thought
 * (`thinking`); while it wrote a tool call's arguments (`tool-call`); while it wrote text, the reply
 * or its working text, none of the reply shown in this call (`text`); after some of the reply was
 * shown to the player in this call (`shown`).
 */
export type CallBreakPoint = "before" | "thinking" | "tool-call" | "text" | "shown";

/** The moments a hook can run at (§5.4 "Hooks"). */
export type HookEvent =
  | "turn-start"
  | "before-tool"
  | "after-tool"
  | "before-release"
  | "after-release"
  | "run-end"
  | "session-close"
  | "before-compaction"
  | "job-start"
  | "job-end";

/** One item of an agent's `todo` list (§6.8), as the live view shows it. */
export interface TodoItem {
  text: string;
  done: boolean;
}

/**
 * What an agent's calls are for (`agent_started.operation`): a lead's turn (`lead`), a sub-agent's
 * work (`sub`), an instance of a task (`task`), the reply's writer (`writer`), a job's agent (`job`),
 * a compaction's summary (`compaction`) and the call before it in which the agent saves what it wants
 * kept (`save`), a judging model's question (`judge`), a tag check's turn (`tag-check`), a reader's
 * answer about what it read (`reader`), a read that keeps the provider's cache warm (`warm`), a
 * standing session's stretch (`stretch`).
 */
export type AgentOperation = "lead" | "sub" | "task" | "writer" | "job" | "compaction" | "save" | "judge" | "tag-check" | "reader" | "warm" | "stretch";

/**
 * A standing session's stretch as it begins (`stretch_began`): one fresh run of the session's agent
 * on its own work, a piece of the session's work, recorded on the trace of the run it is run by (its
 * own run, `run_started {run: "stretch"}`, or the job's whose agent stands for the session).
 */
export interface StretchBegan {
  id: string;
  /** The session's key (`character:c-12`, `gm`). */
  key: string;
  /** The turn it is tagged with: the turn its waking words were said under, whoever said them and whenever it begins; its own run's scope names it too. */
  turn: string;
  /** What woke it: the run whose words began what woke it (a turn's, a job's or a talk's, which the words of the pieces those woke carry on), the own run of a piece the owner's words woke where that piece's words (or those of the pieces it woke) woke it, or the owner's words. */
  cause: { run: string; turn?: string; job?: string } | { owner: true };
  /** The stretch whose end it goes on from; absent for the session's first. */
  base?: string;
  /** Stretches laid after its start by their own work alone (they were made on another line). */
  replayed?: string[];
  /** What it took from its inbox at its start: words that woke it, and payloads. */
  took: { words: number; payloads: number };
}

/**
 * One item an agent was handed as it started, by its name, with its size in tokens by RPH's own
 * estimate and who chose it: its definition's `given:` (`definition`), the call that started it
 * (`caller`), a file the user pinned for it (`pin`), its definition's `opening:`, resolved as its
 * session opened and held in its opening block (`opening`), or an item given again as a message
 * continues it, its text having changed (`again`).
 */
export interface SentItem {
  name: string;
  tokens: number;
  from: "definition" | "caller" | "pin" | "opening" | "again";
}

/**
 * A part of a model call's request: the agent's opening block, its tools as declared, the line that
 * frames the chat's prompt, the chat's prompt, what the session carries, the briefing, an item given
 * by name, the brief; and of the agent's own work: what it said, its thinking, its tool calls as it
 * wrote them, their results, the texts its rules put before it, RPH's own reminders and notices, and
 * a compaction's summary of its older work.
 */
export type RequestPartKind = "opening" | "tools" | "frame" | "prompt" | "carry" | "briefing" | "given" | "brief" | "rule" | "reminder" | "said" | "thinking" | "calls" | "results" | "summary";

/**
 * One part of a model call's request (`call_started.parts`), in characters and in tokens by RPH's own
 * estimate. `name` says which: for `prompt`, the host's own kind of the slice its text is in (`lore`,
 * `history`, and the rest by the kinds the prompt map gives; none for text no slice holds); for
 * `briefing`, the host's block; for `given`, the item; for `calls` and `results`, the tool.
 */
export interface RequestPart {
  part: RequestPartKind;
  name?: string;
  chars: number;
  tokens: number;
}

/**
 * One part of a model call's request as its provider counted it (`call_ended.parts`), keyed as
 * `call_started.parts` keys it: the provider's own counts of what the request sent, read from its
 * cache and wrote to it, laid over the request's parts in the order the provider reads them (its
 * cache a prefix: what it read first, then what it wrote, then what was sent fresh). Each part's size
 * is RPH's own estimate scaled so that the parts add up to the provider's count, and never a count of
 * the provider's for a part. `tokens`: all it sent of the part; `cacheRead`, `cacheWrite`: of them,
 * those read from the cache and written to it; `cost`: the part's share of what the request cost (its
 * reads, writes and fresh tokens each at what the call's own cost of them was), where the call was
 * priced or billed, so the parts' costs add up to the request's. On a billed call they are the bill's:
 * the bill laid over what the call sent and wrote in the proportions pi-ai's prices give them (over
 * every token alike where the model has none), so the parts' costs with the answer's share add up to
 * the bill.
 */
export interface PartSpend {
  part: RequestPartKind;
  name?: string;
  tokens: number;
  cacheRead: number;
  cacheWrite: number;
  cost?: number;
}

/** The lifetime a request asked its provider to keep it in the cache for: none, the short one, the long one. */
export type CacheLifetime = "none" | "short" | "long";

/**
 * A mark a request placed for its provider's cache, where its API takes marks: in the system text,
 * the tools or the messages of the request as it went to the provider, by its place in that list,
 * with the lifetime it asks.
 */
export interface CacheMark {
  at: "system" | "tools" | "messages";
  index: number;
  lifetime: Exclude<CacheLifetime, "none">;
}

/**
 * What a model call asked of its provider's cache, and what came of it (`call_ended.cache`): the
 * lifetime asked, and where the request placed its marks. `cold`: the call read nothing from the
 * cache though this agent had sent this front before (its opening block, its tools and the run's
 * fixed context, to the same model, a lifetime asked); `cause`, why: more time passed since its last
 * request went out than the lifetime that request asked (`lapsed`), or not, so something the
 * provider keys its cache on changed (`changed`). Where its provider counted what its cache held of
 * this agent's last request (that request's `cacheRead` and `cacheWrite`): that (`expected`); of it,
 * what this call did not read, a miss in whole (`cold`) or in part (`missed`); what that miss cost
 * beyond a read of the same tokens, by pi-ai's reckoning of a lost cache entry, absent where the model
 * has no price (an unpriced miss, never a free one) (`missCost`); and the first part of this request
 * that differs from the last one before the point the cache held (`differs`; absent with a miss:
 * nothing RPH sent there changed, and with `cause: "changed"` the provider let it go).
 */
export interface CallCache {
  asked: CacheLifetime;
  marks?: CacheMark[];
  cold?: true;
  cause?: "lapsed" | "changed";
  expected?: number;
  missed?: number;
  missCost?: number;
  differs?: { part: RequestPartKind; name?: string };
}

/** One thing of an agent's window a change touched: its id in the window's ledger, and its size in tokens. */
export interface WindowItem {
  id: string;
  tokens: number;
}

/**
 * Why a session's database could not be opened for a run (a `session` record's `unkept`), as a code
 * and its data, which the host words. `seat_copy_failed`: it was below pi durable's schema and its
 * copy as it stood could not be made beside it (`to`, the copy; `cause`, what stopped it); nothing of
 * it was changed. `seat_behind`: it was below pi durable's schema (`version`, its own; `current`, pi
 * durable's) and the host opens databases to read alone, which never moves one on; it is read once a
 * writer has opened it. `seat_migration_refused`: pi durable refused to move it to its schema
 * (`cause`, pi durable's own refusal); nothing of it was changed, and its copy stands beside it.
 * `seat_unopened`: any other failure of its open (`cause`, the failure's own words).
 * `seat_uncarried`: an earlier build's database of one of the chat's root sessions could not be
 * carried into the chat's database (`cause`, the failure's own words from beneath, whole: the
 * deepest cause's first, then on a line of their own the words of what wrapped it, where they
 * differ: its copy could not be made, pi durable refused to move the copy on, a record in it could
 * not be read, the chat's own database could not be written, as on a full disk); the chat plays on,
 * and the carry is tried again once the earlier database has changed (its file or its `-wal`), and
 * once at each start. `seat_changed_in_copy`: the same, where the earlier database changed
 * while it was copied (a process of an earlier build writing it); no `cause`. `seat_carried_in_part`:
 * an earlier build's database of one of the chat's root sessions was written again by that build
 * after it was carried; the lines it gained were carried (`lines`, how many pieces, by session), and
 * what else it gained was not (its stretches, its inbox, its standing work, its talks and its jobs,
 * which cannot be joined to a chat's database that went its own way since); no `cause`.
 * `seat_carry_pending`: an earlier build's database of one of the chat's root sessions is not
 * carried into the chat's database yet, and the host opens databases to read alone, which carries
 * nothing: what it held is read once a host that writes has opened the chat. `seat_held`: another
 * process holds the database (for a host that opens databases to read alone, the host that writes),
 * so what it holds cannot be read here now. `path`: the database, where it was found.
 */
export interface SeatUnkept {
  code: "seat_copy_failed" | "seat_behind" | "seat_migration_refused" | "seat_unopened" | "seat_uncarried" | "seat_changed_in_copy" | "seat_carry_pending" | "seat_held" | "seat_carried_in_part";
  path?: string;
  to?: string;
  version?: number;
  current?: number;
  cause?: string;
  /** For `seat_carried_in_part`: the pieces of lines carried, by session. */
  lines?: Record<string, number>;
}

/** What RPH did. Each kind's fields are the facts of it; every record carries who did it (`TraceRecord`). */
export type TraceEvent =
  /**
   * A run began: a turn, a job's run, a talk with an agent, or a stretch of a standing session that
   * the owner's words alone woke (`stretch`, which ends with `run_ended` as a turn's does); `lead` is
   * the definition it started with. `resumes`: the run goes on with a turn's run that ended unfinished
   * (`TurnRequest.resume`): why that one had stopped, and the lead's call it goes back to where the
   * request named one (`ResumeOptions.from`).
   */
  | { kind: "run_started"; run: "turn" | "job" | "talk" | "stretch"; turn?: TurnKind; lead: string; resumes?: { after: HaltCause; from?: number } }
  /**
   * A run went on with work that ended unfinished: after RPH started again (`after: "restart"`, build
   * 2, a host that gives each root session a database, the work the process that stopped had under
   * way); or at the host's press, after a turn's or a job's run failed, was stopped or cancelled, or
   * reached a limit. `agents`: the handles of the agents whose work went on, each of which starts
   * again with `agent_started` marked `resumed` for a turn or job. A talk names its lead and the
   * `previousRun` whose parked work it took up, not just another exchange in the same thread.
   * `changed`: what the press changed for the run's main
   * agent; `back`: the point of its work it went back to, and how many writes of tools after it
   * stand; `whole: false`: the work was rebuilt without its thinking.
   */
  | { kind: "resumed"; run: "turn" | "job" | "talk"; agents: string[]; after: "restart" | HaltCause | "cancelled"; previousRun?: string; changed?: { connection?: string; model?: string; effort?: Effort }; back?: { call: number; writes: number }; whole?: false }
  /**
   * An agent began work, on its model, in its own session, with what it was given by name. `effort`:
   * the level its model is sent; `set`: the level it is set to (by its definition, a setting or its
   * connection), which differs where the model has no level so high and is sent the nearest it has,
   * and is absent where the provider's own default stands. `tools`: the size of the fixed list its requests
   * declare, in tokens as the model layer counts a call's tools, and the user's `tools.fixedTokens`;
   * it is over where `tokens` passes `most`, and nothing is refused for that (a lead's). `judges`: the
   * call is a judging model's (§5.4), answering the question rule `rule` about a message of the agent
   * `agent` (its handle), so the live view shows a judge, not another author. `operation`: what its
   * calls are for; `for`: the purpose it works for, where one is known: the one its start named, or
   * since a message to it named one, that one (a job's agent whose start named none: the definition
   * it runs as); `sent`: each item it was handed, with its size and who chose it (`given` names them
   * as it always did); `api`: the model layer's name for the API its connection's provider speaks;
   * `resumed`: its work went on after RPH started again, from where its database kept it (build 2). A
   * record made before RPH gave these has none of them.
   */
  | { kind: "agent_started"; definition: string; connection: string; model: string; effort?: Effort; set?: Effort; session: string; given: string[]; tools?: { tokens: number; most: number }; judges?: { rule: string; agent: string }; operation?: AgentOperation; for?: string; sent?: SentItem[]; api?: string; resumed?: true }
  /**
   * A tool an agent's list names is not held (§6.8), told once a session and definition: its
   * definition lists a name nobody registered (`unregistered`); a host's tool takes a name of RPH's
   * own and is left out (`shadowed`); or a tool the session declared as it opened has since been
   * withdrawn by the host (`withdrawn`), and answers that it is gone.
   */
  | { kind: "tool_unheld"; tool: string; definition: string; reason: "unregistered" | "shadowed" | "withdrawn" }
  /**
   * The lead's intent record began (§10.3): in the tag form, its opening tag was read; where the lead
   * writes it into the turn's folder itself, that write began. Its end is the `intent` that follows.
   */
  | { kind: "intent_began" }
  /** The lead's intent record (§10.3), as it was written: its end. */
  | { kind: "intent"; text: string }
  /**
   * A model call was sent: the agent's call number, from 1, and what it carried. `request`: the file
   * in the turn's folder that holds the call's messages, in order, as role and text, where the
   * user's setting keeps them (`trace.requests`). `toolTokens` and `openingTokens`: the tokens of the
   * tool list as sent and of the agent's opening block, by RPH's own estimate; RPH gives both on
   * every call (absent only in records made before it did). `parts`: the request by part, whose
   * characters add up to the whole request the model layer was handed; `sinceLast`: milliseconds
   * since this agent's last request ended, absent on its first.
   */
  | { kind: "call_started"; call: number; connection: string; model: string; deferred?: true | "15m" | "1h" | "24h"; sampling?: Sampling; maxTokens?: number; messages: number; tools: number; request?: string; toolTokens?: number; openingTokens?: number; parts?: RequestPart[]; sinceLast?: number }
  /**
   * A model call asked the provider for a deferred answer and was queued asynchronously (`4.111`):
   * the host sleeps until `pollAt` (and no longer than `calls.deferredWaitSeconds` or `expiresAt`).
   * Emitted once when the call enters deferred polling, never again on intermediate polls or restarts.
   */
  | { kind: "call_deferred"; call: number; model: string; pollAt: number; expiresAt?: number }
  /**
   * A deferred call waited past `calls.deferredWaitSeconds` (`wait`) or past its provider handle's
   * expiration (`expired`) without a terminal answer, so the deferred handle was cancelled and the
   * same call is sent immediately as an ordinary request (`4.111 (c)`).
   */
  | { kind: "call_deferred_fallback"; call: number; waitedMs: number; reason: "wait" | "expired" }
  /**
   * A model call's answer, whole: its text, its thinking where the provider gave it, its tool calls,
   * why it stopped, its tokens, its time; or its failure. `cache`: what it asked of its provider's
   * cache and what came of it, where the model layer said what it asked. `pastWindow`: its provider
   * read the request past the model's window and answered (pi-ai's `isContextOverflow`, given the
   * window): the answer stands, and nothing is sent again. `cutToFit`: its provider cut the request
   * to fit the model's window and stopped at its length with nothing written (the same judge): no
   * part of the work, never given back as an answer; the request is sent again smaller while its
   * tries last. `parts`: the request by part as its provider counted it (`PartSpend`), where it
   * counted the request, and `answerCost`, the answer's share of what the call cost in the same terms
   * (with the parts' it adds up to the call's cost, its bill where it was billed). A call the run stopped (a stop, a limit, the time) ends `aborted`, with what
   * its stream last said it spent, which may be less than it did: `cutShort`, so a page can say "at
   * least". `thinkingSummary` is only a summary the provider explicitly supplied as such. Where it
   * is absent none is known. Neither `thinking` nor a stream delta is a substitute for it.
   */
  | { kind: "call_ended"; call: number; model: string; text: string; thinking?: string; thinkingSummary?: string; toolCalls: ToolCallView[]; stop: string; usage: Usage; ms: number; error?: string; cache?: CallCache; parts?: PartSpend[]; answerCost?: number; pastWindow?: true; cutToFit?: true; cutShort?: true; deferred?: { waitedMs: number; billed?: true; fallback?: true } }
  /**
   * A model call failed (§13.2), told just after its end: what broke it (`failure`), the provider's
   * or the layer's words, where in the call it broke (`at`), and the HTTP status where there was one.
   * `tries`: the times the call has been made, this one among them. Made again (`retried`): after
   * `wait` milliseconds, the provider's own asked-for wait being `asked` where it gave one, of
   * `retries` retries in all. Not made again (a kind no try can help, its switch off, or its retries
   * used up): the work ends on this failure, or, for `refused`, goes on on the connection for
   * refusals where one is named (`call_fallback`). For `refused`: `words` are the provider's own
   * explanation, `category` the category it gave the refusal where one reached RPH, and `kept` the
   * file of the turn's folder the refused request is kept in, whole (`trace.keepRefused`). `stop`:
   * the provider's own reason for the stop, where it gave one (pi-ai's `rawStopReason`; for an answer
   * OpenRouter stopped, `stop.` and its upstream's own reason).
   */
  | { kind: "call_failed"; call: number; failure: CallFailureKind; words: string; at: CallBreakPoint; status?: number; tries: number; retries: number; retried: boolean; wait?: number; asked?: number; category?: string; kept?: string; stop?: string }
  /**
   * A call failed as `failure` (`refused`) and its tries are spent: it is made again on another
   * connection (`to`, its name and model) in place of the one it was made on (`from`), and the rest
   * of the agent's run goes on there. Thinking the other model wrote is not sent to this one. Where
   * the connection named for it could not be had, `error` says why and the work ends on the failure.
   */
  | { kind: "call_fallback"; call: number; failure: CallFailureKind; from: { connection: string; model: string }; to?: { connection: string; model: string }; error?: string }
  /**
   * A call held by its connection's throttle (§13.2): `minute`, its requests or tokens over the last
   * minute; `place`, its calls at once. Told as the wait begins, and again with `ms`, how long it
   * waited, as it ends.
   */
  | { kind: "connection_wait"; connection: string; for: "minute" | "place"; ms?: number }
  /**
   * A picture call of the tool `picture_draw` (`callId`) came back with pictures, on the connection and
   * model named for pictures, recorded the moment it is known, before any file is written: how many
   * pictures came; what its last try spent (`usage`; each try before it that failed is a `picture_failed`
   * of its own, with its spend); how long the call took; the text the model wrote beside them, cleaned;
   * and its tries in all. Where they were kept follows in `picture_kept`.
   */
  | { kind: "picture_drawn"; callId: string; connection: string; model: string; pictures: number; usage: Usage; ms: number; said?: string; tries: number }
  /**
   * The pictures of a call recorded by `picture_drawn` (`callId`), once their files are written: each kept
   * (`kept`: where in the agents' view, its type, its size in bytes and, where read, in pixels, and whether
   * it goes with the reply); the pictures drawn and paid for that no file holds, where any (`unkept`: how
   * many, and why: a refusal's or an unapplied change's reason, or `failed` where the host's write threw).
   */
  | { kind: "picture_kept"; callId: string; kept: { path: string; mimeType: string; bytes: number; width?: number; height?: number; reply: boolean }[]; unkept?: { pictures: number; reason: string } }
  /**
   * A picture call's try failed (`failure`: what broke it, as a model call's is), or the call could not be
   * made (`failure`: the code of why, `DrawFailure`; `tries` 0), told just after, as `call_failed` is:
   * the provider's status and its own words where it gave any, the tries made, the retries in all, and
   * whether it is made again after `wait` milliseconds (the provider's asked-for wait `asked`). `usage`:
   * what this try spent, where it was made. The last of a call's, not made again, ends it.
   */
  | { kind: "picture_failed"; callId: string; connection?: string; model?: string; failure: CallFailureKind | DrawFailure["code"]; status?: number; said?: string; tries: number; retries: number; retried: boolean; wait?: number; asked?: number; usage?: Usage }
  /**
   * A call waits for a place (§10.11): `tool`, one of an answer's tool calls past the agent's tool
   * calls at once; `agent`, a sub-agent (`delegate`, `agent_message`) past the run's sub-agents at
   * once, on the trace of the agent that called. Told as the wait begins, and again with `ms`, how
   * long it waited, as it ends; a call stopped in line is told no end.
   */
  | { kind: "waiting"; for: "tool" | "agent"; callId: string; tool: string; ms?: number }
  /** The agent's definition names a connection that is no longer there: its call went on the default connection (`used`), with that connection's own model. */
  | { kind: "connection_stand_in"; named: string; used: string }
  /**
   * The provider refused the thinking level a call asked for (`asked`), now or within
   * `calls.effortRefusalMinutes`: the call went at the next level down its model has (`sent`, `off`
   * at the last) on that connection's model.
   */
  | { kind: "effort_lowered"; connection: string; model: string; asked: Effort; sent: Effort }
  /**
   * A warm read of an agent's request cannot be made (plan 3.2 §5.1): replayed with the one-token
   * cap a warm read has, it would not read the provider's cache as the request did (`unreplayable`:
   * a model that thinks to a budget, which its provider derives from the cap). Told once for an
   * agent's session, as its first request goes out. A warm read that is made is traced as work of
   * its own, under the handle `<agent>-warm` with the operation `warm`: one call for each read.
   */
  | { kind: "warm_unmade"; why: "unreplayable" }
  /**
   * Under `calls.cacheWarmWhen: pays`, a warm read that fell due was reckoned by pi-ai's own reckoning of whether it pays
   * (`evaluateCacheWarming`, its streaming phase: the run that sent the request is under way): made (`made`) where the
   * saving it is reckoned to bring (`savings`, US dollars: the cache's miss avoided, `missCost`, less the read's own cost,
   * `warmCost`) reaches `least` (`calls.cacheWarmMinSavingUsd`), else let go. `tokens`: the request's size it was reckoned
   * on, the provider's own count of it (`reported`) where its answer had come, else the layer's (`estimated`). A read made
   * is told as its own work's (`<agent>-warm`), before that work's records; one let go, as the agent's, and nothing is sent.
   */
  | { kind: "warm_judged"; made: boolean; tokens: number; counted: "reported" | "estimated"; warmCost: number; missCost: number; savings: number; least: number }
  /** Under `calls.cacheWarmWhen: pays`, a warm read could not be reckoned (`unpriced`: nobody knows its model's price), so it is made as it always is. Told once for an agent's session. */
  | { kind: "warm_unjudged"; why: "unpriced" }
  /**
   * A tool call began; `via` when it was reached through `tool_use`, or made by a script the agent ran
   * in code mode (`codemode`, 4.96: its `callId` is `<the codemode call's id>/c<n>`).
   */
  | { kind: "tool_started"; callId: string; tool: string; args: JsonValue; via?: "tool_use" | "codemode" }
  /** Part of a tool's answer, while it runs. */
  | { kind: "tool_update"; callId: string; tool: string; partial: ToolResult }
  /**
   * A tool's answer: whether it was clean, and whether it ended the agent's work (a question, §10.5). For a write
   * or external tool, the permission it ran under, or would have run under, Auto included (`never`:
   * refused; `confirm`: with the user's word), a call a limit or a switch kept from starting included.
   * `refused`: why a call that never ran did not (C1's note). A found tool's record is under its own name.
   */
  | {
      kind: "tool_ended";
      callId: string;
      tool: string;
      result: ToolResult;
      clean: boolean;
      endedRun: boolean;
      ms: number;
      permission?: CallPermission;
      /** For a tool that gives `lanes`: each lane's permission, in the order the tool gave the lanes. */
      permissions?: CallPermission[];
      refused?: CallRefusal;
    }
  /** A rule fired (§5.4), as it fired: its `then` comes later, in `TurnEvents.ruleFired`. */
  | { kind: "rule_fired"; firing: RuleFiring }
  /** A rule's pattern ran out of `rules.patternMs` on a text (R-55): that check counted as no match, and the rule stays in force. `length`: the text's, in characters. */
  | { kind: "rule_failed"; rule: string; path: string; why: "time"; length: number }
  /** A rule's command failed or ran out of `rules.commandTimeoutSeconds` (C5): the rule did not fire, and is unable to work, never a "no". `detail`: why, in words. */
  | { kind: "rule_failed"; rule: string; path: string; why: "command"; detail: string }
  /** A question rule's question cannot be put (§5.4, §17.2): the judging model's part is missing, off or names no `yes:`, its connection is none, or it has no model. Shown each time it would be asked, never taken as a "no". `detail`: what is missing, in words. */
  | { kind: "rule_failed"; rule: string; path: string; why: "judge"; detail: string }
  /**
   * A question rule's question was answered by the classifier named for rules' questions (`rules.classifier.*`): how
   * likely yes is (`probability`, 0 to 1), against the bar it is read by (`bar`: the rule's own `bar:`, else
   * `rules.classifier.bar`), and whether the rule fired, at or above it. Told as the classifier's work's, after its call.
   */
  | { kind: "rule_classified"; rule: string; path: string; probability: number; bar: number; fired: boolean }
  /** A question rule's question could not be answered by the classifier named for it (`failure`), so it is put to the judging model as it is with none named, which follows. Told as the asking agent's, once for each question. */
  | { kind: "rule_unclassified"; rule: string; path: string; failure: ClassifyFailure }
  /**
   * A rule's moment came and its condition held, but its command did not run (C5): it waits for the
   * owner to switch it on from the host's command line, by the name `thing` gives (`rpe allow
   * <name>` on RPE), or he switched it off. The rule did not fire. Once in a run for each rule.
   */
  | { kind: "rule_waiting"; rule: string; path: string; thing: Switchable; state: Exclude<SwitchState, "on"> }
  /**
   * A hook ran (§5.4 "Hooks", C2): which, at which moment, what it did, and how long it took; for a
   * tool's moments, the call (`callId`); `text`: its reason where it blocked, failed or timed out, or
   * what it added. The record's agent is the one it ran for.
   */
  | { kind: "hook"; hook: string; on: HookEvent; outcome: "ok" | "added" | "changed" | "blocked" | "failed" | "timed-out"; ms: number; callId?: string; text?: string }
  /** A Confirm question (§6.8), after the host took it. `question` is `ApprovalAsk.id`, the same at each re-telling after a restart and on the answer; absent on older records. */
  | { kind: "approval_asked"; callId: string; tool: string; lane: string; question?: string }
  | { kind: "approval_answered"; callId: string; tool: string; lane: string; question?: string; answer: ApprovalAnswer }
  /**
   * Prompt notices of this turn (§4.8). `pictures`: each message of the prompt, by its place, that
   * held pictures the agent's request could not carry (a system or assistant message carries text
   * alone), with how many; the host words what the agent is told of them, if anything.
   */
  | { kind: "prompt_notices"; notices: PromptNotice[]; pictures?: { message: number; count: number }[] }
  /** An agent's `todo` list as it now stands (§6.8). */
  | { kind: "todo"; items: TodoItem[] }
  /**
   * A workflow (§ "A workflow, as a file"): one the agent chose with the `workflow` tool, and each phase of it the agent
   * entered, which it marks itself (`by: "chosen"`); or one the briefing was handed whole for a situation of the turn
   * (`by: "situation"`). Code runs no step of a workflow: this says what the agent chose and marked.
   */
  | {
      kind: "workflow";
      /** The workflow, by name. */
      workflow: string;
      /** The agent chose it with `workflow` (and, with `phase`, entered that phase); or the briefing was handed it for a situation. */
      by: "chosen" | "situation";
      phase?: string;
      /** For `by: "situation"`: the situations of the turn that hold it. */
      situations?: string[];
      /** For a phase: the skills it gave whole. */
      skills?: string[];
    }
  /** A limit was reached (§10.11). */
  | { kind: "limit"; hit: LimitHit }
  /** The owner held the run (§14, C-19): this agent waits, before its call number `call`'s request, until the run is let go. */
  | { kind: "paused"; call: number }
  /** The run was let go: this agent's call number `call` goes out, after `ms` of waiting. */
  | { kind: "resumed"; call: number; ms: number }
  /** The owner said something to the run's main agent (§14): it hears `text` at call number `call`, as his words. */
  | { kind: "said"; call: number; text: string }
  /** The reply was released (§10.7). */
  | { kind: "released"; release: Release }
  /** A part of the reply went out to the player (`reply_release` with `through` or final release, 4.48 (c)). */
  | { kind: "part_released"; part: string; order: number; text: string; beats?: string[]; by?: AgentRef; final: boolean }
  /**
   * A part of the turn's reply draft changed (RPH 1.2.1.3.05): `part`, its name, at its place
   * `order` (from 1); `written` by the writer for the first time, `rewritten` by it in its place, or
   * `edited` by `reply_edit`. `by` wrote or changed it, under the call `callId` (`write_reply`, the
   * `agent_message` whose stretch wrote it, or `reply_edit`). `length`: the part's length after, in
   * UTF-16 code units. `file`: the file of the turn's folder that holds it whole, in the agents' view.
   */
  | { kind: "reply_part"; part: string; order: number; op: "written" | "rewritten" | "edited"; by: AgentRef; callId: string; length: number; file?: string }
  /**
   * The turn went quiet and the chat's progress file has no line to send (§10.7, READINGS R-124):
   * nothing keeps it alive, so its limit on wall time was held at `time` milliseconds, under the ten
   * minutes after which the chat application ends a generation that shows nothing. Once in a turn.
   */
  | { kind: "progress_missing"; time: number }
  /**
   * A run was compacted (§11, S-9): `session`, the session of the run compacted (a lead's scene, a
   * sub-agent's or a job's own); why (`would-not-fit`, a call would not fit its model's window less
   * the reserve; `background`, a summary started ahead of the threshold landed; `refused`, the
   * provider refused one as too long; `asked`, the host asked; `fold`, the records mode's records
   * passed their size); what it summarized (`turns`, the session's earlier turns, with how many of
   * the newest it kept as they were; `run`, the run's own older calls); and the request's size as
   * counted before and after, in tokens.
   */
  | { kind: "compacted"; session: string; reason: "would-not-fit" | "background" | "refused" | "asked" | "fold"; of: "turns" | "run"; before: number; after: number; keptTurns?: number }
  /**
   * A background compaction finished its summary, but the conversation moved on before the summary
   * could be placed (a reset or a newer compaction passed its cut), so it was dropped stale.
   */
  | { kind: "compaction_unplaced"; session: string; reason: "background"; of: "turns" | "run"; before: number }
  /**
   * What an agent did to its own window: let things go (`let_go`), put its own note in their place
   * (`note`), brought them back whole (`restore`), or went on in a fresh window with what it kept
   * (`handoff`); or what its window did of itself: an item handed again because its text changed put
   * its newer copy in the place of the one before, which left the window (`replaced`, the copy that
   * left), or a request that would not fit its model, or was refused as too long, had its largest
   * answers turned into their lines, the largest first (`rescued`). Each thing by its id in the
   * window's ledger, with its size; what the change spares on each later call, and what it costs
   * once, in tokens.
   */
  | { kind: "window"; action: "let_go" | "note" | "restore" | "handoff" | "replaced" | "rescued"; items: WindowItem[]; sparedTokens: number; costTokens: number }
  /**
   * A session opened, closed, forked from another (`from`, the session it was forked from), or opened
   * again: by the owner's undo of his own close (`by`), or because the turn that closed it left the
   * path (§11). `turn`: the turn whose work the change is, or that left or was shown again; `by`: the
   * change was the owner's own press (S-3, S-4). `unreadable`: its file could not be read, `reason`
   * saying why (§17.2: failure is allowed, and visible). `key`: a standing session's key, where it is one.
   */
  | { kind: "session"; session: string; change: "opened" | "closed" | "forked" | "reopened" | "unreadable"; from?: string; turn?: string; by?: "user"; reason?: string; key?: string }
  /**
   * A session's database could not be opened for this run, which runs with nothing of it kept there,
   * or, for a standing session's stretch, could not begin (`SeatUnkept`: the code and its data). Told
   * once for each such run, on its trace; for a stretch, on the trace of the run that woke it. An
   * earlier build's database of one of the chat's root sessions that the open of the chat's database
   * could not carry (`seat_uncarried`; `session`, that root) is told once for each such open, by the
   * first turn, job or talk run after it.
   * `turn`: the turn the run is, where it is one; `key`: a standing session's key, where it is one.
   */
  | ({ kind: "session"; session: string; change: "unkept"; turn?: string; key?: string } & SeatUnkept)
  /**
   * The open of the chat's database carries an earlier build's databases of its root sessions into it
   * (task 4.112), told at each root from the carry's start to its end (`CarryProgress`): on the chat's
   * own record, a run of its own with no agent; and on the trace of each turn or job that waits on it
   * (before its `run_started`, which waits for the chat's database), and of a talk's first run after
   * it.
   */
  | ({ kind: "carry" } & CarryProgress)
  /** A job's state changed (§13.5). */
  | { kind: "job"; job: JobView }
  /** An agent's run ended. */
  | { kind: "agent_ended"; status: AgentStatus; limit?: LimitHit; usage: Usage }
  /** A standing session's stretch began, on the record of its agent; the items it took follow as `heard`. */
  | { kind: "stretch_began"; stretch: StretchBegan }
  /**
   * Words said, on the speaker's record (no agent for the owner's, `from: "owner"`): `to`, a session's
   * or a lead's key, or a shared window's name (`window`). `callId`: the call that said them.
   */
  | { kind: "spoke"; to: string; window?: true; text: string; attach?: string[]; wait: boolean; wake: boolean; urgent: boolean; callId?: string; from?: "owner" }
  /**
   * One item taken by the hearing session, with its words: at its stretch's start, at a request
   * (urgent words), or by `listen`. `from`: the speaker, a session's or a lead's key, a helper's
   * handle, or `owner`; `window`: the window it was said into.
   */
  | { kind: "heard"; item: string; from: string; text: string; wake: boolean; urgent: boolean; window?: string; taken: "start" | "request" | "listen" }
  /**
   * A shared window changed, on the record of the agent that changed it; `by: "owner"` for the
   * user's words said into it (`LiveApi.tell`), on a record of the host's word. `file`: where a turn's
   * window keeps the part's newest text.
   */
  | { kind: "window_changed"; window: string; life: "turn" | "scene" | "chat"; op: "made" | "opened" | "closed" | "wrote" | "edited" | "locked" | "amended" | "said" | "members"; part?: string; version?: number; reason?: string; length?: number; file?: string; members?: { added?: { who: string; as: "owner" | "writer" | "reader" }[]; removed?: string[] }; by?: "owner"; callId?: string }
  /** Every piece of work tagged with `turn` (the lead's close, woken standing sessions, and work owed) has ended. */
  | { kind: "turn_settled"; turn: string }
  /** The run ended. */
  | { kind: "run_ended"; outcome: RunOutcome };

/** Every kind of event. */
export type TraceKind = TraceEvent["kind"];

/** §5.1. Keep the .13 mirrored union stable until both writers switch together. */
export type ControlEvent =
  | { kind: "player_answered"; call: Id; text: string }
  | { kind: "tried_again"; call: number; how: "now" | "again" }
  | { kind: "runs_on"; call: number; connection?: string; model?: string; effort?: Effort };

/** Null is reserved for old rows without a proven invocation or result. Only
 * publish allowlisted fields. Never spread a host ToolResult into a trace. */
type PublicResult = Omit<ToolResult, "sources" | "receipts"> & { sources?: never; receipts?: never };
type ToolEvent = Extract<TraceEvent, { kind: "tool_started" | "tool_update" | "tool_ended" }>;
export type StockTraceEvent = Exclude<TraceEvent, ToolEvent> | ControlEvent
  | { kind: "rule_fired"; firing: null }
  | (Extract<ToolEvent, { kind: "tool_started" }> & { invocation: Id | null })
  | (Extract<ToolEvent, { kind: "tool_update" }> & { invocation: Id | null; partial: PublicResult })
  | (Extract<ToolEvent, { kind: "tool_ended" }> & { invocation: Id | null; result: PublicResult; resultRef: Ref | null });
export type StockTraceKind = StockTraceEvent["kind"];
export type StockTraceRecord = Omit<TraceRecord, "event"> & {
  event: StockTraceEvent;
  path: ScopeRef;
  generation: Id;
  attempt?: number;
  work?: WorkRef;
  sources?: Ref[];
  revision?: Revision;
};

/** Offsets are independent UTF-16 positions. Absent fields consume no offset. */
export type StreamPiece = Pick<TraceDelta, "run" | "agent" | "call" | "at" | "key"> & {
  scope: RunScope;
  path: ScopeRef;
  generation: Id;
  attempt: number;
  fromSeq: number;
  toSeq: number;
} & (
  | { text: string; textAt: number; thinking?: never; thinkingAt?: never }
  | { thinking: string; thinkingAt: number; text?: never; textAt?: never }
  | { text: string; textAt: number; thinking: string; thinkingAt: number }
);

/**
 * How far the carry of a chat's earlier databases is: `root`, the root session it carries now (at its
 * end, the last it carried), `bytes`, the size of that root's earlier database, and `done` of the
 * `of` roots it carries in all carried (or found uncarriable).
 */
export interface CarryProgress {
  root: string;
  of: number;
  done: number;
  bytes: number;
}

/** An event with who did it and where. */
export interface TraceRecord {
  /** Its number within its run, from 1, with no gap. */
  seq: number;
  /** The run's own id, made by the harness's `ids` when the run starts: each run of a turn (its first, a continue, a "Settle now"), a job's, a talk's. Never the turn's id; the turn is in `scope`. */
  run: string;
  scope: RunScope;
  at: number;
  /**
   * The agent it is about; for a run's own events, the agent the run started with. Absent for a
   * record of the host's word outside any agent's work (a session opened, closed, forked or opened
   * again by a call of the sessions API): a run of its own, numbered 1 (S-1).
   */
  agent?: AgentRef;
  /** For a sub-agent or a job: the agent, run and tool call that started it, so the live view shows the tree (§13.4). */
  parent?: { agent: string; run: string; call: string };
  event: TraceEvent;
}

/** Text of a model call as it streams, for the live view only: what arrived since the last piece. Never numbered; the call's `call_ended` holds the whole. */
export interface TraceDelta {
  run: string;
  agent: string;
  call: number;
  text?: string;
  thinking?: string;
  at: number;
  /** The `key` of the agent whose piece it is, where it has one (`AgentRef.key`). */
  key?: string;
}

export interface TracePort {
  /** Paired host sinks replace legacy delivery for the same records once qualified. */
  record?(record: StockTraceRecord): void;
  stream?(piece: StreamPiece): void;
  /** One event, in order. Never answered; the host keeps it. */
  event(record: TraceRecord): void;
  /** A piece of streaming text, in order, before its call's `call_ended`. The host may show it and drop it. */
  delta(delta: TraceDelta): void;
  /** Resolves once every event given so far is kept. */
  flush(): Promise<void>;
}
