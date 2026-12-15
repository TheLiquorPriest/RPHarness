// A stage for whole turns: the folder host over a made folder, RPH's own shipped files as its
// lowest level, the drafted guidance laid over them when a test asks (copies in `fixtures/drafted/`,
// the files a real turn loads), one scripted model for every agent, and recorders for what the host
// is told, the trace and the log. Everything else here is invented.
//
// The turns run on the rig's clock without moving it: a scripted answer that must wait holds at a
// gate the test opens, so nothing depends on how long the disk takes. The stage's folder goes
// whatever fails: a set-up that throws removes it, and the stage is closed when the test that made
// it ends, whether or not the test closed it.
import { onTestFinished } from "bun:test";
import { existsSync } from "node:fs";
import type { Provider } from "@earendil-works/pi-ai";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { deflateSync } from "node:zlib";
import type { ApprovalsPort, ChatRole, Environment, FilesPort, Harness, HostTool, JsonSchema, JsonValue, Log, NamesPort, PromptMessage, ReplyError, RunScope, Scope, StoresPort, Switchable, SwitchesPort, ToolResult, ToolsPort, TraceRecord, TurnEvents, TurnOutcome, TurnRequest, Usage, WebSearchPort } from "../../src/contract";
import { Seat } from "../../src/durable/seat";
import { loadGuidance } from "../../src/files";
import { createFolderHost, type FolderHost, type ToolHandler } from "../../src/hosts/folder";
import { SHIPPED_GUIDANCE } from "../../src/helpers";
import { createTestHarness } from "../../src/testing/rig";
import type { PicturePlaces } from "../../src/harness/images";
import { layLead } from "../lead-file";
import type { AgentChoice } from "../../src/model/source";
import type { Ratios } from "../../src/model/ratio";
import { type Answer, FakeClock, rigModels, type ScriptedClassifier, scriptedModel, type ScriptedModel, type ScriptedOptions } from "../../src/testing/rig";
import { SinkRecorder, textOf, TraceRecorder } from "../loop/support";

export { gate, type RecordedRequest } from "../../src/testing/rig";
export { textOf } from "../loop/support";

/** Something a test waits for: resolved the first time `holds` is true after a change. */
class Waits {
  readonly #waiting: { holds: () => boolean; done: () => void }[] = [];

  until(holds: () => boolean): Promise<void> {
    if (holds()) return Promise.resolve();
    const { promise, resolve } = Promise.withResolvers<void>();
    this.#waiting.push({ holds, done: resolve });
    return promise;
  }

  changed(): void {
    for (const waiting of this.#waiting.splice(0)) {
      if (waiting.holds()) waiting.done();
      else this.#waiting.push(waiting);
    }
  }
}

/** A reply sink that records, and that a test can wait on: `until` resolves once what reached it holds. */
export class WatchedSink extends SinkRecorder {
  readonly #waits = new Waits();

  until(holds: () => boolean): Promise<void> {
    return this.#waits.until(holds);
  }

  override progress(line: string): void {
    super.progress(line);
    this.#waits.changed();
  }

  override content(delta: string): void {
    super.content(delta);
    this.#waits.changed();
  }

  override finish(usage: Usage): void {
    super.finish(usage);
    this.#waits.changed();
  }

  override error(e: ReplyError): void {
    super.error(e);
    this.#waits.changed();
  }
}

/** A trace that records, and that a test can wait on for a record. */
export class WatchedTrace extends TraceRecorder {
  readonly #waits = new Waits();

  /** Resolves once a record that `matches` has come. */
  seen(matches: (record: TraceRecord) => boolean): Promise<void> {
    return this.#waits.until(() => this.records.some(matches));
  }

  override event(record: TraceRecord): void {
    super.event(record);
    this.#waits.changed();
  }
}

export const USER = "reader";
export const CHARACTER = "wren-hale";
export const CHAT = "lighthouse";

/** An invented assembled prompt: the preset and the card first, history, a note at depth in the middle, and the player's newest message. */
export const PROMPT: PromptMessage[] = [
  { role: "system", content: "Fixture preset: write in the second person, present tense, two paragraphs at most." },
  { role: "system", content: "Fixture card: Wren Hale keeps the lighthouse on Gannet Rock." },
  { role: "assistant", content: "The lamp turns above you; the sea is loud tonight." },
  { role: "user", content: "I climb the stairs to the lamp room." },
  { role: "assistant", content: "Wren is already up there, polishing the brass." },
  { role: "system", content: "Fixture note at depth: the storm breaks within the hour." },
  { role: "user", content: "I ask Wren whether the supply boat came." },
];

/** A tool the host registers, and what runs it. */
export interface HostToolFixture {
  tier: "read" | "write" | "external";
  lane?: string;
  family?: string;
  description: string;
  parameters?: Record<string, JsonValue>;
  /** What it runs or calls, for a tool that calls out: it runs only while the stage's switches say so. */
  switchable?: Switchable;
  run: ToolHandler;
  /** Its answer is something it read (`HostTool.reading`). */
  reading?: true;
  /** It may run beside the other calls of its answer (`HostTool.parallel`). */
  parallel?: true;
  /** The lanes a call of it writes to (`HostTool.lanes`). */
  lanes?: HostTool["lanes"];
  /** The schema of the data its answers give (`HostTool.dataSchema`). */
  dataSchema?: JsonSchema;
  /** A call a restart cut off may simply run again (`HostTool.replay`). */
  replay?: "safe";
  /** The permission key in `permissions.yml` this tool exercises (`HostTool.right`). */
  right?: string;
  rightStates?: HostTool["rightStates"];
}

/** A message of the chat's active path, as the folder host keeps it. */
export interface ChatFixture {
  id: string;
  role: ChatRole;
  name: string;
  text: string;
}

export interface StageOptions {
  /** Lay the drafted guidance over RPH's own files, as RPE's shipped files would be. */
  drafted?: boolean;
  /** The folder host's files.watchMode in host/config.json. */
  watchMode?: "native" | "polling";
  /** The global level's config file. */
  config?: string;
  /** Every model call's answer, in order, whichever agent makes it. */
  answers: Answer[];
  /** How long the model's provider keeps a prompt asked the long lifetime, in milliseconds; unknown when not given. */
  cacheLong?: number;
  /** Where the picture processor's files lie, as a host that ships the harness in one built file says it (`CreateHarnessOptions.pictures`). */
  pictures?: PicturePlaces;
  /** The API the scripted model says it speaks, with its compat (`ScriptedOptions.speaks`). */
  speaks?: ScriptedOptions["speaks"];
  /** The classifier a rule's question is put to where the settings name one (`ModelSource.classify`): none when absent. */
  classifier?: ScriptedClassifier;
  /** Model calls go through the model layer, on the connections the host keeps, over this fetch, in place of the scripted model. */
  fetch?: typeof globalThis.fetch;
  /** With `fetch`: pi-ai providers in place of the built-in ones of the same id, for a provider whose client takes no fetch (Bedrock's, at a server of the test's). */
  providers?: readonly Provider[];
  tools?: Record<string, HostToolFixture>;
  approvals?: ApprovalsPort;
  /** More files, by their path under the agents' tree on disk (`files/`). */
  files?: Record<string, string>;
  /** Extra shipped-level files, written under `files/defaults/`. */
  shipped?: Record<string, string>;
  /** Extra global-level files, written under `files/`. */
  global?: Record<string, string>;
  /** Extra chat-level files, written under `files/chats/<character>/<chat>/`. */
  chatFiles?: Record<string, string>;
  /** Optional host concurrency bound per job purpose (`Environment.jobBound`). */
  jobBound?: Environment["jobBound"];
  /** How the host is told each thing: tests can hold one back. */
  events?: (inner: TurnEvents) => TurnEvents;
  /** How the agents' files are read and written: tests can hold a read back. */
  filesPort?: (inner: FilesPort) => FilesPort;
  /** The whole environment the harness is given, made from the stage's (and from each restart's): a test can stand a host of other ids in front of the folder host. */
  around?: (env: Environment) => Environment;
  /** Each time an agent's model is asked for, by its count from 1: a test can hold the answer back. */
  modelAsked?: (count: number) => void | Promise<void>;
  /** Each agent session the harness lets go (the model layer's `ended`), as it does. */
  ended?: (session: string) => void;
  /** The chat's active path, oldest first; none when absent. */
  chat?: ChatFixture[];
  /** The host's other stores; it has none when absent. */
  stores?: StoresPort;
  /** The host's web searcher; it offers none when absent. */
  web?: WebSearchPort;
  /** The host's registry of what is switched on; without it, everything that calls out is off. */
  switches?: SwitchesPort;
  /** What the host calls each agent; without it, an agent is named by its definition's name. */
  names?: NamesPort;
  /** The host gives each root session a database, so the turn's agents run on pi durable (build 2). Absent: so, unless `RPH_TEST_DURABLE=0` runs every stage in memory, each session its `.jsonl` file. */
  durable?: boolean;
  /** Its price, in US dollars per million tokens (`ScriptedOptions.cost`). */
  cost?: ScriptedOptions["cost"];
  /** The model's window in tokens; null: its model lists none. 64,000 when absent. */
  contextWindow?: number | null;
  /** The ratios every count is made at, kept by the test so that it hears each call. */
  ratios?: Ratios;
}

export interface Stage {
  dir: string;
  host: FolderHost;
  env: Environment;
  clock: FakeClock;
  model: ScriptedModel;
  harness: Harness;
  trace: WatchedTrace;
  /** What the host was told, in order. */
  told: { kind: keyof TurnEvents; scope: RunScope; payload: unknown }[];
  /** Turns whose tagged work has completely settled (`TurnEvents.settled`, 4.45 (b)). */
  settled: RunScope[];
  /** The log's lines. */
  logged: { level: string; message: string; fields?: Record<string, JsonValue> }[];
  /** A shared record of what happened, in order: what the host was told and which tools ran. */
  order: string[];
  /** Answers one turn and waits for the lead's run to end. */
  turn(req: TurnRequest, sink?: WatchedSink, signal?: AbortSignal): Promise<{ outcome: TurnOutcome; sink: WatchedSink }>;
  /** Closes the harness and makes another over the same host, as a newer build started over the same folder would be: `durable`, with a place for each root session's database; `"read"`, whose databases open to read alone, as the command line's looking commands open them. Later turns go to it. */
  restart(durable: boolean | "read"): Promise<Harness>;
  /** Every file of the agents' tree, as text: what a turn could have loaded. */
  files(): Promise<string[]>;
  close(): Promise<void>;
}

/** One turn's request, with the stage's chat and the fixture prompt. */
export function request(turn: string, extra: Partial<TurnRequest> = {}): TurnRequest {
  return { scope: { user: USER, chat: CHAT, session: "s1", turn }, kind: "new", lead: "author", prompt: PROMPT, briefing: [], carry: "nothing", since: [], ...extra };
}

/** What Pi Durable's forget answered (a plan's too), on every seat opened from now until the test ends; with `standIn`, what stands in for each answer, which the harness is given and which is recorded. */
export function piForgetAnswers(standIn?: (answer: Awaited<ReturnType<Seat["harness"]["forget"]>>) => Awaited<ReturnType<Seat["harness"]["forget"]>>): Awaited<ReturnType<Seat["harness"]["forget"]>>[] {
  const answers: Awaited<ReturnType<Seat["harness"]["forget"]>>[] = [];
  const open = Seat.open;
  Seat.open = async (options) => {
    const seat = await open.call(Seat, options);
    const forget = seat.harness.forget.bind(seat.harness);
    seat.harness.forget = (async (...args: Parameters<typeof forget>) => {
      const answer = standIn !== undefined ? standIn(await forget(...args)) : await forget(...args);
      answers.push(answer);
      return answer;
    }) as typeof forget;
    return seat;
  };
  onTestFinished(() => {
    Seat.open = open;
  });
  return answers;
}

const DRAFTED = join(import.meta.dir, "fixtures", "drafted");

/** A tool's answer in plain text. */
export function said(text: string): ToolResult {
  return { content: [{ type: "text", text }] };
}

function recordingLog(logged: Stage["logged"]): Log {
  const line = (level: string) => (message: string, fields?: Record<string, JsonValue>) => {
    logged.push({ level, message, ...(fields !== undefined ? { fields } : {}) });
  };
  return { debug: line("debug"), info: line("info"), warn: line("warn"), error: line("error") };
}

export async function stage(options: StageOptions): Promise<Stage> {
  const dir = await mkdtemp(join(tmpdir(), "rph-harness-"));
  let host: FolderHost | undefined;
  try {
    const made = await staged(dir, options, (made) => (host = made));
    onTestFinished(() => made.close());
    return made;
  } catch (error) {
    await host?.close();
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
}

/**
 * A stage over `dir`, laid there again where it was laid before, closed by its caller (its close
 * removes the folder): what a process killed in the middle of a turn, and the one after it, stand on.
 */
export function stageAt(dir: string, options: StageOptions): Promise<Stage> {
  return staged(dir, options, () => undefined);
}

/** The stage over its made folder; `hosted` hears of the folder host as soon as it is made. */
async function staged(dir: string, options: StageOptions, hosted: (host: FolderHost) => void): Promise<Stage> {
  const files = join(dir, "files");
  const shipped = join(files, "defaults");
  // A folder a process laid before (one killed, or closed, and this the one after it): that process numbered its ids from one as well, so this one's are its own, as a real host's never repeat.
  const again = existsSync(join(dir, "host"));
  await cp(SHIPPED_GUIDANCE, shipped, { recursive: true });
  await layLead(shipped);
  if (options.drafted === true) await cp(DRAFTED, shipped, { recursive: true });
  await mkdir(join(files, "chats", CHARACTER, CHAT), { recursive: true });
  if (options.config !== undefined) await writeFile(join(files, "config.yml"), options.config, "utf8");
  for (const [path, text] of Object.entries(options.shipped ?? {})) {
    await mkdir(dirname(join(shipped, path)), { recursive: true });
    await writeFile(join(shipped, path), text, "utf8");
  }
  for (const [path, text] of Object.entries(options.global ?? {})) {
    await mkdir(dirname(join(files, path)), { recursive: true });
    await writeFile(join(files, path), text, "utf8");
  }
  for (const [path, text] of Object.entries(options.chatFiles ?? {})) {
    const dest = join(files, "chats", CHARACTER, CHAT, path);
    await mkdir(dirname(dest), { recursive: true });
    await writeFile(dest, text, "utf8");
  }
  for (const [path, text] of Object.entries(options.files ?? {})) {
    await mkdir(dirname(join(files, path)), { recursive: true });
    await writeFile(join(files, path), text, "utf8");
  }
  const records = join(dir, "host", "chats", CHAT);
  await mkdir(records, { recursive: true });
  await writeFile(join(records, "chat.json"), JSON.stringify({ character: CHARACTER, preset: { id: "fixture-preset", name: "Fixture preset" } }));
  if (options.chat !== undefined) await writeFile(join(records, "messages.jsonl"), options.chat.map((message) => JSON.stringify(message)).join("\n"));
  await writeFile(join(dir, "host", "facts.json"), JSON.stringify({ defs: [], values: {} }));
  if (options.watchMode !== undefined) await writeFile(join(dir, "host", "config.json"), JSON.stringify({ files: { watchMode: options.watchMode } }));
  const handlers: Record<string, ToolHandler> = {};
  const manifest = Object.entries(options.tools ?? {}).map(([name, tool]) => {
    handlers[name] = tool.run;
    return { name, family: tool.family ?? "fixture", tier: tool.tier, ...(tool.lane !== undefined ? { lane: tool.lane } : {}), ...(tool.reading === true ? { reading: true } : {}), ...(tool.parallel === true ? { parallel: true } : {}), description: tool.description, parameters: { type: "object", properties: {}, ...(tool.parameters ?? {}) } };
  });
  await writeFile(join(dir, "host", "tools.json"), JSON.stringify({ tools: manifest }));

  const clock = new FakeClock();
  const logged: Stage["logged"] = [];
  const order: string[] = [];
  const durable = options.durable ?? process.env.RPH_TEST_DURABLE !== "0";
  const host = await createFolderHost({ dir, user: USER, clock, log: recordingLog(logged), tools: handlers, durable });
  hosted(host);
  const told: Stage["told"] = [];
  const settled: Stage["settled"] = [];
  const recorded = (inner: TurnEvents): TurnEvents => {
    const tell = <K extends keyof TurnEvents>(kind: K, scope: RunScope, payload: unknown, then: () => ReturnType<NonNullable<TurnEvents[K]>>): ReturnType<NonNullable<TurnEvents[K]>> => {
      told.push({ kind, scope, payload });
      order.push(`told:${kind}`);
      return then();
    };
    return {
      intent: (scope, text) => tell("intent", scope, text, () => inner.intent(scope, text)),
      attachments: (scope, agent, refs, moment) => tell("attachments", scope, refs, () => inner.attachments(scope, agent, refs, moment)),
      consent: (scope, grant) => tell("consent", scope, grant, () => inner.consent(scope, grant)),
      gapCheck: (scope, check) => tell("gapCheck", scope, check, () => inner.gapCheck(scope, check)),
      dropStaged: (scope, agent) => tell("dropStaged", scope, agent, () => inner.dropStaged(scope, agent)),
      ruleFired: (scope, firing) => tell("ruleFired", scope, firing, () => inner.ruleFired(scope, firing)),
      suggestion: (scope, agent, suggestion) => tell("suggestion", scope, suggestion, () => inner.suggestion(scope, agent, suggestion)),
      released: (scope, release) => tell("released", scope, release, () => inner.released(scope, release)),
      partReleased: (scope, part) => tell("partReleased", scope, part, () => inner.partReleased?.(scope, part) ?? Promise.resolve()),
      ended: (scope, outcome) => tell("ended", scope, outcome, () => inner.ended(scope, outcome)),
      settled: (scope) => {
        settled.push(scope);
        return inner.settled?.(scope) ?? Promise.resolve();
      },
      // The folder host keeps no jobs of its own: the stage records what it is told of them.
      job: (scope, job) => tell("job", scope, job, () => inner.job?.(scope, job) ?? Promise.resolve()),
      picture: (scope, picture) => tell("picture", scope, picture, () => inner.picture?.(scope, picture) ?? Promise.resolve()),
      forgotten: (scope, taken) => inner.forgotten?.(scope, taken) ?? Promise.resolve(),
    };
  };
  const events = recorded(options.events !== undefined ? options.events(host.events) : host.events);
  const trace = new WatchedTrace();
  // The folder host's manifest says nothing of switches: the stage gives each tool what it calls out to, as a host whose tools call out would.
  const calls = new Map(Object.entries(options.tools ?? {}).flatMap(([name, tool]) => (tool.switchable !== undefined ? [[name, tool.switchable] as const] : [])));
  // Nor of a tool's lanes, which are code: the stage gives each tool that gives them its own.
  const lanes = new Map(Object.entries(options.tools ?? {}).flatMap(([name, tool]) => (tool.lanes !== undefined ? [[name, tool.lanes] as const] : [])));
  // Nor of the schema of a tool's data, which the code that makes the host gives.
  const dataSchemas = new Map(Object.entries(options.tools ?? {}).flatMap(([name, tool]) => (tool.dataSchema !== undefined ? [[name, tool.dataSchema] as const] : [])));
  // Nor of whether a call a restart cut off may simply run again, which is the tool's code's to say.
  const replays = new Set(Object.entries(options.tools ?? {}).flatMap(([name, tool]) => (tool.replay === "safe" ? [name] : [])));
  // Only host code supplies the permission key and any restricted states it can enforce.
  const rights = new Map(Object.entries(options.tools ?? {}).flatMap(([name, { right, rightStates }]) =>
    right === undefined ? [] : [[name, { right, ...(rightStates !== undefined ? { rightStates } : {}) }] as const],
  ));
  const tools: ToolsPort = {
    all: async (scope) =>
      (await host.tools.all(scope)).map((tool) => {
        const switchable = calls.get(tool.name);
        const given = lanes.get(tool.name);
        const dataSchema = dataSchemas.get(tool.name);
        return { ...tool, ...(switchable !== undefined ? { switchable } : {}), ...(given !== undefined ? { lanes: given } : {}), ...(dataSchema !== undefined ? { dataSchema } : {}), ...(replays.has(tool.name) ? { replay: "safe" as const } : {}), ...rights.get(tool.name) };
      }),
  };
  const env: Environment = {
    ...host,
    files: options.filesPort?.(host.files) ?? host.files,
    tools,
    events,
    trace,
    ...(options.approvals !== undefined ? { approvals: options.approvals } : {}),
    ...(options.stores !== undefined ? { stores: options.stores } : {}),
    ...(options.web !== undefined ? { web: options.web } : {}),
    ...(options.switches !== undefined ? { switches: options.switches } : {}),
    ...(options.names !== undefined ? { names: options.names } : {}),
    ...(options.jobBound !== undefined ? { jobBound: options.jobBound } : {}),
  };
  const model = scriptedModel(options.answers, { clock, ...(options.contextWindow !== null ? { contextWindow: options.contextWindow ?? 64_000 } : {}), ...(options.cost !== undefined ? { cost: options.cost } : {}), maxTokens: 4_000, ...(options.cacheLong !== undefined ? { cacheLong: options.cacheLong } : {}), ...(options.speaks !== undefined ? { speaks: options.speaks } : {}) });
  const listed = rigModels([model]);
  let next = 0;
  let asked = 0;
  const scripted = {
    // The model at the effort the agent's choice asks for, as the model layer would ask it of a provider; the connection's own is no thinking here.
    agentModel: async (choice: AgentChoice) => {
      asked += 1;
      await options.modelAsked?.(asked);
      return model.agentModel(choice.effort === undefined || choice.effort === "auto" || choice.effort === "inherit" ? "off" : choice.effort);
    },
    ended: (_user: string, session: string) => options.ended?.(session),
    models: () => listed,
    ...(options.classifier !== undefined ? options.classifier.source : {}),
  };
  const harnessOf = (over: Environment) => createTestHarness(options.around?.(over) ?? over, { ...(options.fetch !== undefined ? { fetch: options.fetch, ...(options.providers !== undefined ? { providers: options.providers } : {}) } : { models: scripted }), ids: () => (again ? `id-${process.pid}-${(next += 1)}` : `id-${(next += 1)}`), ...(options.ratios !== undefined ? { ratios: options.ratios } : {}), ...(options.pictures !== undefined ? { pictures: options.pictures } : {}) });
  // The folder host hands the answers written beside its questions to the harness made over it.
  const made = (over: Environment) => {
    const fresh = harnessOf(over);
    host.answering(fresh);
    return fresh;
  };
  let harness = made(env);
  // A second host over the same folder, for its place of each root session's database alone.
  let other: FolderHost | undefined;
  let reader: FolderHost | undefined;

  let closing: Promise<void> | undefined;
  const stage: Stage = {
    dir,
    host,
    env,
    clock,
    model,
    harness,
    trace,
    told,
    settled,
    logged,
    order,
    async turn(req, sink = new WatchedSink(clock), signal = new AbortController().signal) {
      await host.givePrompt(req.scope, { messages: req.prompt });
      const outcome = await harness.answer(req, sink, signal);
      return { outcome, sink };
    },
    async restart(on) {
      await harness.close();
      const { durable: _none, ...plain } = env;
      let durable: Environment["durable"];
      if (on === "read") {
        reader ??= await createFolderHost({ dir, user: USER, clock, log: recordingLog(logged), tools: handlers, durable: "read" });
        durable = reader.durable;
      } else if (on) {
        other ??= await createFolderHost({ dir, user: USER, clock, log: recordingLog(logged), tools: handlers, durable: true });
        durable = other.durable;
      }
      harness = made({ ...plain, ...(durable !== undefined ? { durable } : {}) });
      stage.harness = harness;
      return harness;
    },
    async files() {
      const texts: string[] = [];
      for await (const path of new Bun.Glob("**/*").scan({ cwd: files, dot: true, onlyFiles: true })) texts.push(await readFile(join(files, path), "utf8"));
      return texts;
    },
    close() {
      closing ??= (async () => {
        try {
          await harness.close();
          await other?.close();
          await reader?.close();
          await host.close();
        } finally {
          await rm(dir, { recursive: true, force: true });
        }
      })();
      return closing;
    },
  };
  return stage;
}

/** The reply contract in force on a stage, rendered by its own file for a form: what the lead's opening block holds. */
export async function contractFor(s: Stage, form: "tags" | "two_step"): Promise<string> {
  const part = await loadGuidance(s.env.files, request("t1").scope).part("reply-contract");
  if (part?.format !== "template") throw new Error("The stage has no reply contract.");
  return part.render({ form: { [form]: true } }).text.trimEnd();
}

/** Put in place of the reply contract's field in RPH's own briefing template. */
export const CONTRACT_MARK = "FIXTURE-CONTRACT-MARK";

/**
 * The briefing the lead's first call ends on, under RPH's own briefing template with the mark in
 * place of its reply contract's field: the briefing as its template lays it out around the
 * contract, whatever its words.
 */
export async function briefingAround(config?: string): Promise<string> {
  const shipped = await Bun.file(join(SHIPPED_GUIDANCE, ".prompts", "briefing.md")).text();
  if (!shipped.includes("{{reply_contract}}")) throw new Error("RPH's own briefing template shows no reply contract.");
  const s = await stage({ ...(config !== undefined ? { config } : {}), files: { ".prompts/briefing.md": shipped.replace("{{reply_contract}}", CONTRACT_MARK) }, answers: [{ pieces: [{ text: "<reply>No boat tonight.</reply>" }] }] });
  try {
    await s.turn(request("t1", { lead: "lead" }));
    return textOf(s.model.requests[0]!.messages.at(-1)!);
  } finally {
    await s.close();
  }
}

function crc32(bytes: Uint8Array): number {
  let c = ~0;
  for (const byte of bytes) {
    c ^= byte;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return ~c >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, "ascii"), data])), 0);
  return Buffer.concat([head, data, crc]);
}

/** An invented picture: a PNG of colour bands, `width` by `height`. */
export function png(width: number, height: number): Uint8Array {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1);
    for (let x = 0; x < width; x++) {
      raw[row + 1 + x * 3] = (x * 7) & 255;
      raw[row + 2 + x * 3] = (y * 5) & 255;
      raw[row + 3 + x * 3] = 128;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return new Uint8Array(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), pngChunk("IHDR", header), pngChunk("IDAT", deflateSync(raw)), pngChunk("IEND", new Uint8Array())]));
}

/**
 * The folder host's file port as the harness is given it, hearing what its watches are told: how many watches stand,
 * whether one stood over a path, and each view path reported to the harness, after the harness was told it.
 */
export function heard(): { wrap: (inner: FilesPort) => FilesPort; until: (what: () => boolean) => Promise<void>; stood: () => number; covers: (path: string) => boolean; paths: string[] } {
  let stood = 0;
  /** The targets of each watch that stood, the latest last. */
  const standing: string[][] = [];
  const paths: string[] = [];
  const waiting = new Set<() => void>();
  const wake = () => {
    for (const one of waiting) one();
  };
  const until = (what: () => boolean): Promise<void> => {
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    if (what()) resolve();
    else {
      // The platform's watch is what is waited on: it reports within about two seconds where it is native.
      const timer = setTimeout(() => reject(new Error(`The watch did not tell the harness in 10 s: stood ${stood}, paths ${JSON.stringify(paths)}`)), 10_000);
      const one = () => {
        if (!what()) return;
        clearTimeout(timer);
        waiting.delete(one);
        resolve();
      };
      waiting.add(one);
    }
    return promise;
  };
  const wrap = (inner: FilesPort): FilesPort => {
    const watch = inner.watch;
    if (watch === undefined) throw new Error("The folder host gives a watch.");
    return {
      ...inner,
      watch: async (scope, targets, onChange) => {
        const made = await watch.call(inner, scope, targets, (change) => {
          onChange(change);
          if (change.kind === "paths") paths.push(...change.paths);
          wake();
        });
        if (!("status" in made)) {
          stood += 1;
          standing.push(targets.map((target) => target.path));
        }
        wake();
        return made;
      },
    };
  };
  return { wrap, until, stood: () => stood, covers: (path) => standing.some((targets) => targets.includes(path)), paths };
}
