// What runs spent (Appendix A `UsageApi`): calls and tokens per run and per agent, what each user's
// agents spent over the last 24 hours, which the daily caps count (§10.11; plan/CONTRACT.md
// condition 5, READINGS R-35), and how full each working agent's context is. Everything is kept in
// the host's store under the user alone, so it outlives a restart and is never another user's.
//
// Each call counts the moment it ends, each try of a picture an agent drew among them (`picture_drawn`,
// `picture_failed`): it goes into the record of the user's spend at once, in
// memory and in the store, in a document per UTC hour with its time, so a cap counts exactly the last
// 24 hours and a crash loses at most the call in flight. What an agent's work spent beyond the calls
// that ended whole (a call a stop or a limit cut off) counts as its work ends. A job's calls are
// marked as a job's, so the jobs' own day cap reads the same record. Each job started is counted in
// the same documents, with its time and its connection's own counts, for the jobs' counts a day.
// Pi Durable remembers an owed job's id in the tool invocation, not the user's rolling counts across
// seats. Its start keeps that id so a replay before the job was stored can use the same place.
//
// A run's usage is counted from the trace as each agent's work ends, by agent and by what its calls
// are for (its start record's `operation`); once the run is over it is kept in the store for as many
// of the user's runs as his setting says, the oldest going past it, so it can be asked for after a
// restart.
//
// Older day records (one per calendar day, kept before the hours were) count toward the 24 hours
// they fall in, read once, the first time this process reads the user's spend: the day's usage of
// every agent, and the day's job tokens and counts of jobs, in each of their older forms. Read, they
// leave the store.
//
// A run a restart cut off is made up from its conversations' records as it is taken up (`madeUp`,
// task 4.87): each call is known by its key (its run, its agent, its number), which each spend in the
// hours keeps, so the day gains a call it holds no spend of, at the call's own time, where that time
// is within the last 24 hours, and nothing where it is not; the run's book gains the calls past those
// it had counted of each agent (`through`, kept with a finished run), in this process's book of the
// run where it is at work here (a job taken up under its id), else in its kept book, made where none
// was and kept as a finished run's.
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { AgentOperation, AgentRef, Clock, FilesPort, JsonObject, JsonValue, LimitHit, Log, RunScope, RunUsage, Scope, StorePort, TraceEvent, TraceRecord, Usage, UsageApi, UsageCost, WindowGauge } from "../contract";
import type { DeadRun } from "../durable/seat";
import type { ReadCall } from "../durable/spent";
import { addUsage, costless, emptyUsage, usageSince } from "../loop/budget";
import type { Seat } from "../durable/seat";
import type { PiSessionStore } from "../durable/session-record";
import { callKeyText, type CallsThrough, type RunCall } from "../loop/types";
import { readSettingsOf } from "./settings";
import { USAGE } from "./settings/usage";
import { keySegment } from "../keys";

/** One hour, the span of one stored document of spend: a stored form, not a setting. */
const HOUR_MS = 3_600_000;
/** The daily caps' window (condition 5): a day that rolls with the clock, with no time zone and no midnight. Not a setting: the caps are set per day. */
const DAY_MS = 24 * HOUR_MS;

const HOURS = "usage/hours/";
const RUNS = "usage/runs/";
/** A finished run's key: its id a key segment (`keySegment`), so a host's run ids of any shape are kept. */
function runKey(run: string): string {
  return `${RUNS}${keySegment(run)}`;
}
/** The user's finished runs whose usage is kept, oldest first. */
const KEPT = "usage/kept";
/** The older records, one per calendar day: every agent's usage, and the jobs' counts with their tokens. */
const OLD_DAYS = "usage/days/";
const OLD_JOB_DAYS = "jobs/days/";

/** What a spend counts into: a turn's call (every agent's spend), a job's (the jobs' too), an older day record of every agent's spend or of the jobs' tokens alone, or a request for vectors (in no cap: the caps are of agents' spend). */
type SpentIn = "turn" | "job" | "day" | "jobs" | "embed";

interface Spent {
  at: number;
  in: SpentIn;
  usage: Usage;
  /** The call it is the spend of, by its key (`callKeyText`); absent for a picture's try, a warm read's agent's work beyond its calls, an embedding, and a spend of an earlier build. */
  key?: string;
}

/** What the user's agents spent over the last 24 hours, as it stands each time it is asked. */
export interface DaySpend {
  /** Every agent's, turns and jobs alike. */
  all(): Usage;
  /** His jobs' agents' alone. */
  jobs(): Usage;
  /** His requests for vectors. */
  embeddings(): Usage;
}

interface RunBook {
  run: string;
  total: Usage;
  /** The user whose run it is. */
  user?: string;
  agents: Map<string, { agent: AgentRef; usage: Usage }>;
  /** The same counts by what the agents' calls were for, as their start records name it. */
  operations: Map<AgentOperation, Usage>;
  /** Its calls' spend by connection and model, as each call's start names them. */
  connections: Map<string, { connection: string; model: string; usage: Usage }>;
  /** The highest call number of each of its agents (by handle) it counted: a run made up after a restart gains only the calls past it. Kept with a finished run, never in its answer. */
  through: Map<string, number>;
}

/** Jobs started, as the counts of jobs a day keep them: when, how many (one, or an older day record's count at its day's end), and how many of them on each connection's own count, by its settings key. */
interface Started {
  at: number;
  all: number;
  connections: Record<string, number>;
  /** Only an owed call with a Pi memo can claim its place again. Its write is shared in memory alone. */
  job?: string;
  pending?: Promise<void>;
}

/** How many of `starts` count: every job, or those on a connection's own count (its settings key). */
function startedOf(starts: readonly Started[], connection: string | undefined): number {
  return starts.reduce((n, started) => n + (connection === undefined ? started.all : (started.connections[connection] ?? 0)), 0);
}

/** What would pass a count of jobs a day: the user's count of every job, or of those on a connection's own count (its settings key). */
export interface JobCount {
  max: number;
  connection?: string;
}

/** A user's day as this process holds it: every spend and job started of the last 24 hours, and the hour last written, so older hours are let go once an hour. */
interface Day {
  spends: Spent[];
  starts: Started[];
  hour?: number;
}

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A usage as the store keeps it: its counts, each 0 where it holds none; a bill of a record kept before the calls billed were counted is all its calls'. */
export function storedUsage(value: JsonValue | undefined): Usage {
  const fields = isObject(value) ? value : {};
  const number = (name: string): number => {
    const n = fields[name];
    return typeof n === "number" ? n : 0;
  };
  const reasoning = fields["reasoning"];
  const imageOutput = fields["imageOutput"];
  const cost = storedCost(fields["cost"]);
  const calls = number("calls");
  const billed = cost?.totalFromProvider === true && cost.billed === undefined ? { ...cost, billed: calls } : cost;
  // The harness's estimate of calls no provider reported, kept apart (absent in a record of an earlier build).
  const kept = fields["estimated"];
  const estimated = isObject(kept) && typeof kept["calls"] === "number" && typeof kept["input"] === "number" && typeof kept["output"] === "number" ? { calls: kept["calls"], input: kept["input"], output: kept["output"] } : undefined;
  return { calls, input: number("input"), cacheRead: number("cacheRead"), cacheWrite: number("cacheWrite"), output: number("output"), ...(typeof reasoning === "number" ? { reasoning } : {}), ...(typeof imageOutput === "number" ? { imageOutput } : {}), ...(billed !== undefined ? { cost: billed } : {}), ...(estimated !== undefined ? { estimated } : {}) };
}

/** What a stored usage says its calls cost; none where it says nothing that reads as a cost (a record written before costs were kept). */
function storedCost(value: JsonValue | undefined): UsageCost | undefined {
  if (!isObject(value)) return undefined;
  const parts = ["input", "output", "cacheRead", "cacheWrite", "total"] as const;
  if (!parts.every((part) => typeof value[part] === "number")) return undefined;
  const [input, output, cacheRead, cacheWrite, total] = parts.map((part) => value[part] as number) as [number, number, number, number, number];
  const { unpriced, billed } = value;
  return { input, output, cacheRead, cacheWrite, total, ...(value["totalFromProvider"] === true ? { totalFromProvider: true as const } : {}), ...(typeof billed === "number" && billed > 0 ? { billed } : {}), ...(typeof unpriced === "number" && unpriced > 0 ? { unpriced } : {}) };
}

/**
 * An older day record's tokens for `user`: one number, its tokens, counted in full; its token parts,
 * as a usage or under `tokens`; or, written before the store kept each user apart, a map by user
 * whose entry for him is one of those. A job record that holds only its counts of jobs has none.
 */
function olderTokens(value: JsonValue | undefined, user: string): Usage | undefined {
  if (typeof value === "number") return value > 0 ? { ...emptyUsage(), input: value } : undefined;
  if (!isObject(value)) return undefined;
  const tokens = value["tokens"];
  if (isObject(tokens)) return storedUsage(tokens);
  if (["calls", "input", "cacheRead", "cacheWrite", "output"].some((name) => typeof value[name] === "number")) return storedUsage(value);
  if ("all" in value || "connections" in value) return undefined;
  return Object.hasOwn(value, user) ? olderTokens(value[user], user) : undefined;
}

/** A spend as an hour's document keeps one; none where it is not one. */
function spentOf(value: JsonValue): Spent | undefined {
  if (!isObject(value) || typeof value["at"] !== "number") return undefined;
  const kept = value["in"];
  const at = value["at"];
  const key = value["key"];
  return kept === "turn" || kept === "job" || kept === "day" || kept === "jobs" || kept === "embed" ? { at, in: kept, usage: storedUsage(value), ...(typeof key === "string" ? { key } : {}) } : undefined;
}

function spentValue(spent: Spent): JsonObject {
  const { cost, ...tokens } = spent.usage;
  return { at: spent.at, in: spent.in, ...tokens, ...(cost !== undefined ? { cost: { ...cost } } : {}), ...(spent.key !== undefined ? { key: spent.key } : {}) };
}

/** The spends an hour's document holds. */
function hourSpends(value: JsonValue | undefined): Spent[] {
  const kept = isObject(value) ? value["spends"] : undefined;
  return Array.isArray(kept) ? kept.flatMap((item) => spentOf(item) ?? []) : [];
}

/** Counts of jobs as a start or an older day record keeps them: all of them, and those on each connection's own count; none where it holds neither. */
function countsOf(value: JsonValue | undefined): Omit<Started, "at"> | undefined {
  if (!isObject(value) || (!("all" in value) && !("connections" in value))) return undefined;
  const connections: Record<string, number> = {};
  const kept = value["connections"];
  if (isObject(kept)) for (const [key, count] of Object.entries(kept)) if (typeof count === "number") connections[key] = count;
  return { all: typeof value["all"] === "number" ? value["all"] : 0, connections };
}

/** The jobs started an hour's document holds. */
function hourStarts(value: JsonValue | undefined): Started[] {
  const kept = isObject(value) ? value["starts"] : undefined;
  if (!Array.isArray(kept)) return [];
  return kept.flatMap((item) => {
    const counts = countsOf(item);
    if (!isObject(item) || typeof item["at"] !== "number" || counts === undefined) return [];
    return [{ at: item["at"], ...counts, ...(typeof item["job"] === "string" ? { job: item["job"] } : {}) }];
  });
}

function startedValue(started: Started): JsonObject {
  return { at: started.at, all: started.all, connections: started.connections, ...(started.job !== undefined ? { job: started.job } : {}) };
}

/** The start of the UTC hour `at` falls in. */
function hourOf(at: number): number {
  return Math.floor(at / HOUR_MS) * HOUR_MS;
}

/** Where the spends and job starts of the UTC hour starting at `hour` are kept: `usage/hours/2026-05-01T13`. */
function hourKey(hour: number): string {
  return `${HOURS}${new Date(hour).toISOString().slice(0, 13)}`;
}

/** The last moment of the day an older record names (`2026-05-01`), counted as UTC; none for a key that names no day. */
function dayEnd(day: string): number | undefined {
  const start = Date.parse(`${day}T00:00:00Z`);
  return Number.isNaN(start) ? undefined : start + DAY_MS - 1;
}

function isAgentRef(value: JsonValue | undefined): value is JsonObject & { id: string; definition: string } {
  return isObject(value) && typeof value["id"] === "string" && typeof value["definition"] === "string";
}

/** A run's usage as the store keeps it; none where it is not one. Its split by operation where it was kept with one. */
function runUsageOf(value: JsonValue | undefined, run: string): RunUsage | undefined {
  if (!isObject(value) || value["run"] !== run || !Array.isArray(value["agents"])) return undefined;
  const agents = value["agents"].flatMap((item) => {
    if (!isObject(item) || !isAgentRef(item["agent"])) return [];
    const { id, definition, parent, job } = item["agent"];
    const agent: AgentRef = { id, definition, ...(typeof parent === "string" ? { parent } : {}), ...(typeof job === "string" ? { job } : {}) };
    return [{ agent, usage: storedUsage(item["usage"]) }];
  });
  const kept = value["operations"];
  // What this book wrote: each operation's name is one a start record gave.
  const operations = Array.isArray(kept) ? kept.flatMap((item) => (isObject(item) && typeof item["operation"] === "string" ? [{ operation: item["operation"] as AgentOperation, usage: storedUsage(item["usage"]) }] : [])) : undefined;
  const served = value["connections"];
  const connections = Array.isArray(served) ? served.flatMap((item) => (isObject(item) && typeof item["connection"] === "string" && typeof item["model"] === "string" ? [{ connection: item["connection"], model: item["model"], usage: storedUsage(item["usage"]) }] : [])) : undefined;
  return { run, total: storedUsage(value["total"]), agents, ...(operations !== undefined ? { operations } : {}), ...(connections !== undefined ? { connections } : {}) };
}

function runUsage(book: RunBook): RunUsage {
  return {
    run: book.run,
    total: { ...book.total },
    agents: [...book.agents.values()].map(({ agent, usage }) => ({ agent, usage: { ...usage } })),
    operations: [...book.operations].map(([operation, usage]) => ({ operation, usage: { ...usage } })),
    connections: [...book.connections.values()].map(({ connection, model, usage }) => ({ connection, model, usage: { ...usage } })),
  };
}

/** A kept run's usage made a book again, to gain the calls of it a restart cut off (`madeUp`), with the calls of each agent it had counted. */
function bookOf(usage: RunUsage, through: CallsThrough): RunBook {
  return {
    run: usage.run,
    total: { ...usage.total },
    agents: new Map(usage.agents.map(({ agent, usage }) => [agent.id, { agent, usage: { ...usage } }])),
    operations: new Map((usage.operations ?? []).map(({ operation, usage }) => [operation, { ...usage }])),
    connections: new Map((usage.connections ?? []).map(({ connection, model, usage }) => [JSON.stringify([connection, model]), { connection, model, usage: { ...usage } }])),
    through: new Map(Object.entries(through)),
  };
}

/** The calls of each agent a kept run counted, as it was kept with them; none for a run kept before they were. */
function throughOf(value: JsonValue | undefined): Record<string, number> {
  const kept = isObject(value) ? value["through"] : undefined;
  if (!isObject(kept)) return {};
  return Object.fromEntries(Object.entries(kept).flatMap(([agent, call]) => (typeof call === "number" ? [[agent, call]] : [])));
}

/** Counts a call in a run's book: in its total, its agent's, what its calls are for, the connection and model it went out on, and the agent's calls counted. */
function countIn(book: RunBook, call: RunCall): void {
  addUsage(book.total, call.usage);
  const entry = book.agents.get(call.agent.id) ?? { agent: call.agent, usage: emptyUsage() };
  addUsage(entry.usage, call.usage);
  book.agents.set(call.agent.id, entry);
  if (call.operation !== undefined) {
    const counted = book.operations.get(call.operation) ?? emptyUsage();
    addUsage(counted, call.usage);
    book.operations.set(call.operation, counted);
  }
  served(book, call.connection, call.model, call.usage);
  book.through.set(call.key.agent, Math.max(book.through.get(call.key.agent) ?? 0, call.key.call));
}

/** Counts `usage` in the run's spend of `connection` and `model`. */
function served(book: RunBook | undefined, connection: string, model: string, usage: Usage): void {
  if (book === undefined) return;
  const key = JSON.stringify([connection, model]);
  const entry = book.connections.get(key) ?? { connection, model, usage: emptyUsage() };
  addUsage(entry.usage, usage);
  book.connections.set(key, entry);
}

function sum(spends: readonly Spent[], counted: readonly SpentIn[]): Usage {
  const total = emptyUsage();
  for (const spent of spends) if (counted.includes(spent.in)) addUsage(total, spent.usage);
  return total;
}

function gaugeKey(scope: RunScope, agent: string): string {
  return JSON.stringify([scope.user, scope.chat, scope.session, scope.turn ?? null, agent]);
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** What the usage book reaches the world through. */
export interface UsageDeps {
  activity?: import("../durable/activity").Activity;
  store: StorePort;
  clock: Pick<Clock, "now">;
  log: Log;
  /** For the user's setting of how many finished runs' usage is kept, read at the levels every chat shares. */
  files: FilesPort;
}

export class UsageBook implements UsageApi {
  readonly #d: UsageDeps;
  readonly #runs = new Map<string, RunBook>();
  readonly #gauges = new Map<string, WindowGauge>();
  /** Each run's agents with a gauge, so the gauges go when the run ends. */
  readonly #gauged = new Map<string, string[]>();
  /** Each user's spend, read from the store the first time this process asks. */
  readonly #days = new Map<string, Promise<Day>>();
  /**
   * Each working agent's stints, by run and agent, the one under way last: what its calls that ended
   * whole have counted, and what they are for, as its start record names it. A stint can start inside
   * another of the same agent (the save before a compaction runs under the agent's own handle while
   * its work waits) and ends before it: each end counts in its own stint's operation, and the rest
   * beyond its own calls.
   */
  readonly #stints = new Map<string, { ended: Usage; operation?: AgentOperation }[]>();
  /** The connection each working agent's call under way went out on (`call_started`), by run and agent. */
  readonly #calling = new Map<string, { connection: string; model: string }>();
  /** Writes not yet kept. */
  readonly #writing = new Set<Promise<unknown>>();
  /** By run, the keys of the calls a take-up made up (`madeUp`) whose records its run tells again: counted already, their records count nothing more. */
  readonly #retold = new Map<string, Set<string>>();

  constructor(deps: UsageDeps) {
    this.#d = deps;
  }

  /** A run begins. */
  begin(run: string): void {
    this.#runs.set(run, { run, total: emptyUsage(), agents: new Map(), operations: new Map(), connections: new Map(), through: new Map() });
  }

  /** An agent's model and the room it keeps for its answer, for its gauge while the run lasts. */
  gauge(scope: RunScope, run: string, agent: string, window: number, reserve: number): void {
    const key = gaugeKey(scope, agent);
    this.#gauges.set(key, { used: 0, window, reserve });
    this.#gauged.set(run, [...(this.#gauged.get(run) ?? []), key]);
  }

  /** Every record of a run, as it happens. */
  record(record: TraceRecord): void {
    const { event, agent } = record;
    // A record of the host's word outside any agent's work (a session opened or closed by a call of the sessions API) spent nothing.
    if (agent === undefined) return;
    // A run is its user's, as its first record names him: the run and its user are the harness's, never the asker's.
    const book = this.#runs.get(record.run);
    if (book !== undefined) book.user ??= record.scope.user;
    const working = JSON.stringify([record.run, agent.id]);
    const kind: SpentIn = agent.job !== undefined ? "job" : "turn";
    if (event.kind === "agent_started") {
      const stints = this.#stints.get(working) ?? [];
      stints.push({ ended: emptyUsage(), ...(event.operation !== undefined ? { operation: event.operation } : {}) });
      this.#stints.set(working, stints);
      return;
    }
    if (event.kind === "call_started") {
      if (this.#retold.get(record.run)?.has(callKeyText({ run: record.run, agent: agent.id, call: event.call })) === true) return;
      this.#calling.set(working, { connection: event.connection, model: event.model });
      return;
    }
    // A connection stood in for the one the call was asked of, which is gone: the call is filed under the one that carried it.
    if (event.kind === "connection_stand_in") {
      const on = this.#calling.get(working);
      if (on !== undefined) on.connection = event.used;
      return;
    }
    if (event.kind === "call_ended") {
      const key = callKeyText({ run: record.run, agent: agent.id, call: event.call });
      // A call made up after a restart, told again: every book holds it already.
      if (this.#retold.get(record.run)?.delete(key) === true) return;
      const on = this.#calling.get(working);
      if (on !== undefined) served(book, on.connection, event.model, event.usage);
      if (book !== undefined) book.through.set(agent.id, Math.max(book.through.get(agent.id) ?? 0, event.call));
      const gauge = this.#gauges.get(gaugeKey(record.scope, agent.id));
      // What the call was sent is what the agent's context held.
      if (gauge !== undefined && event.usage.input > 0) gauge.used = event.usage.input;
      const ended = this.#stints.get(working)?.at(-1)?.ended;
      if (ended !== undefined) addUsage(ended, event.usage);
      this.#spend(record.scope.user, { at: record.at, in: kind, usage: event.usage, key });
      return;
    }
    // A picture's try, drawn or failed, is a call on the user's account: counted the moment it ends, as a model call is. A failure before any try spent nothing.
    if ((event.kind === "picture_drawn" || event.kind === "picture_failed") && event.usage !== undefined) {
      if (event.connection !== undefined && event.model !== undefined) served(book, event.connection, event.model, event.usage);
      const ended = this.#stints.get(working)?.at(-1)?.ended;
      if (ended !== undefined) addUsage(ended, event.usage);
      this.#spend(record.scope.user, { at: record.at, in: kind, usage: event.usage });
      return;
    }
    if (event.kind !== "agent_ended") return;
    const stints = this.#stints.get(working);
    const stint = stints?.pop();
    if (stints !== undefined && stints.length === 0) {
      this.#stints.delete(working);
      this.#calling.delete(working);
    }
    const operation = stint?.operation;
    if (book !== undefined) {
      addUsage(book.total, event.usage);
      const entry = book.agents.get(agent.id) ?? { agent, usage: emptyUsage() };
      addUsage(entry.usage, event.usage);
      book.agents.set(agent.id, entry);
      if (operation !== undefined) {
        const counted = book.operations.get(operation) ?? emptyUsage();
        addUsage(counted, event.usage);
        book.operations.set(operation, counted);
      }
    }
    // What its work spent beyond the calls that ended whole: a call a stop or a limit cut off, with what it cost where its work's calls were priced.
    const ended = stint?.ended ?? emptyUsage();
    const since = usageSince(event.usage, ended);
    const rest: Usage = {
      calls: Math.max(0, since.calls),
      input: Math.max(0, since.input),
      cacheRead: Math.max(0, since.cacheRead),
      cacheWrite: Math.max(0, since.cacheWrite),
      output: Math.max(0, since.output),
      ...(since.cost !== undefined ? { cost: since.cost } : {}),
    };
    if (rest.calls + rest.input + rest.cacheRead + rest.cacheWrite + rest.output > 0) this.#spend(record.scope.user, { at: record.at, in: kind, usage: rest });
  }

  /** A run ended: its usage is kept in the store, to be asked for after a restart, and its gauges go. */
  end(run: string): void {
    for (const key of this.#gauged.get(run) ?? []) this.#gauges.delete(key);
    this.#gauged.delete(run);
    this.#retold.delete(run);
    const book = this.#runs.get(run);
    const user = book?.user;
    if (book === undefined || user === undefined) {
      this.#runs.delete(run);
      return;
    }
    // Asked for while it is being kept, it answers from memory.
    this.#pend(user, () => this.#keepRun(user, book).finally(() => this.#runs.delete(run)), "A run's usage could not be kept.", { run });
  }

  /**
   * The calls of `run` a restart cut off, read from its conversations' records as the run is taken
   * up (`durable/spent.ts`), each counted once in every book here that lacks it. The run's book,
   * which nothing kept while the run was cut off, gains every call past those it counted: this
   * process's book, where the run is at work here (a job taken up under its id), from the first call
   * its record holds; else its kept one, made where none was and kept as a finished run's. The user's
   * day, which outlived the cut, gains each it holds no spend of by its key, at the call's own time,
   * where that is within the last 24 hours, and nowhere where it is not; with `past`, the calls of
   * each agent the run's own record of its spend had counted (a job's), only those past it. Answers
   * the calls the day lacked, which no record told: the run tells them again, and this book counts
   * their records no more.
   */
  async madeUp(user: string, run: string, calls: readonly RunCall[], past?: CallsThrough): Promise<RunCall[]> {
    const live = this.#runs.get(run);
    if (live !== undefined) live.user ??= user;
    const stored = live === undefined ? await this.#d.store.get({ user }, runKey(run)) : undefined;
    const kept = runUsageOf(stored, run);
    const book = live ?? (kept !== undefined ? bookOf(kept, throughOf(stored)) : { run, total: emptyUsage(), agents: new Map(), operations: new Map(), connections: new Map(), through: new Map() });
    const unbooked = calls.filter((call) => call.key.call > (book.through.get(call.key.agent) ?? 0));
    const undayed = past !== undefined ? calls.filter((call) => call.key.call > (past[call.key.agent] ?? 0)) : calls;
    for (const call of unbooked) countIn(book, call);
    if (live === undefined && unbooked.length > 0) this.#pend(user, () => this.#keepRun(user, book), "A run's usage could not be kept.", { run });
    if (undayed.length === 0) return [];
    const day = await this.#day(user);
    const since = this.#d.clock.now() - DAY_MS;
    const held = new Set(day.spends.flatMap((spent) => (spent.key !== undefined ? [spent.key] : [])));
    const untold: RunCall[] = [];
    for (const call of undayed) {
      const key = callKeyText(call.key);
      if (call.at <= since || held.has(key)) continue;
      this.#spend(user, { at: call.at, in: call.agent.job !== undefined ? "job" : "turn", usage: call.usage, key });
      untold.push(call);
    }
    if (untold.length > 0) {
      const retold = this.#retold.get(run) ?? new Set<string>();
      for (const call of untold) retold.add(callKeyText(call.key));
      this.#retold.set(run, retold);
    }
    return untold;
  }

  /** Waits for what is being kept. */
  async settled(): Promise<void> {
    while (this.#writing.size > 0) await Promise.all([...this.#writing]);
  }

  /** A run's usage, to the user whose run it is: asked with another user, it answers as for a run that is not there. */
  async run(user: string, run: string): Promise<RunUsage | undefined> {
    const book = this.#runs.get(run);
    if (book !== undefined) return book.user === user ? runUsage(book) : undefined;
    return runUsageOf(await this.#d.store.get({ user }, runKey(run)), run);
  }

  /** What the user's agents spent over the last 24 hours; with `"jobs"`, his jobs' agents' alone; with `"embeddings"`, his requests for vectors. */
  async day(user: string, of?: "jobs" | "embeddings"): Promise<Usage> {
    const spend = await this.spend(user);
    return of === "jobs" ? spend.jobs() : of === "embeddings" ? spend.embeddings() : spend.all();
  }

  /** A request for the user's vectors spent `usage`: kept in his day at once, in no cap. */
  embedded(user: string, usage: Usage): void {
    this.#spend(user, { at: this.#d.clock.now(), in: "embed", usage }, "An embedding's usage could not be kept in the day's record.");
  }

  /** The user's spend over the last 24 hours, as it stands each time it is asked: what the daily caps hold every turn and job to. */
  async spend(user: string): Promise<DaySpend> {
    const day = await this.#day(user);
    const window = (): Spent[] => {
      const since = this.#d.clock.now() - DAY_MS;
      if (day.spends.some((spent) => spent.at <= since)) day.spends = day.spends.filter((spent) => spent.at > since);
      return day.spends;
    };
    return { all: () => sum(window(), ["turn", "job", "day"]), jobs: () => sum(window(), ["job", "jobs"]), embeddings: () => sum(window(), ["embed"]) };
  }

  async window(scope: Scope, agent: string): Promise<WindowGauge | undefined> {
    const gauge = this.#gauges.get(gaugeKey(scope, agent));
    return gauge === undefined ? undefined : { ...gauge };
  }

  /** The jobs started in the user's last 24 hours that the count of jobs a day holds him to: of every job, or on a connection's own count (its settings key). */
  async jobsStarted(user: string, connection?: string): Promise<number> {
    return startedOf(this.#startsOf(await this.#day(user)), connection);
  }

  /**
   * Counts a job started in the user's day, unless one of `counts` is reached already (his count of
   * every job, or of those on a connection's own count): then the limit it would pass, and it is not
   * counted. Checked and counted with nothing awaited between, so jobs started side by side are
   * counted one after another; kept in its hour's document, so the count holds across a restart.
   */
  async countJob(user: string, counts: readonly JobCount[], connections: readonly string[], job?: string): Promise<LimitHit | undefined> {
    const day = await this.#day(user);
    const starts = this.#startsOf(day);
    if (job !== undefined) {
      const reserved = starts.find((start) => start.job === job);
      if (reserved !== undefined) {
        await reserved.pending;
        return undefined;
      }
    }
    for (const { max, connection } of counts) {
      const value = startedOf(starts, connection);
      if (value >= max) return { limit: "jobs", per: "day", max, value, ...(connection !== undefined ? { connection } : {}) };
    }
    const now = this.#d.clock.now();
    const started: Started = { at: now, all: 1, connections: Object.fromEntries(connections.map((key) => [key, 1])), ...(job !== undefined ? { job } : {}) };
    starts.push(started);
    const kept = this.#pend(user, () =>
      this.#keepIn(user, day, now, (doc) => ({ ...doc, starts: [...(Array.isArray(doc["starts"]) ? doc["starts"] : []), startedValue(started)] })),
      "A job's start could not be kept in the day's count of jobs.", { at: now });
    if (job !== undefined) {
      // Count it against concurrent starts immediately, but never let a replay take an
      // in-memory place for proof that the host committed it.
      started.pending = kept;
      try {
        await kept;
      } catch (error) {
        // A lost acknowledgement need not mean a lost write. Undo only this place, and
        // only if its hour proves it absent. Either way this attempt must not queue.
        // If even the read fails, the rejected promise still bars admission on this book.
        const doc = await this.#d.store.get({ user }, hourKey(hourOf(now)));
        if (!hourStarts(doc).some((start) => start.job === job)) day.starts = day.starts.filter((start) => start !== started);
        delete started.pending;
        throw error;
      }
      delete started.pending;
    }
    return undefined;
  }

  /** The jobs started of the user's day within the last 24 hours, older ones let go. */
  #startsOf(day: Day): Started[] {
    const since = this.#d.clock.now() - DAY_MS;
    if (day.starts.some((started) => started.at <= since)) day.starts = day.starts.filter((started) => started.at > since);
    return day.starts;
  }

  /** Counts a spend in the user's day at once and keeps it in its hour's document. */
  #spend(user: string, spent: Spent, failed = "A call's usage could not be kept in the day's record."): void {
    this.#pend(user, () => this.#day(user).then(async (day) => {
      day.spends.push(spent);
      await this.#keepIn(user, day, spent.at, (doc) => ({ ...doc, spends: [...hourSpends(doc).map(spentValue), spentValue(spent)] }));
    }), failed, { at: spent.at });
  }

  /** Changes the user's document of the hour `at` falls in, the rest of it kept; once an hour, lets go of the hours that hold nothing of the last 24. */
  async #keepIn(user: string, day: Day, at: number, change: (doc: JsonObject) => JsonObject): Promise<void> {
    await this.#d.store.update({ user }, hourKey(hourOf(at)), (current) => change(isObject(current) ? current : {}));
    const hour = hourOf(this.#d.clock.now());
    if (day.hour !== hour) {
      day.hour = hour;
      await this.#letGo(user);
    }
  }

  #day(user: string): Promise<Day> {
    const known = this.#days.get(user);
    if (known !== undefined) return known;
    const read = this.#readDay(user);
    this.#days.set(user, read);
    // A read that failed is tried again by the next ask.
    void read.catch(() => {
      if (this.#days.get(user) === read) this.#days.delete(user);
    });
    return read;
  }

  /** The user's spends and jobs started of the last 24 hours from the store, with his older day records read in once. */
  async #readDay(user: string): Promise<Day> {
    const { store } = this.#d;
    const now = this.#d.clock.now();
    const since = now - DAY_MS;
    await this.#readOlder(user, since);
    const hours: number[] = [];
    for (let hour = hourOf(since); hour <= now; hour += HOUR_MS) hours.push(hour);
    const docs = await Promise.all(hours.map((hour) => store.get({ user }, hourKey(hour))));
    const spends = docs.flatMap((doc) => hourSpends(doc)).filter((spent) => spent.at > since);
    const starts = docs.flatMap((doc) => hourStarts(doc)).filter((started) => started.at > since);
    await this.#letGo(user);
    return { spends, starts, hour: hourOf(now) };
  }

  /**
   * The user's older day records: each counts toward the 24 hours it falls in, at the last moment of
   * its day (now, for today's), kept in that hour's document, its usage as a spend and a job
   * record's counts of jobs as jobs started; then it leaves the store.
   */
  async #readOlder(user: string, since: number): Promise<void> {
    const { store } = this.#d;
    const now = this.#d.clock.now();
    const older: [string, SpentIn][] = [...(await store.list({ user }, OLD_DAYS)).map((key): [string, SpentIn] => [key, "day"]), ...(await store.list({ user }, OLD_JOB_DAYS)).map((key): [string, SpentIn] => [key, "jobs"])];
    for (const [key, kind] of older) {
      const value = await store.get({ user }, key);
      const end = dayEnd(key.slice(kind === "day" ? OLD_DAYS.length : OLD_JOB_DAYS.length));
      if (end !== undefined && end > since) {
        const at = Math.min(end, now);
        const usage = olderTokens(value, user);
        const counts = kind === "jobs" ? countsOf(value) : undefined;
        const spent: Spent | undefined = usage === undefined ? undefined : { at, in: kind, usage };
        const started: Started | undefined = counts === undefined || counts.all === 0 ? undefined : { at, ...counts };
        if (spent !== undefined || started !== undefined) {
          await store.update({ user }, hourKey(hourOf(at)), (current) => {
            const doc = isObject(current) ? current : {};
            return { ...doc, ...(spent !== undefined ? { spends: [...hourSpends(doc).map(spentValue), spentValue(spent)] } : {}), ...(started !== undefined ? { starts: [...hourStarts(doc).map(startedValue), startedValue(started)] } : {}) };
          });
        }
      }
      await store.delete({ user }, key);
    }
  }

  /** Lets go of the user's hours that hold nothing of the last 24. */
  async #letGo(user: string): Promise<void> {
    const since = this.#d.clock.now() - DAY_MS;
    const gone = (await this.#d.store.list({ user }, HOURS)).filter((key) => {
      const start = Date.parse(`${key.slice(HOURS.length)}:00:00Z`);
      return !Number.isNaN(start) && start + HOUR_MS <= since;
    });
    await Promise.all(gone.map((key) => this.#d.store.delete({ user }, key)));
  }

  /** Keeps a finished run's usage under its user, with the calls of each agent it counted, and lets the oldest go past the count his setting keeps. */
  async #keepRun(user: string, book: RunBook): Promise<void> {
    const { store, files, log } = this.#d;
    const settings = await readSettingsOf([USAGE] as const, { layers: () => files.layers({ user }) }, files, { user }, log);
    await store.set({ user }, runKey(book.run), { ...(runUsage(book) as unknown as JsonObject), through: Object.fromEntries(book.through) });
    const gone: string[] = [];
    await store.update({ user }, KEPT, (current) => {
      const kept = (Array.isArray(current) ? current : []).filter((run): run is string => typeof run === "string" && run !== book.run);
      kept.push(book.run);
      gone.push(...kept.splice(0, Math.max(0, kept.length - settings.usage.keptRuns)));
      return kept;
    });
    await Promise.all(gone.map((run) => store.delete({ user }, runKey(run))));
  }

  #pend(user: string, start: () => Promise<void>, message: string, fields: Record<string, JsonValue>): Promise<void> {
    const release = this.#d.activity?.begin(user, "pendingWrites");
    let work;
    try { work = start(); } catch (error) { work = Promise.reject(error); }
    const kept = work.catch((error: unknown) => {
      this.#d.activity?.uncertain(user);
      this.#d.log.error(message, { ...fields, error: errorText(error) });
    });
    this.#writing.add(kept);
    const finished = () => {
      this.#writing.delete(kept);
      release?.();
    };
    void kept.then(finished, finished);
    return work;
  }
}

/** Emits host trace events for a made-up dead run: `call_failed (restarted)` for any non-taken-up cut call, plus `call_ended` for calls the dead process already ended that were missing from the day book. */
export function emitDeadTrace(dead: DeadRun, untold: readonly RunCall[], emit: (record: TraceRecord) => void, atNow: number): void {
  let seq = dead.afterSeq ?? 0;
  if (dead.cut !== undefined && !dead.cut.takenUp) {
    const cutAt = dead.answers.find((a) => a.call.key.agent === dead.agent.id && a.call.key.call === dead.cut!.call)?.call.at ?? dead.answers.at(-1)?.call.at ?? atNow;
    seq += 1;
    emit({ seq, run: dead.run, scope: dead.scope, at: cutAt, agent: dead.agent, event: { kind: "call_failed", call: dead.cut.call, failure: "restarted", words: "", at: dead.cut.at, tries: 1, retries: 0, retried: false, wait: 0 } });
  }
  const byKey = new Map<string, ReadCall>();
  for (const item of dead.answers) byKey.set(callKeyText(item.call.key), item);
  for (const call of untold) {
    if (dead.cut !== undefined && call.key.agent === dead.agent.id && call.key.call === dead.cut.call) continue;
    if (call.usage.calls === 0) continue;
    const found = byKey.get(callKeyText(call.key));
    if (found === undefined) continue;
    const ended = deadEndedEvent(call, found.answer);
    seq += 1;
    emit({ seq, run: dead.run, scope: dead.scope, at: call.at, agent: call.agent, event: ended });
  }
}

/** Sums a `DeadRun`'s usage, tool rounds, and elapsed ms. */
export function deadRunSummary(dead: DeadRun): { usage: Usage; rounds: number; ms: number } {
  const usage = emptyUsage();
  for (const call of dead.calls) addUsage(usage, call.usage);
  const rounds = dead.answers.filter((a) => !a.call.cutShort && a.answer.content.some((part) => part.type === "toolCall")).length;
  return { usage, rounds, ms: dead.ms ?? 0 };
}

/** Records finished dead runs' spend into their turns' `rph.spent` marks (outside `Seat.open()`). */
export async function flushTurnDead(store: PiSessionStore, seat: Seat, deads: readonly DeadRun[]): Promise<void> {
  if (deads.length === 0) return;
  const byTurn = new Map<string, DeadRun[]>();
  for (const dead of deads) {
    if (!("turn" in dead.scope) || dead.scope.turn === undefined || dead.scope.turn === "") continue;
    const key = JSON.stringify([dead.scope.user, dead.scope.chat ?? null, dead.scope.session, dead.scope.turn]);
    const list = byTurn.get(key) ?? [];
    list.push(dead);
    byTurn.set(key, list);
  }
  for (const list of byTurn.values()) {
    const first = list[0]!;
    const turnId = ("turn" in first.scope ? first.scope.turn : undefined) as string;
    const loaded = await store.read(first.scope, { seat });
    const begun = loaded.log.turn(turnId);
    if (begun === undefined) continue;
    const earlier = loaded.log.spent(turnId);
    const runs = [...(earlier?.runs ?? [])];
    const nextUsage: Usage = { ...(earlier?.usage ?? emptyUsage()) };
    const nextLimits: Usage = costless(earlier?.limits?.usage ?? earlier?.usage ?? emptyUsage());
    let rounds = earlier?.rounds ?? 0;
    let limitsRounds = earlier?.limits?.rounds ?? earlier?.rounds ?? 0;
    let ms = earlier?.ms ?? 0;
    let changed = false;
    for (const dead of list) {
      if (runs.includes(dead.run)) continue;
      const summary = deadRunSummary(dead);
      addUsage(nextUsage, summary.usage);
      addUsage(nextLimits, costless(summary.usage));
      rounds += summary.rounds;
      limitsRounds += summary.rounds;
      ms += summary.ms;
      if (!seat.hasParkedRun(dead.run)) runs.push(dead.run);
      changed = true;
    }
    if (!changed) continue;
    await store.recordDeadSpent(first.scope, turnId, { usage: nextUsage, rounds, limits: { usage: nextLimits, rounds: limitsRounds }, runs, ms }, seat);
  }
}

function deadEndedEvent(call: RunCall, answer: AssistantMessage): TraceEvent {
  let text = "";
  let thinking = "";
  const toolCalls: { id: string; name: string; args: JsonValue }[] = [];
  for (const part of answer.content) {
    if (part.type === "text") text += part.text;
    else if (part.type === "thinking") thinking += part.thinking;
    else if (part.type === "toolCall") toolCalls.push({ id: part.id, name: part.name, args: part.arguments as JsonValue });
  }
  return {
    kind: "call_ended",
    call: call.key.call,
    model: call.model,
    text,
    ...(thinking !== "" ? { thinking } : {}),
    toolCalls,
    stop: answer.stopReason,
    usage: call.usage,
    ms: 0,
    ...(answer.errorMessage !== undefined ? { error: answer.errorMessage } : {}),
    ...(call.cutShort === true ? { cutShort: true as const } : {}),
  };
}
