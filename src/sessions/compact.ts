// What a compaction summarizes and writes, for any agent's run (§11, 4.86): Pi Durable's
// `CompactionTask` drives threshold, background, and overflow compaction on every agent's
// conversation through RPH's `beforeCompact` hook. At a lead's turn start, when the host asked
// for a compaction, records mode passed its fold size, or the first call would not fit, earlier
// turns are compacted before the turn's briefing is written. Nothing is compacted before a call
// would not fit (§10.2) unless background compaction is enabled (`compaction.backgroundTokens > 0`).
// The moment before compaction comes first, where a rule names the agent (running on a fork of the
// agent's conversation when compacting mid-run, memoized across restarts); then the session's
// earlier turns are summarized, for a lead; then, when work still needs compacting, the run's own
// older calls and results are summarized from the compaction part, laid out by the carried part,
// by calls of the agent's model in sessions of their own, in pieces where the material is more than
// one call takes (each piece memoized across restarts). Run-level `compacted` trace and session
// entries are emitted at the first request actually carrying Pi's summary entry (`Q11`), and a
// background compaction dropped stale emits `compaction_unplaced` (`Q5`).
import type { Message } from "@earendil-works/pi-ai";
import type { AgentRef, JsonObject, Log, SentItem, TraceEvent } from "../contract";
import { agentJson, type Hooks, scopeJson } from "../external/hooks";
import type { Fields, RuleRun, TemplatePart } from "../files/api";
import { type AgentOutcome, AgentRunner, type Budget, type CallTerms, type KeepRequest, madeAs, type RunnerOptions, type RunnerTexts, type RunTrace, type Work } from "../loop";
import type { BeforeCompactDecision, BeforeCompactInput, CompactionMemo, CompactionTerms, WorkMaker } from "../loop/types";
import type { AgentModel } from "../model/source";
import { messageText, promptTokens, tokensOf } from "../model/tokens";
import { ratioOn } from "../model/ratio";
import { joined } from "../agents/attachments";
import { nextPiece } from "./carry";

/** Why a compaction was made (S-9). */
export type CompactReason = Extract<TraceEvent, { kind: "compacted" }>["reason"];

/** What a compaction's entry keeps beside its summary, for the Sessions page: why, and the request's size as counted before and after. */
export interface CompactFacts {
  id?: string;
  entryId?: number;
  reason: CompactReason;
  before: number;
  after: number;
}

/** How a compaction's material is laid out for its call by the carried part: the summary so far, and the turns (or the run's own work) it is to stand for. */
export type MaterialFields = (summary: string | undefined, turns: readonly JsonObject[]) => Fields | undefined;

/** Summarizes material through the compaction part: its summary, or undefined when none could be written. */
export type Summarize = (fields: MaterialFields, summary: string | undefined, turns: readonly JsonObject[]) => Promise<string | undefined>;

/** A lead's session's earlier turns (§11): what its carried block summarizes. */
export interface EarlierTurns {
  /** At the run's first call, why it compacts though the call would fit: the host asked, or the records mode's records passed their size. */
  starting(): "asked" | "fold" | undefined;
  /** Whether earlier turns are left to summarize. */
  left(): boolean;
  /**
   * Summarizes them and writes the summary as the turn's: the carried block as it then stands, the
   * message of the run's fixed context it stands in place of, and how many turns it keeps as they
   * were.
   */
  compact(summarize: Summarize, facts: { reason: CompactReason; before: number }): Promise<{ replaces: Message; message: Message; keptTurns: number } | undefined>;
}

/** Compaction settings passed to `RunCompactor` and `TeamDeps.compaction`. */
export interface CompactionSettingsTerms extends CompactionTerms {
  saveCalls: number;
}

/** Effective `keepRecentTokens` for a model's window, bounded by `keepRecentShare` of `(window - reserveTokens)` (`Q6`). */
export function keepRecentFor(window: number | undefined, terms: Pick<CompactionTerms, "reserveTokens" | "keepRecentTokens" | "keepRecentShare">): number {
  const base = Math.max(0, Math.floor(terms.keepRecentTokens));
  if (window === undefined || window <= 0) return base;
  const room = Math.max(0, window - terms.reserveTokens);
  return Math.max(0, Math.floor(Math.min(base, room * terms.keepRecentShare)));
}

/** Context snapshot handed to a save call before compaction. */
export interface SaveContext {
  fixed: readonly Message[];
  work: readonly Message[];
  /** Fork the parent conversation at its newest entry for a mid-run save call (`Q10`). */
  forkSave?: () => Promise<WorkMaker | undefined>;
  /** `net_before` text laid before a net compaction (`4.51 (e)`), giving the session a save call even when no `before-compaction` rule exists. */
  netBefore?: string;
}

export interface RunCompactorDeps {
  /** The agent whose run is compacted. */
  agent: AgentRef;
  trace: RunTrace;
  /** The agent's model, which its summary calls are made on too. */
  model: AgentModel;
  connection: string;
  /** The session of the run compacted, which the trace's record names. */
  session: string;
  terms: CallTerms;
  texts: RunnerTexts;
  budget?: Budget;
  /** `compaction.*` settings as the run read them. */
  settings: CompactionTerms;
  /** The compaction part and the carried part, as they stand. */
  parts(): Promise<{ compaction: TemplatePart | undefined; carried: TemplatePart | undefined }>;
  ids(): string;
  log: Log;
  /** A summary call's own session ended: what pi keeps for it is let go. */
  ended(session: string): void;
  keep?(agent: AgentRef): KeepRequest | undefined;
  /** The loop a summary call runs on: a conversation of its own on the run's seat (`TeamLoops.own`). */
  loop(agent: AgentRef): Promise<WorkMaker>;
  /** A call of the compaction's own began: it stops with the run, and is forgotten once it ends. */
  track(entry: { runner: AgentRunner; work: Work }): () => void;
  /** Whether the run has stopped, beside each request's own signal. */
  stopped?(): boolean;
  /** The moment before compaction (§11 l.1375): the rules due for this agent, and its save call on its context as it stands. None: no such moment. */
  before?(ctx: SaveContext): Promise<void>;
  /** The session's earlier turns, for a lead. */
  earlier?: EarlierTurns;
  /** Where a summary of the run's own older calls is kept as the run's: the agent's session file. */
  written?(summary: string, facts: CompactFacts): void;
  /** His hooks, asked before each compaction's summary; none asks none. */
  hooks?: Hooks;
}

/** What an agent's save call at the moment before compaction is made with. */
export interface SaveDeps {
  /** The agent's own runner's options: the save call is its call, on its model, tools, gate and session, on a loop of its own or a fork. */
  options: Omit<RunnerOptions, "loop">;
  rules: RuleRun;
  /** `compaction.saveCalls`: the calls the rule gives, bounded by the definition's own where that is less. */
  saveCalls: number;
  /** What keeps the save call's requests (`.save-<n>.json`). */
  keep?: KeepRequest;
  track(entry: { runner: AgentRunner; work: Work }): () => void;
  stopped(): boolean;
  /** What its start record names it was handed, by name, and each with its size and who chose it. */
  given?: string[];
  sent?: SentItem[];
  /** The loop the save call runs on when no fork is available (e.g. turn-start compaction before the conversation exists). */
  loop(agent: AgentRef): Promise<WorkMaker>;
}

/**
 * The moment before compaction (§11 l.1375) for one agent: the rules due for it give it a call with
 * their text, on a fork of its conversation at its newest entry (or its fixed context at turn start),
 * so it can save what it wants kept; its last call's tools run, and nothing after them. Whatever
 * that call came to, the compaction goes ahead: a refused or failed save call is in the trace.
 */
export async function saveBeforeCompaction(ctx: SaveContext, d: SaveDeps): Promise<void> {
  const { options } = d;
  const due = await d.rules.beforeCompaction(options.agent);
  const netBefore = ctx.netBefore?.trim() ?? "";
  if ((due.length === 0 && netBefore === "") || d.stopped()) return;
  for (const fired of due) options.trace.event(options.agent, undefined, { kind: "rule_fired", firing: { ...fired.firing, agent: options.agent, action: "call" } });
  const { channel: _channel, point: _point, compaction: _compaction, net: _net, runEnd: _runEnd, questions: _questions, opening: origOpening, keep: _keep, ...own } = options;
  const forked = await ctx.forkSave?.();
  const loop = forked ?? (await d.loop(options.agent));
  const saveCalls = netBefore !== "" ? Math.max(1, d.saveCalls) : d.saveCalls;
  const saver = new AgentRunner({
    ...own,
    // Share the parent's cache session so the provider serves the cached front to the save fork (`Q10`).
    cacheSession: options.cacheSession ?? options.session,
    ...(origOpening !== undefined ? { opening: { first: origOpening.first, baseline: origOpening.baseline, ...(origOpening.notices !== undefined ? { notices: origOpening.notices } : {}) } } : {}),
    // On a fork, the conversation already holds the parent's entries (`fixed + work`), so fixed context alone matches `Seat.laid`.
    context: forked !== undefined ? [...ctx.fixed] : [...ctx.fixed, ...ctx.work],
    limits: { ...options.limits, calls: Math.min(saveCalls, options.limits?.calls ?? saveCalls) },
    stream: d.rules.stream(options.agent),
    ...(d.keep !== undefined ? { keep: d.keep } : {}),
    loop,
    // Its calls are the save before a compaction, whatever the agent's own are for; never compacted itself (`Q9`).
    operation: "save",
  });
  if (d.stopped()) return;
  const parts = [...(netBefore !== "" ? [netBefore] : []), ...due.map((fired) => fired.text.trimEnd()).filter((line) => line.trim() !== "")];
  const text = parts.join("\n\n");
  const work = saver.start({ messages: [madeAs({ role: "user", content: text, timestamp: options.trace.clock.now() }, "rule")] }, { ...(d.given !== undefined ? { given: d.given } : {}), ...(d.sent !== undefined ? { sent: d.sent } : {}) });
  const untrack = d.track({ runner: saver, work });
  try {
    await work.done;
  } finally {
    untrack();
  }
}

/** Messages' tokens, by the one count: pi-ai's estimate at `ratio`, each picture at `pictureTokens`. */
function weigh(messages: readonly Message[], ratio: number, pictureTokens: number): number {
  return promptTokens(messages as Message[], ratio, pictureTokens);
}

function textOf(message: Message): string {
  return messageText(message as Message).trim();
}

/**
 * The run's own work as the carried part lays it out (`run`): what the agent wrote, each call with
 * what came back, and what it was told between them, in order.
 */
export function workItems(messages: readonly Message[]): JsonObject[] {
  const results = new Map<string, Message & { role: "toolResult" }>();
  for (const message of messages as readonly Message[]) if (message.role === "toolResult") results.set(message.toolCallId, message);
  return (messages as readonly Message[]).flatMap((message): JsonObject[] => {
    if (message.role === "user") {
      const text = textOf(message);
      return text === "" ? [] : [{ heard: text }];
    }
    if (message.role !== "assistant") return [];
    const said = message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("").trim();
    const items: JsonObject[] = said === "" ? [] : [{ said }];
    for (const part of message.content) {
      if (part.type !== "toolCall") continue;
      const call: JsonObject = { tool: part.name, args: JSON.stringify(part.arguments) };
      const result = results.get(part.id);
      if (result !== undefined) call["result"] = textOf(result);
      if (result?.isError === true) call["error"] = true;
      items.push({ call });
    }
    return items;
  });
}

/** What a summarizer makes its calls with: the agent's own model, connection and terms, each call in a session of its own; and his hooks, asked before each summary. */
export type SummarizerDeps = Pick<RunCompactorDeps, "agent" | "trace" | "model" | "connection" | "terms" | "texts" | "budget" | "ids" | "log" | "ended" | "keep" | "loop" | "track" | "stopped" | "hooks">;

/** One summary to make: why, the parts as they stand, its material laid out by `layout` (`summary` the one it follows, `turns` what it stands for), and the room a call of it has. */
export interface SummaryAsk {
  reason: CompactReason;
  parts: { compaction: TemplatePart | undefined; carried: TemplatePart | undefined };
  layout: MaterialFields;
  summary: string | undefined;
  turns: readonly JsonObject[];
  /** The model's window less the reserve: what one call of it may be sent. */
  fits: number;
  /** The request the summary is made for: its stop ends the summary's calls. */
  signal?: AbortSignal;
  /** Durable task-scoped memo so restarts resume piece summaries without repeating completed pieces (`Q12`). */
  memo?: CompactionMemo;
}

/** The run's own work as a summary's material, laid out by the carried part's `run`: its calls and results as `workItems` lays them, after `prior`, a summary of its own written before, which it follows. What the run was started with is not in `work`: it is laid again as it is. */
export function runMaterial(work: readonly Message[], prior: string | undefined): Pick<SummaryAsk, "layout" | "summary" | "turns"> {
  return { layout: (before, turns) => ({ run: true, compacting: true, ...(before !== undefined ? { summary: before } : {}), turns: [...turns] }), summary: prior, turns: [{ items: workItems(work) }] };
}

/**
 * The summaries of an agent's compactions (§11): his hooks asked first, then the compaction part's
 * instructions with the material the carried part lays out, on the agent's own model and connection,
 * one call, or one a piece, oldest first, where the material is more than one call takes.
 */
export class Summarizer {
  readonly #d: SummarizerDeps;

  constructor(deps: SummarizerDeps) {
    this.#d = deps;
  }

  #stopped(signal: AbortSignal | undefined): boolean {
    return this.#d.stopped?.() === true || signal?.aborted === true;
  }

  /** The characters to a token its agent is counted at: as its runner counts it now (`RunTrace.ratioOf`), after a fallback or under a stand-in too; before its first call, its connection's. */
  ratio(): number {
    return this.#d.trace.ratioOf(this.#d.agent.id) ?? ratioOn(this.#d.terms, this.#d.connection);
  }

  /** A summary of `ask`'s material, or undefined when none was written: a hook blocked it, the run stopped, or a call gave none. */
  async summarize(ask: SummaryAsk): Promise<string | undefined> {
    const d = this.#d;
    // His before-compaction hooks, with what is about to be summarized: a block keeps the carried block as it is; `summary` replaces the one written; what they add goes after it.
    const hooked = await d.hooks?.run("before-compaction", { scope: scopeJson(d.trace.scope), agent: agentJson(d.agent), reason: ask.reason, ...(ask.summary !== undefined ? { summary: ask.summary } : {}), turns: [...ask.turns] }, { agent: d.agent }, ask.signal);
    if (hooked?.blocked !== undefined) return undefined;
    const made = hooked?.summary ?? (await this.#pieces(ask));
    return made === undefined || hooked === undefined || hooked.added.length === 0 ? made : joined([made, ...hooked.added]);
  }

  /**
   * Summarizes material from the compaction part: one call, or, where the material is more than the
   * model's window less the reserve takes, one a piece, oldest first, each piece's summary handed to
   * the next as the summary its material follows. When `ask.memo` is present, each completed piece
   * is memoized by index so a restart resumes at the next unfinished piece (`Q12`).
   */
  async #pieces(ask: SummaryAsk): Promise<string | undefined> {
    const d = this.#d;
    const ratio = this.ratio();
    const instructions = ask.parts.compaction?.render().text.trim() ?? "";
    if (instructions === "" || ask.turns.length === 0) {
      d.log.warn("Nothing can be summarized: the compaction part, or what it would summarize, is empty. The run goes on as it is.", { agent: d.agent.id });
      return undefined;
    }
    const laid = (before: string | undefined, piece: readonly JsonObject[]): string => {
      const fields = ask.layout(before, piece);
      return fields === undefined ? "" : (ask.parts.carried?.render(fields).text.trim() ?? "");
    };
    let written = ask.summary;
    let left: readonly JsonObject[] = ask.turns;
    let index = 0;
    while (left.length > 0) {
      const { piece, rest } = nextPiece(left, ask.fits, (some) => tokensOf(instructions, ratio) + tokensOf(laid(written, some), ratio));
      const memoKey = `rph.compact.piece.${index}`;
      const cached = await ask.memo?.get<string>(memoKey);
      let next: string | undefined;
      if (typeof cached === "string" && cached !== "") {
        next = cached;
      } else {
        next = await this.#call(instructions, laid(written, piece), ask.signal);
        if (next === undefined) return undefined;
        await ask.memo?.set(memoKey, next);
      }
      written = next;
      left = rest;
      index += 1;
    }
    return written;
  }

  /**
   * One summary call: the compaction part's instructions, and one piece of what is summarized, in a
   * session of its own for the call, let go when it ends, so it never takes the agent's cached front
   * or thread (§10.2). Its summary, or undefined when the run stopped or the call gave none, which the
   * log is told.
   */
  async #call(instructions: string, material: string, signal: AbortSignal | undefined): Promise<string | undefined> {
    const d = this.#d;
    if (this.#stopped(signal)) return undefined;
    const session = d.ids();
    const summarizing: AgentRef = { id: d.ids(), definition: d.agent.definition, ...(d.agent.job !== undefined ? { job: d.agent.job } : {}) };
    const keep = d.keep?.(summarizing);
    const loop = await d.loop(summarizing);
    const runner = new AgentRunner({
      agent: summarizing,
      trace: d.trace,
      model: d.model.model,
      streamFn: d.model.streamFn,
      ...(d.model.next !== undefined ? { next: d.model.next } : {}),
      connection: d.connection,
      session,
      thinkingLevel: d.model.thinkingLevel,
      terms: d.terms,
      instructions,
      texts: d.texts,
      ...(d.budget !== undefined ? { turn: d.budget } : {}),
      ...(keep !== undefined ? { keep } : {}),
      loop,
      // Summary calls are never compacted (`Q9`).
      operation: "compaction",
    });
    const work = runner.start({ messages: [{ role: "user", content: material, timestamp: d.trace.clock.now() }] });
    const untrack = d.track({ runner, work });
    let outcome: AgentOutcome;
    try {
      outcome = await work.done;
    } finally {
      untrack();
      d.ended(session);
    }
    if (this.#stopped(signal)) return undefined;
    const summary = outcome.status === "done" ? outcome.text.trim() : "";
    if (summary !== "") return summary;
    d.log.warn("A compaction's summary could not be written; the run goes on as it is.", { agent: d.agent.id, status: outcome.status, ...(outcome.error !== undefined ? { error: outcome.error } : {}) });
    return undefined;
  }
}

/**
 * Compaction for one agent's run on Pi Durable's `CompactionTask` (`4.86`): handles `beforeCompact`
 * (save fork, earlier turns, `Summarizer`, and `P2` model messages with fixed start re-laid),
 * turn-start and Call-1 overflow earlier-turns compaction, and trace/session reporting (`Q11`, `Q5`).
 */
export class RunCompactor {
  readonly #d: RunCompactorDeps;
  readonly #summarizer: Summarizer;

  constructor(deps: RunCompactorDeps) {
    this.#d = deps;
    this.#summarizer = new Summarizer(deps);
  }

  get terms(): CompactionTerms {
    return this.#d.settings;
  }

  get earlier(): EarlierTurns | undefined {
    return this.#d.earlier;
  }

  #stopped(signal: AbortSignal | undefined): boolean {
    return this.#d.stopped?.() === true || signal?.aborted === true;
  }

  /** Emits the `compacted` trace event (`Q11`: called for runs at the first request carrying Pi's summary entry). */
  report(of: "turns" | "run", reason: CompactReason, before: number, after: number, keptTurns?: number): void {
    this.#d.trace.event(this.#d.agent, undefined, { kind: "compacted", session: this.#d.session, reason, of, before, after, ...(keptTurns !== undefined ? { keptTurns } : {}) });
  }

  /** Records a run compaction's facts onto Pi's session record (`4.86` Commit 8 / `4.90`). */
  written(summary: string, facts: CompactFacts): void {
    this.#d.written?.(summary, facts);
  }

  /** Emits `compaction_unplaced` when a background compaction is dropped stale without being placed (`Q5`). */
  unplaced(of: "turns" | "run", reason: "background", before: number): void {
    this.#d.trace.event(this.#d.agent, undefined, { kind: "compaction_unplaced", session: this.#d.session, reason, of, before });
  }

  /**
   * Turn-start earlier-turns compaction for a lead before `writeBriefing`: runs when the host asked
   * for compaction, records mode passed its fold size, or the first call would not fit.
   */
  async compactStart(params: { messages: readonly Message[]; tokens: number; window?: number; signal?: AbortSignal }): Promise<{ replaces: Message; message: Message } | undefined> {
    const d = this.#d;
    const earlier = d.earlier;
    if (earlier?.left() !== true || this.#stopped(params.signal)) return undefined;
    const window = params.window ?? 0;
    const fits = window > 0 ? window - d.settings.reserveTokens : Number.POSITIVE_INFINITY;
    const tight = params.tokens > fits;
    const start = earlier.starting();
    if (!tight && start === undefined) return undefined;
    const reason: CompactReason = tight ? "would-not-fit" : start!;
    const parts = await d.parts();
    if ((parts.compaction?.render().text.trim() ?? "") === "") {
      d.log.warn("Nothing can be summarized: the compaction part is empty or missing. The run goes on as it is.", { ...(d.trace.scope.turn !== undefined ? { turn: d.trace.scope.turn } : {}), run: d.trace.run, agent: d.agent.id, tokens: params.tokens, ...(window > 0 ? { window, reserve: d.settings.reserveTokens } : {}) });
      return undefined;
    }
    await d.before?.({ fixed: params.messages, work: [] });
    if (this.#stopped(params.signal)) return undefined;
    const ratio = this.#summarizer.ratio();
    const pictures = d.terms.pictureTokens;
    const summarize: Summarize = (layout, summary, turns) => this.#summarizer.summarize({ reason, parts, layout, summary, turns, fits, ...(params.signal !== undefined ? { signal: params.signal } : {}) });
    const done = await earlier.compact(summarize, { reason, before: params.tokens });
    if (done === undefined) return undefined;
    const after = params.tokens + weigh([done.message], ratio, pictures) - weigh([done.replaces], ratio, pictures);
    this.report("turns", reason, params.tokens, after, done.keptTurns);
    return { replaces: done.replaces, message: done.message };
  }

  /**
   * Earlier-turns compaction on a Call 1 provider overflow (`selectCut` has no run work to cut yet):
   * runs after Pi's `delayMs` sleep at the gate before the retry request.
   */
  async compactEarlier(params: { fixed: readonly Message[]; work: readonly Message[]; tokens: number; window?: number; forkSave?: () => Promise<WorkMaker | undefined>; signal?: AbortSignal }): Promise<{ replaces: Message; message: Message } | undefined> {
    const d = this.#d;
    const earlier = d.earlier;
    if (earlier?.left() !== true || this.#stopped(params.signal)) return undefined;
    const window = params.window ?? 0;
    const fits = window > 0 ? window - d.settings.reserveTokens : Number.POSITIVE_INFINITY;
    const parts = await d.parts();
    if ((parts.compaction?.render().text.trim() ?? "") === "") {
      d.log.warn("Nothing can be summarized: the compaction part is empty or missing. The run goes on as it is.", { ...(d.trace.scope.turn !== undefined ? { turn: d.trace.scope.turn } : {}), run: d.trace.run, agent: d.agent.id, tokens: params.tokens, ...(window > 0 ? { window, reserve: d.settings.reserveTokens } : {}) });
      return undefined;
    }
    await d.before?.({ fixed: params.fixed, work: params.work, ...(params.forkSave !== undefined ? { forkSave: params.forkSave } : {}) });
    if (this.#stopped(params.signal)) return undefined;
    const ratio = this.#summarizer.ratio();
    const pictures = d.terms.pictureTokens;
    const summarize: Summarize = (layout, summary, turns) => this.#summarizer.summarize({ reason: "refused", parts, layout, summary, turns, fits, ...(params.signal !== undefined ? { signal: params.signal } : {}) });
    const done = await earlier.compact(summarize, { reason: "refused", before: params.tokens });
    if (done === undefined) return undefined;
    const after = params.tokens + weigh([done.message], ratio, pictures) - weigh([done.replaces], ratio, pictures);
    this.report("turns", "refused", params.tokens, after, done.keptTurns);
    return { replaces: done.replaces, message: done.message };
  }

  /**
   * Pi Durable's `CompactionTask.beforeCompact` handler: runs fork-based save (memoized), earlier
   * turns (for a lead, memoized), and `Summarizer` (per-piece memoized), returning `P2` model
   * messages `[...start, carriedRun(summary)]` or `{ kind: "decline" }` (never `undefined`, so
   * Pi's built-in `PI_WORDS` summarizer never runs).
   */
  async beforeCompact(input: BeforeCompactInput): Promise<BeforeCompactDecision> {
    const d = this.#d;
    if (this.#stopped(input.signal)) return { kind: "decline" };
    const window = input.window ?? 0;
    const fits = window > 0 ? window - d.settings.reserveTokens : Number.POSITIVE_INFINITY;
    const hasEarlier = input.blocking && d.earlier?.left() === true;
    const hasWork = input.work.length > 0;
    const fields = { ...(d.trace.scope.turn !== undefined ? { turn: d.trace.scope.turn } : {}), run: d.trace.run, agent: d.agent.id, tokens: input.before, ...(window > 0 ? { window, reserve: d.settings.reserveTokens } : {}) };
    if (!hasEarlier && !hasWork) {
      if (input.blocking) d.log.warn(input.piReason === "overflow" ? "A call was refused as too long, and its run has nothing left to summarize; it ends as the provider answered." : "A call would not fit its model's window less the reserve, and its run has nothing left to summarize; it goes out as it is.", fields);
      return { kind: "decline" };
    }
    const parts = await d.parts();
    if ((parts.compaction?.render().text.trim() ?? "") === "") {
      d.log.warn("Nothing can be summarized: the compaction part is empty or missing. The run goes on as it is.", fields);
      return { kind: "decline" };
    }

    // Moment before compaction: save call on a fork at newest entry, memoized across restarts (`Q10`, `Q12`).
    if (d.before !== undefined && (await input.memo.get<boolean>("rph.compact.saved")) !== true) {
      await d.before({ fixed: input.start, work: input.work, forkSave: () => input.forkSave(), ...(input.net !== undefined ? { netBefore: input.net.netBefore } : {}) });
      if (this.#stopped(input.signal)) return { kind: "decline" };
      await input.memo.set("rph.compact.saved", true);
    }

    const ratio = this.#summarizer.ratio();
    const pictures = d.terms.pictureTokens;
    const start = [...input.start];
    let size = input.before;
    let earlierUpdated: { replaces: Message; message: Message } | undefined;

    const summarize: Summarize = (layout, summary, turns) =>
      this.#summarizer.summarize({ reason: input.reason, parts, layout, summary, turns, fits, ...(input.signal !== undefined ? { signal: input.signal } : {}), memo: input.memo });

    if (hasEarlier && (await input.memo.get<boolean>("rph.compact.turns")) !== true) {
      const done = await d.earlier!.compact(summarize, { reason: input.reason, before: size });
      if (this.#stopped(input.signal)) return { kind: "decline" };
      if (done !== undefined) {
        const at = start.indexOf(done.replaces);
        if (at >= 0) {
          const before = size;
          size += weigh([done.message], ratio, pictures) - weigh([start[at]!], ratio, pictures);
          start[at] = done.message;
          earlierUpdated = { replaces: done.replaces, message: done.message };
          this.report("turns", input.reason, before, size, done.keptTurns);
        }
        await input.memo.set("rph.compact.turns", true);
        // Earlier turns made enough room for a threshold compaction, or there is no run work to summarize.
        if (!hasWork || (input.piReason === "threshold" && size <= fits)) {
          return { kind: "decline", madeRoom: true, ...(earlierUpdated !== undefined ? { earlierUpdated } : {}) };
        }
      }
    }

    if (!hasWork || this.#stopped(input.signal)) {
      return { kind: "decline", ...(earlierUpdated !== undefined ? { madeRoom: true, earlierUpdated } : {}) };
    }
    if (input.roomTokens !== undefined && input.net === undefined && size - weigh(input.work, ratio, pictures) > input.roomTokens) {
      return { kind: "decline", ...(earlierUpdated !== undefined ? { madeRoom: true, earlierUpdated } : {}) };
    }

    const material = runMaterial(input.work, input.prior);
    const summary = await summarize(material.layout, material.summary, material.turns);
    if (summary === undefined || this.#stopped(input.signal)) {
      return { kind: "decline", ...(earlierUpdated !== undefined ? { madeRoom: true, earlierUpdated } : {}) };
    }

    const carriedText = parts.carried?.render({ run: true, summary }).text.trim() || summary;
    const doneLine = input.net !== undefined ? input.net.formatDone(tokensOf(summary, ratio)).trim() : "";
    const text = doneLine !== "" ? [doneLine, carriedText].filter((part) => part !== "").join("\n\n") : carriedText;
    const now = d.trace.clock.now();
    const carried: Message = { role: "user", content: text, timestamp: now };
    const id = d.ids();
    return {
      kind: "summary",
      summary,
      model: [...start, carried],
      data: {
        id,
        of: "run",
        summary,
        startCount: start.length,
        before: size,
        rphReason: input.reason,
        at: now,
        ...(input.net !== undefined ? { net: true, pieces: [...input.net.names] } : {}),
      },
      before: size,
      reason: input.reason,
      ...(earlierUpdated !== undefined ? { earlierUpdated } : {}),
    };
  }
}
