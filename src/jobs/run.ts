// One job's run (§13.5): a run of its own, with its own trace and the user's limits on a job's run.
// Its first agent is made from a definition and a brief as `delegate` makes a sub-agent, and holds
// what its definition lists of RPH's own tools and the host's, with the gate, the rules and the
// sub-agents a turn's agents have. A job has no reply: the reply tools are not among its tools. A
// job started from a turn holds that turn's prompt (R-16): its prompt tools and `prompt:` names read
// the prompt RPH kept for that turn, so a mapper run as a job maps it. A job of a chat that no turn
// started (the owner's own, as his "Map again") holds the chat's newest kept prompt instead.
import { accounted } from "../durable/activity";
import { check } from "../evidence/storage";
import { assignJob, openJob, type JobOpening } from "./opening";
import { jobPin } from "./controls";
import { digest } from "../harness/authority";
import type { FailedCall, JobTrace } from "./trace";
import { beginControls, endControls, stockControls } from "../harness/stock-controls";
import type { SubmissionId } from "@earendil-works/pi-durable";
import type { Watches } from "../harness/watches";
import type { Message } from "@earendil-works/pi-ai";
import type { StockWorkTools } from "../harness/stock-work-tools";
import { WORK_TOOLS } from "../tools/work";
import { workChildren } from "../work/children";
import { localHubs } from "../harness/local-controls";
import { stockSpeech } from "../harness/stock-speech";
import { stockRunner, type StockEvidence } from "../harness/stock-evidence";
import { AGENT_TOOLS, agentDrop, agentMessage, askAuthor, delegate, listenTool, readerSettingsOf, sayTool, task, Team, type TeamDeps } from "../agents";
import type { DelegateCall } from "../agents/tools";
import type { CarryProgress, AgentRef, Environment, JobLimits, JobResumeOptions, JobTarget, JobWrite, JsonObject, JsonValue, LimitHit, LoreEntry, ModelsApi, RuleFiring, RuleThen, RunAs, RunScope, Scope, SeatUnkept, StorePort, ToolCtx, Usage } from "../contract";
import { canUseTool, createFacts, loadGuidance, type PartFields, rightState, windowRight } from "../files";
import type { RecordGeneralRun } from "../harness/general-runs";
import type { Fields, RuleMemory } from "../files/api";
import type { OpenTurn } from "../harness/turn";
import { AgentRuns } from "../harness/agent-run";
import { Judges } from "../harness/judge";
import type { LiveHub } from "../harness/live";
import { lines, refusalFallback, type RunMeans, runMeans, runnerTexts, runnerTextsOf, template } from "../harness/means";
import { ABSENT_TOOLS, unheldTools } from "../harness/own";
import { callTerms, interruptFor, readSettings, type Settings } from "../harness/settings";
import { type DaySpend, emitDeadTrace, storedUsage, type UsageBook } from "../harness/usage";
import { windowOverFacts, Windows } from "../harness/window";
import type { External } from "../external";
import { agentJson, hookSettings, Hooks, scopeJson } from "../external/hooks";
import { joined, ofStartersWindow } from "../agents/attachments";
import type { CallsThrough, RunCall } from "../loop/types";
import { addUsage } from "../loop/budget";
import { keySegment } from "../keys";
import { sessionScope } from "../sessions/book";
import type { PiSessionStore } from "../durable/session-record";
import { keptWork } from "../sessions/work";
import { answerUnanswered, cutAt, holdsCutOff, writesIn } from "../harness/resume";
import { userMessage } from "../harness/prompt";
import { type AgentOutcome, type AgentRecord, type AgentRunner, Budget, emptyUsage, leftFact, type WorkMaker, type LoopTool, type LoopToolResult, type ParentCall, type RunnerTexts, RunTrace, type Work } from "../loop";
import type { ModelSource } from "../model/source";
import type { Ratios } from "../model/ratio";
import { answer, fileFind, fileRead, fileWrite, type OwnTool, Registry, replyEdit, replyRelease, type ReplyWork, SESSION, sessionTool, todo, type ToolText, toolTextOf, type Words, writeReply } from "../tools";
import { BASE_TOOLS, baseTools } from "../tools/base";
import type { PullSizes } from "../tools/pull";
import { pullSizes } from "../harness/door";
import { SEARCH_TOOLS, searchTools } from "../tools/search";
import { CONTRACT_TOOLS } from "../tools/artifact";
import { WINDOW, windowTool } from "../tools/window";
import { WINDOW_WRITE, windowWriteTool } from "../tools/window-write";
import { type PictureMeans, pictureDraw, picturesNamed, type PictureToolDeps } from "../tools/picture";
import { CODEMODE, codemodeAllowed, codemodeTool, scriptModels } from "../tools/codemode";
import type { Scripts } from "../harness/scripts";
import { DRAW_TOOL } from "../files/api";
import { HeldPlace, PlaceLine } from "../loop/line";
import type { CauseHandle, CauseRun, PieceBond, SayAnswer, SessionKey, Speaker, StretchTeam } from "../standing/api";
import type { OwnerRun, Standing } from "../standing/standing";
import type { OpenWindowsDeps, SharedWindows } from "../windows/api";
import { JOB_START, jobStart, type JobsWork } from "./tool";
import { JOB_SEARCHED, jobTools } from "./tools";
import { jobCauseHold, turnHold } from "./hold";
import { keptPrompt, PROMPT_TOOLS, promptMapWrite, promptSlice, promptSlices, promptTool, type TurnPrompt } from "../prompt";
import type { Seats } from "../durable/seats";
import { type FoundJob, type SeatedJob, seatJob } from "../durable/jobs";
import { unkeptOf } from "../durable/unkept";
import type { Uncarried } from "../durable/carry";
import type { Joins } from "../loop/types";
import type { FirstAgent, TalkOpened, TeamLoops } from "../agents/team";

/** RPH's own tools a job's agents may hold, each described by its file in `.tools/`. */
const JOB_TOOLS = ["file_read", "file_find", "file_write", "todo", ...AGENT_TOOLS, SESSION, ...BASE_TOOLS, ...SEARCH_TOOLS, JOB_START, ...JOB_SEARCHED, ...PROMPT_TOOLS, WINDOW, WINDOW_WRITE, DRAW_TOOL, CODEMODE] as const;

/** The reply's tools, which a stretch's own run holds where it is made while the turn it is tagged with is open. */
const REPLY_TOOLS = ["write_reply", "reply_edit", "reply_release"] as const;

/** What every job's run shares: the harness's. */
export interface JobCore {
  jobTrace?: import("../harness/stock-reads").StockReads["job"];
  evidence?: StockEvidence;
  workTools?: StockWorkTools;
  contractTools?: import("../harness/stock-contract-tools").ContractMount;
  controlProducer?: import("../harness/stock-evidence").EvidenceProducer;
  env: Environment;
  ids(): string;
  models: ModelSource;
  /** What `picture_draw` draws and reads pictures with. */
  pictures: PictureMeans;
  /** The harness's sandbox for scripts in code mode, which an agent holds where the owner has switched code mode on; none: code mode is held by none. */
  scripts?: Scripts;
  connections: ModelsApi;
  hub: LiveHub;
  usage: UsageBook;
  /** The harness's Pi session store: each agent of a job is a session of its own (§11), opened as it starts and closed at the job's end. */
  sessions: PiSessionStore;
  /** The harness's jobs, for a job's agent that holds `job_start`. */
  jobs: JobsWork;
  /** His own tools and rule commands (C3). */
  external: External;
  /** The keepers of the values parts were rendered with (C17): each job's guidance is given one, and the harness waits for their writes as it closes. */
  fields: PartFields;
  /** The root sessions' seats (build 2): a job's agents run on its root session's, kept where the host gives it a place, else in memory. */
  seats: Seats;
  /** The watches on the files guidance is loaded from: what is read before each request is read again only where they say a file changed. None: it is read every time. */
  watches?: Watches;
  /** The chat's standing sessions: a run's words reach them, and a job whose agent's definition stands is that session's stretch. None: no call reaches a session. */
  standing?: Standing;
  /** The chat's shared windows as they stand at its head (its scenes' and its own), for a run of no turn's folder, its window changes traced on `trace`; with `ofTurn` (a stretch's own run), those of `scope`'s session, where its waking words were said, with those the turn of `scope` keeps too. None: there are none here. */
  sharedWindows?(scope: Scope, trace: RunTrace, track: (write: Promise<unknown>) => void, ofTurn?: boolean, windowRight?: OpenWindowsDeps["windowRight"]): Promise<SharedWindows>;
  /** Records runs that fell back to general keys for `DefinitionsApi.generalRuns`. */
  recordGeneralRun?: RecordGeneralRun;
  /** The ratio each connection's own reports show, every count of its agents' is made at; none: every count is at `tokens.charsPerToken`. */
  ratios?: Ratios;
  /** Called when a job tied to a turn begins, so the harness marks that turn active again (`4.45 (b)`). */
  onTurnJobStarted?(scope: Scope): void;
  /** Called when a job tied to a turn ends, so the harness can persist post-release scratch and check whether the turn has settled (`4.45 (b)`). */
  onTurnJobEnded?(scope: Scope): void;
}

/** A job the owner went on with after it failed, was cancelled or was cut off by a restart (`JobsApi.resume`): what cut it off, and his options. */
export interface JobResume {
  cause: "failed" | "cancelled" | "restart";
  options: JobResumeOptions;
}

/** What a job is asked: its run's id, where it runs, its definition and brief as `delegate` takes them, and who started it with which call. */
export interface JobAsk {
  ownerRequest?: string;
  previous?: JobTarget;
  memberIds?: string[];
  afterRestart?: "interrupted";
  id: string;
  /** Its chat, its own session, and the turn that started it, where one did. */
  scope: RunScope;
  call: DelegateCall;
  by?: AgentRef;
  parent?: ParentCall;
  /**
   * For a job an agent of another job started: that job's limits while its run is under way
   * (`PreparedJob.bound`), asked at each count and each check, whichever run of it that is (one gone
   * on with after a restart, or carried on by the owner), so a chain of jobs spends no more than the
   * first one may. Its calls and tokens count against them too; while that run is not under way they
   * count into none of it. Until the new job has made a call (`made`), its starter's spent call
   * allowance still holds the first request even if that run has ended.
   */
  over?: (made: number) => Budget | undefined;
  /** What the user's agents have spent in the last 24 hours, every agent's and his jobs' alone, as it stands each time it is asked: the daily caps this job's calls are held to. */
  spend: DaySpend;
  /** Limits of its own from the start. The owner's own start (none names an agent) gives his word for this job: each stands in place of the settings', looser or tighter. An agent's start only makes each tighter than the settings', never looser. */
  limits?: JobLimits;
  /**
   * A job that goes on (§13.5): carried on with more after it stopped at one of its limits, or
   * resumed after a restart cut it off. Its agent starts from its own work as its session kept it,
   * then `line` (`.prompts/jobs.md`'s words); its limits count on from what they had counted
   * (`counted`), its report from what its own agents had spent (`used`), with what the owner gave it
   * beyond its limits (`more`) added to each. `resume`: the owner went on with it after it failed,
   * was cancelled or was cut off by a restart, as `options` say: its agent starts from its earlier
   * work as its own conversation holds it where it ran on a seat (else as its session kept it,
   * without its thinking), cut back to a point where they name one, then the line `resumed_after`;
   * its first agent runs on the connection, model and effort they name.
   */
  goOn?: { used: Usage; counted: Usage; through?: CallsThrough; more?: JobLimits; line?: string; resume?: JobResume };
  /**
   * A run of a talk, not of a job (§13.4, build 2): its thread `scope.session`, with the agent
   * `call.agent` names. Its agent has no brief; it works on `loop`, its thread's conversation, which
   * keeps its work from one message to the next, and its work begins with what the thread was given
   * and no run took: the user's message, stored there before the run (`Seat.give`), and any given
   * at work that an earlier run ended before taking. `memory`: what the thread's rules remembered
   * after its last run, each run counting as a turn of the thread, so `repeat: once per session` and
   * `after N turns` hold across its messages. `opened`: what its agent's opening block was made from
   * at the thread's last message, and where the one it is made from now is told (`Team.talker`). It
   * is no job: no job's hooks run for it, and its agents' writes are no job's.
   */
  /** `untold`: what the open of the chat's database could not carry of its earlier databases, which this run of the talk tells on its trace (`HeldSeat.untold`). */
  talk?: { loop: WorkMaker; loops: TeamLoops; memory?: RuleMemory; opened?: TalkOpened; untold?: Uncarried[]; carried?: CarryProgress[]; purpose?: string };
  /** A job a restart cut off, found live in its root session's database (build 2): its agent's work goes on there as it stood, the call the restart cut off answered as cut off, and its run counts on from `goOn.used`. Where the database cannot be opened again, it goes on as `goOn` says. */
  resume?: FoundJob;
  /** Work owed (4.45 (c)): a standing session's piece tied to `scope.turn`; stopping it stops its own stretch and helpers, leaving woken standing sessions to finish. */
  owed?: true;
  /** A standing job a restart left parked on its session's conversation (`standing:<key>`): take up `runKey` instead of sending the brief again. */
  resumeStanding?: { key: SessionKey; runKey: SubmissionId };
  /**
   * A run of its own for a standing session's stretch, whoever woke it (`StandingDeps.ownerRun`),
   * its scope where the words that woke it were said, tagged with their turn, and `call.agent` its
   * definition: no first agent, and nothing of a job's; the session's stretch, which the standing
   * sessions begin and end, is its work. It is held to its agents' definitions' limits and the user's
   * day alone, and, while `bond` answers one (the job whose words woke it, else the turn it is tagged
   * with, while that run is open), to that run's limits too, and held while that run is. While `turn`
   * answers one, the turn lends it what it gave the pieces it ran as its guests (`OpenTurn`).
   * `cause` is the cause its agents' words carry, the stretch's; `numbers`, the handles its helpers
   * are numbered by, its session's. `signal` stops it. `job` names the job whose words caused it, so
   * holding that job's cause holds this piece even after the job's own run ends.
   */
  owner?: { signal: AbortSignal; cause?: () => CauseHandle | undefined; bond?: () => PieceBond | undefined; turn?: () => OpenTurn | undefined; numbers?: Map<string, number>; job?: string };
}

/** How a job's run ended: its agent's outcome, what its own agents spent, what its limits had counted (those, with what the pieces its words woke and the jobs its agents started spent), and a limit of the run's own it reached. */
export interface JobEnd {
  outcome: AgentOutcome;
  usage: Usage;
  /** None: its limits counted its own agents alone. */
  counted?: Usage;
  limit?: LimitHit;
  /** What goes after its agent's text in the job's report: what his job-end hooks added (§5.4 "Hooks"), then, for a run that could not keep its session, why it failed. */
  added?: string[];
}

/** A job his job-start hook kept from starting (§5.4 "Hooks"): the hook, and its reason for whoever started it. */
export interface JobHooked {
  blocked: { hook: string; reason: string };
}

/** A job's run, made and ready: the settings and connection its limits are read from, its trace, what its agents spend against its limits, and the user's day, held to its settings. */
export interface PreparedJob {
  control?: Awaited<ReturnType<typeof jobPin>>;
  settings: Settings;
  connection: { id: string | null; name: string | null };
  /** How many jobs whose first agent is of its definition run at once, as its files set it for the job's run (`jobs.atOnce`); none where they set none. */
  atOnce?: number;
  /** Optional host per-purpose concurrency bound (`Environment.jobBound`, task 4.49): group name and max concurrent jobs in that group. */
  purposeBound?: { group: string; atOnce: number };
  agent: AgentRef;
  trace: RunTrace;
  /** Its limits: what its own agents spend counts here, with what the pieces its words woke spend while it runs and what the jobs its agents start spend (`JobAsk.over`); what it reports is its own agents' alone. */
  limits: Budget;
  /** This run's ceiling on calls, for the first check of a job its agent starts (`JobAsk.over`). */
  callLimit?: number;
  /** Its limits while its run is under way, what a job one of its agents started counts into (`JobAsk.over`); none while it is not. None: its agents start no job (a tag check). */
  bound?(): Budget | undefined;
  /** What all of the user's jobs have spent today, held to this job's `jobs.tokensPerDay`: a call of any of its agents past it is not made. */
  day: Budget;
  /** What the agents found nobody to give them: the names in the job's `attach` that nobody could find. */
  missing: string[];
  /** A message for its first agent while it works (a talk's next message), as `as` says it joins (a steer at its next call, by default, or a follow-up once it would end): false where it is not working. None: it takes none (a tag check). */
  tell?(text: string, as?: Joins): boolean;
  /** What its rules remember now (a talk keeps it with its thread for the next message). None: it has no rules (a tag check). */
  ruleMemory?(): RuleMemory;
  /** Runs it to its end. `hearing` is told what its agent writes, what all its agents have spent and each write any of them makes, as they happen; the signal stops every agent of it. */
  run(signal: AbortSignal, hearing: JobHearing): Promise<JobEnd>;
  /**
   * The calls of the job's own agents that a restart cut off, read from their conversations' records
   * as its run is taken up (`durable/spent.ts`). Those past the calls of each agent its record of its
   * spend had counted (`JobSpent.through`) count in what its own agents spent and in what its limits
   * count, as a call that ended does, and its record is kept; the user's day gains the same, past the
   * same bound. The run's book, which nothing kept while the run was cut off, gains every one of them,
   * so it says what the job's record says. Answers those the day lacked, which the run tells again.
   * None for a talk's run or a stretch's.
   */
  madeUp?(calls: readonly RunCall[]): Promise<RunCall[]>;
  /** The job ends without its run having begun (refused, cancelled while it waited): what it holds is let go. Nothing where it ran. */
  release(): Promise<void>;
  /**
   * RPH stops, and the job is to go on at its next start: where it runs on its root session's seat,
   * the seat is closed now, its run stopped where it stands and its task left live in its database
   * for the next start to take up, and true; what the run does after is none of the job's (no hook,
   * no end). False where it has no seat: it is stopped as any job is.
   */
  leave(): Promise<boolean>;
  /** Its run goes on from where a restart or a stop of RPH left it in its database. */
  resumed: boolean;
  /** The standing session its work is, where its agent's definition stands (`JobView.key`). */
  key?: SessionKey;
  /** Stops this job's own stretch (and helpers) before its next model request, keeping what it recorded so far (`4.45 (d)`). */
  stopAtNextRequest?(): void;
}

/** What a job's run tells its job as it goes, so the job's record is true if the process is cut off: its first agent's latest text, each write, and, as each call counted into its limits ends while it runs (its own agents', a piece's its words woke, a job's its agents started), what its own agents had spent as the last of theirs ended and what its limits have counted. */
export interface JobHearing {
  text(text: string): void;
  spent(usage: Usage, counted: Usage): void;
  wrote(write: JobWrite): void;
}

/**
 * A job's own record of its spend (task 4.87), kept in the user's store beside his job's record and
 * gone with it: what its own agents spent, what its limits counted (as `JobView.usage` and `counted`
 * hold them), and the highest call number of each of its agents (by handle) those hold, written in one
 * write as each call counted into its limits ends. It is the harness's own: the job's record is a sum
 * with no calls named in it, written apart, so after a kill only this says which calls the sums hold.
 * A job under way that a restart cut off counts on from it, and its record is put right from it.
 */
export interface JobSpent {
  failedCall?: FailedCall;
  usage: Usage;
  counted: Usage;
  through: CallsThrough;
}

/** Where a job's record of its spend is kept in the user's store: `jobs/spent/<job>`, the job's id a key segment. */
export function jobSpentKey(job: string): string {
  return `jobs/spent/${keySegment(job)}`;
}

/** A job's record of its spend, as the user's store keeps it; none for a job of an earlier build, or one whose record is not one. */
export async function readJobSpent(store: StorePort, user: string, job: string): Promise<JobSpent | undefined> {
  const kept = await store.get({ user }, jobSpentKey(job));
  if (typeof kept !== "object" || kept === null || Array.isArray(kept)) return undefined;
  const through = kept["through"];
  if (typeof through !== "object" || through === null || Array.isArray(through)) return undefined;
  return { usage: storedUsage(kept["usage"]), counted: storedUsage(kept["counted"]), through: Object.fromEntries(Object.entries(through).flatMap(([agent, call]) => (typeof call === "number" ? [[agent, call]] : []))) };
}

/** Makes a job's run and its first agent, or gives the answer (in `.prompts/delegation.md`'s words) that says why none can be made; for a standing session's stretch, a run of its own with no first agent (`ask.owner`). */
export function prepareJob(core: JobCore, ask: JobAsk & { owner: NonNullable<JobAsk["owner"]> }): Promise<OwnerRun>;
export function prepareJob(core: JobCore, ask: JobAsk): Promise<PreparedJob | LoopToolResult | JobHooked>;
export async function prepareJob(core: JobCore, asked: JobAsk): Promise<PreparedJob | LoopToolResult | JobHooked | OwnerRun> {
  const { scope } = asked;
  // A stretch's own run: what binds it while that run is open, and what the turn it is tagged with lends it while the turn's run is.
  const piece = asked.owner;
  const turn = (): OpenTurn | undefined => piece?.turn?.();
  const bond = (): PieceBond | undefined => piece?.bond?.();
  // The names that moved, as the host gives them, reach every read of its files.
  const moved = core.env.files.moved?.bind(core.env.files);
  // Its files are read, as the turn's agents read them, once a view of the turn's being written is.
  const env: Environment =
    piece?.turn === undefined
      ? core.env
      : {
          ...core.env,
          files: {
            layers: (at) => core.env.files.layers(at),
            places: (at, agent) => core.env.files.places(at, agent),
            ...(moved !== undefined ? { moved } : {}),
            find: (at, query) => core.env.files.find(at, query),
            write: (at, path, op, by) => core.env.files.write(at, path, op, by),
            read: async (at, path, range) => {
              await turn()?.written(path);
              return core.env.files.read(at, path, range);
            },
            readBytes: async (at, path, span) => {
              await turn()?.written(path);
              return core.env.files.readBytes(at, path, span);
            },
          },
        };
  // Each part rendered for the job's agents keeps the values it was rendered with, for the Prompts page's preview (C17).
  const guidance = loadGuidance(env.files, scope, { rendered: core.fields.keeper(env.store, scope, env.log) });
  const [settings, places, toolNotices, goOn, broke, moves] = await Promise.all([readSettings(guidance, env, scope), env.files.places(scope), guidance.part("tool-notices"), guidance.part("continue-after-rule"), guidance.part("continue-after-break"), guidance.moved()]);
  // A job asked of a definition by a name that moved, or kept under one, goes on under the new name.
  const named = moves.definition(asked.call.agent);
  const ask: JobAsk = named === asked.call.agent ? asked : { ...asked, call: { ...asked.call, agent: named } };
  const answers = lines(toolNotices);
  const words: Words = (name, fields) => answers?.line(name, fields);
  const texts = runnerTexts(words, template(goOn), template(broke), settings.schemaShown);
  // Each definition's, as it words them, read once a run.
  const textsBy = new Map<string, Promise<RunnerTexts>>();
  // A stretch's own run is held besides while the run that binds it, its turn tag, or its causing job is held; a job's run is held by its job-cause hold, and an owed job also by its turn tag.
  const extraHolds = (): readonly string[] => {
    const out: string[] = [];
    if (piece !== undefined) {
      const binds = bond();
      if (binds !== undefined) out.push(binds.run);
      const jobId = piece.job ?? (binds !== undefined && binds.run !== turn()?.run ? binds.run : undefined);
      if (jobId !== undefined) out.push(jobCauseHold(scope.user, jobId));
      if (piece.job === undefined && scope.chat !== undefined && scope.turn !== undefined) out.push(turnHold(scope.user, scope.chat, scope.turn));
    } else if (ask.talk === undefined) {
      out.push(jobCauseHold(scope.user, ask.id));
      if (ask.owed === true && scope.chat !== undefined && scope.turn !== undefined) out.push(turnHold(scope.user, scope.chat, scope.turn));
    }
    return out;
  };
  const children = workChildren(core.env);
  // A protected Talk's trace issuer is enrolled for the lead alone. Keep
  // child events on the Team, outside that issuer's record and stream.
  const sink: Environment["trace"] = ask.talk && children ? {
    event(record) { if (record.agent?.id === firstAt.id) env.trace.event(record); },
    delta(delta) { if (delta.agent === firstAt.id) env.trace.delta(delta); },
    flush: () => env.trace.flush(),
  } : env.trace;
  const producer = !ask.by && !ask.talk && !ask.owner && core.controlProducer?.job ? core.controlProducer : undefined;
  let publication: JobTrace | undefined;
  const tee = core.hub.tee(sink, scope, () => settings.liveBacklog);
  const trace = new RunTrace(
    core.jobTrace ? { ...tee, event: record => tee.event(publication?.project(record) ?? record) } : tee,
    scope,
    ask.id,
    env.clock,
    core.hub.holds.of(ask.id, extraHolds),
    !!producer && !!core.jobTrace,
  );
  /** Where the job's first agent runs, once it is made: its handle, and the key of the session whose stretch it is where its agent stands. A stretch's own run has neither. */
  const firstAt: { id?: string; key?: SessionKey } = {};
  /** What an agent of the run runs on and is held to in `run`, by the one order over the run's files (`runMeans`). */
  const means = (agent: string, run: RunAs): Promise<RunMeans> => runMeans({ connections: core.connections, scope, log: env.log, guidance, settings }, agent, run);
  /** The run of the job's first agent: a talk's for the agent the user talks with; else a job's, a piece of its own session's too where its agent stands. */
  const firstRun = (): RunAs => {
    const purpose = ask.talk !== undefined ? ask.talk.purpose : ask.call.for;
    return {
      ...(ask.talk !== undefined ? { ways: ["talk"] as const } : firstAt.key !== undefined ? { session: firstAt.key, ways: ["session", "job"] as const } : { ways: ["job"] as const }),
      ...(purpose !== undefined ? { purpose } : {}),
    };
  };
  /** The run an agent of the run was made for: checks stretch teams and main team first for exact scenario (including `purpose`, `playsUser`, `weighty`). */
  const runOf = (agent: AgentRef): RunAs => {
    for (const st of stretchTeams) {
      const r = st.runOf(agent.id);
      if (Object.keys(r).length > 0) return r;
    }
    const r = team.runOf(agent.id);
    if (Object.keys(r).length > 0) return r;
    return agent.key !== undefined ? (agent.key === firstAt.key ? firstRun() : { session: agent.key, ways: ["session"] }) : agent.id === firstAt.id ? firstRun() : {};
  };
  /** The place the job's first agent holds in the chat's line while it works (`limits.chat.agentsAtOnce`), once it has one. */
  let firstPlace: HeldPlace | undefined;
  /** While its run waits for a place in the chat's line, or for a deferred provider answer, its time does not run: what holds its clock, once its run runs. */
  let pauseClock: (() => () => void) | undefined;
  const lined = (): (() => void) => pauseClock?.() ?? (() => undefined);
  /** Whether runs here may ask for deferred lower-price answers: detached background jobs and work owed with no open turn waiting; never a talk with the owner. */
  const canDefer = (): boolean => ask.talk === undefined && ask.owner?.turn?.() === undefined;
  /** Its run is under way: what binds a piece its words wake (`CauseRun.bond`) holds while it is. */
  let running = false;
  /** The limit its time reached, once it has. */
  let timeUp: LimitHit | undefined;
  // The memory of the rules of the turn a stretch's own run is tagged with, while the turn's run is open: what fires in either counts in both.
  const sharedRules = turn()?.rules();
  const watches = core.watches;
  const ofChat = scope.chat;
  const rules = await guidance.ruleRun({
    ...(watches !== undefined && ofChat !== undefined ? { fresh: (read) => watches.fresh({ user: scope.user, chat: ofChat, session: scope.session }, read) } : {}),
    // A rule's glob of tools matches a tool by a name it bore before that no tool of the run bears now, as the registry knows them.
    toolFormerly: (tool) => registry?.formerly(tool) ?? [],
    facts: createFacts(env.facts, async (_scope, agent) => {
      const open = ((runners.get(agent.id) ?? stretchRunners.get(agent.id))?.todo() ?? []).filter((item) => !item.done);
      const runner = [...working].find((entry) => entry.runner.agent.id === agent.id)?.runner ?? stretchRunners.get(agent.id);
      // What is left under its own limits and its run's: a job's limits, or, for a stretch's own run, the turn's or the job's it is bound to while that run is open.
      const left = leftFact(runner?.left() ?? {}, bounds.left());
      // How large the agent's window is, and how much of it the results of its own calls, as its next request would carry it.
      const size = runner?.windowSize();
      const def = size !== undefined ? await guidance.definition(agent.definition, runOf(agent)) : undefined;
      const over = windowOverFacts(size?.tokens, def?.sizes?.tellTokens, windows.of(agent));
      return {
        // The turn's facts that are no agent's own, while the turn a stretch's run is tagged with is open.
        ...turn()?.facts(),
        "todo.open": { count: open.length, names: open.map((item) => item.text) },
        ...(size !== undefined ? { "window.tokens": { count: size.tokens }, "window.resultTokens": { count: size.results } } : {}),
        ...over,
        ...(left !== undefined ? { "limits.left": left } : {}),
      };
    }),
    ...(sharedRules !== undefined ? { memoryOf: sharedRules } : {}),
    ...(settings.ruleWindow !== undefined ? { window: settings.ruleWindow } : {}),
    patternTime: settings.patternTime,
    ...(ask.talk?.memory !== undefined ? { memory: ask.talk.memory } : {}),
    // A pattern that ran out of time is shown in the run's trace and the log (R-55).
    ranOut: (agent, rule, length) => {
      trace.event(agent, undefined, { kind: "rule_failed", rule: rule.rule, path: rule.path, why: "time", length });
      env.log.warn("A rule's pattern ran out of time on a text; that check counted as no match.", { job: ask.id, rule: rule.rule, path: rule.path, length });
    },
    // A stream rule that interrupts reminds instead where the agent's connection is set to.
    stops: async (agent) => {
      const definition = await guidance.definition(agent.definition, runOf(agent));
      if (definition === undefined) return interruptFor(settings, { id: null, name: null }) === "stop";
      // On the connection it runs on in the run it was made for.
      return interruptFor(settings, (await means(definition.name, runOf(agent))).connection) === "stop";
    },
    // A rule's command is asked under the user's `rules.commandTimeoutSeconds`; one that failed shows in the trace and the log, never as a "no".
    command: core.external.ruleCommands(scope.user, settings),
    commandFailed: (agent, rule, why) => {
      trace.event(agent, undefined, { kind: "rule_failed", rule: rule.rule, path: rule.path, why: "command", detail: why });
      env.log.warn("A rule's command could not answer; the rule did not fire.", { job: ask.id, rule: rule.rule, path: rule.path, why });
    },
    // One whose command waits to be switched on, or is off, is in the record once a run, by the name it is switched on by.
    commandWaiting: (agent, rule, state) => trace.event(agent, undefined, { kind: "rule_waiting", rule: rule.rule, path: rule.path, thing: { kind: "rule-command", name: rule.rule, target: rule.command }, state }),
    // An agent started by one of its own definition (a fork, an instance handed a piece) is its caller's work: the rules of a moment speak to the caller.
    instance: (agent) => agent.parent !== undefined && team.definitionOf(agent.parent) === agent.definition,
  });
  for (const problem of rules.problems) env.log.warn("A rule cannot be used.", { path: problem.path, problem: problem.message });
  /** Its run on its root session's seat (build 2), once it has one. */
  let seated: SeatedJob | undefined;
  /** Each standing session's seat's loops, by its key, once a stretch of it began in this run: what that stretch's agent starts runs there. */
  const stretchLoops = new Map<SessionKey, TeamLoops>();
  /** The loops of its root session's seat, for its runs apart from any call: its own seat's, its thread's for a talk, or, for a stretch's own run, its session's (the first stretch it made). Every agent of it is made once it has one. */
  const loops = (): TeamLoops => {
    const found = seated?.loops ?? ask.talk?.loops ?? stretchLoops.values().next().value;
    if (found === undefined) throw new Error(`Run ${ask.id} has no seat yet: its agents run only once it has one.`);
    return found;
  };
  /** What a call of its agents starts, on the seat whose call it is: each seat answers for its own call alone, so the first answer is that seat's. */
  const onCall = async <T>(of: (one: TeamLoops) => Promise<T | undefined>): Promise<T | undefined> => {
    for (const one of [seated?.loops, ask.talk?.loops, ...stretchLoops.values()]) {
      if (one === undefined) continue;
      const found = await of(one);
      if (found !== undefined) return found;
    }
    return undefined;
  };
  /** Why its session's database could not be opened for this run, told once the run has begun. */
  let unkept: SeatUnkept | undefined;
  /** RPH stopped and left its run for its next start (`leave`): what the run does after is none of the job's. */
  let left = false;
  // The settings' limits on a job's run, each given by the start standing in place of the setting where the owner started the job (his word for it, looser or tighter, §12), and made tighter, never looser, where an agent did. The day's limits hold either way.
  const given = ask.limits ?? {};
  const owner = ask.by === undefined;
  const limit = (setting: number | undefined, asked: number | undefined): number | undefined => (asked === undefined ? setting : owner || setting === undefined ? asked : Math.min(setting, asked));
  // What the owner gave it beyond these by carrying it on adds to each (to what its limits had counted, where none was set); its time is that of the run that goes on.
  const more = ask.goOn?.more ?? {};
  const counted = ask.goOn?.counted ?? emptyUsage();
  const plus = (max: number | undefined, extra: number | undefined, spent: number): number | undefined => (extra === undefined ? max : (max ?? spent) + extra);
  const time = more.time !== undefined ? more.time * 1000 : limit(settings.jobs.run.timeMs, given.time === undefined ? undefined : given.time * 1000);
  const calls = plus(limit(settings.jobs.run.calls, given.calls), more.calls, counted.calls);
  const tokensIn = plus(limit(settings.jobs.run.tokensIn, given.tokensIn), more.tokensIn, counted.input);
  const tokensOut = plus(limit(settings.jobs.run.tokensOut, given.tokensOut), more.tokensOut, counted.output);
  const tokens = plus(given.tokens, more.tokens, counted.input + counted.output);
  // A job started by another job's agent spends from that job's run, which spends from the user's jobs' day, which spends from every agent's day; any other, from the jobs' day. The usage book counts every call into the day as it ends, so these budgets only read the counts.
  const everyAgent = new Budget("day", settings.day.tokens !== undefined ? { tokens: settings.day.tokens } : {}, undefined, { spent: ask.spend.all, cachedWeight: settings.cachedWeight });
  const day = new Budget("day", settings.jobs.tokensPerDay !== undefined ? { tokens: settings.jobs.tokensPerDay } : {}, everyAgent, { spent: ask.spend.jobs, cachedWeight: settings.cachedWeight });
  // Its own `tokens` count a cached re-read at the weight the day's job tokens do, so the two limits on a job's tokens mean the same; tokens in and out count in full, as the run limits they tighten.
  // A stretch's own run is no job: it is held to its agents' definitions' limits and every agent's day, and to the limits of the run that binds it while that run is open (the job whose words woke it, else the turn it is tagged with).
  // A job's limits count what its own agents spend, what the pieces its words woke spend while it runs, and what the jobs its agents start spend; what it reports is its own agents' alone, counted into its limits, as a turn keeps the two. A job gone on with goes on with each from its own: its limits from what they had counted, its report from what its own agents had spent.
  // Its record keeps both as each call counted into its limits ends while it runs, whoever made it, so a job cut off goes on from what its limits had counted: what its own agents spent as the last of their calls ended, and what its limits count now.
  /** What its own agents had spent as the last of their calls ended. */
  let ownSpent: Usage = { ...(ask.goOn?.used ?? emptyUsage()) };
  const limits =
    piece !== undefined
      ? undefined
      : new Budget(
          "job",
          { ...(calls !== undefined ? { calls } : {}), ...(tokensIn !== undefined ? { tokensIn } : {}), ...(tokensOut !== undefined ? { tokensOut } : {}), ...(tokens !== undefined ? { tokens } : {}) },
          day,
          {
            cachedWeight: settings.cachedWeight,
            // It holds limits alone: calls and tokens, never a cost, which its own agents' count (`usage`) reports.
            limits: true,
            ...(ask.over !== undefined ? { under: () => ask.over?.(bounds.used.calls) } : {}),
            ...(ask.goOn !== undefined ? { used: { ...ask.goOn.counted } } : {}),
            ended: () => {
              if (!running) return;
              heard?.spent({ ...ownSpent }, { ...bounds.used });
              keepSpent();
            },
          },
        );
  const budget =
    limits === undefined
      ? new Budget("job", {}, everyAgent, { cachedWeight: settings.cachedWeight, under: () => bond()?.limits })
      : new Budget("job", {}, limits, {
          cachedWeight: settings.cachedWeight,
          ...(ask.goOn !== undefined ? { used: { ...ask.goOn.used } } : {}),
          // Told before its limits, which it counts into: a call of its own agents' that ended is in what the record says it spent.
          ended: () => {
            ownSpent = { ...budget.used };
          },
        });
  /**
   * The job's own record of its spend (`JobSpent`): what its own agents spent, what its limits
   * counted, and the calls of each agent those hold, kept in one write as each call counted into its
   * limits ends. Kept once the call that ended is told (`through` is read from its record), a
   * microtask after its count, so the sums and the calls they hold never disagree. A talk's run and
   * a stretch's keep none: they have no job's record.
   */
  const keepsSpent = ask.talk === undefined && limits !== undefined;
  const through: Record<string, number> = { ...(ask.goOn?.through ?? {}) };
  let keeping = false;
  let spentWrite: Promise<unknown> = Promise.resolve();
  const writeSpent = (failedCall?: FailedCall) => {
    const kept: JobSpent = { usage: { ...ownSpent }, counted: { ...bounds.used }, through: { ...through }, ...(failedCall && { failedCall }) };
    const save = () => env.store.set({ user: scope.user }, jobSpentKey(ask.id), kept as unknown as JsonObject);
    spentWrite = spentWrite.then(() => accounted(core.seats.activity, scope.user, "pendingWrites", !failedCall ? save : async () => {
      if (!publication?.accepts(kept)) return;
      const rev = digest(failedCall);
      await save();
      if (control && publication.current()) control.failureRev = rev;
    })).catch((error: unknown) => env.log.error("A job's record of its spend could not be kept.", { job: ask.id, error: error instanceof Error ? error.message : String(error) }));
    tell(spentWrite);
    return spentWrite;
  };
  const keepSpent = (): void => {
    if (!keepsSpent || keeping) return;
    keeping = true;
    queueMicrotask(() => {
      keeping = false;
      writeSpent();
    });
  };
  const madeUp = async (calls: readonly RunCall[]): Promise<RunCall[]> => {
    const past = { ...through };
    const own = calls.filter((call) => call.key.run === ask.id);
    const spent = emptyUsage();
    for (const call of own) {
      if (call.key.call <= (past[call.key.agent] ?? 0)) continue;
      addUsage(spent, call.usage);
      through[call.key.agent] = Math.max(through[call.key.agent] ?? 0, call.key.call);
    }
    if (spent.calls > 0 || spent.input + spent.output > 0) budget.callEnded(budget.count(spent));
    return core.usage.madeUp(scope.user, ask.id, own, past);
  };
  /** The budget its limits are kept in: a job's limits; a stretch's own run's own, under the run that binds it. */
  const bounds: Budget = limits ?? budget;
  const working = new Set<{ runner: AgentRunner; work: Work }>();
  /** The last runner of each agent of the job, by its id, kept after its work ended: what its documents hold for the job's run is read through it (`AgentRunner.todo`), and a classifier's spend on a question about what it wrote, answered after its work ended, is kept with its conversation. */
  const runners = new Map<string, AgentRunner>();
  /** Tracks a run of the job's while it works, so that a stop or the job's time reaches it; a run made ready after the job was stopped, or after its time ran out, is stopped, or held at that limit, at once: nothing of it is sent. */
  const track = (entry: { runner: AgentRunner; work: Work }): (() => void) => {
    working.add(entry);
    runners.set(entry.runner.agent.id, entry.runner);
    if (halt.signal.aborted) entry.work.stop();
    else if (timeUp !== undefined) entry.runner.limit(timeUp);
    return () => working.delete(entry);
  };
  let registry: Registry | undefined;
  /** Who a run's writes are told to, from the moment it runs. */
  let heard: JobHearing | undefined;
  /** Every write of the run still under way (a kept request, a transcript line): the run's end waits for them. */
  const pending = new Set<Promise<unknown>>();
  const tell = (written: Promise<unknown>): void => {
    const settled = accounted(core.seats.activity, scope.user, "pendingWrites", () => written).catch(() => undefined);
    pending.add(settled);
    void settled.finally(() => pending.delete(settled));
  };
  // Each of its agents' windows (series 1.2's plan, its section 7.2): what one lets go is kept whole in its conversation's record (in the job's `cache/window/` where its seat is in memory), so the job's agent that goes on after a restart finds it let go still. The chat's shared windows open into them; a stretch's own run finds the windows of the turn it is tagged with too.
  const shared =
    scope.chat !== undefined
      ? await core.sharedWindows?.(scope, trace, tell, ask.owner !== undefined, async (agent, name) => {
          const def = await guidance.definition(agent.definition, runOf(agent));
          return def === undefined ? undefined : windowRight(def, name);
        })
      : undefined;
  const windows = new Windows({ files: env.files, scope, places: async () => places, guidance, trace, weights: () => ({ cached: settings.cachedWeight, write: settings.cacheWriteWeight }), pictureTokens: () => settings.tokens.pictureTokens, track: tell, log: env.log, ...(shared !== undefined ? { shared } : {}) });
  // His hooks for the job's run (§5.4 "Hooks"): around each tool of its agents, and at each one's run's end.
  const hooks = new Hooks({ hooks: () => guidance.hooks(), switches: env.switches, shell: core.external.shell, user: scope.user, settings: hookSettings(settings), trace, log: env.log });
  const runs = new AgentRuns({
    env,
    scope,
    trace,
    sessions: core.sessions,
    seat: () => seated?.seat,
    hooks,
    ...(shared !== undefined ? { shared: () => shared } : {}),
    places,
    guidance,
    settings: () => settings,
    rules: () => rules,
    words,
    tools: () => registry?.all() ?? [],
    tell,
    ran: (_call, result, tool) => {
      if (tool?.tier !== "write" || result.error === true) return;
      const first = result.content.find((part) => part.type === "text");
      heard?.wrote({ tool: tool.name, ...(tool.lane !== undefined ? { lane: tool.lane } : {}), line: first?.type === "text" ? (first.text.split("\n")[0] ?? "").trim() : "" });
    },
    runAs: (agent) => {
      if (agent.id === firstAt.id || team.definitionOf(agent.id) === agent.definition) return runOf(agent);
      for (const st of stretchTeams) if (st.definitionOf(agent.id) === agent.definition) return runOf(agent);
      return undefined;
    },
    resolveRight: async (agent, tool) => {
      if (tool.right === undefined) return undefined;
      const def = await guidance.definition(agent.definition, runOf(agent));
      return def === undefined ? undefined : rightState(def, tool.right, { ...(registry !== undefined ? { registry } : {}), tool, played: agent.plays !== undefined });
    },
  });
  const judges = new Judges({
    env,
    trace,
    guidance,
    rules,
    ids: () => core.ids(),
    models: core.models,
    connections: core.connections,
    settings,
    budget,
    // The Author's connection judges where neither the rule nor `rules.judge` names one: the definition the chat's config names its lead (`turn.lead`), else the asking agent's own.
    author: async (agent) => (await means(settings.lead ?? agent.definition, {})).connection,
    track,
    keep: (agent) => runs.keep(agent),
    loop: (agent) => loops().own(agent),
    // A classifier's spend on a question about what an agent wrote is kept with that agent's conversation, whenever it is answered; it stops with the job.
    runner: (agent) => runners.get(agent.id),
    signal: () => halt.signal,
    // A job has no briefing to hold a rule's text for.
    late: (agent, judged) => env.log.info("A rule's question was answered yes after its agent's work had ended; its text went to no agent.", { job: ask.id, agent: agent.id, rule: judged.fired.firing.rule }),
  });
  // The prompt of the turn the job came from, or the chat's newest kept for a job of the chat no turn started, read once when first asked for; a job of no chat has none.
  let turnPrompt: Promise<TurnPrompt | undefined> | undefined;
  const kept = (): Promise<TurnPrompt | undefined> => (turnPrompt ??= scope.chat === undefined ? Promise.resolve(undefined) : keptPrompt(env, scope, scope.turn).then((found) => found?.prompt));
  // A stretch's own run reads the prompt as the turn it is tagged with carries it, while that turn's run is open.
  const prompt = (): Promise<TurnPrompt | undefined> => turn()?.prompt() ?? kept();
  // The run as the cause of the stretches its words wake: one count of the agents it starts and one line of its places, which its own team and each stretch's share, beside the chat's line.
  let cause: CauseHandle | undefined;
  const standing = scope.chat !== undefined ? core.standing : undefined;
  const chat = scope.chat;
  /** The runner of each stretch it caused while it works: the run's time reaches it, and `tool_use` runs as it. */
  const stretchRunners = new Map<string, AgentRunner>();
  // The count of the agents its teams start, the handles the sessions' pieces take in it, and the names its characters are told by: a stretch's own run's are the turn's it is tagged with while that turn's run is open, so the turn's `limits.turn.agents` counts what its pieces start and its lead finds what they took (agents at once stay the run's own).
  const ownShared = { started: { n: 0 }, handles: new Map<SessionKey, string[]>(), names: new Map<string, string>(), playsUsers: new Map<string, boolean>(), stretches: new Map<string, { key: SessionKey; woke?: import("../standing/api").StretchInput["woke"] }>() };
  const sharedNow = (): typeof ownShared => turn()?.team ?? ownShared;
  const teamShared = {
    started: {
      get n(): number {
        return sharedNow().started.n;
      },
      set n(value: number) {
        sharedNow().started.n = value;
      },
    },
    places: new PlaceLine(settings.subAgents.agentsAtOnce),
    get handles(): Map<SessionKey, string[]> {
      return sharedNow().handles;
    },
    get names(): Map<string, string> {
      return sharedNow().names;
    },
    get playsUsers(): Map<string, boolean> {
      return sharedNow().playsUsers;
    },
    stretches: ownShared.stretches,
  };
  let assignment: Awaited<ReturnType<typeof assignJob>> | undefined;
  let opening: JobOpening | undefined;
  const retireJob = () => {
    try { opening?.release(); } finally { assignment?.release(); }
  };
  const release = async () => {
    try { retireJob(); } finally { await seated?.end(); }
  };
  const teamDeps: TeamDeps = {
    children,
    speech: stockSpeech(core.hub), playerSpeech: localHubs.get(core.hub)?.speech,
    jobOpening: producer ? async (agent, loop, capture) => {
      check(seated && seated.loop === loop && !opening, "forbidden");
      const bound = await openJob(env, producer, core.seats, settings.durable, seated, asked, agent, capture, assignment);
      opening = bound.opening;
      return bound.hooks;
    } : undefined,
    evidence: stockRunner(core.env, core.evidence, () => seated?.seat,
      producer ? lease => opening?.matches(lease) === true : undefined),
    cancelWork: core.workTools?.cleanup(() => seated?.seat),
    env,
    ...(core.watches !== undefined ? { watches: core.watches } : {}),
    // A dropped agent's pictures do not go with the reply of the turn this run is tagged with, where it is open.
    dropped: (agent) => turn()?.reply.dropped?.(agent.id),
    trace,
    guidance,
    ids: () => core.ids(),
    models: core.models,
    means,
    fallback: (definition) => refusalFallback(settings.model.refusalFallback, async (run) => (await means(definition.name, run)).connection, core.models),
    hold: (names) => registry?.hold(names) ?? { tools: [], missing: [...names] },
    // A name no registration knows is warned, as a misspelt one; one the host gives other kinds of run (`ToolsPort.known`), or RPH a turn, is no fault, logged at debug.
    unregistered: (name, tools) =>
      void unheldTools(env.tools, env.log, tools).then(({ unknown, absent }) => {
        if (unknown.length > 0) env.log.warn("Tools an agent's definition lists are registered by nobody; it holds the rest.", { agent: name, tools: unknown });
        if (absent.length > 0) env.log.debug(ABSENT_TOOLS, { agent: name, tools: absent });
      }),
    gate: (agent, parent, _tools, own, options) => runs.gate(agent, parent, own, options),
    texts: (definition) => {
      if (definition === undefined) return texts;
      let own = textsBy.get(definition);
      if (own === undefined) {
        own = runnerTextsOf(guidance.as(definition), settings.schemaShown);
        textsBy.set(definition, own);
      }
      return own;
    },
    rules: () => rules,
    questions: () => judges,
    budget: () => budget,
    // A job's own count of the agents its run starts (`jobs.run.agents`); a stretch's own run has the turn's (`limits.turn.agents`) while the turn it is tagged with is open, and none after.
    settings: () => {
      const { agents: _turnAgents, ...subAgents } = settings.subAgents;
      const agents = piece !== undefined ? turn()?.team.agents() : settings.jobs.run.agents;
      return agents !== undefined ? { ...subAgents, agents } : subAgents;
    },
    perCall: () => settings.perCall,
    terms: (sampling) => callTerms(settings, sampling, { ratios: core.ratios, user: scope.user }),
    track,
    gauge: (agent, limits) => core.usage.gauge(scope, ask.id, agent.id, limits.contextWindow?.tokens ?? 0, limits.maxTokens?.tokens ?? 0),
    keep: (agent, kind) => runs.keep(agent, kind),
    // A job's agents are compacted at any call that would not fit, as a turn's are (§11).
    compaction: () => settings.compaction,
    deferred: canDefer,
    pauseClock: lined,
    ...(ask.talk === undefined && ask.owner === undefined ? { job: ask.id } : {}),
    slice: promptSlice(prompt, guidance),
    slices: promptSlices(prompt, guidance),
    // While the turn a stretch's own run is tagged with is open: the chat's progress lines for what its team does, the cache's marks, the turn's draft by name, and the handles its helpers are numbered by; its helpers' sessions end with them.
    ...(piece !== undefined
      ? {
          progress: (name: string, fields: Fields, about?: AgentRef) => turn()?.progress(name, fields, about),
          cache: () => turn()?.cache(),
          draft: (name: string) => turn()?.draft(name),
          end: (agent: AgentRef) => runs.end(agent),
          ...(piece.numbers !== undefined ? { numbers: piece.numbers } : {}),
        }
      : {}),
    // Each agent the team makes is a session of its own; a standing session's stretch writes its own root's record.
    session: (agent, kind, by, laidAt, conversation) => runs.session(agent, kind, by, laidAt, conversation),
    laidAt: (session, standing) => runs.laidAt(session, standing),
    compacted: (agent, summary, facts) => runs.compacted(agent, summary, facts),
    atRunEnd: (agent, parent) => hooks.atRunEnd(scope, { agent, ...(parent !== undefined ? { parent } : {}) }),
    hooks,
    windows,
    // A fork of the job's own agent, or of a stretch it runs, starts from its work; a sub-agent's, the team keeps.
    runnerOf: (agent) => [...working].find((entry) => entry.runner.agent.id === agent.id)?.runner ?? stretchRunners.get(agent.id),
    receiptTokens: () => settings.taskReceiptTokens,
    answerReceiptTokens: () => settings.answerReceiptTokens,
    reader: () => settings.reader ?? undefined,
    readerSettings: () => readerSettingsOf(settings),
    // On a seat (build 2): what a call of its agents starts runs on a conversation that call owns, on the seat whose call it is; what it runs apart from a call, on its root session's.
    loops: {
      child: (slot) => onCall((one) => one.child(slot)),
      fork: (callId, slot) => onCall((one) => one.fork(callId, slot)),
      asyncChild: (input, slot) => onCall(async (one) => one.asyncChild?.(input, slot)),
      asyncFork: (callId, input, slot) => onCall(async (one) => one.asyncFork?.(callId, input, slot)),
      kept: () => onCall(async (one) => one.kept?.()),
      own: (agent) => loops().own(agent),
      get attachWork() { return loops().attachWork; },
      resume: (conversation, placement) => loops().resume!(conversation, placement),
      parkedTasks: (conversation) => loops().parkedTasks!(conversation),
      isLive: (conversation) => loops().isLive!(conversation),
      isTaken: (conversation) => loops().isTaken?.(conversation) ?? false,
      activeHelpers: (conversation) => loops().activeHelpers?.(conversation) ?? Promise.resolve([]),
      abortHelpers: (filter) => loops().abortHelpers?.(filter) ?? Promise.resolve(),
      notifyHeard: () => loops().notifyHeard?.() ?? Promise.resolve(),
      saveOutcome: (conversation, requestId, outcome) => loops().saveOutcome!(conversation, requestId, outcome),
      readOutcome: (conversation, requestId, settled) => loops().readOutcome!(conversation, requestId, settled),
      saveMember: (parentConversation, id, data) => loops().saveMember!(parentConversation, id, data),
      readMembers: (parentConversation) => loops().readMembers!(parentConversation),
      abort: (conversation) => loops().abort?.(conversation),
      evict: (conversation) => loops().evict?.(conversation),
    },
    ...(standing !== undefined && chat !== undefined
      ? {
          standing,
          chatPlaces: () => standing.chatPlaces(scope.user, chat, settings.chat.agentsAtOnce),
          ...(standing.readerPlaces !== undefined ? { readerPlaces: (size: number) => standing.readerPlaces!(scope.user, chat, size) } : {}),
          shared: teamShared,
          // The words of a stretch's own run carry the stretch's cause; a job's or a talk's, its run's.
          cause: () => cause ?? piece?.cause?.(),
          // The job's first agent, and a stretch it runs, give back their place in the chat's line while they wait on the agents they started.
          away: (agent: AgentRef) => (agent.id === firstAt.id ? firstPlace?.away() : standing.away(scope.user, chat, agent)),
        }
      : {}),
    ...(core.jobs.oweFor !== undefined ? { oweFor: (call, ctx) => core.jobs.oweFor!(call, ctx) } : {}),
    ...(shared !== undefined ? { sharedWindows: shared } : {}),
    registry: { all: () => registry?.all() ?? [] },
    ...(core.recordGeneralRun !== undefined ? { recordGeneralRun: core.recordGeneralRun } : {}),
  };
  const team = new Team(teamDeps);
  const stretchTeams: Team[] = [];
  // The team one stretch of a standing session stands in: made with the run's own means, what its agent starts on its session's seat (a helper as a child of the call that starts it, a fork as a fork of its conversation), its window kept in its session's record.
  const stretchTeam = (key: SessionKey): StretchTeam => {
    const on = (): TeamLoops => {
      const found = stretchLoops.get(key);
      if (found === undefined) throw new Error(`Standing session ${key} has no stretch in run ${ask.id} yet: its agent is made only with one.`);
      return found;
    };
    const stretchTeamLoops: TeamLoops = {
      child: (slot) => on().child(slot),
      fork: (callId, slot) => on().fork(callId, slot),
      asyncChild: (input, slot) => on().asyncChild?.(input, slot) ?? Promise.resolve(undefined),
      asyncFork: (callId, input, slot) => on().asyncFork?.(callId, input, slot) ?? Promise.resolve(undefined),
      kept: async () => on().kept?.(),
      own: (agent) => on().own(agent),
      get attachWork() { return on().attachWork; },
      resume: (conversation, placement) => on().resume!(conversation, placement),
      parkedTasks: (conversation) => on().parkedTasks!(conversation),
      isLive: (conversation) => on().isLive!(conversation),
      isTaken: (conversation) => on().isTaken?.(conversation) ?? false,
      activeHelpers: (conversation) => on().activeHelpers?.(conversation) ?? Promise.resolve([]),
      abortHelpers: (filter) => on().abortHelpers?.(filter) ?? Promise.resolve(),
      notifyHeard: () => on().notifyHeard?.() ?? Promise.resolve(),
      saveOutcome: (conversation, requestId, outcome) => on().saveOutcome!(conversation, requestId, outcome),
      readOutcome: (conversation, requestId, settled) => on().readOutcome!(conversation, requestId, settled),
      saveMember: (parentConversation, id, data) => on().saveMember!(parentConversation, id, data),
      readMembers: (parentConversation) => on().readMembers!(parentConversation),
      abort: (conversation) => on().abort?.(conversation),
      evict: (conversation) => on().evict?.(conversation),
    };
    // A piece of the job's own session (a job whose agent stands) is the job's first agent: it runs as a piece of its session and as a job's first agent.
    const made = new Team({ ...teamDeps, key, loops: stretchTeamLoops, means: (name, run) => means(name, run.session !== undefined && run.session === firstAt.key && !run.ways?.includes("job") ? { ...run, ways: [...(run.ways ?? []), "job"] } : run), stretchWindows: { open: (agent, opened) => windows.open(agent, opened) } });
    stretchTeams.push(made);
    const handles: string[] = [];
    return {
      make: async (input) => {
        stretchLoops.set(input.key, input.loops);
        const stretch = await made.stretch(input);
        if ("runner" in stretch) {
          stretchRunners.set(stretch.ref.id, stretch.runner);
          handles.push(stretch.ref.id);
        }
        return stretch;
      },
      resumeHelper: async (helper) => {
        stretchLoops.set(key, helper.loops);
        await made.resumeAsyncHelper(helper.conversation, helper.input, true);
      },
      over: async () => {
        try {
          await made.over();
        } finally {
          for (const id of handles) stretchRunners.delete(id);
        }
      },
      stopAtNextRequest: () => {
        for (const entry of working) entry.work.stopAtNextRequest?.();
      },
    };
  };
  // A stretch's own run made while the turn it is tagged with is open holds the reply's tools, as the pieces the turn ran as its guests did: the turn's draft is theirs while its run is open, and after, a call of one is answered as one after the reply went out is.
  const replying = turn() !== undefined;
  const own = new Map<string, ToolText>();
  for (const [name, part] of await Promise.all([...JOB_TOOLS, ...(core.contractTools ? CONTRACT_TOOLS : []), ...(core.workTools ? WORK_TOOLS : []), ...(replying ? REPLY_TOOLS : [])].map(async (name) => [name, await guidance.tool(name)] as const))) {
    const text = toolTextOf(part);
    if (text !== undefined) own.set(name, text);
  }
  const replyGone = async (): Promise<LoopToolResult> => answer(words("second_reply"), true);
  const reply: ReplyWork = {
    write: (call, ctx) => turn()?.reply.write(call, ctx, (name) => windows.of(ctx.agent)?.text(name)) ?? replyGone(),
    edit: (call, ctx) => turn()?.reply.edit(call, ctx) ?? replyGone(),
    release: (call, ctx) => turn()?.reply.release(call, ctx, trace) ?? replyGone(),
  };
  const runAs = (tool: LoopTool, args: JsonValue, ctx: ToolCtx): Promise<LoopToolResult> => {
    for (const { runner } of working) if (runner.agent.id === ctx.agent.id) return runner.runAs(tool, args, ctx);
    const stretch = stretchRunners.get(ctx.agent.id);
    if (stretch !== undefined) return stretch.runAs(tool, args, ctx);
    return Promise.resolve({ content: [], error: true });
  };
  // How much a part of a text holds, and the ratio the reading tools tell a size at: the calling agent's own.
  const sizes = (agent: AgentRef, tool: string): PullSizes => pullSizes(settings, tool, trace.ratioOf(agent.id) ?? settings.tokens.charsPerToken);
  // Code mode runs code: held only where the owner has switched it on for this user, as the run starts.
  const scripts = core.scripts !== undefined && (await codemodeAllowed(env.switches, scope.user)) ? core.scripts : undefined;
  // What `picture_draw` and a script draw with, where a connection and a model are named for pictures.
  const drawing: PictureToolDeps | undefined = picturesNamed(settings.model.pictures)
    ? {
        files: env.files,
        guidance,
        runOf,
        text: own.get(DRAW_TOOL),
        notices: words,
        pictures: settings.model.pictures,
        means: core.pictures,
        replyOpen: () => turn()?.reply.open?.(),
        withReply: (path, agent) => turn()?.reply.picture?.(path, agent),
        ...(env.events.picture !== undefined ? { kept: (at, picture) => env.events.picture?.(at, picture) ?? Promise.resolve() } : {}),
        log: env.log,
        now: () => env.clock.now(),
      }
    : undefined;
  const reach: import("../tools/search").ToolReach = {
    of: async (agent) => {
      const definition = await guidance.definition(agent.definition, runOf(agent));
      const canUse = definition === undefined ? undefined : (tool: { name: string; family: string; right?: string }) => canUseTool(definition, tool, { ...(registry !== undefined ? { registry } : {}), played: agent.plays !== undefined });
      return { tools: registry?.all() ?? [], fixed: definition?.tools ?? [], outOfReach: definition?.outOfReach ?? [], ...(definition?.toolStates !== undefined ? { states: definition.toolStates } : {}), ...(canUse !== undefined ? { canUse } : {}) };
    },
    run: runAs,
  };
  const registered = (tool: OwnTool) => core.contractTools?.window(tool) ?? tool;
  const tools: OwnTool[] = [
    fileRead({ files: env.files, words, texts: own, most: settings.perCall, sizes, pictures: core.pictures.images }),
    fileFind({ files: env.files, words, texts: own, most: settings.perCall, sizes }),
    fileWrite({ files: env.files, words, texts: own, most: settings.perCall, sizes }),
    todo({ words, text: own.get("todo"), changed: (agent, items) => trace.event(agent, undefined, { kind: "todo", items: [...items] }) }),
    ...(replying ? [writeReply(reply, own.get("write_reply"), settings.partsAtOnce > 1), replyEdit(reply, own.get("reply_edit")), replyRelease(reply, own.get("reply_release"))] : []),
    delegate(team, own.get("delegate")),
    task(team, own.get("task")),
    askAuthor(team, own.get("ask_author")),
    agentMessage(team, own.get("agent_message")),
    agentDrop(team, own.get("agent_drop")),
    sayTool(team, own.get("say")),
    listenTool(team, own.get("listen")),
    ...(standing !== undefined && chat !== undefined
      ? [
          sessionTool({
            text: own.get(SESSION),
            words: async () => {
              const parsed = lines(await guidance.part("session"));
              return (name, fields) => parsed?.line(name, fields);
            },
            definition: (name, agent) => guidance.definition(name, agent !== undefined ? runOf(agent) : undefined),
            resolve: (at, definition, plays) => standing.resolve({ ...at, chat: at.chat ?? chat }, definition, plays),
            ...(shared?.ownsMember !== undefined ? { ownsMember: (caller, targetKey) => shared.ownsMember!(caller, targetKey) } : {}),
            holding: (at, targetKey) => standing.holding(at.user, at.chat ?? chat, targetKey),
            doing: (at, targetKey) => standing.doing(at.user, at.chat ?? chat, targetKey),
            tidy: async (ctx, targetKey, text) => {
              const from: Speaker = ctx.agent.key !== undefined ? { key: ctx.agent.key, agent: ctx.agent } : { helper: ctx.agent };
              await standing.say({
                scope: { ...ctx.scope, chat: ctx.scope.chat ?? chat },
                ...(cause !== undefined ? { cause } : {}),
                from,
                to: targetKey,
                text,
                attached: [],
                wait: false,
                wake: true,
                urgent: false,
                purpose: "tidy",
                signal: ctx.signal,
              });
            },
            letGoWindow: (ctx, targetKey, items, actor, why) => standing.letGoWindow(ctx.scope.user, ctx.scope.chat ?? chat, targetKey, items, actor, why),
            handoffWindow: (ctx, targetKey, handoff, actor, why) => standing.handoffWindow(ctx.scope.user, ctx.scope.chat ?? chat, targetKey, handoff, actor, why),
            pause: (at, targetKey) => core.hub.holdStanding(at.user, at.chat ?? chat, targetKey),
            resume: (at, targetKey) => core.hub.releaseStanding(at.user, at.chat ?? chat, targetKey),
            stop: (at, targetKey) => core.hub.stopStanding(at.user, at.chat ?? chat, targetKey),
          }),
        ]
      : []),
    jobStart(core.jobs, own.get(JOB_START), settings.jobs.perRun, team, (agent) => runs.rootOf(agent)),
    ...jobTools(core.jobs, own, settings.perCall),
    // A job's run follows no lead's window: every activated entry is read whole. A stretch's own run reads the lore as the lead of the turn it is tagged with keeps it, while that turn's run is open.
    promptTool({ prompt, guidance, texts: own, env, reading: { sizes, ...(piece !== undefined ? { kept: (id: string) => turn()?.loreKept(id) } : {}) } }),
    promptMapWrite({
      prompt,
      guidance,
      texts: own,
      env,
      reading: { sizes, ...(piece !== undefined ? { kept: (id: string) => turn()?.loreKept(id) } : {}) },
      signatureHead: settings.signatureHead,
      // The scene's copy of the prompt map, while the turn a stretch's own run is tagged with is open; none keeps none.
      ...(piece !== undefined ? { sceneMap: { standing: async () => turn()?.sceneMap.standing(), keep: async (text: string, meta?: JsonObject) => turn()?.sceneMap.keep(text, meta) } } : {}),
    }),
    ...core.workTools?.tools(guidance, own, () => seated?.seat) ?? [],
    ...baseTools({
      env,
      guidance,
      texts: own,
      runOf,
      skillsGiven: (agent) => rules.skillsGiven(agent),
      workflows: {
        admit: !env.authority ? core.contractTools?.workflow : undefined,
        traced: (agent, event) => trace.event(agent, undefined, event),
      },
      ids: () => core.ids(),
      gapHits: settings.gapHits,
      perCall: settings.perCall,
      sizes,
      ...(env.web !== undefined ? { web: env.web } : {}),
      // A stretch's own run searches the chat's earlier sessions its databases keep, and keeps each lore entry read whole for the session, as the turn it is tagged with does while its run is open.
      ...(piece !== undefined ? { keptSessions: (at: Scope) => core.sessions.searchableSessions(at), keepLore: (ctx: ToolCtx, entry: LoreEntry) => turn()?.keepLore(ctx, entry) } : {}),
    }),
    ...searchTools({
      reach,
      ...(env.switches !== undefined ? { switches: env.switches } : {}),
      guidance,
      notices: words,
      texts: own,
      hits: settings.searchHits,
      perCall: settings.perCall,
      schemaShown: settings.schemaShown,
    }),
    ...(core.contractTools?.tools({ texts: own, guidance, reach }) ?? []),
    registered(windowTool({ of: (agent) => windows.of(agent), words: async () => (await windows.words()).lines, text: own.get(WINDOW), weights: () => ({ cached: settings.cachedWeight, write: settings.cacheWriteWeight }), ...(shared !== undefined ? { shared } : {}), ...(standing !== undefined && chat !== undefined ? { member: (who: string) => standing.member({ ...scope, chat }, who) } : {}) })),
    registered(windowWriteTool({ ...(shared !== undefined ? { shared } : {}), words: async () => (await windows.words()).lines, notices: words, text: own.get(WINDOW_WRITE) })),
    // Held only where a connection and a model are named for pictures. A picture goes with a reply only from a stretch's own run, while the turn it is tagged with is open.
    ...(drawing !== undefined ? [pictureDraw(drawing)] : []),
    ...(scripts !== undefined ? [codemodeTool({ scripts, guidance, text: own.get(CODEMODE), terms: settings.codemode, searchHits: settings.searchHits, ratioOf: (agent) => trace.ratioOf(agent.id) ?? settings.tokens.charsPerToken, models: scriptModels(settings, drawing, core.models.classifyWhole) })] : []),
  ];
  // His own tools from the manifests are the registry's third source, after RPH's own and the host's. A run with no shared windows (a job of no chat) offers its reading tools no `into`.
  // His servers' tools are named clear of the names RPH's own and the host's hold; a name one of his tools bore before that no tool bears now finds that tool.
  const hostTools = await env.tools.all(scope);
  registry = new Registry(tools, hostTools, await core.external.tools(guidance, settings, words, [...tools, ...hostTools].map((tool) => tool.name)), shared !== undefined);
  if (registry.shadowed.length > 0) env.log.warn("Host tools, and his own, that take the name of a tool before them are left out.", { tools: registry.shadowed });
  // Its stop stops what it caused; a stretch's own run stops with the signal it was given.
  const halt = new AbortController();
  if (piece !== undefined) {
    if (piece.signal.aborted) halt.abort();
    else piece.signal.addEventListener("abort", () => halt.abort(), { once: true });
  }
  // The run as a cause, and as the run of a stretch: its team for it, and the chat's line it takes its place in.
  const causeRun: CauseRun & { team(key: SessionKey): StretchTeam } = {
    ids: { run: ask.id, ...(scope.turn !== undefined ? { turn: scope.turn } : {}), ...(ask.talk === undefined && piece === undefined ? { job: ask.id } : {}) },
    scope,
    trace,
    signal: halt.signal,
    team: stretchTeam,
    ...(ask.owed === true ? { owed: true as const } : {}),
    ...(standing !== undefined && chat !== undefined ? { places: () => standing.chatPlaces(scope.user, chat, settings.chat.agentsAtOnce) } : {}),
    // A job's run binds the pieces its words wake while it is under way (they are its work), and a stretch of its own session waits in the chat's line with its time held.
    ...(ask.talk === undefined && piece === undefined ? { lined, bond: () => (running ? { run: ask.id, limits: bounds, stopped: () => halt.signal.aborted, timeUp: () => timeUp } : undefined) } : {}),
  };
  const retire = async (unregister: () => void) => {
    try {
      core.usage.end(ask.id);
      const retiring = endControls(trace);
      if (retiring) await retiring;
    } finally { unregister(); }
  };
  if (piece !== undefined) {
    // A stretch's own run: the stretch, which the standing sessions begin, trace and end, is its work; it is over once the stretch is.
    const unregister = core.hub.started({ run: ask.id, scope, what: "stretch", agents: [], started: env.clock.now() });
    try {
      beginControls(core.hub, trace, "stretch");
      core.usage.begin(ask.id);
    } catch (error) {
      await retire(unregister);
      throw error;
    }
    trace.watch((record) => core.usage.record(record));
    // While the turn it is tagged with is open, the chat is told what its agents do as it is told what the turn's own agents do: their tools, their calls made again or refused, and their thinking.
    if (piece.turn !== undefined) {
      trace.watch((record) => turn()?.shown(record));
      trace.watchThinking((agent, call, thinking) => turn()?.thinking(agent, call, thinking));
    }
    // Each rule that fires for one of its agents is told to the host under the turn the stretch is tagged with, once what that agent did next is known, as a turn tells its own.
    if (chat !== undefined) {
      const at: Scope = { user: scope.user, chat, session: scope.session, ...(scope.turn !== undefined ? { turn: scope.turn } : {}) };
      trace.watch(ruleTeller((firing) => tell(env.events.ruleFired(at, firing).catch((error: unknown) => env.log.error("The host could not be told of a rule that fired in a standing session's work.", { run: ask.id, rule: firing.rule, error: error instanceof Error ? error.message : String(error) })))));
    }
    return {
      ...causeRun,
      trace,
      bound: bond,
      retire: () => retire(unregister),
      end: async () => {
        try {
          await team.over();
          await Promise.allSettled(stretchTeams.map((one) => one.asyncOver()));
          await judges.settled();
          await runs.close();
          while (pending.size > 0) await Promise.allSettled([...pending]);
        } finally {
          await retire(unregister);
        }
      },
    };
  }

  // His job-start hooks, with the job's brief (§5.4 "Hooks"): what they add goes into the brief; a block keeps the job from starting.
  const asJob: AgentRef = { id: ask.id, definition: ask.call.agent, job: ask.id };
  const starting = ask.talk !== undefined ? { added: [] } : await hooks.run("job-start", { scope: scopeJson(scope), job: { id: ask.id, agent: ask.call.agent, brief: ask.call.brief, ...(ask.goOn !== undefined ? { goesOn: true } : {}) }, agent: agentJson(ask.by ?? asJob) }, { agent: ask.by ?? asJob, ...(ask.parent !== undefined ? { parent: ask.parent } : {}) });
  if ("blocked" in starting && starting.blocked !== undefined) return { blocked: starting.blocked };
  const call = starting.added.length > 0 ? { ...ask.call, brief: joined([ask.call.brief, ...starting.added]) } : ask.call;
  // A job whose agent's definition stands is that session's stretch, caused by the job: the job says its brief to the session and waits, and its report is the stretch's last words.
  const session = ask.talk === undefined && standing !== undefined && scope.chat !== undefined ? await standing.route(scope, ask.call.agent, ask.call.plays, ask.by ?? asJob) : undefined;
  // A parked job cannot become a one-off job or take up another session after a cast edit.
  if (ask.resumeStanding !== undefined && session?.key !== ask.resumeStanding.key) return { content: [], error: true };
  // The job runs the stretch of the session it is for itself: it is that stretch's own run.
  if (session !== undefined) {
    firstAt.key = session.key;
    causeRun.own = session.key;
  }
  let first: FirstAgent | undefined;
  let control: PreparedJob["control"];
  let connection: { id: string | null; name: string | null };
  let atOnce: number | undefined;
  let rawBound: Awaited<ReturnType<NonNullable<Environment["jobBound"]>>>;
  try {
    // A job's run is a task of its own session's (build 2), its first agent's work stored as it goes where the host gives each root session a database; where it gives none, or the database cannot be opened, the run is on a seat in memory, which keeps nothing. A talk's run works on its thread's conversation, which it is given.
    if (ask.talk === undefined && session === undefined) {
      if (producer && asked.ownerRequest) assignment = await assignJob(producer, asked);
      const seats = core.seats;
      const owner = { user: scope.user, ...(scope.chat !== undefined ? { chat: scope.chat } : {}), session: scope.session };
      const goesOn = ask.goOn === undefined ? undefined : { work: true };
      // While the open of the chat's database carries its earlier databases, the job says how far it is, on its trace.
      const unwatch = scope.chat !== undefined ? seats.watch(scope.user, scope.chat, (progress: CarryProgress) => trace.event(asJob, ask.parent, { kind: "carry", ...progress })) : () => undefined;
      seated = await seatJob(seats, env.durable, owner, settings.durable, ask.id, env.log, ask.resume, goesOn, undefined, () => ({ run: ask.id, what: "job", scope, agent: asJob, ...(ask.call.for !== undefined ? { purpose: ask.call.for } : {}), ...(ask.owed === true ? { owed: true as const } : {}) })).finally(unwatch).catch(async (error: unknown) => {
        if (env.durable === undefined) throw error;
        const words = error instanceof Error ? error.message : String(error);
        if (scope.chat !== undefined) env.log.error("The database of the job's chat could not be opened; the job's agents run on a seat in memory.", { job: ask.id, chat: scope.chat, error: words });
        else env.log.error("The job's database could not be opened; the job's agents run on a seat in memory.", { job: ask.id, error: words });
        unkept = unkeptOf(error);
        return seatJob(seats, undefined, owner, settings.durable, ask.id, env.log, undefined, goesOn, await seats.memory(owner, settings.durable));
      });
    }
    // Its agent's own session is the job's: its work is kept there, and a job that goes on reads it back. A talk's agent's is its thread.
    const on = ask.goOn?.resume?.options;
    if (session === undefined) {
      const made = ask.talk !== undefined ? await team.talker(ask.call.agent, scope.session, ask.talk.loop, ask.talk.opened, ask.talk.purpose) : await team.first(call, ask.by, ask.parent, scope.session, seated?.loop, on !== undefined && (on.connection !== undefined || on.model !== undefined || on.effort !== undefined) ? { ...(on.connection !== undefined ? { connection: on.connection } : {}), ...(on.model !== undefined ? { model: on.model } : {}), ...(on.effort !== undefined ? { effort: on.effort } : {}) } : undefined);
      if (!("runner" in made)) {
        await release();
        return made;
      }
      first = made;
      firstAt.id = made.ref.id;
      if (producer) {
        check(opening && opening.pin.current(), "forbidden");
        control = opening.pin;
      } else if (seated && core.controlProducer)
        control = await jobPin(env, core.controlProducer, core.seats, settings.durable, seated, scope, made.ref, ask.id);
    }
    const definition = await guidance.definition(ask.call.agent, firstRun());
    // Its first agent's, in its run: a job's, a piece of its own session's too where its agent stands; the agent the user talks with's, a talk's.
    const firstMeans = definition === undefined ? undefined : await means(definition.name, firstRun());
    connection = firstMeans?.connection ?? { id: null, name: null };
    atOnce = firstMeans?.jobsAtOnce;
    rawBound =
      ask.talk === undefined && ask.owner === undefined && core.env.jobBound !== undefined
        ? await core.env.jobBound(scope, {
            agent: ask.call.agent,
            ...(ask.call.for !== undefined ? { for: ask.call.for } : {}),
            ...(ask.call.plays !== undefined ? { plays: ask.call.plays } : {}),
          })
        : undefined;
  } catch (error) {
    await release();
    throw error;
  }
  const purposeBound =
    rawBound !== undefined && typeof rawBound.group === "string" && rawBound.group.trim() !== "" && Number.isInteger(rawBound.atOnce) && rawBound.atOnce > 0
      ? { group: rawBound.group.trim(), atOnce: rawBound.atOnce }
      : undefined;
  if (first !== undefined && first.missing.length > 0) {
    // A job runs in a team of its own. Only the host can supply a view of the starter's window there.
    const names: string[] = [];
    const missing: string[] = [];
    for (const ref of first.missing) {
      if (ask.talk === undefined && ofStartersWindow(ref)) names.push(ref);
      else missing.push(ref);
    }
    if (names.length > 0) env.log.info("A job's first agent has no starting agent's window, and the host did not give it these names.", { job: ask.id, agent: first.ref.id, names });
    if (missing.length > 0) env.log.warn("A job's agent was not given what nobody could find.", { job: ask.id, agent: first.ref.id, missing });
  }
  // The job itself speaks to a session that stands for it, as a one-off speaker: never as that session.
  const ref = first?.ref ?? asJob;
  /** The lines its report ends with for what was not handed over with the brief said to a session. */
  let unhanded: string[] = [];

  // Enrollment and preparing a resumed request can fail before runner.start.
  // Keep the same registration through asynchronous control retirement on every exit.
  const withRunActivity = (execute: (signal: AbortSignal, hearing: JobHearing, startedAt: number) => Promise<JobEnd>): PreparedJob["run"] =>
    async (signal, hearing) => {
      const startedAt = env.clock.now();
      const what = ask.talk !== undefined ? "talk" : "job";
      const unregister = core.hub.started({ run: ask.id, scope, what, agents: [], started: startedAt });
      const play = async () => {
        if (opening) check(opening.pin.current(), "forbidden");
        const enrolled = beginControls(core.hub, trace, what, first?.runner);
        if (enrolled) await enrolled;
        if (enrolled && first && control && core.jobTrace && keepsSpent) {
          const actor = stockControls(core.hub)?.jobActor(trace, first.runner);
          if (opening) check(actor && opening.matches(actor.lease), "forbidden");
          if (actor) publication = await core.jobTrace(trace, actor, control);
        }
        if (opening) check(publication && opening.pin.current(), "forbidden");
        core.usage.begin(ask.id);
        const end = await execute(signal, hearing, startedAt);
        if (publication) {
          if (!left && publication.current()) {
            const { status } = end.outcome;
            trace.event(end.outcome.agent, undefined, { kind: "run_ended", outcome: {
              status: status === "done" || status === "asked" ? "no-reply" : status,
              released: false, usage: end.usage,
            } });
          }
          const failure = await publication.finish(end.outcome);
          if (failure) await writeSpent(failure);
        }
        return end;
      };
      try {
        return await (opening ? opening.run(play) : play());
      } finally {
        try { await seated?.end(); }
        finally { await retire(unregister); }
      }
    };

  return {
    settings,
    connection: { id: connection.id, name: connection.name },
    ...(atOnce !== undefined ? { atOnce } : {}),
    ...(purposeBound !== undefined ? { purposeBound } : {}),
    agent: ref,
    control,
    trace,
    limits: bounds,
    ...(calls !== undefined ? { callLimit: calls } : {}),
    day,
    missing: [...(first?.missing ?? [])],
    tell: (text, as) => first?.runner.tell(text, as) ?? false,
    ruleMemory: () => rules.memory(),
    release,
    ...(keepsSpent ? { madeUp } : {}),
    leave: async () => {
      if (session !== undefined) {
        if (env.durable === undefined || scope.chat === undefined || standing?.leaveStretch === undefined) return false;
        left = true;
        return await standing.leaveStretch(scope.user, scope.chat, session.key);
      }
      // A run on a seat in memory cannot be left to go on at the next start: nothing of it is kept.
      if (seated === undefined || !seated.kept) return false;
      left = true;
      try { await seated.leave(); }
      finally {
        // Work still waiting in this process must no longer reach the seat.
        for (const entry of working) entry.work.stop();
        retireJob();
      }
      return true;
    },
    resumed: seated?.resumed === true || ask.resumeStanding !== undefined,
    bound: () => (running ? bounds : undefined),
    ...(session !== undefined ? { key: session.key } : {}),
    stopAtNextRequest: () => {
      if (session !== undefined) cause?.stopAtNextRequest?.();
      for (const entry of working) entry.work.stopAtNextRequest?.();
    },
    run: withRunActivity(async (signal, hearing, startedAt) => {
      heard = hearing;
      trace.watch((record) => {
        core.usage.record(record);
        const { event } = record;
        if (event.kind !== "call_ended") return;
        // The call that ended is among those its record of its spend holds, kept once its count is (`keepSpent`).
        if (record.agent !== undefined) through[record.agent.id] = Math.max(through[record.agent.id] ?? 0, event.call);
        // What a call that broke off, or was stopped, wrote is no text of the job's: the call is made again, or the job ends on it.
        if (record.agent?.id === ref.id && event.stop !== "error" && event.stop !== "aborted" && event.text.trim() !== "") hearing.text(event.text);
      });
      trace.event(ref, ask.parent, { kind: "run_started", run: ask.talk !== undefined ? "talk" : "job", lead: ref.definition });
      // A session's database that could not be opened is told, not hidden: the job runs with nothing of it kept there.
      if (unkept !== undefined) trace.event(ref, ask.parent, { kind: "session", session: scope.session, change: "unkept", ...(scope.turn !== undefined ? { turn: scope.turn } : {}), ...unkept });
      // An earlier build's database of a session of the chat that the open of the chat's database could not carry is told by the first run after that open, on its trace.
      for (const one of seated?.untold() ?? ask.talk?.untold ?? []) trace.event(ref, ask.parent, { kind: "session", session: one.session, change: "unkept", ...(scope.turn !== undefined ? { turn: scope.turn } : {}), ...one.unkept });
      // How far the carry of the chat's earlier databases was while the talk's thread waited on it, as its first run after it tells it.
      for (const one of ask.talk?.carried ?? []) trace.event(ref, ask.parent, { kind: "carry", ...one });
      // The run's time is the time it runs: while the owner holds it (his pause, all jobs held, or the point it asks him at), and while it waits in the chat's line for a place, the clock waits.
      let left = time;
      let armedAt = startedAt;
      let heldAt: number | undefined;
      let heldFor = 0;
      let timer: unknown;
      /** How many things hold its clock now: the owner's hold, and each wait in the chat's line. */
      let holding = 0;
      const arm = (): void => {
        if (left === undefined || time === undefined) return;
        armedAt = env.clock.now();
        timer = env.clock.setTimeout(() => {
          timer = undefined;
          const hit: LimitHit = { limit: "time", per: "job", max: time, value: env.clock.now() - startedAt - heldFor };
          timeUp = hit;
          for (const entry of working) entry.runner.limit(hit);
          for (const runner of stretchRunners.values()) runner.limit(hit);
          // The pieces its words woke are its work: its time reaches them as it reaches its own agents.
          cause?.limit(hit);
        }, Math.max(0, left));
      };
      const hold = (): void => {
        holding += 1;
        if (holding > 1) return;
        const now = env.clock.now();
        heldAt = now;
        if (timer === undefined || left === undefined) return;
        env.clock.clearTimeout(timer);
        timer = undefined;
        left -= now - armedAt;
      };
      const letGo = (): void => {
        holding -= 1;
        if (holding > 0) return;
        const now = env.clock.now();
        if (heldAt !== undefined) heldFor += now - heldAt;
        heldAt = undefined;
        if (timer === undefined && timeUp === undefined) arm();
      };
      const isHeldNow = (): boolean => core.hub.holds.held(ask.id) || extraHolds().some((id) => core.hub.holds.held(id));
      let wasHeld = isHeldNow();
      const syncHeld = (): void => {
        const nowHeld = isHeldNow();
        if (nowHeld === wasHeld) return;
        wasHeld = nowHeld;
        if (nowHeld) hold();
        else letGo();
      };
      const watchIds = [ask.id, ...extraHolds()];
      const unwatchers = watchIds.map((id) => core.hub.holds.watch(id, syncHeld));
      const unwatch = (): void => {
        for (const off of unwatchers) off();
      };
      if (wasHeld) hold();
      else arm();
      pauseClock = () => {
        hold();
        let gone = false;
        return () => {
          if (gone) return;
          gone = true;
          letGo();
        };
      };
      const stop = (): void => {
        halt.abort();
        for (const entry of working) entry.work.stop();
      };
      // What its words wake is its own to wait for: a lead's and a job's first agent's `listen` waits on it, and it ends before the run does. While it is under way, a piece its words wake is its work.
      running = true;
      if (standing !== undefined) cause = standing.cause(causeRun);
      let entry: { runner: AgentRunner; work: Work } | undefined;
      let done: Promise<AgentOutcome>;
      if (first === undefined) {
        // Its agent stands: the brief is said to that session, whose stretch is its work (or resumed from its surviving parked generation after a restart).
        const ctx: ToolCtx = { scope, agent: ref, run: ask.id, callId: ask.id, signal: halt.signal, onUpdate: () => undefined };
        if (session !== undefined && ask.resumeStanding !== undefined && standing?.resumeJobStretch !== undefined && cause !== undefined && scope.chat !== undefined) {
          trace.event(ref, ask.parent, { kind: "resumed", run: "job", agents: [ref.id], after: "restart" });
          done = standing
            .resumeJobStretch({ scope: { ...scope, chat: scope.chat }, key: session.key, runKey: ask.resumeStanding.runKey, cause, signal: halt.signal, ...(call.for !== undefined ? { purpose: call.for } : {}), ...(call.leave !== undefined ? { leave: call.leave } : {}) })
            .then((answer) => sessionOutcome(ref, answer, budget.used));
        } else {
          done =
            session === undefined
              ? Promise.resolve(sessionOutcome(ref, { kind: "off", why: "no-session" }, budget.used))
              : team.startSession(session, call, ctx).then(({ answer, reports }) => {
                  unhanded = reports;
                  const result = sessionOutcome(ref, answer, budget.used);
                  // Only a new child inherits its starter's first-call denial. The last permitted call can itself exhaust the starter.
                  if (ask.over !== undefined && ask.goOn === undefined && ask.owed !== true && answer.kind === "answered" && answer.limit !== undefined) result.limit = answer.limit;
                  return result;
                });
        }
      } else {
        const { runner, model } = first;
        // Its brief is its runner's fixed context (`Team.first`), which every request carries after its opening block.
        // A job that goes on starts from its own work as its session kept it, then the line it goes on under; one whose session cannot be read starts from that line alone.
        // One a restart cut off goes on where its database keeps its work, as it stood. A talk's agent goes on in its thread's conversation, from what it was given there.
        const resumed = seated?.resumed === true;
        if (resumed && seated?.takeUpCalls !== undefined && keepsSpent) {
          const deadRuns = await seated.takeUpCalls();
          if (deadRuns.length > 0) {
            const allCalls = deadRuns.flatMap((d) => d.calls);
            const untold = await madeUp(allCalls);
            const byKey = new Map(untold.map((c) => [`${c.key.agent}:${c.key.call}`, c] as const));
            for (const dead of deadRuns) {
              const ownUntold = dead.calls.filter((c) => byKey.has(`${c.key.agent}:${c.key.call}`));
              emitDeadTrace(dead, ownUntold, (record) => trace.port.event(record), env.clock.now());
            }
          }
        }
        let messages: Message[] = first.told !== undefined ? [first.told] : [];
        // The line it goes on under: what a job that goes on adds to its earlier work, taken out again where its start is refused.
        const goesOnUnder: Message[] = [];
        if (ask.goOn !== undefined && !resumed) {
          const going = ask.goOn.resume;
          const unfinished = (tool: string): string | undefined => texts.unfinished?.({ tool });
          // Gone on with at the owner's press, on a seat: its earlier work as its own conversation held it, thinking and all.
          const hasEarlier = seated?.earlier !== undefined;
          const whole = going !== undefined && hasEarlier;
          if (hasEarlier && seated?.earlier !== undefined) messages = [...seated.earlier];
          else {
            try {
              const loaded = await core.sessions.read(sessionScope(scope, scope.session));
              messages = keptWork(loaded.log, scope.turn ?? ask.id, model, unfinished);
            } catch (error) {
              env.log.warn("A job's own session could not be read back; it goes on from its brief.", { job: ask.id, error: error instanceof Error ? error.message : String(error) });
            }
          }
          if (going !== undefined) {
            const { options } = going;
            let back: { call: number; writes: number } | undefined;
            const cut = options.from === undefined ? undefined : cutAt(messages, options.from);
            if (cut !== undefined && options.from !== undefined) {
              const writing = new Set((registry?.all() ?? []).flatMap((tool) => (tool.tier === "write" ? [tool.name] : [])));
              messages = cut.kept;
              back = { call: options.from, writes: writesIn(cut.dropped, (tool) => writing.has(tool)).length };
            }
            messages = answerUnanswered(messages);
            const cutOff = holdsCutOff(messages, unfinished);
            const changed = options.connection !== undefined || options.model !== undefined || options.effort !== undefined ? { connection: options.connection ?? connection.name ?? "default", ...(options.model !== undefined ? { model: options.model } : {}), ...(options.effort !== undefined ? { effort: options.effort } : {}) } : undefined;
            const line = lines(await guidance.part("jobs"))?.line("resumed_after", { is: { [going.cause]: true }, ...(changed !== undefined ? { changed } : {}), ...(back !== undefined ? { back } : {}), ...(cutOff ? { cutOff: true } : {}), ...(whole ? {} : { lossy: true }) });
            if (line !== undefined && line.trim() !== "") goesOnUnder.push(userMessage(line.trimEnd(), env.clock.now()));
            trace.event(ref, ask.parent, { kind: "resumed", run: "job", agents: [ref.id], after: going.cause, ...(changed !== undefined ? { changed } : {}), ...(back !== undefined ? { back } : {}), ...(whole ? {} : { whole: false as const }) });
          } else if (ask.goOn.line !== undefined) goesOnUnder.push(userMessage(ask.goOn.line.trimEnd(), env.clock.now()));
          messages.push(...goesOnUnder);
        }
        // A job of a chat holds a place in the chat's line for its first agent while it works (`limits.chat.agentsAtOnce`), in line where none is free, as a stretch does; a job whose agent stands holds it through its session's stretch. Stopped while in line, it starts nothing.
        const line = ask.talk === undefined ? causeRun.places?.() : undefined;
        if (line !== undefined) firstPlace = new HeldPlace(line, AbortSignal.any([signal, halt.signal]), lined);
        if (firstPlace !== undefined && !(await firstPlace.take())) done = Promise.resolve({ agent: ref, status: "stopped", text: "", usage: { ...budget.used } });
        else {
          // A pause of its run, or of its session apart, that the owner made before a restart is in before its first request.
          await core.hub.holds.ready(scope.user);
          seated?.begin();
          if (resumed) trace.event(ref, ask.parent, { kind: "resumed", run: "job", agents: [ref.id], after: "restart" });
          // A job that goes on, or a talk's agent, starts from its earlier work: its first request is weighed as it is about to go, once its run's point did what it does; past its room it is not sent, the job ends failed with the words that say the sizes, and its work is left as it stood: a job's line it goes on under, or a talk's message, taken out again.
          const room = ask.talk !== undefined || ask.goOn !== undefined || resumed ? await team.room(first) : undefined;
          const added = ask.talk !== undefined ? ("start" as const) : goesOnUnder;
          const work = runner.start(resumed ? { resume: true } : { messages }, { ...(ask.parent !== undefined ? { parent: ask.parent } : {}), given: first.given, sent: first.sent, ...(ask.goOn?.resume !== undefined ? { resumed: true } : {}), ...(room !== undefined ? { room: { ...room, added } } : {}) });
          entry = { runner, work };
          working.add(entry);
          runners.set(runner.agent.id, runner);
          done = work.done;
        }
      }
      signal.addEventListener("abort", stop, { once: true });
      if (signal.aborted) stop();
      let outcome: AgentOutcome;
      let ended: string[] = [];
      try {
        outcome = await done;
        // Its first agent's work is over: its place in the chat's line is another's while the job waits on what its words woke, which may need it.
        firstPlace?.end();
        // What its words woke, through every session those woke, ends before it does — except an owed
        // piece that was stopped (4.45 (d)): independent standing sessions its words woke are left to finish.
        if (!(ask.owed === true && (signal.aborted || outcome.status === "stopped"))) await cause?.settled();
        // What the judging model still has under way is part of the run.
        await judges.settled();
        // His job-end hooks: what they add goes into the job's report. A job left for the next start has not ended.
        if (ask.talk === undefined && !left) ended = (await hooks.run("job-end", { scope: scopeJson(scope), job: { id: ask.id, agent: ref.definition }, outcome: { status: outcome.status, text: outcome.text } }, { agent: ref })).added;
        // The sessions of the job's agents close at its end, and their lines settle with its request files and transcripts before its end is told, as a turn's do.
        // On a seat, what holds a kept agent of the job ends with the job's work.
        if (seated !== undefined || session !== undefined) await team.over();
        await runs.close();
        while (pending.size > 0) await Promise.allSettled([...pending]);
        // What was not handed over with the brief said to a session goes after its last words.
        if (unhanded.length > 0) ended = [...unhanded, ...ended];
      } finally {
        if (entry !== undefined) working.delete(entry);
        firstPlace?.end();
        signal.removeEventListener("abort", stop);
        unwatch();
        pauseClock = undefined;
        if (timer !== undefined) env.clock.clearTimeout(timer);
        running = false;
        // Its cause keeps nothing of the run for the words that still carry it.
        cause?.ended();
      }
      const reached = outcome.limit ?? timeUp;
      return { outcome, usage: { ...budget.used }, counted: { ...bounds.used }, ...(reached !== undefined ? { limit: reached } : {}), ...(ended.length > 0 ? { added: ended } : {}) };
    }),
  };
}

/** A job's outcome from what came of the brief said to the session its agent's definition stands for: the stretch's last words, and how it ended. */
function sessionOutcome(agent: AgentRef, back: SayAnswer, usage: Usage): AgentOutcome {
  const spent = { ...usage };
  switch (back.kind) {
    case "answered":
      return { agent, status: back.status === "cut" || back.status === "working" || back.status === "reset" || back.status === "nothing_to_answer" ? "stopped" : back.status, text: back.words, ...(back.status === "failed" ? { error: back.words, failure: "harness" as const } : {}), usage: spent };
    case "asked":
      return { agent, status: "done", text: back.words, usage: spent };
    case "off":
      return { agent, status: back.why === "stopped" ? "stopped" : "failed", text: "", ...(back.why !== "stopped" ? { error: back.why, failure: "harness" as const } : {}), usage: spent };
    default:
      return { agent, status: "done", text: "", usage: spent };
  }
}

/**
 * Tells of each rule that fired for an agent of a run once what that agent did next is known
 * (`TurnEvents.ruleFired`): its next call that wrote or called tools, its release, or its end.
 */
function ruleTeller(tell: (firing: RuleFiring) => void): (record: AgentRecord) => void {
  const calls = new Map<string, number>();
  let firings: { firing: RuleFiring; call: number }[] = [];
  const then = (agent: string, which: (call: number) => boolean, did: RuleThen): void => {
    const waiting: typeof firings = [];
    for (const fired of firings) {
      if (fired.firing.agent.id === agent && which(fired.call)) tell({ ...fired.firing, then: did });
      else waiting.push(fired);
    }
    firings = waiting;
  };
  return ({ agent: { id: agent }, event }) => {
    if (event.kind === "call_started") calls.set(agent, event.call);
    else if (event.kind === "rule_fired") firings.push({ firing: event.firing, call: calls.get(agent) ?? 0 });
    else if (event.kind === "call_ended" && event.stop !== "cut" && event.stop !== "error" && event.stop !== "aborted") {
      const did: RuleThen | undefined = event.toolCalls.length > 0 ? { did: "called", tools: event.toolCalls.map((call) => call.name) } : event.text !== "" ? { did: "wrote" } : undefined;
      if (did !== undefined) then(agent, (call) => event.call > call, did);
    } else if (event.kind === "released") then(agent, (call) => (calls.get(agent) ?? 0) > call, { did: "released" });
    else if (event.kind === "agent_ended") then(agent, () => true, { did: "ended" });
  };
}
