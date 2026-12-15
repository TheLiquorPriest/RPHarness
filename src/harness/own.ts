// RPH's own tools (§6), each described by its file in `.tools/`: made for a turn's agents, and made
// for a page that lists what an agent holds (its stack on the Files page), where none of them runs.
import { AGENT_TOOLS, agentDrop, agentMessage, askAuthor, delegate, listenTool, sayTool, task, type TeamWork } from "../agents";
import type { AgentRef, Environment, Log, ToolsPort } from "../contract";
import { DRAW_TOOL, type Guidance } from "../files/api";
import { JOB_START, jobStart, type JobsWork } from "../jobs/tool";
import { JOB_SEARCHED, jobTools } from "../jobs/tools";
import { PROMPT_TOOLS, promptMapWrite, promptTool, type SceneMap, type TurnPrompt } from "../prompt";
import { fileFind, fileRead, type FileToolsDeps, fileWrite, type OwnTool, replyEdit, replyRelease, type ReplyWork, SESSION, sessionTool, type SessionToolDeps, todo, type TodoDeps, type ToolText, toolTextOf, type Words, writeReply } from "../tools";
import { WORK_TOOLS, workTools } from "../tools/work";
import { BASE_TOOLS, baseTools } from "../tools/base";
import type { BaseToolsDeps } from "../tools/base/deps";
import { SEARCH_TOOLS, searchTools, type ToolReach } from "../tools/search";
import type { PullSizes } from "../tools/pull";
import { pullSizes } from "./door";
import type { GuidesGiven } from "../tools/search/tools";
import type { ContractMount } from "./stock-contract-tools";
import { CONTRACT_TOOLS } from "../tools/artifact";
import { WINDOW, windowTool, type WindowToolDeps } from "../tools/window";
import { WINDOW_WRITE, windowWriteTool } from "../tools/window-write";
import { type PictureMeans, pictureDraw, picturesNamed, type PictureToolDeps } from "../tools/picture";
import { CODEMODE, codemodeTool, scriptModels } from "../tools/codemode";
import type { ModelSource } from "../model/source";
import type { Scripts } from "./scripts";
import type { SharedWindows } from "../windows/api";
import { Images } from "./images";
import type { Settings } from "./settings";
import type { Windows } from "./window";

/** RPH's own tools a turn's agents may hold: the sub-agents' and the standing sessions', the base tools, tool search, `job_start`, the job tools behind the search, the prompt map's, the window and `window_write` among them, and `picture_draw` where pictures are named. */
export const OWN_TOOLS = ["file_read", "file_find", "file_write", "todo", "write_reply", "reply_edit", "reply_release", ...AGENT_TOOLS, SESSION, ...BASE_TOOLS, ...SEARCH_TOOLS, JOB_START, ...JOB_SEARCHED, ...PROMPT_TOOLS, WINDOW, WINDOW_WRITE, DRAW_TOOL, CODEMODE] as const;

/**
 * Of the tools an agent's definition lists that its run does not hold, those no registration knows
 * (`unknown`): neither RPH's own, of any kind of run, nor one the host names among every tool it
 * gives some run (`ToolsPort.known`). The rest (`absent`) are tools this kind of run is not given.
 * Where the host cannot name its tools (it gives no `known`, or the call failed, logged), only RPH's
 * own are known.
 */
export async function unheldTools(tools: ToolsPort, log: Log, missing: readonly string[]): Promise<{ unknown: string[]; absent: string[] }> {
  if (missing.length === 0) return { unknown: [], absent: [] };
  const host = await (tools.known?.() ?? Promise.resolve([])).catch((error: unknown) => {
    log.error("The host could not name every tool it gives; the tools a definition lists that this run is not given are warned as registered by nobody.", { error: error instanceof Error ? error.message : String(error) });
    return [] as string[];
  });
  const known = new Set<string>([...OWN_TOOLS, ...host]);
  return { unknown: missing.filter((name) => !known.has(name)), absent: missing.filter((name) => known.has(name)) };
}

/** What the log says of tools a definition lists that this kind of run is not given: no fault, at debug. */
export const ABSENT_TOOLS = "Tools an agent's definition lists are not given to this kind of run; it holds the rest.";

/** Each own tool's file as it is in force, by the tool's name: a tool whose file is not there has none. */
export async function ownTexts(guidance: Pick<Guidance, "tool">, contracts?: ContractMount, assignments = false): Promise<Map<string, ToolText>> {
  const texts = new Map<string, ToolText>();
  for (const [name, part] of await Promise.all([...OWN_TOOLS, ...(contracts ? CONTRACT_TOOLS : []), ...(assignments ? WORK_TOOLS : [])].map(async (name) => [name, await guidance.tool(name)] as const))) {
    const text = toolTextOf(part);
    if (text !== undefined) texts.set(name, text);
  }
  return texts;
}

/** What RPH's own tools work through, for one turn. */
export interface OwnToolsDeps {
  assignmentTools?: OwnTool[];
  contractTools?: ContractMount;
  env: Environment;
  guidance: Guidance;
  /** What `picture_draw` draws and reads pictures with. */
  pictures: PictureMeans;
  /** The harness's sandbox for scripts, given where the owner has switched code mode on for the user: then `codemode` is held by whoever lists it. */
  scripts?: Scripts;
  /** The classifier named for rules' questions, by the model layer (`ModelSource.classifyWhole`), which a script's questions are put to; none: a script has none to ask. */
  classifyWhole?: ModelSource["classifyWhole"];
  texts: ReadonlyMap<string, ToolText>;
  settings: Settings;
  /** The characters to a token an agent of the run is counted at (`RunTrace.ratioOf`), which the reading tools tell it sizes at; none, or a handle it does not count: `tokens.charsPerToken`, as a page lists them. */
  ratioOf?(agent: AgentRef): number | undefined;
  /** The tool answers' lines. */
  words: Words;
  todoChanged: TodoDeps["changed"];
  /** A file tool's write went through. */
  written: NonNullable<FileToolsDeps["written"]>;
  reply: ReplyWork;
  team: TeamWork;
  /** The session an agent of the run belongs to (`AgentRuns.rootOf`): what a job it starts is recorded as started in. */
  rootOf?: (agent: AgentRef) => string | undefined;
  jobs: JobsWork;
  ids(): string;
  /** The turn's prompt, when it carries one. */
  prompt(): Promise<TurnPrompt | undefined>;
  /** What an agent may reach by searching, and the runner that runs a found tool as the agent. */
  reach: ToolReach;
  /** Each lore entry an agent read in full, for the session's cache (§11); none keeps none. */
  keepLore?: NonNullable<BaseToolsDeps["keepLore"]>;
  /** The scene's copy of the prompt map, which a map the agent saves replaces (§11, §4.8); none keeps none. */
  sceneMap?: SceneMap;
  /** The families whose guide a tool search gave each agent, for as long as its session lasts; none keeps them for as long as the tools are. */
  guidesGiven?: GuidesGiven;
  /** Each agent's window this run, which the window tool changes; none: the tool finds none. */
  windows?: Windows;
  /** The run's shared windows, which `window` opens and makes and `window_write` writes; none: there are none here. */
  shared?: SharedWindows;
  /** A shared window's member as the window keeps it (the chat's standing sessions' `member`); none: kept as written. */
  member?: WindowToolDeps["member"];
  /** Whether the turn's lead keeps an activated lore entry whole in its window (series 1.2's plan, its section 6.2): `prompt` gives one it let go as its line. None: every entry is given whole. */
  loreKept?: (id: string) => boolean | undefined;
  /** The chat's earlier sessions a database keeps (build 2), which `archive_search` searches with the files; none: every session is its file. */
  keptSessions?: NonNullable<BaseToolsDeps["keptSessions"]>;
  /** The skills a rule that fired has put before an agent in this run, whole, which `skill_load` does not give again; none: no rule puts any. */
  skillsGiven?: NonNullable<BaseToolsDeps["skillsGiven"]>;
  /** What the workflow tool keeps of each agent's run, where it records each choice and phase, and what a briefing was handed; none: it keeps each run's choice itself and records nothing. */
  workflows?: NonNullable<BaseToolsDeps["workflows"]>;
  /** The run each agent was made for, which `skill_load` and `workflow` read its definition for. */
  runOf: BaseToolsDeps["runOf"];
  /** Steering another standing session (`session` tool, 4.48 (d)); none where no standing sessions exist. */
  session?: Omit<SessionToolDeps, "text">;
}

export function ownTools(d: OwnToolsDeps): OwnTool[] {
  const { env, guidance, texts, settings } = d;
  const registered = (tool: OwnTool) => d.contractTools?.window(tool) ?? tool;
  // How much a part of a text holds, and the ratio the reading tools tell a size at: the calling agent's own.
  const sizes = (agent: AgentRef, tool: string): PullSizes => pullSizes(settings, tool, d.ratioOf?.(agent) ?? settings.tokens.charsPerToken);
  // What `picture_draw` and a script draw with, where a connection and a model are named for pictures.
  const drawing: PictureToolDeps | undefined = picturesNamed(settings.model.pictures)
    ? {
        files: env.files,
        guidance,
        runOf: (agent) => d.runOf(agent),
        text: texts.get(DRAW_TOOL),
        notices: d.words,
        pictures: settings.model.pictures,
        means: d.pictures,
        replyOpen: () => d.reply.open?.(),
        withReply: (path, agent) => d.reply.picture?.(path, agent),
        ...(env.events.picture !== undefined ? { kept: (scope, picture) => env.events.picture?.(scope, picture) ?? Promise.resolve() } : {}),
        log: env.log,
        now: () => env.clock.now(),
      }
    : undefined;
  // How the prompt tools read a name: the lore as the lead keeps it, each size at the reader's ratio.
  const reading = { sizes, ...(d.loreKept !== undefined ? { kept: d.loreKept } : {}) };
  const fileDeps: FileToolsDeps = { files: env.files, words: d.words, texts, most: settings.perCall, sizes, written: d.written, pictures: d.pictures.images };
  return [
    fileRead(fileDeps),
    fileFind(fileDeps),
    fileWrite(fileDeps),
    todo({ words: d.words, text: texts.get("todo"), changed: d.todoChanged }),
    writeReply(d.reply, texts.get("write_reply"), settings.partsAtOnce > 1),
    replyEdit(d.reply, texts.get("reply_edit")),
    replyRelease(d.reply, texts.get("reply_release")),
    delegate(d.team, texts.get("delegate")),
    task(d.team, texts.get("task")),
    askAuthor(d.team, texts.get("ask_author")),
    agentMessage(d.team, texts.get("agent_message")),
    agentDrop(d.team, texts.get("agent_drop")),
    sayTool(d.team, texts.get("say")),
    listenTool(d.team, texts.get("listen")),
    ...(d.session !== undefined ? [sessionTool({ ...d.session, text: texts.get(SESSION) })] : []),
    jobStart(d.jobs, texts.get(JOB_START), settings.jobs.perRun, d.team, d.rootOf),
    ...jobTools(d.jobs, texts, settings.perCall),
    ...d.assignmentTools ?? [],
    ...baseTools({ env, guidance, texts, runOf: d.runOf, ids: () => d.ids(), gapHits: settings.gapHits, perCall: settings.perCall, sizes, ...(env.web !== undefined ? { web: env.web } : {}), ...(d.keepLore !== undefined ? { keepLore: d.keepLore } : {}), ...(d.keptSessions !== undefined ? { keptSessions: d.keptSessions } : {}), ...(d.skillsGiven !== undefined ? { skillsGiven: d.skillsGiven } : {}), ...(d.workflows !== undefined ? { workflows: d.workflows } : {}) }),
    promptTool({ prompt: () => d.prompt(), guidance, texts, env, reading }),
    promptMapWrite({ prompt: () => d.prompt(), guidance, texts, env, reading, signatureHead: settings.signatureHead, ...(d.sceneMap !== undefined ? { sceneMap: d.sceneMap } : {}) }),
    ...searchTools({
      reach: d.reach,
      ...(env.switches !== undefined ? { switches: env.switches } : {}),
      guidance,
      schemaShown: settings.schemaShown,
      notices: d.words,
      texts,
      hits: settings.searchHits,
      perCall: settings.perCall,
      ...(d.guidesGiven !== undefined ? { guidesGiven: d.guidesGiven } : {}),
    }),
    ...(d.contractTools?.tools({ texts, guidance, reach: d.reach }) ?? []),
    registered(windowTool({
      of: (agent) => d.windows?.of(agent),
      words: async () => (d.windows === undefined ? () => undefined : (await d.windows.words()).lines),
      text: texts.get(WINDOW),
      weights: () => ({ cached: settings.cachedWeight, write: settings.cacheWriteWeight }),
      ...(d.shared !== undefined ? { shared: d.shared } : {}),
      ...(d.member !== undefined ? { member: d.member } : {}),
    })),
    registered(windowWriteTool({ ...(d.shared !== undefined ? { shared: d.shared } : {}), words: async () => (d.windows === undefined ? () => undefined : (await d.windows.words()).lines), notices: d.words, text: texts.get(WINDOW_WRITE) })),
    // The one tool held only where a setting is set: no connection and model named for pictures, and no run holds it.
    ...(drawing !== undefined ? [pictureDraw(drawing)] : []),
    // Held only where the owner has switched code mode on: it runs code.
    ...(d.scripts !== undefined ? [codemodeTool({ scripts: d.scripts, guidance, text: texts.get(CODEMODE), terms: settings.codemode, searchHits: settings.searchHits, ratioOf: (agent) => d.ratioOf?.(agent) ?? settings.tokens.charsPerToken, models: scriptModels(settings, drawing, d.classifyWhole) })] : []),
  ];
}

/**
 * RPH's own tools as a page lists them (§5.2: an agent's stack holds each held tool's description and
 * its family's guide): their names, families and descriptions as a turn would make them. Nothing a
 * page does runs one, so what a run would work through is not there.
 */
export function listedTools(env: Environment, guidance: Guidance, texts: ReadonlyMap<string, ToolText>, settings: Settings, jobs: JobsWork, scripts?: Scripts, contractTools?: ContractMount, assignments = false): OwnTool[] {
  const never = (): never => {
    throw new Error("A tool made for a page's list was run.");
  };
  return ownTools({
    contractTools,
    env,
    guidance,
    texts,
    settings,
    assignmentTools: assignments ? workTools({ texts }) : undefined,
    words: () => undefined,
    todoChanged: () => undefined,
    written: async () => undefined,
    reply: { write: never, edit: never, release: never },
    team: { delegate: never, task: never, preview: never, ask: never, message: never, drop: never, say: never, listen: never, named: never },
    jobs,
    ids: never,
    prompt: async () => undefined,
    pictures: { draw: never, images: new Images(env.log) },
    ...(scripts !== undefined ? { scripts } : {}),
    reach: { of: never, run: never },
    runOf: never,
    session: { words: never, definition: never, resolve: never, holding: never, doing: never, tidy: never, letGoWindow: never, handoffWindow: never, pause: never, resume: never, stop: never },
  });
}
