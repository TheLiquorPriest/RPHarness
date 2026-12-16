// Jobs (§13.5, Appendix A `JobsApi`): an agent's run that outlives the turn's reply. Nothing starts
// one but an agent's `job_start` or the user (`Harness.jobs.start`); code never does. Code holds
// jobs to the user's settings and to nothing else: how many run at once (one past it waits for a
// place), of all his jobs, of those on one connection and of those whose first agent is of one
// definition; how many may be started in the user's day, the same for the jobs on one connection; how
// many the agents of one run may start, the tokens all of the user's jobs may spend in the user's
// day (none starts past it, and a running one is stopped at its next call), and what one job's run
// may spend. A job an agent of another job started spends from that job's run as well as its own, so
// that a chain of jobs never spends more than its first may. A job is tied to the turn that started
// it: the host saying that turn left the path cancels it, and a stop of the turn does not. Each change
// of a job's state, and what it spent, wrote and wrote down as it goes, is kept in the host's store
// (its typed part for job records) under its user, told to the host and traced, so a restart finds a
// job that was running and lists it as interrupted, with what it had done and spent, and a job that was
// only waiting waits again from its kept start; the jobs started and their tokens are counted over
// the last 24 hours in the usage book's documents, under the user alone. RPH cannot list the users a
// store holds, so what a restart cut off is found for each user at his first call. The owner's
// controls are here too, each his own press and nothing a rule or an agent reaches: the two switches
// over all of his jobs (kept in the store, so a restart keeps them), one waiting job held, a job
// started again, and the answer to a job that asks. A job whose start named an ask point is held,
// not ended, once its tokens reach it: its agents wait at their next call, in the session they have,
// until he answers. Pi durable drains work submitted to it, but a job can still be reading the
// host's files or pruning its store before there is any such work. Close waits for those starts too.
// The host can read its queue while preparing a recovered job, before Pi has a task for it.
import { AsyncLocalStorage } from "node:async_hooks";
import { digest } from "../harness/authority";
import { accounted } from "../durable/activity";
import { revision, type JobLookup } from "./controls";
import type { DelegateCall } from "../agents/tools";
import type { AgentRef, JobAnswer, JobDayCount, JobLimits, JobPage, JobQuery, JobRefusal, JobResumeOptions, JobsApi, JobStart, JobState, JobStopper, JobSwitches, JobView, JsonValue, LimitHit, OwedStart, ResumePoint, RunScope, Scope, SeatUnkept, TagCheck, ToolCtx, Usage, UserScope } from "../contract";
import type { SayAnswer } from "../standing/api";
import { givenFor, loadGuidance, permittedNames, purposeFields, startPermission } from "../files";
import type { Fields, LinesPart } from "../files/api";
import { HarnessClosed } from "../harness/closed";
import { lines } from "../harness/means";
import { type ConnectionCounts, jobCountsFor, readSettings, type Settings } from "../harness/settings";
import type { JobCount } from "../harness/usage";
import { Budget, emptyUsage, type LoopToolCtx, type LoopToolResult } from "../loop";
import { answer } from "../tools";
import { joined, startedRef } from "../agents/attachments";
import { type JobAsk, type JobCore, type JobHooked, type JobResume, type PreparedJob, prepareJob, readJobSpent } from "./run";
import type { CallsThrough } from "../loop/types";
import { connectionNamed } from "../model/runs-on";
import { sessionScope } from "../sessions/book";
import { workPoints } from "../sessions/work";
import { prepareTagCheck, TAG_CHECK, tagChecks } from "./tagcheck";
import type { JobCall, JobsWork, RunJobs } from "./tool";
import { endJob, liveJob } from "../durable/jobs";
import { outsideCall } from "../durable/seat";
import { failedOpen } from "../durable/seats";
import { unkeptOf } from "../durable/unkept";

/** The lines `job_start` answers with (`.prompts/jobs.md`). */
const LINES_PART = "jobs";

/** Where the owner's two switches over all of a user's jobs are kept, under the user. */
const SWITCHES = "jobs/switches";

/** A day, in the milliseconds the clock counts: what `jobs.keepDays` is in. */
const DAY_MS = 24 * 60 * 60 * 1000;

/** The states a job is still under way in: a restart finds a running or asking one interrupted, and one that only waited (held or not) waiting again. */
const UNDER_WAY: readonly JobState[] = ["queued", "held", "running", "asking"];

/** The states a job may be started again from, by the owner or by an agent: it did not end by itself. */
const AGAIN: readonly JobState[] = ["interrupted", "failed", "cancelled"];

/** A job of this process, waiting for its place or running. */
interface Live {
  effect?: string;
  view: JobView;
  prepared: PreparedJob;
  /** The settings' keys of its connection's own counts, and their counts. */
  connections: { key: string; atOnce?: number }[];
  /** How many jobs whose first agent is of its definition run at once, as its files set it for the job's run (`jobs.atOnce`, `PreparedJob.atOnce`), where they set it. */
  ofDefinition?: number;
  /** Optional host per-purpose concurrency bound (`Environment.jobBound`, `PreparedJob.purposeBound`). */
  purposeBound?: { group: string; atOnce: number };
  /** The point at which it asks the owner whether to go on, in tokens as `JobLimits.askAt` counts them; none once he answered that it asks no more. */
  askAt?: number;
  /** Stops its run; the state it ends in is the reason's. */
  controller: AbortController;
  /** Settles once its end is kept and told. */
  done: Promise<JobView>;
  settle(view: JobView): void;
  /** RPH stopped and left its run for its next start to take up (`close`): its run's end is none of the job's, and nothing of it is kept or told. */
  left?: boolean;
  /** RPH's stop leaving its run for its next start (`close`): true once it is left so, false where it could not be and is stopped instead. */
  leaving?: Promise<boolean>;
}

/** What came of making a job: the job, as it stands once it had its chance at a place; the user's limit it would pass; why none may be made; or the answer that says why none could be made. */
type Begun = { view: JobView } | { hit: LimitHit } | { refusal: JobRefusal } | JobHooked | LoopToolResult;

/** An id made at entry belongs to an owner's start or to an owed call. Only a call with a Pi memo can replay its start. */
type BeginAsk = Omit<JobAsk, "id" | "spend" | "over"> & { id?: string; replayable?: boolean; repeats?: string; afterRestart?: "interrupted"; startedIn?: string };

/** A user and a chat (none: his jobs of no chat) as one key. */
function chatKey(user: string, chat: string | undefined): string {
  return JSON.stringify([user, chat ?? null]);
}

function isObject(value: JsonValue | undefined): value is { [key: string]: JsonValue } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorWords(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The owner's switches as the store keeps them; a value that is none, or is not one, leaves both off. */
function switchesOf(value: JsonValue | undefined): JobSwitches {
  return { off: isObject(value) && value["off"] === true, held: isObject(value) && value["held"] === true };
}

/** A limit given that is not a whole number above 0, as the refusal that names it; none where each is. */
function badLimit(limits: JobLimits | undefined): JobRefusal | undefined {
  const bad = Object.entries(limits ?? {}).find(([, value]) => value !== undefined && !(Number.isInteger(value) && value > 0));
  return bad === undefined ? undefined : { refused: "limit", limit: bad[0] as keyof JobLimits, value: bad[1] as number };
}

/** Two lots of more, added up limit by limit. */
function added(had: JobLimits | undefined, more: JobLimits): JobLimits {
  const sum: JobLimits = { ...had };
  for (const [key, value] of Object.entries(more) as [keyof JobLimits, number | undefined][]) if (value !== undefined) sum[key] = (sum[key] ?? 0) + value;
  return sum;
}

/** Why a job's first agent could not be made, as the refusal its start is given: its start larger than its model's window less the room kept for the answer, with both sizes (the team's answer carries them); else no definition or no model. */
function unmade(result: LoopToolResult, agent: string): JobRefusal {
  const large = isObject(result.details) ? result.details["tooLarge"] : undefined;
  if (isObject(large) && typeof large["start"] === "number" && typeof large["room"] === "number") return { refused: "too-large", agent, start: large["start"], room: large["room"] };
  return { refused: "agent", agent };
}

/** A kept job's start as a call again: its agent, brief, attachments, purpose and what it left out of its list, and the character its agent plays. */
function startOf(view: JobView): DelegateCall {
  return { agent: view.agent, brief: view.brief, attach: view.attach ?? [], ...(view.for !== undefined ? { for: view.for } : {}), ...(view.leave !== undefined ? { leave: view.leave } : {}), ...(view.plays !== undefined ? { plays: view.plays } : {}) };
}

/** Only a host start supplies membership. Invalid host input must not become an unknown or partial selection. */
function selection(ids: JobStart["memberIds"]): string[] | undefined {
  if (ids === undefined) return undefined;
  if (!Array.isArray(ids)) throw new TypeError("JobStart.memberIds");
  const members = [...ids];
  if (members.some((id) => typeof id !== "string" || !id.trim() || id !== id.trim()) || new Set(members).size !== members.length) throw new TypeError("JobStart.memberIds");
  return members;
}

/** The host reads membership through JobsApi. Neither the trace nor event subscribers receive it. */
function snapshot({ scope, memberIds, ...view }: JobView, audience: "host" | "watch" = "host"): JobView {
  return { ...view, ...(view.target && { target: { ...view.target } }), ...(view.asks && { asks: structuredClone(view.asks) }), scope: { ...scope }, ...(audience === "host" && memberIds !== undefined ? { memberIds: [...memberIds] } : {}) };
}

type OwedCall = Parameters<NonNullable<JobsWork["oweFor"]>>[0];

export class Jobs implements JobsApi, JobsWork {
  readonly #core: Omit<JobCore, "jobs">;
  readonly #live = new Map<string, Live>();
  /** The jobs waiting for a place, oldest first. */
  readonly #queue: Live[] = [];
  /** Starts that can still add to the queue, including presses still looking up an earlier job. */
  readonly #admissions = new Set<Promise<unknown>>();
  /** What is being kept and told, until it settles. */
  readonly #pending = new Set<Promise<unknown>>();
  /** Each job's latest write to the store, so its writes land in the order its state changed. */
  readonly #writes = new Map<string, { scope: JobView["scope"]; write: Promise<unknown> }>();
  /** For each user this process has acted for: settles once the jobs a restart found him under way are kept as interrupted or queued again. */
  readonly #recovered = new Map<string, { finding?: Promise<void>; unverified?: () => void }>();
  readonly #recovering = new AsyncLocalStorage<ReadonlySet<string>>();
  /** The harness's close has begun: nothing a restart cut off is taken up. */
  #closed = false;
  /** Every job this process made before user recovery completed: none is one a restart cut off, whatever a search of the store reads of it. */
  readonly #made = new Set<string>();
  /** Users whose restart recovery has finished (ended jobs can be forgotten from `#made`). */
  readonly #recoveredDone = new Set<string>();
  /** The owner's switches over all of each user's jobs, as read from the store at his first call. */
  readonly #switches = new Map<string, JobSwitches>();
  /**
   * The owner's starts whose jobs are being built, by user and chat (`chatKey`): from a start's entry
   * until its job's run is built, an agent's start in the same user and chat waits before building its
   * own, so the first new job of no turn the host sees there is his (E3).
   */
  readonly #building = new Map<string, Set<Promise<Begun>>>();

  constructor(core: Omit<JobCore, "jobs">, register?: (locate: JobLookup) => void) {
    this.#core = core;
    register?.(id => {
      const live = this.#live.get(id);
      const pin = live?.prepared.control;
      if (!live || !pin) return;
      const { view } = live;
      const current = () => !this.#closed && !live.left && !live.leaving && !live.controller.signal.aborted &&
        !live.effect && this.#live.get(id) === live && live.view.target === view.target && live.view.state === view.state;
      return {
        pin, view, current,
        apply: async (command, event) => {
          if (!current()) return;
          live.effect = event;
          if (command.kind === "cancelJob") await this.#stop(live, "cancelled", { by: "user" });
          else await this.#answer(live, command.answer);
          await this.#writes.get(id)?.write;
        },
      };
    });
  }

  /**
   * Keep the start's own promise, never the job's end or the answer an agent may wait for.
   * Only close waits here: an agent waits on #building for the owner's starts, never on itself.
   */
  #admit<T>(user: string, begin: () => Promise<T>): Promise<T> {
    const start = accounted(this.#core.seats.activity, user, "uncheckpointed", begin);
    this.#admissions.add(start);
    const settled = () => this.#admissions.delete(start);
    void start.then(settled, settled);
    return start;
  }

  /**
   * `job_start`: a job tied to the caller's turn, in a session of its own, counted among the jobs of
   * the caller's run (`run`), and for a caller that is a job's agent, against that job's run too; the
   * answer says what became of it, and names what its agent was not given. A call that names an
   * earlier job of the chat that was interrupted, failed or cancelled starts it again, with its
   * agent, brief, attachments and limits where the call gives none of its own: through this same
   * path, so an agent's limits hold, and never the owner's start again, which only his presses call.
   */
  startFor(call: JobCall, ctx: ToolCtx, run: RunJobs, startedIn?: string): Promise<LoopToolResult> {
    // Agent calls do not pass through the host's gate.
    if (this.#closed) return Promise.reject(new HarnessClosed("jobs.start", ""));
    return this.#admit(ctx.scope.user, () => this.#startFor(call, ctx, run, startedIn));
  }

  async #startFor(call: JobCall, ctx: ToolCtx, run: RunJobs, startedIn?: string): Promise<LoopToolResult> {
    const { scope } = ctx;
    // Its place among the run's jobs is taken before anything is awaited, so the calls of one step
    // cannot pass the limit together; a call that starts nothing gives it back.
    const full = run.max !== undefined && run.started >= run.max;
    if (!full) run.started += 1;
    const guidance = loadGuidance(this.#core.env.files, scope);
    const part = lines(await guidance.part(LINES_PART));
    if (full) return answer(part?.line("run_limit", { agent: call.agent, max: run.max, value: run.started, ...(ctx.agent.job !== undefined ? { job: true } : {}) }), true);
    let begun: Begun;
    try {
      const found = await this.#asked(call, scope, part);
      if (!("asked" in found)) {
        run.started -= 1;
        return found;
      }
      // A definition named by a name that moved is the new one. A definition's `start` (a whole file's `starts:`) names the profiles its agent may start, a job's agent among them; a whole file without the line, any.
      const moved: DelegateCall = { ...found.asked, agent: (await guidance.moved()).definition(found.asked.agent) };
      const own = await guidance.definition(ctx.agent.definition);
      const perm = own === undefined ? { allowed: true } : startPermission(own, moved.agent);
      if (!perm.allowed) {
        run.started -= 1;
        if (perm.closed !== undefined) {
          const delegation = lines(await guidance.as(ctx.agent.definition).part("delegation"));
          return answer(delegation?.line("not_allowed", { agent: moved.agent, closed: true, file: perm.closed.path, level: perm.closed.level }), true);
        }
        const starts = own === undefined ? [] : permittedNames(own, "start");
        return answer(part?.line("not_allowed", { agent: moved.agent, starts: [...starts], ...(starts.length > 0 ? { listed: true } : {}) }), true);
      }
      const { limits } = found;
      // A name of the starting turn's folder is kept by its whole path: the job runs in a session of its own, whose turn folder is another.
      const asked: DelegateCall = { ...moved, attach: await Promise.all(moved.attach.map((ref) => startedRef(this.#core.env.files, scope, ref))) };
      // His own starts in this chat built first: no job of an agent's is built in the instant his is.
      await this.#ownBuilt(scope.user, scope.chat);
      begun = await this.#begin({
        // A job started in a job of no chat is of no chat too (C-23); else of the caller's chat, tied to its turn.
        scope: scope.chat === undefined ? { user: scope.user, session: this.#core.ids() } : { user: scope.user, chat: scope.chat, session: this.#core.ids(), ...(scope.turn !== undefined ? { turn: scope.turn } : {}) },
        call: asked,
        by: ctx.agent,
        // The session its starter belongs to (a helper's is its starter's, a standing session's agent's its own): a forget of that session takes the job.
        startedIn: startedIn ?? scope.session,
        parent: { agent: ctx.agent.id, run: ctx.run, call: ctx.callId },
        ...(limits !== undefined ? { limits } : {}),
        ...(call.repeats !== undefined ? { repeats: call.repeats } : {}),
      });
    } catch (error) {
      run.started -= 1;
      throw error;
    }
    if (!("view" in begun)) run.started -= 1;
    if ("content" in begun) return begun;
    // His job-start hook kept it from starting: its reason is the answer.
    if ("blocked" in begun) return answer(begun.blocked.reason, true);
    if ("refusal" in begun) return answer(part?.line("off", { agent: call.agent }), true);
    if ("hit" in begun) {
      const { hit } = begun;
      // The day's tokens, or the day's count of jobs, of every job or of those on one connection.
      const line = hit.limit === "tokens" ? "day_tokens" : "day_limit";
      return answer(part?.line(line, { agent: call.agent, max: hit.max, value: hit.value, ...(hit.connection !== undefined ? { connection: hit.connection } : {}) }), true);
    }
    const { view } = begun;
    const started = answer(part?.line("started", { job: view.id, agent: view.agent, ...(view.state === "queued" ? { queued: true } : {}) }));
    // A purpose its definition does not have is a line after the answer: its agent was handed its `given:`.
    const definition = view.for === undefined ? undefined : await guidance.definition(view.agent, { ways: ["job"], purpose: view.for });
    const unknown = definition !== undefined && view.for !== undefined && givenFor(definition, view.for).unknown ? part?.line("no_purpose", { agent: view.agent, ...purposeFields(definition, view.for) }) : undefined;
    // Each name nobody could find is one line after the answer, as `delegate` reports one.
    const missing = (view.missing ?? []).map((ref) => part?.line("missing", { agent: view.agent, ref }));
    const reports = [unknown, ...missing].filter((line): line is string => line !== undefined);
    return reports.length > 0 ? { ...started, reports } : started;
  }

  /** `job_start` with `preview`: what the job's agent would be handed, by `preview`, as its start would read the call; no job is made and none counted. */
  async previewFor(call: JobCall, ctx: ToolCtx, preview: (call: DelegateCall) => Promise<LoopToolResult>): Promise<LoopToolResult> {
    const found = await this.#asked(call, ctx.scope, lines(await loadGuidance(this.#core.env.files, ctx.scope).part(LINES_PART)));
    return "asked" in found ? preview(found.asked) : found;
  }

  /**
   * The start an agent's call asks for, with the limits it takes on, or the answer that says why
   * there is none: its own; or, where it names an earlier job of the chat that was interrupted,
   * failed or cancelled, that job's agent, brief, attachments, purpose, what it left out of its list
   * and the character its agent played, each where the call gives none of its own, with that job's
   * limits.
   */
  async #asked(call: JobCall, scope: RunScope, part: LinesPart | undefined): Promise<{ asked: DelegateCall; limits?: JobLimits } | LoopToolResult> {
    const { repeats, ...delegate } = call;
    if (repeats === undefined) return call.agent === "" || call.brief === "" ? answer(part?.line("no_task"), true) : { asked: delegate };
    const earlier = await this.get(scope.user, repeats);
    if (earlier === undefined || earlier.scope.chat !== scope.chat) return answer(part?.line("no_job", { id: repeats }), true);
    if (!AGAIN.includes(earlier.state)) return answer(part?.line("not_again", { id: earlier.id, state: earlier.state }), true);
    const purpose = delegate.for ?? earlier.for;
    const leave = delegate.leave ?? earlier.leave;
    const plays = delegate.plays ?? earlier.plays;
    const asked: DelegateCall = {
      ...delegate,
      agent: delegate.agent !== "" ? delegate.agent : earlier.agent,
      brief: delegate.brief !== "" ? delegate.brief : earlier.brief,
      attach: delegate.attach.length > 0 ? delegate.attach : (earlier.attach ?? []),
      ...(purpose !== undefined ? { for: purpose } : {}),
      ...(leave !== undefined ? { leave } : {}),
      ...(plays !== undefined ? { plays } : {}),
    };
    return { asked, ...(earlier.limits !== undefined ? { limits: earlier.limits } : {}) };
  }

  /** `job_list`: the jobs of the caller's chat, the latest started first, one line each, at most `most` of them. */
  async listFor(ctx: ToolCtx, most: number): Promise<LoopToolResult> {
    const { scope } = ctx;
    const part = lines(await loadGuidance(this.#core.env.files, scope).part(LINES_PART));
    const page = await this.list({ user: scope.user, chat: scope.chat, limit: most });
    const data: JsonValue = { jobs: page.jobs.map((job) => ({ id: job.id, agent: job.agent, state: job.state, brief: (job.brief.split("\n")[0] ?? "").trim(), ...(job.repeats !== undefined ? { repeats: job.repeats } : {}) })), more: page.next !== undefined };
    if (page.jobs.length === 0) return { ...answer(part?.line("none")), data };
    const rows = page.jobs.flatMap((job) => {
      const line = part?.line("listed", { id: job.id, agent: job.agent, state: job.state, brief: (job.brief.split("\n")[0] ?? "").trim(), ...(job.repeats !== undefined ? { repeats: job.repeats } : {}) });
      return line === undefined ? [] : [line];
    });
    const more = page.next === undefined ? undefined : part?.line("more", { count: page.jobs.length });
    const text = [...rows, ...(more === undefined ? [] : [more])].join("\n");
    return { ...answer(text === "" ? undefined : text), data };
  }

  /** `job_read`: one job of the caller's chat, its brief and its report whole. */
  async readFor(ctx: ToolCtx, id: string): Promise<LoopToolResult> {
    const { scope } = ctx;
    const part = lines(await loadGuidance(this.#core.env.files, scope).part(LINES_PART));
    const job = await this.get(scope.user, id);
    if (job === undefined || job.scope.chat !== scope.chat) return answer(part?.line("no_job", { id }), true);
    const report = job.report !== undefined && job.report.trim() !== "" ? part?.line("report", { report: job.report }) : part?.line("no_report");
    const rows = [
      part?.line("read", { id: job.id, agent: job.agent, state: job.state, ...(job.repeats !== undefined ? { repeats: job.repeats } : {}), ...(job.limit !== undefined ? { limit: job.limit.limit } : {}) }),
      part?.line("brief", { brief: job.brief }),
      ...(job.missing ?? []).map((ref) => part?.line("missing", { agent: job.agent, ref })),
      report,
    ].flatMap((line) => (line === undefined ? [] : [line]));
    const data: JsonValue = { id: job.id, agent: job.agent, state: job.state, brief: job.brief, ...(job.repeats !== undefined ? { repeats: job.repeats } : {}), ...(job.limit !== undefined ? { limit: job.limit.limit } : {}), missing: [...(job.missing ?? [])], report: job.report !== undefined && job.report.trim() !== "" ? job.report : null };
    return { ...answer(rows.length === 0 ? undefined : rows.join("\n")), data };
  }

  /**
   * `job_cancel`: stops a job of the caller's chat that an agent started. One the player started is
   * his to stop, and one that has ended is told so; neither is touched.
   */
  async cancelFor(ctx: ToolCtx, id: string): Promise<LoopToolResult> {
    const { scope } = ctx;
    const part = lines(await loadGuidance(this.#core.env.files, scope).part(LINES_PART));
    const job = await this.get(scope.user, id);
    if (job === undefined || job.scope.chat !== scope.chat) return answer(part?.line("no_job", { id }), true);
    if (job.startedBy === "user") return answer(part?.line("not_yours", { id }), true);
    const live = this.#live.get(id);
    if (live === undefined || live.view.scope.user !== scope.user) return answer(part?.line("cancel_ended", { id, state: job.state }));
    const ended = await this.#stop(live, "cancelled", { by: "agent", agent: ctx.agent, run: ctx.run });
    return answer(part?.line(ended.state === "cancelled" ? "cancelled" : "cancel_ended", { id, state: ended.state }));
  }

  /** Begins work owed on a standing session for an agent's `say` with `for: "owed"` (`4.45 (c)`). */
  oweFor(call: OwedCall, ctx: ToolCtx) {
    if (this.#closed) return Promise.reject(new HarnessClosed("jobs.owe", ""));
    return this.#admit(ctx.scope.user, () => this.#oweFor(call, ctx));
  }

  async #oweFor(call: OwedCall, ctx: LoopToolCtx) {
    const { scope } = ctx;
    if (scope.chat === undefined) return { error: "Work owed requires a chat." };
    if (call.replay) {
      // A reservation alone is not a start. The job is its receipt: rejoin its original
      // completion or read its kept outcome, without preparing, counting or queuing it again.
      if (!this.#recoveredDone.has(scope.user)) await this.#recovery(scope.user);
      const live = this.#live.get(call.id);
      if (live !== undefined && live.view.scope.user === scope.user) return this.#owedAnswer(call, live.view, live);
      const kept = await this.get(scope.user, call.id);
      if (kept !== undefined) return this.#owedAnswer(call, kept);
    }
    const sep = call.to.indexOf(":");
    const definition = sep < 0 ? call.to : call.to.slice(0, sep);
    const plays = call.plays ?? (sep < 0 ? undefined : call.to.slice(sep + 1));
    const attach = await Promise.all(call.attach.map((ref) => startedRef(this.#core.env.files, scope, ref)));
    const begun = await this.#begin({
      id: call.id,
      replayable: ctx.pi !== undefined,
      scope: { user: scope.user, chat: scope.chat, session: this.#core.ids(), ...(scope.turn !== undefined ? { turn: scope.turn } : {}) },
      startedIn: scope.session,
      call: {
        agent: definition,
        brief: call.text,
        attach,
        for: "owed",
        ...(call.leave !== undefined && call.leave.length > 0 ? { leave: [...call.leave] } : {}),
        ...(plays !== undefined ? { plays } : {}),
      },
      by: ctx.agent,
      parent: { agent: ctx.agent.id, run: ctx.run, call: ctx.callId },
      owed: true,
    });
    if (!("view" in begun)) {
      if ("blocked" in begun) return { error: begun.blocked.reason };
      if ("refusal" in begun) return { error: `Work owed could not start (${begun.refusal.refused}).` };
      if ("hit" in begun) return { error: `Work owed hit limit (${begun.hit.limit}).` };
      const text = begun.content.find((part) => part.type === "text");
      return { error: text?.type === "text" ? text.text : "Work owed could not start." };
    }
    return this.#owedAnswer(call, begun.view, this.#live.get(begun.view.id));
  }

  #owedAnswer(call: OwedCall, view: JobView, live?: Live) {
    const waitDone =
      call.wait === true
        ? (live !== undefined ? live.done : Promise.resolve(view)).then((ended): SayAnswer => ({
            kind: "answered",
            by: call.to,
            stretch: ended.id,
            status: ended.state === "done" ? "done" : ended.state === "failed" ? "failed" : "stopped",
            words: ended.report ?? "",
          }))
        : undefined;
    return {
      became: view.state === "running" ? "woken" : "inbox",
      item: view.id,
      ...(waitDone !== undefined ? { waitDone } : {}),
    } as const;
  }

  /** How many jobs are held in memory now: those running or waiting, and those waiting for a place among them. */
  heldNow(): { live: number; queued: number } {
    return { live: this.#live.size, queued: this.#queue.length };
  }

  // ---------------------------------------------------------------- the Jobs page (`JobsApi`)

  // A host read during preparation cannot wait for its own recovery. Other readers and
  // all mutations still go through the user's recovery barrier.
  #needsRecoveryForRead(user: string): boolean {
    return !this.#recoveredDone.has(user) && !this.#recovering.getStore()?.has(user);
  }

  async list(filter: { user: string } & JobQuery): Promise<JobPage> {
    const { user, ...query } = filter;
    if (this.#needsRecoveryForRead(user)) await this.#recovery(user);
    // A page depends on writes in its own scope, not another chat's stalled store.
    const pending: Promise<unknown>[] = [];
    for (const { scope, write } of this.#writes.values()) {
      if (scope.user === user && (query.chat === undefined || scope.chat === query.chat)) pending.push(write);
    }
    if (pending.length > 0) await Promise.allSettled(pending);
    // Only the page is read from the store; a job of this process is shown as it stands now.
    const page = await this.#core.env.store.jobs.list({ user }, query);
    const jobs = page.jobs.map((view) => {
      const live = this.#live.get(view.id);
      return snapshot(live !== undefined && live.view.scope.user === user ? live.view : view);
    });
    return { jobs, ...(page.next !== undefined ? { next: page.next } : {}) };
  }

  async get(user: string, id: string): Promise<JobView | undefined> {
    if (this.#needsRecoveryForRead(user)) await this.#recovery(user);
    const live = this.#live.get(id);
    if (live !== undefined && live.view.scope.user === user) return snapshot(live.view);
    const pending = this.#writes.get(id);
    if (pending?.scope.user === user) await pending.write;
    const stored = await this.#core.env.store.jobs.get({ user }, id);
    return stored === undefined ? undefined : snapshot(stored);
  }

  /** The owner's two switches over all of the user's jobs. */
  async switches(user: string): Promise<JobSwitches> {
    if (this.#needsRecoveryForRead(user)) await this.#recovery(user);
    return { ...this.#switchesOf(user) };
  }

  /** The count of jobs in a day the user is held to, its window and its limit as the settings at `scope` give it; with `connection`, that connection's own. */
  async dayCount(scope: Scope | UserScope, connection?: string): Promise<JobDayCount> {
    const { env, usage } = this.#core;
    const [settings, count] = await Promise.all([readSettings(loadGuidance(env.files, scope), env, scope), usage.jobsStarted(scope.user, connection)]);
    const own = connection === undefined ? undefined : Object.hasOwn(settings.jobs.byConnection, connection) ? settings.jobs.byConnection[connection] : undefined;
    const max = connection === undefined ? settings.jobs.perDay : own?.perDay;
    return { count, window: DAY_MS, max: max ?? null, ...(connection !== undefined ? { connection } : {}) };
  }

  /** The user starts a job, tied to no turn: of the scope's chat, or of none where it names only him (C-23). The limits of his start stand in place of the settings' for it. The job, or why none could be started. */
  start(scope: Scope | UserScope, start: JobStart): Promise<JobView | JobRefusal> {
    if (this.#core.controlProducer?.job?.assign) {
      const [at, request] = structuredClone([scope, start] as const);
      return this.#admit(at.user, () => this.#start(at, request, digest([at, request])));
    }
    return this.#admit(scope.user, () => this.#start(scope, start));
  }

  async #start(scope: Scope | UserScope, start: JobStart, ownerRequest?: string): Promise<JobView | JobRefusal> {
    const memberIds = selection(start.memberIds);
    const bad = badLimit(start.limits);
    if (bad !== undefined) return bad;
    const call = {
      agent: start.agent,
      brief: start.brief,
      attach: start.attach ?? [],
      ...(start.for !== undefined ? { for: start.for } : {}),
      ...(start.leave !== undefined && start.leave.length > 0 ? { leave: [...start.leave] } : {}),
      ...(start.plays !== undefined ? { plays: start.plays } : {}),
    };
    const begun = await this.#ownStart(scope.user, "chat" in scope ? scope.chat : undefined, { call, ownerRequest, ...(start.limits !== undefined ? { limits: start.limits } : {}), ...(start.afterRestart !== undefined ? { afterRestart: start.afterRestart } : {}), ...("session" in scope && typeof scope.session === "string" ? { startedIn: scope.session } : {}) }, memberIds);
    return this.#started(begun, start.agent);
  }

  /** Begins a piece of a standing session as work owed, tied to `scope.turn` (`4.45 (c)`). */
  owe(scope: Scope, start: OwedStart): Promise<JobView | JobRefusal> {
    return this.#admit(scope.user, () => this.#owe(scope, start));
  }

  async #owe(scope: Scope, start: OwedStart): Promise<JobView | JobRefusal> {
    const bad = badLimit(start.limits);
    if (bad !== undefined) return bad;
    const standing = this.#core.standing;
    if (standing === undefined) return { refused: "agent", agent: start.agent };
    const resolved = await standing.resolve(scope, start.agent, start.plays);
    if (resolved === undefined || !("key" in resolved)) return { refused: "agent", agent: start.agent };
    const call: DelegateCall = {
      agent: start.agent,
      brief: start.brief,
      attach: start.attach ?? [],
      for: start.for ?? "owed",
      ...(start.leave !== undefined && start.leave.length > 0 ? { leave: [...start.leave] } : {}),
      ...(start.plays !== undefined ? { plays: start.plays } : {}),
    };
    const begun = await this.#begin({
      scope: { user: scope.user, chat: scope.chat, session: this.#core.ids(), ...(scope.turn !== undefined ? { turn: scope.turn } : {}) },
      startedIn: scope.session,
      call,
      owed: true,
      ...(start.limits !== undefined ? { limits: start.limits } : {}),
      ...(start.afterRestart !== undefined ? { afterRestart: start.afterRestart } : {}),
    });
    return this.#started(begun, start.agent);
  }

  /** Re-checks the queue (e.g. after a turn-tag or job-cause hold is released). */
  poke(): void {
    this.#next();
  }

  /** Whether any live or queued job belongs to `(user, chat, turn)`. */
  hasActiveForTurn(user: string, chat: string, turn: string): boolean {
    for (const live of this.#live.values()) {
      if (live.view.scope.user === user && live.view.scope.chat === chat && live.view.scope.turn === turn) return true;
    }
    return false;
  }

  /** Whether `user` owns job `id` (live or stored). */
  async ownsJob(user: string, id: string): Promise<boolean> {
    return (await this.get(user, id)) !== undefined;
  }

  /** Stops jobs tagged with `turn` (all or only owed pieces), immediately or before their next request (`4.45 (d)`). */
  async stopTurn(user: string, chat: string, turn: string, options?: { only?: "owed"; atNextRequest?: boolean }): Promise<boolean> {
    if (!this.#recoveredDone.has(user)) await this.#recovery(user);
    const targets = [...this.#live.values()].filter(
      (live) =>
        live.view.scope.user === user &&
        live.view.scope.chat === chat &&
        live.view.scope.turn === turn &&
        (options?.only !== "owed" || live.view.owed === true),
    );
    if (targets.length === 0) return false;
    if (options?.atNextRequest === true) {
      await Promise.all(
        targets.map((live) => {
          const waiting = this.#queue.indexOf(live);
          if (waiting >= 0) return this.#stop(live, "cancelled", { by: "user" });
          if (live.view.stoppedBy === undefined) live.view = { ...live.view, stoppedBy: { by: "user" } };
          live.prepared.stopAtNextRequest?.();
          return live.done;
        }),
      );
      return true;
    }
    await Promise.all(targets.map((live) => this.#stop(live, "cancelled", { by: "user" })));
    return true;
  }

  /** The job a start made, or why it made none. */
  #started(begun: Begun, agent: string): JobView | JobRefusal {
    if ("view" in begun) return snapshot(begun.view);
    if ("blocked" in begun) return { refused: "hook", hook: begun.blocked.hook, reason: begun.blocked.reason };
    if ("refusal" in begun) return begun.refusal;
    if ("hit" in begun) {
      const { hit } = begun;
      if (hit.limit === "tokens") return { refused: "day-tokens", max: hit.max, value: hit.value };
      return { refused: "day-count", max: hit.max, value: hit.value, ...(hit.connection !== undefined ? { connection: hit.connection } : {}) };
    }
    return unmade(begun, agent);
  }

  async cancel(user: string, id: string): Promise<JobView | undefined> {
    if (!this.#recoveredDone.has(user)) await this.#recovery(user);
    const live = this.#live.get(id);
    if (live === undefined || live.view.scope.user !== user) return this.get(user, id);
    return this.#stop(live, "cancelled", { by: "user" });
  }

  // ---------------------------------------------------------------- the owner's controls

  /** Sets either switch, or both, as the user's own press; kept in the store, so a restart keeps them. A running job is held or let go at its next call; a waiting one starts only while neither is on. */
  setSwitches(user: string, change: Partial<JobSwitches>): Promise<JobSwitches> {
    return this.#admit(user, () => this.#setSwitches(user, change));
  }

  async #setSwitches(user: string, change: Partial<JobSwitches>): Promise<JobSwitches> {
    if (!this.#recoveredDone.has(user)) await this.#recovery(user);
    if (this.#closed) return { ...this.#switchesOf(user) };
    const now: JobSwitches = { ...this.#switchesOf(user), ...(change.off !== undefined ? { off: change.off } : {}), ...(change.held !== undefined ? { held: change.held } : {}) };
    // The close waits for a switch already being kept. It takes effect on the next start, not on a run being parked.
    const write = accounted(this.#core.seats.activity, user, "pendingWrites", () =>
      this.#core.env.store.set({ user }, SWITCHES, { off: now.off, held: now.held }));
    this.#pending.add(write);
    try {
      await write;
    } finally {
      this.#pending.delete(write);
    }
    this.#switches.set(user, now);
    if (this.#closed) return { ...now };
    const { holds } = this.#core.hub;
    for (const live of this.#live.values()) {
      const { id, scope, state } = live.view;
      if (scope.user !== user || (state !== "running" && state !== "asking")) continue;
      if (now.held) holds.add(id, "all");
      else holds.drop(id, "all");
    }
    this.#next();
    return { ...now };
  }

  /** Holds a job that waits for a place: it keeps its place, and starts only once it is let go. */
  async hold(user: string, id: string): Promise<JobView | JobRefusal> {
    const live = await this.#control(user, id, ["queued"]);
    if ("refused" in live) return live;
    live.view = { ...live.view, state: "held" };
    this.#changed(live);
    return snapshot(live.view);
  }

  /** Lets a held job that waits go on waiting: it starts when a place is free. */
  async letGo(user: string, id: string): Promise<JobView | JobRefusal> {
    const live = await this.#control(user, id, ["held"]);
    if ("refused" in live) return live;
    if (this.#closed) return snapshot(live.view);
    live.view = { ...live.view, state: "queued" };
    this.#changed(live);
    this.#next();
    return snapshot(live.view);
  }

  /** Starts an interrupted, failed or cancelled job again, as a new job with its agent, brief, attachments and limits, that names the one it repeats. */
  again(user: string, id: string): Promise<JobView | JobRefusal> {
    return this.#admit(user, () => this.#againFrom(user, id));
  }

  async #againFrom(user: string, id: string): Promise<JobView | JobRefusal> {
    const old = await this.get(user, id);
    if (old === undefined) return { refused: "no-job", id };
    if (!AGAIN.includes(old.state)) return { refused: "state", id, state: old.state, applies: [...AGAIN] };
    // A tag check is started again as a check of the same connection, all its turns played afresh.
    if (old.check !== undefined) return this.#tagCheck(user, old.check.connection);
    const begun = await this.#ownStart(user, old.scope.chat, { call: startOf(old), ...(old.limits !== undefined ? { limits: old.limits } : {}), repeats: id, ...(old.afterRestart !== undefined ? { afterRestart: old.afterRestart } : {}), ...(old.startedIn !== undefined ? { startedIn: old.startedIn } : {}) }, old.memberIds);
    return this.#started(begun, old.agent);
  }

  /**
   * A job that stopped at one of its own limits (its run's, or its agent's; never the day's, which is
   * all his jobs') goes on from its own session where it stood, with more of each limit named added to
   * what it had; its agent is told it was given more (`.prompts/jobs.md` `carried_on`).
   */
  carryOn(user: string, id: string, more: JobLimits): Promise<JobView | JobRefusal> {
    return this.#admit(user, () => this.#carryOn(user, id, more));
  }

  async #carryOn(user: string, id: string, more: JobLimits): Promise<JobView | JobRefusal> {
    const bad = badLimit(more);
    if (bad !== undefined) return bad;
    const old = await this.get(user, id);
    if (old === undefined) return { refused: "no-job", id };
    if (old.state !== "done") return { refused: "state", id, state: old.state, applies: ["done"] };
    if (old.limit === undefined || old.limit.per === "day") return { refused: "not-at-limit", id };
    return this.#goOn({ ...old, more: added(old.more, more) }, "carried_on", { limit: old.limit.limit, ...more });
  }

  /**
   * A job that was interrupted, failed or was cancelled goes on from the last call its own session
   * holds, with what it had done and spent. One interrupted and gone on with as it stood is told it
   * was cut off (`.prompts/jobs.md` `resumed`); any other is told what cut it off and what the
   * owner's options changed (`resumed_after`), its first agent on the connection, model and effort
   * they name, its work cut back to the point they name, with more of the limits they name.
   */
  resume(user: string, id: string, options?: JobResumeOptions): Promise<JobView | JobRefusal> {
    return this.#admit(user, () => this.#resume(user, id, options));
  }

  async #resume(user: string, id: string, options: JobResumeOptions = {}): Promise<JobView | JobRefusal> {
    const old = await this.get(user, id);
    if (old === undefined) return { refused: "no-job", id };
    if (!AGAIN.includes(old.state)) return { refused: "state", id, state: old.state, applies: [...AGAIN] };
    const bad = badLimit(options.more);
    if (bad !== undefined) return bad;
    const plain = options.connection === undefined && options.model === undefined && options.effort === undefined && options.from === undefined && options.more === undefined;
    if (old.state === "interrupted" && plain) return this.#goOn(old, "resumed", {});
    if (options.from !== undefined) {
      const { points } = await this.#pointsOf(old);
      if (!Number.isInteger(options.from) || options.from < 1 || options.from > points.length) return { refused: "point", id, call: options.from };
    }
    if (options.connection !== undefined) {
      const list = await this.#core.connections.list(user).catch(() => undefined);
      if (list === undefined || connectionNamed(list, options.connection) === undefined) return { refused: "connection", connection: options.connection };
    }
    const cause = old.state === "failed" ? "failed" : old.state === "cancelled" ? "cancelled" : "restart";
    return this.#goOn(options.more !== undefined ? { ...old, more: added(old.more, options.more) } : old, "", {}, { cause, options });
  }

  /** What of a job that was interrupted, failed or was cancelled can be gone on with: its first agent's whole answers, and whether its work is whole (on a seat, thinking and all). */
  async resumable(user: string, id: string): Promise<{ points: ResumePoint[]; whole: boolean } | JobRefusal> {
    const view = await this.get(user, id);
    if (view === undefined) return { refused: "no-job", id };
    if (!AGAIN.includes(view.state)) return { refused: "state", id, state: view.state, applies: [...AGAIN] };
    const { points } = await this.#pointsOf(view);
    return { points, whole: this.#core.env.durable !== undefined && view.check === undefined };
  }

  /** A job's first agent's work as its session record keeps it, as points to go back to. */
  async #pointsOf(view: JobView): Promise<{ points: ResumePoint[] }> {
    const { scope } = view;
    const loaded = await this.#core.sessions.read(sessionScope(scope, scope.session));
    return workPoints(loaded.log, scope.turn ?? view.id);
  }

  /**
   * The job, the same one, waits for a place again and goes on from its own session: its spend counts
   * on from what it had, it is not counted again among the day's jobs, and none goes on past the day's
   * tokens or while jobs are switched off.
   */
  async #goOn(view: JobView, line: string, fields: Fields, resume?: JobResume): Promise<JobView | JobRefusal> {
    const core = this.#core;
    const { scope } = view;
    if (this.#switchesOf(scope.user).off) return { refused: "off" };
    const spend = await core.usage.spend(scope.user);
    // A tag check goes on as itself, under its id, its turns played afresh: a measure has no session to go on from.
    let prepared: PreparedJob | LoopToolResult | JobHooked;
    if (view.check !== undefined) {
      const check = await prepareTagCheck({ ...core, jobs: this }, { id: view.id, scope, spend }, view.check.connection);
      if (!("run" in check)) return check;
      prepared = check;
    } else {
      const part = lines(await loadGuidance(core.env.files, scope).part(LINES_PART));
      const said = resume === undefined ? part?.line(line, fields) : undefined;
      // Its calls go on numbered past those its record of its spend holds, which a later take-up counts past.
      const through = (await readJobSpent(core.env.store, scope.user, view.id))?.through;
      prepared = await prepareJob(
        { ...core, jobs: this },
        {
          id: view.id,
          scope,
          call: startOf(view), memberIds: view.memberIds, afterRestart: view.afterRestart, previous: view.target,
          ...(view.startedBy !== "user" ? { by: view.startedBy } : {}),
          ...this.#starterOf(view.startedBy),
          spend,
          ...(view.limits !== undefined ? { limits: view.limits } : {}),
          ...(view.owed === true ? { owed: true as const } : {}),
          goOn: { used: view.usage, counted: view.counted ?? view.usage, ...(through !== undefined ? { through } : {}), ...(view.more !== undefined ? { more: view.more } : {}), ...(said !== undefined ? { line: said } : {}), ...(resume !== undefined ? { resume } : {}) },
        },
      );
    }
    if ("blocked" in prepared) return { refused: "hook", hook: prepared.blocked.hook, reason: prepared.blocked.reason };
    if (!("run" in prepared)) return unmade(prepared, view.agent);
    const hit = prepared.day.reached(prepared.agent)[0];
    if (hit !== undefined) {
      await prepared.release();
      return { refused: "day-tokens", max: hit.max, value: hit.value };
    }
    const { ended: _ended, limit: _limit, asks: _asks, stoppedBy: _stopped, unkept: _was, ...rest } = view;
    return snapshot(this.#enqueue({ ...rest, state: "queued" }, prepared, jobCountsFor(prepared.settings, prepared.connection)).view);
  }

  /** The owner's answer to a job that asks: it goes on in the session it has, with the point it asks at next if he names one, or it ends with what it has. */
  async answer(user: string, id: string, word: JobAnswer): Promise<JobView | JobRefusal> {
    const live = await this.#control(user, id, ["asking"]);
    if ("refused" in live) return live;
    return this.#answer(live, word);
  }

  #answer(live: Live, word: JobAnswer): JobView | JobRefusal | Promise<JobView> {
    const id = live.view.id;
    if (word.go === "end") return this.#stop(live, "done", { by: "user" });
    const at = word.askAt;
    if (at !== undefined && !(Number.isInteger(at) && at > 0)) return { refused: "limit", limit: "askAt", value: at };
    const { asks: _asked, limits, ...rest } = live.view;
    const { askAt: _point, ...kept } = limits ?? {};
    const next: JobLimits = { ...kept, ...(at !== undefined ? { askAt: at } : {}) };
    if (at === undefined) delete live.askAt;
    else live.askAt = at;
    live.view = { ...rest, state: "running", ...(Object.keys(next).length > 0 ? { limits: next } : {}) };
    this.#core.hub.holds.drop(id, "asking");
    this.#changed(live);
    return snapshot(live.view);
  }

  /**
   * The owner starts a tag check of one of his connections (C-20): a job of no chat that plays the
   * turns of `.prompts/tag-check.md` on it, held to his switches, counted in his day and waiting for a
   * place as any job he starts, which keeps its record and sets the connection's form at its end.
   */
  tagCheck(user: string, connection: string): Promise<JobView | JobRefusal> {
    return this.#admit(user, () => this.#tagCheck(user, connection));
  }

  async #tagCheck(user: string, connection: string): Promise<JobView | JobRefusal> {
    const core = this.#core;
    if (!this.#recoveredDone.has(user)) await this.#recovery(user);
    if (this.#switchesOf(user).off) return { refused: "off" };
    const id = core.ids();
    const scope = this.#ownScope(user, undefined);
    const prepared = await prepareTagCheck({ ...core, jobs: this }, { id, scope, spend: await core.usage.spend(user) }, connection);
    if ("refused" in prepared) return prepared;
    const own = jobCountsFor(prepared.settings, prepared.connection);
    const hit = prepared.day.reached(prepared.agent)[0] ?? (await this.#count(user, prepared.settings, own));
    if (hit !== undefined) {
      prepared.trace.event(prepared.agent, undefined, { kind: "limit", hit });
      return this.#started({ hit }, TAG_CHECK);
    }
    await this.#prune(user, prepared.settings);
    // Its brief is the connection it measures, by name, as the Jobs page lists it.
    const view: JobView = { id, agent: TAG_CHECK, brief: prepared.connection.name ?? connection, state: "queued", scope, startedBy: "user", started: core.env.clock.now(), usage: emptyUsage(), check: { connection: prepared.connection.id ?? connection } };
    return { ...this.#enqueue(view, prepared, own).view };
  }

  /** The newest tag check of each of the user's connections that had one. */
  tagChecks(user: string): Promise<TagCheck[]> {
    return tagChecks(this.#core, user);
  }

  /** The user's job of this process in one of the states a control applies to, or why there is none. */
  async #control(user: string, id: string, applies: JobState[]): Promise<Live | JobRefusal> {
    if (!this.#recoveredDone.has(user)) await this.#recovery(user);
    const live = this.#live.get(id);
    if (live !== undefined && live.view.scope.user === user) return applies.includes(live.view.state) ? live : { refused: "state", id, state: live.view.state, applies };
    const view = await this.get(user, id);
    return view === undefined ? { refused: "no-job", id } : { refused: "state", id, state: view.state, applies };
  }

  // ---------------------------------------------------------------- the host's word

  /** The host: this turn left the path. Its jobs are cut off, waiting or running (§13.5). */
  async turnLeft(scope: Scope): Promise<void> {
    if (scope.turn === undefined) return;
    const cut = [...this.#live.values()].filter((live) => live.view.scope.user === scope.user && live.view.scope.chat === scope.chat && live.view.scope.turn === scope.turn);
    await Promise.all(cut.map((live) => this.#stop(live, "off-path", { by: "engine", reason: "off-path" })));
  }

  /**
   * RPH stops: every job under way is let go, and the next start of the harness finds each as its
   * record keeps it, waits for what is kept and told to settle. Where its run is on its root session's
   * seat and `durable.resumeJobs` is on (its start not saying `afterRestart: "interrupted"`), a running
   * or asking job is left as a crash leaves it, cleanly: its seat closed, its run stopped where it
   * stands, its task live in its database, its record kept as it stood (running, or asking with its
   * question), and nothing told; the next start takes it up and its trace says `resumed`, `after:
   * "restart"`. Any other running job is stopped and kept as interrupted (§13.5). A job that was only
   * waiting is let go as it is kept, queued: the next start queues it again; one a restart took up that
   * waited for its place is kept running again, for the next start to take up.
   */
  async close(): Promise<void> {
    // Nothing a restart cut off is taken up from now: a list or a read answers from the store.
    this.#closed = true;
    // A press just before close may wake a runner, even by answering its question. Hold its next
    // request locally until it is parked: no owner's switch or pause is written for this hold.
    for (const { view } of this.#live.values()) {
      if (view.state === "running" || view.state === "asking") this.#core.hub.holds.add(view.id, "all");
    }
    await Promise.allSettled([...this.#recovered.values()].map(entry => entry.finding));
    // Starts admitted before close can still join the queue. Take stock only once they have
    // settled. #next cannot run them, and their writes settle below.
    if (this.#admissions.size > 0) await Promise.allSettled(this.#admissions);
    await Promise.all([...this.#live.values()].map((live) => this.#closing(live)));
    while (this.#pending.size > 0) await Promise.allSettled([...this.#pending]);
  }

  /** One job at RPH's stop, as `close` says. */
  async #closing(live: Live): Promise<JobView> {
    const goesOn = live.prepared.settings.durable.resumeJobs && live.view.afterRestart !== "interrupted";
    const waiting = this.#queue.indexOf(live);
    if (waiting >= 0) {
      this.#queue.splice(waiting, 1);
      this.#live.delete(live.view.id);
      try {
        if (goesOn && live.prepared.resumed) {
          // Leave a resumed task live so the next restart takes it up again.
          if (live.view.state === "queued") {
            live.view = { ...live.view, state: "running" };
            this.#keep(live.view);
          }
          await live.prepared.leave();
        } else {
          // A fresh queued job restarts from its record. Release the unused seat.
          await live.prepared.release();
        }
      } finally { live.settle(snapshot(live.view)); }
      return live.done;
    }
    if (goesOn) {
      live.left = true;
      live.leaving = live.prepared.leave();
      if (await live.leaving) return live.done;
      live.left = false;
    }
    return this.#stop(live, "interrupted", { by: "engine", reason: "stopping" });
  }

  /** A job RPH's stop left for its next start, once its run has unwound: let go as its record keeps it. */
  #leftAt(live: Live): void {
    this.#live.delete(live.view.id);
    live.settle(snapshot(live.view));
  }

  // ---------------------------------------------------------------- inside

  /** A job's own scope, tied to no turn: the user, its chat where it has one (none: a job of no chat, C-23), and a session of its own. */
  #ownScope(user: string, chat: string | undefined): RunScope {
    const session = this.#core.ids();
    return chat === undefined ? { user, session } : { user, chat, session };
  }

  /**
   * The owner's own start of a job (his press, tied to no turn): its scope, its session and its id are
   * made now, at its entry, and carried into the job as it is built; until its run is built, an
   * agent's start in his user and chat waits (`#ownBuilt`).
   */
  async #ownStart(user: string, chat: string | undefined, ask: Omit<BeginAsk, "scope" | "id">, memberIds?: string[]): Promise<Begun> {
    const scope = this.#ownScope(user, chat);
    const begun = this.#begin({ ...ask, scope, id: this.#core.ids() }, memberIds);
    const key = chatKey(user, chat);
    const building = this.#building.get(key) ?? new Set<Promise<Begun>>();
    this.#building.set(key, building);
    building.add(begun);
    try {
      return await begun;
    } finally {
      building.delete(begun);
      if (building.size === 0 && this.#building.get(key) === building) this.#building.delete(key);
    }
  }

  /** Settles once no start of the owner's in this user and chat is being built, however it ends. */
  async #ownBuilt(user: string, chat: string | undefined): Promise<void> {
    const key = chatKey(user, chat);
    for (let building = this.#building.get(key); building !== undefined; building = this.#building.get(key)) await Promise.allSettled([...building]);
  }

  /**
   * For a job an agent of another job started (its `by` names that job): that job's limits while its
   * run is under way, asked at each count, whichever run of it that is, after a restart or the owner's
   * carrying either on as much as before (`JobAsk.over`). For a new start only, keep the starting
   * run's call count and ceiling for the first check: the run can end while the child waits for a
   * place or while its first request is being made ready. Never charge a run that ended.
   */
  #starterOf(by: AgentRef | "user" | undefined, starting = false): Pick<JobAsk, "over"> {
    const starter = by === undefined || by === "user" ? undefined : by.job;
    if (starter === undefined) return {};
    const live = () => this.#live.get(starter)?.prepared.bound?.();
    const run = starting ? this.#live.get(starter)?.prepared : undefined;
    if (run?.callLimit === undefined) return { over: live };
    const calls = run.callLimit;
    const counted = run.limits.used;
    let exhausted: Budget | undefined;
    return {
      over: (made) => {
        const current = live();
        if (current !== undefined || made !== 0 || counted.calls < calls) return current;
        return (exhausted ??= new Budget("job", { calls }, undefined, { spent: () => counted }));
      },
    };
  }

  /**
   * Makes a job and counts it in the user's day: its view, the limit it would pass, or the answer that
   * says why none can be made. A job an agent of another job started counts into that job's limits
   * while its run is under way (`#starterOf`). No job is started once the user's jobs have spent the
   * day's tokens, and none such is counted among the day's jobs. The user's job records older than
   * `jobs.keepDays` are removed as a job starts.
   */
  async #begin(ask: BeginAsk, memberIds?: string[]): Promise<Begun> {
    return outsideCall(async () => {
      const { scope, call, by, parent } = ask;
      const core = this.#core;
      // What a restart cut off of the user's is kept as interrupted first, so no job of this process is taken for one.
      if (!this.#recoveredDone.has(scope.user)) await this.#recovery(scope.user);
      // Jobs switched off by the owner: none may start, by an agent or by him.
      if (this.#switchesOf(scope.user).off) return { refusal: { refused: "off" } };
      const id = ask.id ?? core.ids();
      const spend = await core.usage.spend(scope.user);
      const prepared = await prepareJob({ ...core, jobs: this }, { ...ask, id, memberIds, spend, ...this.#starterOf(by, ask.owed !== true) });
      if (!("run" in prepared)) return prepared;
      const own = jobCountsFor(prepared.settings, prepared.connection);
      let hit: LimitHit | undefined;
      try {
        hit = prepared.day.reached(prepared.agent)[0] ?? (await this.#count(scope.user, prepared.settings, own, ask.replayable ? id : undefined));
      } catch (error) {
        await prepared.release();
        throw error;
      }
      if (hit !== undefined) {
        prepared.trace.event(by ?? prepared.agent, parent, { kind: "limit", hit });
        await prepared.release();
        return { hit };
      }
      await this.#prune(scope.user, prepared.settings);
      const view: JobView = {
        id,
        agent: prepared.agent.definition,
        brief: call.brief,
        state: "queued",
        scope,
        startedBy: by ?? "user",
        ...(memberIds !== undefined ? { memberIds } : {}),
        ...(ask.startedIn !== undefined ? { startedIn: ask.startedIn } : {}),
        started: core.env.clock.now(),
        usage: emptyUsage(),
        // Its start is kept with it: a job that waits can wait again after a restart, and be started again with the same task, for the same purpose, playing the same character.
        ...(call.attach.length > 0 ? { attach: [...call.attach] } : {}),
        ...(call.for !== undefined ? { for: call.for } : {}),
        ...(call.leave !== undefined && call.leave.length > 0 ? { leave: [...call.leave] } : {}),
        ...(call.plays !== undefined ? { plays: call.plays } : {}),
        ...(ask.limits !== undefined ? { limits: ask.limits } : {}),
        ...(ask.repeats !== undefined ? { repeats: ask.repeats } : {}),
        ...(ask.afterRestart !== undefined ? { afterRestart: ask.afterRestart } : {}),
        ...(prepared.missing.length > 0 ? { missing: prepared.missing } : {}),
        ...(prepared.key !== undefined ? { key: prepared.key } : {}),
        ...(ask.owed === true ? { owed: true as const } : {}),
      };
      // As it stands once it had its chance at a place: running, or still waiting.
      return { view: this.#enqueue(view, prepared, own).view };
    });
  }

  /** Puts a job of this process in the queue for a place, kept, traced and told as queued, and gives the places that are free unless `deferStart` is set. */
  #enqueue(view: JobView, prepared: PreparedJob, own: readonly ConnectionCounts[], options?: { deferStart?: boolean }): Live {
    const { promise, resolve } = Promise.withResolvers<JobView>();
    const release = this.#core.seats.activity?.begin(view.scope.user, "uncheckpointed");
    // Resuming without a new enrollment must not carry an old execution's proof.
    if (!prepared.control && view.target) {
      const { target: _previous, ...rest } = view;
      view = rest;
    }
    const ofDefinition = prepared.atOnce;
    const purposeBound = prepared.purposeBound;
    const live: Live = {
      view,
      prepared,
      connections: own.map(({ key, counts }) => ({ key, ...(counts.atOnce !== undefined ? { atOnce: counts.atOnce } : {}) })),
      ...(ofDefinition !== undefined ? { ofDefinition } : {}),
      ...(purposeBound !== undefined ? { purposeBound } : {}),
      ...(view.limits?.askAt !== undefined ? { askAt: view.limits.askAt } : {}),
      controller: new AbortController(),
      done: promise,
      settle: result => { release?.(); resolve(result); },
    };
    this.#made.add(view.id);
    this.#live.set(view.id, live);
    if (view.scope.chat !== undefined && view.scope.turn !== undefined) {
      this.#core.onTurnJobStarted?.({ user: view.scope.user, chat: view.scope.chat, session: view.startedIn ?? view.scope.session, turn: view.scope.turn });
    }
    this.#queue.push(live);
    this.#changed(live);
    if (options?.deferStart !== true) this.#next();
    return live;
  }

  /** Removes the user's job records started before `jobs.keepDays` days ago; a failure is logged and the start goes on. */
  async #prune(user: string, settings: Settings): Promise<void> {
    const { store, clock, log } = this.#core.env;
    try {
      await accounted(this.#core.seats.activity, user, "pendingWrites", () =>
        store.jobs.prune({ user }, clock.now() - settings.jobs.keepDays * DAY_MS));
    } catch (error) {
      log.error("The jobs kept longer than the setting allows could not be removed.", { user, error: errorWords(error) });
    }
  }

  /**
   * Counts a job in the user's day, the last 24 hours, unless that passes his count of every job or
   * of those on its connection: then the limit it would pass. The usage book keeps the count, so it
   * holds across a restart and across jobs started at once.
   */
  #count(user: string, settings: Settings, own: readonly ConnectionCounts[], job?: string): Promise<LimitHit | undefined> {
    const counts: JobCount[] = [...(settings.jobs.perDay !== undefined ? [{ max: settings.jobs.perDay }] : []), ...own.flatMap(({ key, counts }) => (counts.perDay !== undefined ? [{ max: counts.perDay, connection: key }] : []))];
    return this.#core.usage.countJob(user, counts, own.map(({ key }) => key), job);
  }

  /** Starts the waiting jobs that have a place: within the user's count at once, of every job of theirs, of those on each job's connection and of those whose first agent is of its definition. */
  #next(): void {
    outsideCall(() => {
      const holds = this.#core.hub.holds;
      for (const live of [...this.#queue]) {
        if (this.#closed) return;
        const user = live.view.scope.user;
        // Held by the owner, or his jobs switched off or held: it keeps its place and waits.
        const switches = this.#switchesOf(user);
        if (live.view.state === "held" || switches.off || switches.held) continue;
        // Held by a turn-tag hold (for owed work) or by a job-cause hold: it keeps its place and waits.
        if (live.view.owed === true && live.view.scope.chat !== undefined && live.view.scope.turn !== undefined && holds.turnHeld(user, live.view.scope.chat, live.view.scope.turn)) continue;
        if (holds.jobCauseHeld(user, live.view.id)) continue;
        // Those at work: a job taken up again that waits for its place is not yet at work, whatever it was doing when the process stopped.
        const running = [...this.#live.values()].filter((other) => (other.view.state === "running" || other.view.state === "asking") && other.view.scope.user === user && !this.#queue.includes(other));
        if (running.length >= live.prepared.settings.jobs.atOnce) continue;
        // One piece per standing session at a time (4.45 (c)).
        if (live.view.key !== undefined && running.some((other) => other.view.scope.chat === live.view.scope.chat && other.view.key === live.view.key)) continue;
        const full = live.connections.some(({ key, atOnce }) => atOnce !== undefined && running.filter((other) => other.connections.some((c) => c.key === key)).length >= atOnce);
        const groupFull =
          live.purposeBound !== undefined &&
          running.filter((other) => other.view.scope.chat === live.view.scope.chat && other.purposeBound?.group === live.purposeBound!.group).length >= live.purposeBound.atOnce;
        if (full || groupFull || (live.ofDefinition !== undefined && running.filter((other) => other.view.agent === live.view.agent).length >= live.ofDefinition)) continue;
        this.#queue.splice(this.#queue.indexOf(live), 1);
        this.#run(live);
      }
    });
  }

  #run(live: Live): void {
    // One that asked before a restart still asks: its agents wait at their next call for his answer.
    live.view = { ...live.view, state: live.view.state === "asking" ? "asking" : "running" };
    // Its run begins once this record is kept, so a process killed at any point of the run leaves the job found running.
    const recorded = this.#changed(live);
    const signal = live.controller.signal;
    // What the run tells as it goes is kept as it comes, so a record found after a crash shows what the job said, wrote and spent.
    const kept = (change: Partial<JobView>): void => {
      live.view = { ...live.view, ...change };
      this.#keep(live.view);
    };
    void recorded.then(async () => {
      // RPH's stop left it for its next start before its run began: nothing of it runs in this process. A stop while the record was kept is met by the run at once (its signal).
      if (live.leaving !== undefined && (await live.leaving.catch(() => false))) return this.#leftAt(live);
      return this.#runs(live, signal, kept);
    });
  }

  /** A job's run, from its record kept as running to its end. */
  #runs(live: Live, signal: AbortSignal, kept: (change: Partial<JobView>) => void): Promise<void> {
    return live.prepared
      .run(signal, {
        text: (text) => kept({ report: text }),
        spent: (usage, counted) => {
          kept({ usage, counted });
          this.#asks(live, usage);
        },
        wrote: (write) => kept({ wrote: [...(live.view.wrote ?? []), write] }),
      })
      .then(
        (end) => {
          if (live.left === true) return this.#leftAt(live);
          const { outcome } = end;
          const stoppedAs = signal.aborted ? (signal.reason as JobState) : undefined;
          const state: JobState = stoppedAs ?? (outcome.status === "failed" ? "failed" : outcome.status === "stopped" ? "cancelled" : "done");
          if (outcome.status === "failed") this.#core.env.log.warn("A job's agent could not go on.", { job: live.view.id, failure: outcome.failure ?? "harness", error: outcome.error ?? "" });
          // What his job-end hooks added goes into its report (§5.4 "Hooks").
          const said = outcome.text.trim() !== "" ? outcome.text : live.view.report;
          const report = end.added !== undefined ? joined([said ?? "", ...end.added]) : said;
          this.#end(live, { ...live.view, state, usage: end.usage, ...(end.counted !== undefined ? { counted: end.counted } : {}), ...(report !== undefined ? { report } : {}), ...(end.limit !== undefined && stoppedAs === undefined ? { limit: end.limit, stoppedBy: { by: "engine", reason: "limit" } } : {}) });
        },
        (error: unknown) => {
          if (live.left === true) return this.#leftAt(live);
          this.#core.env.log.error("A job failed in the harness.", { job: live.view.id, error: errorWords(error) });
          this.#end(live, { ...live.view, state: "failed" });
        },
      );
  }

  /**
   * A call of the job ended and it has spent what its start named as the point to ask at: it is held,
   * not ended, its agents wait at their next call, and the owner is told the point and the count. He
   * answers with `answer`.
   */
  #asks(live: Live, usage: Usage): void {
    const { askAt } = live;
    if (askAt === undefined || live.controller.signal.aborted || live.view.state !== "running") return;
    const reached = new Budget("job", { tokens: askAt }, undefined, { used: usage, cachedWeight: live.prepared.settings.cachedWeight }).reached(live.prepared.agent)[0];
    if (reached === undefined) return;
    live.view = { ...live.view, state: "asking", asks: { at: askAt, tokens: reached.value } };
    this.#core.hub.holds.add(live.view.id, "asking");
    this.#changed(live);
  }

  /** The user's switches as this process knows them: off where they were never set. */
  #switchesOf(user: string): JobSwitches {
    return this.#switches.get(user) ?? { off: false, held: false };
  }

  /** Stops a job where it stands, to end in `state`, and keeps who stopped it: one waiting ends at once, one running once its agents have stopped. A later stop finds it stopped already. */
  #stop(live: Live, state: JobState, by: JobStopper): Promise<JobView> {
    if (live.view.stoppedBy === undefined) live.view = { ...live.view, stoppedBy: by };
    const waiting = this.#queue.indexOf(live);
    if (waiting >= 0) {
      this.#queue.splice(waiting, 1);
      this.#end(live, { ...live.view, state });
    } else if (!live.controller.signal.aborted) live.controller.abort(state);
    return live.done;
  }

  #end(live: Live, view: JobView): void {
    // A job that ended no longer asks.
    const { asks: _asked, ...rest } = view;
    live.view = { ...rest, ended: this.#core.env.clock.now() };
    this.#live.delete(view.id);
    if (this.#recoveredDone.has(view.scope.user)) this.#made.delete(view.id);
    this.#changed(live);
    // What a job that never ran holds is let go (its task in its database, build 2); one that ran let go of it as it ended.
    this.#pend(view.scope.user, () => live.prepared.release(), "A job's database could not let it go.", view.id);
    live.settle(snapshot(live.view));
    this.#next();
    if (view.scope.chat !== undefined && view.scope.turn !== undefined) {
      this.#core.onTurnJobEnded?.({ user: view.scope.user, chat: view.scope.chat, session: view.startedIn ?? view.scope.session, turn: view.scope.turn });
    }
  }

  /** A job's state changed: it is kept, traced in its run, and told to the host. Resolves once it is kept, or once it could not be (logged). */
  #changed(live: Live): Promise<unknown> {
    if (live.prepared.control) {
      live.view = revision(live.view, live.prepared.control, live.effect);
      delete live.effect;
    }
    const view = live.view;
    const kept = this.#keep(view);
    // Queue and view changes belong to Jobs. They can precede enrollment or
    // follow withdrawal and cannot take positions in the authenticated run.
    if (!(live.prepared.control && live.prepared.madeUp && this.#core.jobTrace)) {
      live.prepared.trace.event(live.prepared.agent, undefined, { kind: "job", job: snapshot(view, "watch") });
    }
    this.#tell(view);
    return kept;
  }

  /** Keeps the job's view under its user, after its writes before; resolves once kept, or once it could not be (logged). */
  #keep(view: JobView): Promise<unknown> {
    const { store, log } = this.#core.env;
    // A job that ended (done, failed, cancelled, interrupted, off the path) lets go of the owner's pause of it kept past a restart: one gone on with later is not held by it.
    const forgot = UNDER_WAY.includes(view.state) ? undefined : this.#core.hub.forgetJob(view.scope.user, view.id);
    const write = accounted(this.#core.seats.activity, view.scope.user, "pendingWrites", () =>
      (this.#writes.get(view.id)?.write ?? Promise.resolve())
        .then(() => store.jobs.set(view.scope, view))
        .then(() => forgot))
      .catch((error: unknown) => log.error("A job could not be kept.", { job: view.id, error: errorWords(error) }));
    this.#writes.set(view.id, { scope: view.scope, write });
    this.#pending.add(write);
    void write.finally(() => {
      this.#pending.delete(write);
      if (this.#writes.get(view.id)?.write === write) this.#writes.delete(view.id);
    });
    return write;
  }

  /** The host may itself read or list jobs in this callback. Close waits for it; recovery must not. */
  #tell(view: JobView): void {
    const event = snapshot(view, "watch");
    if (this.#core.env.events.job) this.#pend(view.scope.user, () => this.#core.env.events.job!(event.scope, event), "The host could not be told of a job.", view.id);
  }

  #pend(user: string, start: () => Promise<unknown>, message: string, job: string): void {
    const report = (error: unknown) => this.#core.env.log.error(message, { job, error: errorWords(error) });
    let pending;
    try { pending = accounted(this.#core.seats.activity, user, "uncheckpointed", start).catch(report); }
    catch (error) { report(error); return; }
    this.#pending.add(pending);
    void pending.finally(() => this.#pending.delete(pending));
  }

  /** The user's finding of what a restart cut off, begun at his first call; a finding that failed is begun again by his next. */
  #recovery(user: string): Promise<void> {
    if (this.#recoveredDone.has(user)) return Promise.resolve();
    const known = this.#recovered.get(user);
    if (known?.finding) return known.finding;
    if (this.#closed) return Promise.resolve();
    const activity = this.#core.seats.activity;
    const release = activity?.begin(user, "uncheckpointed");
    const active = new Set(this.#recovering.getStore()).add(user);
    const finding = this.#recovering.run(active, () => this.#recover(user)).then(() => {
      known?.unverified?.();
      this.#recovered.delete(user);
    }, (error: unknown) => {
      // A failed search cannot certify an empty queue. Retry on the next jobs call only.
      this.#recovered.set(user, { unverified: known?.unverified ?? activity?.begin(user, "opening") });
      this.#core.env.log.error("The jobs a restart cut off could not be found.", { user, error: errorWords(error) });
    }).finally(() => {
      active.delete(user);
      release?.();
    });
    this.#recovered.set(user, { finding });
    return finding;
  }

  /**
   * After a restart: a job the store holds as the user's and running was cut off by it. It is kept as
   * interrupted, with what it had done and spent, and told (§13.5). One that was only waiting waits
   * again, from its kept start, and is told as queued. A job this process made is passed over, so a
   * search run again after a failed one marks only the jobs a restart truly cut off; so is a record in
   * the user's store that names another user, which is neither kept nor told (it is logged).
   */
  async #recover(user: string): Promise<void> {
    const { store, clock, log } = this.#core.env;
    const done: Promise<unknown>[] = [];
    // At most one resumed job per standing `(chat, key)` may claim `standingRestartRun`, and sibling jobs on a claimed key must not stop it.
    const claimedStandingKeys = new Set<string>();
    const deferredStandingEnd: { view: JobView; unkept?: SeatUnkept }[] = [];
    // The owner's switches first, so a job queued again meets them: held or switched off, it keeps waiting.
    this.#switches.set(user, switchesOf(await store.get({ user }, SWITCHES)));
    const found = await store.jobs.list({ user }, { states: [...UNDER_WAY] });
    // The oldest first, so the jobs that waited are queued again in the order they were started.
    for (const kept of [...found.jobs].reverse()) {
      // Its record of its spend says what its own agents spent and its limits counted as its last call ended, which a kill between the two writes may have left its record without: the record is put right from it (task 4.87).
      const spent = kept.state === "running" || kept.state === "asking" ? await readJobSpent(store, user, kept.id) : undefined;
      const view: JobView = spent !== undefined ? { ...kept, usage: spent.usage, counted: spent.counted } : kept;
      if (this.#made.has(view.id)) continue;
      if (view.scope.user !== user) {
        log.warn("A kept job names another user than the one whose store holds it, and is passed over.", { job: view.id, user, names: view.scope.user });
        continue;
      }
      // A job whose start said so never goes on or waits again by itself (`JobStart.afterRestart`).
      const again = view.afterRestart !== "interrupted";
      if (again && (view.state === "queued" || view.state === "held") && (await this.#again(view))) continue;
      let unkept: SeatUnkept | undefined;
      if (again && (view.state === "running" || view.state === "asking")) {
        const went = await this.#resumed(view, spent?.through, claimedStandingKeys);
        if (went.going) continue;
        unkept = went.unkept;
      }
      if (view.key !== undefined && view.scope.chat !== undefined) {
        deferredStandingEnd.push({ view, ...(unkept !== undefined ? { unkept } : {}) });
        continue;
      }
      // Its task in its database is ended, so nothing of it runs: a later Resume starts it afresh.
      await this.#endTask(view);
      const afterSpent = view.state === "running" || view.state === "asking" ? await readJobSpent(store, user, view.id) : undefined;
      const settledView: JobView = afterSpent !== undefined ? { ...view, usage: afterSpent.usage, counted: afterSpent.counted } : view;
      const { asks: _asked, unkept: _was, ...cut } = settledView;
      const interrupted: JobView = { ...cut, state: "interrupted", ended: clock.now(), stoppedBy: { by: "engine", reason: "restart" }, ...(unkept !== undefined ? { unkept } : {}) };
      done.push(this.#keep(interrupted));
      this.#tell(interrupted);
    }
    for (const { view, unkept } of deferredStandingEnd) {
      const standingKey = `${view.scope.chat!}\0${view.key!}`;
      if (!claimedStandingKeys.has(standingKey)) await this.#endTask(view);
      const afterSpent = view.state === "running" || view.state === "asking" ? await readJobSpent(store, user, view.id) : undefined;
      const settledView: JobView = afterSpent !== undefined ? { ...view, usage: afterSpent.usage, counted: afterSpent.counted } : view;
      const { asks: _asked, unkept: _was, ...cut } = settledView;
      const interrupted: JobView = { ...cut, state: "interrupted", ended: clock.now(), stoppedBy: { by: "engine", reason: "restart" }, ...(unkept !== undefined ? { unkept } : {}) };
      done.push(this.#keep(interrupted));
      this.#tell(interrupted);
    }
    // Its own writes alone: other users' jobs may be running and writing meanwhile.
    await Promise.all(done);
    this.#recoveredDone.add(user);
    for (const id of [...this.#made]) {
      if (!this.#live.has(id)) this.#made.delete(id);
    }
    // Start recovered jobs only after `#recovery(user)` has settled so any view or tool calling `jobs.list()` resolves immediately without deadlocking on `#recovery(user)`.
    if (!this.#closed) {
      queueMicrotask(() => {
        if (!this.#closed) this.#next();
      });
    }
  }

  /**
   * A job that was running or asking when the process stopped, on a host that gives each root session
   * a database (build 2): where its task is live in its database and `durable.resumeJobs` is on, it
   * goes on there as it stood, waiting for its place again, its spend counting on from what it had;
   * one that was asking still asks, its question kept, and makes no call until the owner answers.
   * Going on once it is queued. Not, and it is kept as interrupted with Resume as before: no database,
   * no live task of it there (a job of an earlier build), the setting off, or it could not be made
   * again (logged); where that was because its database could not be opened, with why (`unkept`).
   */
  async #resumed(view: JobView, through: CallsThrough | undefined, claimedStandingKeys: Set<string>): Promise<{ going: true } | { going: false; unkept?: SeatUnkept }> {
    const core = this.#core;
    const { env } = core;
    if (env.durable === undefined) return { going: false };
    const { scope } = view;
    let found: Awaited<ReturnType<typeof liveJob>>;
    try {
      const guidance = loadGuidance(env.files, scope);
      const settings = await readSettings(guidance, env, scope);
      if (!settings.durable.resumeJobs) return { going: false };
      if (view.key !== undefined && scope.chat !== undefined) {
        const standingKey = `${scope.chat}\0${view.key}`;
        if (claimedStandingKeys.has(standingKey)) return { going: false };
        const standing = core.standing;
        const records = standing?.records;
        if (standing === undefined || records?.standingRestartRun === undefined) return { going: false };
        const runKey = await records.standingRestartRun(scope.user, scope.chat, view.key);
        if (runKey === undefined) {
          const doneStretch = await records.standingJobStretch?.(scope.user, scope.chat, view.key, view.id);
          if (doneStretch !== undefined && doneStretch.status === "done") {
            const finished: JobView = { ...view, state: "done", ended: env.clock.now(), ...(doneStretch.words !== undefined && doneStretch.words !== "" ? { report: doneStretch.words } : {}) };
            this.#tell(finished);
            await this.#keep(finished);
            return { going: true };
          }
          return { going: false };
        }
        const spend = await core.usage.spend(scope.user);
        const prepared = await prepareJob(
          { ...core, jobs: this },
          {
            id: view.id,
            scope,
            call: startOf(view),
            ...(view.startedBy !== "user" ? { by: view.startedBy } : {}),
            ...this.#starterOf(view.startedBy),
            spend,
            ...(view.limits !== undefined ? { limits: view.limits } : {}),
            ...(view.owed === true ? { owed: true as const } : {}),
            goOn: { used: view.usage, counted: view.counted ?? view.usage, ...(through !== undefined ? { through } : {}), ...(view.more !== undefined ? { more: view.more } : {}) },
            resumeStanding: { key: view.key, runKey },
          },
        );
        if (!("run" in prepared)) {
          env.log.warn("A standing job a restart cut off could not go on; it is kept as interrupted.", { job: view.id, agent: view.agent });
          return { going: false };
        }
        claimedStandingKeys.add(standingKey);
        const { asks, ended: _ended, stoppedBy: _stopped, unkept: _was, ...rest } = view;
        const asking = view.state === "asking" && asks !== undefined;
        if (asking) core.hub.holds.add(view.id, "asking");
        this.#enqueue({ ...rest, state: asking ? "asking" : "queued", ...(asking ? { asks } : {}) }, prepared, jobCountsFor(prepared.settings, prepared.connection), { deferStart: true });
        return { going: true };
      }
      const owner = { user: scope.user, ...(scope.chat !== undefined ? { chat: scope.chat } : {}), session: scope.session };
      found = await liveJob(core.seats, env.durable, owner, settings.durable, view.id, "work", env.log);
      if (found === undefined) return { going: false };
      const spend = await core.usage.spend(scope.user);
      // Its agent's work goes on as its database keeps it; where that cannot be read, from its session, under the line a resumed job goes on under.
      const line = lines(await guidance.part(LINES_PART))?.line("resumed", {});
      const prepared = await prepareJob(
        { ...core, jobs: this },
        {
          id: view.id,
          scope,
          call: startOf(view), memberIds: view.memberIds, afterRestart: view.afterRestart,
          ...(view.startedBy !== "user" ? { by: view.startedBy } : {}),
          ...this.#starterOf(view.startedBy),
          spend,
          ...(view.limits !== undefined ? { limits: view.limits } : {}),
          goOn: { used: view.usage, counted: view.counted ?? view.usage, ...(through !== undefined ? { through } : {}), ...(view.more !== undefined ? { more: view.more } : {}), ...(line !== undefined ? { line } : {}) },
          resume: found,
        },
      );
      if (!("run" in prepared)) {
        env.log.warn("A job a restart cut off could not go on; it is kept as interrupted.", { job: view.id, agent: view.agent });
        return { going: false };
      }
      const { asks, ended: _ended, stoppedBy: _stopped, unkept: _was, ...rest } = view;
      const asking = view.state === "asking" && asks !== undefined;
      // A job that asked still asks: its agents wait at their next call until he answers.
      if (asking) core.hub.holds.add(view.id, "asking");
      this.#enqueue({ ...rest, state: asking ? "asking" : "queued", ...(asking ? { asks } : {}) }, prepared, jobCountsFor(prepared.settings, prepared.connection), { deferStart: true });
      found = undefined;
      return { going: true };
    } catch (error) {
      env.log.error("A job a restart cut off could not go on; it is kept as interrupted.", { job: view.id, error: errorWords(error) });
      return { going: false, ...(failedOpen(error) !== undefined ? { unkept: unkeptOf(error) } : {}) };
    } finally { found?.release(); }
  }

  /** Ends a job's task in its database, where it is live there, so nothing of it runs after it is kept as interrupted; one of an earlier build, or of a host that gives no database, has none. A failure is logged. */
  async #endTask(view: JobView): Promise<void> {
    const core = this.#core;
    const { env } = core;
    if (env.durable === undefined) return;
    const { scope } = view;
    try {
      if (view.key !== undefined && scope.chat !== undefined) {
        await core.standing?.stop(scope.user, scope.chat, view.key);
        return;
      }
      const settings = await readSettings(loadGuidance(env.files, scope), env, scope);
      await endJob(core.seats, env.durable, { user: scope.user, ...(scope.chat !== undefined ? { chat: scope.chat } : {}), session: scope.session }, settings.durable, view.id, env.log);
    } catch (error) {
      env.log.error("A job's task could not be ended in its database.", { job: view.id, error: errorWords(error) });
    }
  }

  /** A job that was waiting when the process stopped waits again, from its kept start; false when it cannot be made again (logged), and it is then kept as interrupted. */
  async #again(view: JobView): Promise<boolean> {
    const { log } = this.#core.env;
    try {
      const spend = await this.#core.usage.spend(view.scope.user);
      const prepared =
        view.check !== undefined
          ? await prepareTagCheck({ ...this.#core, jobs: this }, { id: view.id, scope: view.scope, spend }, view.check.connection)
          : await prepareJob({ ...this.#core, jobs: this }, { id: view.id, scope: view.scope, call: startOf(view), memberIds: view.memberIds, afterRestart: view.afterRestart, ...(view.startedBy !== "user" ? { by: view.startedBy } : {}), ...this.#starterOf(view.startedBy), spend, ...(view.limits !== undefined ? { limits: view.limits } : {}), ...(view.owed === true ? { owed: true as const } : {}) });
      if (!("run" in prepared)) {
        log.warn("A job that was waiting could not be queued again.", { job: view.id, agent: view.agent });
        return false;
      }
      this.#enqueue(view, prepared, jobCountsFor(prepared.settings, prepared.connection), { deferStart: true });
      return true;
    } catch (error) {
      log.error("A job that was waiting could not be queued again.", { job: view.id, error: errorWords(error) });
      return false;
    }
  }
}
