// One turn, answered (§10, Appendix A `Harness.answer`): the lead's context in its four blocks, its
// tools, the reply in whichever form the connection takes, the rules, the limits, the trace, and
// what the host is told. Everything here is means. No step of a turn is required and no order is
// fixed: the lead does what its files ask, and a text reaches a model only from a file or the
// request.
//
// The lead's context (§10.2):
//   1. the opening block, fixed when the session opened: its definition and instruction stack, the
//      reply contract, the tool guide (the system prompt, with its tools declared);
//   2. the assembled prompt exactly as the request carries it, introduced by the frame part;
//   3. what the session carries, as text, by the request's `carry`: what the lead did in the
//      session's earlier turns on the path, its records of them, or only what the session opened
//      with; laid out by the carried part, and never an earlier turn's thinking;
//   4. the briefing, laid out by its template from the host's parts and RPH's own.
// Blocks 2 to 4 are placed when the lead's definition is given them (`prompt:*`, `session:carry`,
// `briefing`). Anything else it is given by name is found as a sub-agent's is, and placed after the
// briefing, laid out by the given part.
import type { StockWorkTools } from "./stock-work-tools";
import { workChildren } from "../work/children";
import { localHubs } from "./local-controls";
import { stockSpeech } from "./stock-speech";
import { stockRunner, type StockEvidence } from "./stock-evidence";
import { beginControls, endControls, runnerControls } from "./stock-controls";
import type { Watches } from "./watches";
import { layAgain, pinsAgain } from "./pins";
import { type Context, withAbortSignal } from "@earendil-works/chord/context";
import type { Api, AssistantMessage, Model, ThinkingContent, Message } from "@earendil-works/pi-ai";
import { createHash } from "node:crypto";
import { attach, fieldsOf, laneOf, readerSettingsOf, Team, type TeamDeps, type TeamWork } from "../agents";
import type { DelegateCall } from "../agents/tools";
import { headed, type KindSlice, marksOff, type Wanted } from "../agents/attachments";
import type { ProducerLeadSession, AttachMoment, CarryProgress, AgentRef, Effort, Environment, HaltCause, JsonObject, JsonValue, KeptMessage, LimitHit, LoreEntry, ModelsApi, Places, Release, ReleasedPart, ReleaseForm, ReplyError, ReplySink, ResumeOptions, ResumeRefusal, RuleFiring, RuleThen, RunAs, RunOutcome, Scope, SeatUnkept, SentItem, ToolCtx, TurnMore, TurnOutcome, TurnRequest, Usage, Writer } from "../contract";
import { loreBatch, LoreRefused, shareable } from "../tools/base/lore";
import { CACHE, type CacheDeps, cacheFiles, GUIDES_KEY, hostCached, keepCached, keptLoreFile, loreKey, type PiCacheTarget, PROMPT_MAP_KEY, readCached, standing as legacyStandingCache } from "../sessions/cache";
import { canUseTool, createFacts, filterPermittedTools, loadGuidance, type PartFields, rightState, windowRight } from "../files";
import { noteGeneralRun, type RecordGeneralRun } from "./general-runs";
import type { AgentDefinition, Facts, Fields, Guidance, LinesPart, OwnFactValues, PromptPart, RuleRun, TemplatePart } from "../files/api";
import { factFields, factsNamed } from "../files/facts";
import { type AgentOutcome, type AgentRecord, AgentRunner, Budget, firstRequestTokens, type Judged, type KeepRequest, leftFact, type WorkMaker, type LoopTool, type LoopToolCtx, type LoopToolResult, type ParentCall, type RunnerOptions, type RunnerTexts, RunTrace, type TextChannel, type Work, type WorkInput } from "../loop";
import type { StreamRules } from "../loop/rules";
import type { KeptWindow, Window } from "../loop/window";
import { charsTokens, promptTokens, tokensOf } from "../model/tokens";
import { durationWords } from "../model/words";
import { ratioOn, type Ratios } from "../model/ratio";
import { leavesOf, ownOf, pullSizes, rescueOf } from "./door";
import { gateToolSchemas } from "./gate";
import { shareTreeWatches } from "../files/tree";
import type { AgentModel, ModelSource } from "../model/source";
import { heldSentences, KeepAlive, MessageReply, outsideTags, ReplyDesk, TagReply, ThinkingFeed } from "../reply";
import { SILENCE_MOST_MS } from "../reply/progress";
import type { ReleaseCheck } from "../reply/release";
import { SilentReply } from "../reply/silent";
import { isPartName, lineAt, mend, type PartEdit, RELEASED_FILE, readDraft, WHOLE_PART } from "../reply/draft";
import { SwitchedReply } from "../reply/switched";
import { sessionScope, type Unreadable } from "../sessions/book";
import { type LoadedSession, type PiSessionStore, readConversationCache } from "../durable/session-record";
import { type CarriedInput, carriedFields, compactionAt, compactionMaterial, materialFields, pathTurns, recordsTokens } from "../sessions/carry";
import { type EarlierTurns, RunCompactor, saveBeforeCompaction } from "../sessions/compact";
import { answer, type EditCall, type OwnTool, Registry, type ReleaseCall, type ReplyWork, type ToolText, toolTextOf, type Words, type WriteCall } from "../tools";
import type { PictureMeans } from "../tools/picture";
import { codemodeAllowed } from "../tools/codemode";
import type { Scripts } from "./scripts";
import { worded } from "../tools/registry";
import { type PullSizes, tokensOf as tokensIn } from "../tools/pull";
import { desiredSections, DELEGATION_PART, GIVEN_PART, guidanceChange, guidanceChangedLine, leadOpening, type OpeningBlock, openingChangedShare, openingOf, openingSectionsOf, ownFolderOf, pinsOf, shouldRemakeOpening, tagsOf } from "./opening";
import { ABSENT_TOOLS, ownTexts, ownTools, unheldTools } from "./own";
import { type AgentReach, reachableName } from "../tools/search";
import type { GuidesGiven } from "../tools/search/tools";
import { toToolDeclaration } from "@earendil-works/pi-ai";
import type { WorkflowEvent } from "../tools/base/workflow";
import type { JobsWork } from "../jobs/tool";
import type { External } from "../external";
import { frontTexts, noticeLines, noticeWords, type PromptView, promptSlice, promptSlices, promptTurn, promptViews, type Reading, type SceneMap, type TurnPrompt, type ViewWrites, writeViews } from "../prompt";
import { AgentRuns } from "./agent-run";
import { Judges } from "./judge";
import { agentJson, hookSettings, Hooks, scopeJson } from "../external/hooks";
import type { LiveHub } from "./live";
import { type Connection, lines, refusalFallback, type RunMeans, runMeans, runnerTextsOf, template } from "./means";
import { type NamedText, partsOf, sentOf } from "./parts";
import { assistantMessage, fitPrompt, type PictureFits, promptMessages, promptText, type RoleMark, roleMark, systemMessage, userMessage } from "./prompt";
import { type PointedFile, placed, sentMessages } from "./requests";
import { leadBriefings } from "../evidence/briefing";
import { keepMemory, keptOpening, memoryAt, type Opening, type Sessions, unsaid } from "./sessions";
import { callTerms, DEFAULT_SETTINGS, formFor, interruptFor, readSettings, type ReplyFormSetting, type Settings } from "./settings";
import { turnHold } from "../jobs/hold";
import type { ReplyTags } from "../reply/tags";
import { deadRunSummary, flushTurnDead, type UsageBook } from "./usage";
import { briefPlaced, doorInboxEntries, type HandedText, leadPlaced, type LoreText, type Placed, windowed, windowOverFacts, Windows } from "./window";
import type { HeldSeat, Seats } from "../durable/seats";
import { SeatBehind, SeatCopyFailed, SeatHeld, SeatMigrationRefused } from "../durable/sqlite";
import { failedOpen, stoppedBy } from "../durable/seats";
import { seatFailureWords, unkeptOf } from "../durable/unkept";
import type { RunAbout, Seat } from "../durable/seat";
import { stampOf } from "../durable/spent";
import { entriesOf } from "../durable/view";
import type { ConversationId } from "@earendil-works/pi-durable";
import type { SessionLog } from "../sessions/file";
import { type ReplyPicture, type TurnPictures, turnPictures } from "../durable/turns";
import { connectionNamed } from "../model/runs-on";
import { keptWork, workPoints } from "../sessions/work";
import { answerUnanswered, cutAt, type HaltedRun, haltedRun, holdsCutOff, tooOld, writesIn } from "./resume";
import { PlaceLine } from "../loop/line";
import { usageSince } from "../loop/budget";
import type { CauseHandle, SessionKey, Speaker, StandingApi, StretchInput } from "../standing/api";
import { heardEntry, INBOX_PART, inboxText } from "../standing/inbox";
import type { Standing } from "../standing/standing";
import type { EarlierTurnFolder, ReplyWindow, SharedWindows } from "../windows/api";
import { openWindows, type ProcessWindows } from "../windows/open";
import { snapshotTurnWindows } from "../windows/kept";

/** What the lead was told at its run's start, in the turn's folder (§5.3). */
const BRIEFING_FILE = "briefing.md";
/** Where a lead with no seat keeps its thinking, a line for each of its messages, inside the turn's folder: what a run that goes on with the turn puts back. */
const THINKING_FILE = "cache/thinking.jsonl";

/** Where the sub-agents the lead starts by `delegate` are named, a line for each, inside the turn's folder: what a run that goes on with the turn makes one a break cut off again from. */
const DELEGATED_FILE = "cache/delegated.jsonl";

/** A sub-agent the lead started by `delegate`: the call's id and the call, its handle and its session. */
interface Delegated {
  callId: string;
  call: DelegateCall;
  id: string;
  session: string;
  conversation?: number;
}

/** The sub-agents the turn's folder names (`cache/delegated.jsonl`), by the call that started each, the newest line for a call; a line that is not one is passed over. */
function delegatedOf(text: string): Map<string, Delegated> {
  const byCall = new Map<string, Delegated>();
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof value !== "object" || value === null || !("callId" in value) || !("call" in value) || !("id" in value) || !("session" in value)) continue;
    const { callId, call, id, session } = value;
    if (typeof callId !== "string" || typeof id !== "string" || typeof session !== "string" || typeof call !== "object" || call === null || !("agent" in call) || !("brief" in call) || typeof call.agent !== "string" || typeof call.brief !== "string") continue;
    const attach = "attach" in call && Array.isArray(call.attach) ? call.attach.filter((name: unknown): name is string => typeof name === "string") : [];
    // The call as the team wrote it: its other fields are read as they stand, the team having checked them as it was made.
    const written = call as DelegateCall;
    const conv = "conversation" in value && typeof value.conversation === "number" ? value.conversation : undefined;
    byCall.set(callId, { callId, call: { ...written, agent: call.agent, brief: call.brief, attach }, id, session, ...(conv !== undefined ? { conversation: conv } : {}) });
  }
  return byCall;
}

/** `channel`, each message that ends whole shown to `ended` before it. */
function endsWatched(channel: TextChannel, ended: (message: AssistantMessage) => void): TextChannel {
  return {
    get marks() {
      return channel.marks;
    },
    get reply() {
      return channel.reply;
    },
    get shown() {
      return channel.shown;
    },
    begin: () => channel.begin(),
    write: (piece) => channel.write(piece),
    release: () => channel.release(),
    cut: () => channel.cut(),
    end: (message) => {
      ended(message);
      channel.end(message);
    },
    tail: () => channel.tail(),
    ...(channel.goOn !== undefined ? { goOn: (shown: string) => channel.goOn?.(shown) } : {}),
    ...(channel.calling !== undefined ? { calling: () => channel.calling?.() } : {}),
    ...(channel.answers !== undefined ? { answers: () => channel.answers?.() ?? [] } : {}),
    ...(channel.settled !== undefined ? { settled: async () => channel.settled?.() } : {}),
  };
}

/** The thinking a lead's kept file holds, by the entry of the session file its message is: each line `{ entry, thinking }`; a line that is not one is passed over. */
function thinkingKept(text: string): Map<string, ThinkingContent[]> {
  const kept = new Map<string, ThinkingContent[]>();
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof value !== "object" || value === null || !("entry" in value) || !("thinking" in value) || typeof value.entry !== "string" || !Array.isArray(value.thinking)) continue;
    const blocks = value.thinking.filter((block: unknown): block is ThinkingContent => typeof block === "object" && block !== null && "type" in block && block.type === "thinking" && "thinking" in block && typeof block.thinking === "string");
    if (blocks.length > 0) kept.set(value.entry, blocks);
  }
  return kept;
}

/** The name a writer's definition gives the brief `write_reply` hands it (`given: [prompt:*, brief]`): its own block, placed as itself. */
const WRITER_BRIEF = "brief";

/** How a call of `write_reply` is laid out for the writer (`.prompts/reply-part.md`). */
const REPLY_PART = "reply-part";

/** The turn's one writer (RPH 1.2.1.3.05), made at the first `write_reply` and gone on with at every later one. */
interface TurnWriter {
  conversation(): ConversationId | undefined;
  ref: AgentRef;
  definition: AgentDefinition;
  runner: AgentRunner;
  /** Where its text goes: each stretch sets a part of the draft, which shows nothing, or the reply live. */
  channel: SwitchedReply;
  /** The rules on what it writes. */
  stream: StreamRules;
  /** Its own session with its model, let go when it ends. */
  session: string;
  window: Window | undefined;
  /** How many tools it holds: a live reply is held back by `reply.heldSentences` while it holds any. */
  tools: number;
  /** How a call to it is laid out, as read when it was made. */
  layout: TemplatePart | undefined;
  /** Each item it was handed by name, with the text it was handed. */
  handed: Map<string, string>;
  /** Its model's window, where known: what each part's start is weighed against, less the reserve for its reply. */
  contextWindow?: number;
  /** Whether its definition names the brief among what it is given, for its start records. */
  briefGiven: boolean;
  /** The stretch under way, or the last, went live. */
  live: boolean;
}

type Delegation = Awaited<ReturnType<import("./stock-reply").ReplyOwner["delegate"]>>;

/** The writer that stands (RPH 4.1): the session of the definition the lead's `writer:` names, where that definition says `standing: true`; one serves the chat, and each `write_reply` is words said to it. */
interface StandingWriter {
  accepted?: Awaited<ReturnType<Delegation["accept"]>>;
  key: SessionKey;
  definition: AgentDefinition;
  /** How a call to it is laid out, as read when the turn first called it. */
  layout: TemplatePart | undefined;
  /** It was given the draft as it stands this turn: from then on, what was changed in it since. */
  shown: boolean;
  /** The call it writes for, while it does: whether it goes live, the part and beats it writes for, where its stretch's text goes, and that stretch's agent and live reply once made. */
  writing?: { delegate?: Delegation; live: boolean; part: string; beats?: string[]; channel: SwitchedReply; ref?: AgentRef; shown?: MessageReply };
  /** The agent of its last stretch this turn: the warm read between its `write_reply` calls is of that one's request alone. */
  stretch?: string;
  /** Its session with the model layer, which its stretches kept warm leave this turn to end (`MadeStretch.warmAfter`). */
  session?: string;
}

/** What was changed in the draft as `.prompts/reply-part.md` lays it out: each change, a passage and what replaced it or a part's whole new text, in the parts' order. */
function changeFields(changed: readonly { part: string; edits: readonly PartEdit[] }[]): JsonObject[] {
  return changed.flatMap(({ part, edits }) => edits.map((edit): JsonObject => ("text" in edit ? { part, whole: true, text: edit.text } : { part, old: edit.old, new: edit.new, ...(edit.all ? { all: true } : {}) })));
}

/**
 * What the writer is sent for a call of `write_reply` (`.prompts/reply-part.md`): for a writer made
 * anew, the draft as it stands, as what it has written; what was changed in it since the writer last
 * saw it; the part, and whether it is written already; and the brief. Without the part, the brief as
 * it is.
 */
function partFields(fields: { brief: string; part?: string; again?: boolean; changed: readonly { part: string; edits: readonly PartEdit[] }[]; written: readonly { name: string; text: string }[] }): JsonObject {
  const edits = changeFields(fields.changed);
  return {
    brief: fields.brief,
    ...(fields.part !== undefined ? { part: fields.part, ...(fields.again === true ? { again: true } : {}) } : {}),
    ...(edits.length > 0 ? { changed: true, edits } : {}),
    ...(fields.written.length > 0 ? { draft: true, parts: fields.written.map(({ name, text }) => ({ name, text })) } : {}),
  };
}

/** What goes before a message `agent_message` sends the writer: what was changed in the draft since it last saw it, laid out by `.prompts/reply-part.md`; empty where nothing was. */
function changesText(layout: TemplatePart | undefined, changed: readonly { part: string; edits: readonly PartEdit[] }[]): string {
  const edits = changeFields(changed);
  return layout === undefined || edits.length === 0 ? "" : layout.render({ brief: "", changed: true, edits }).text.trim();
}

/** The lead that stands (4.45 (a)): the standing session of the turn's lead definition, laid with the turn's prompt, briefing, reply form and channel. */
interface StandingLead {
  key: SessionKey;
  definition: AgentDefinition;
  channel: SwitchedReply;
  laid: boolean;
  form?: ReplyFormSetting;
  stream?: boolean;
  tags?: ReplyTags;
  intentFile?: string;
  contractPart?: TemplatePart;
  frameText?: string;
  briefingText?: string;
  due?: readonly { firing: Omit<RuleFiring, "action" | "agent" | "dropped" | "then">; carried?: boolean }[];
  promptNotices?: readonly import("../contract").PromptNotice[];
  ref?: AgentRef;
  runner?: AgentRunner;
  trace?: RunTrace;
}

/**
 * Persists carried scratch files from the turn's folder into the scene session's cache (`4.45 (b)`):
 * called both when `Turn.answer` finishes and after any piece tagged with the turn ends, so writes
 * made after the reply's release are kept just as writes before release are. Idempotent (`keepCached`).
 */
export async function keepTurnScratch(env: Environment, sessionStore: PiSessionStore, scope: Scope): Promise<void> {
  if (scope.turn === undefined || scope.session === "") return;
  const turn = scope.turn;
  const guidance = loadGuidance(env.files, scope);
  const [settings, places] = await Promise.all([readSettings(guidance, env, scope), env.files.places(scope)]);
  if (places.turn === undefined || settings.sessions.carried.length === 0) return;
  const d: CacheDeps = { files: env.files, scope: { user: scope.user, chat: scope.chat, session: scope.session }, places, log: env.log };
  await sessionStore.withCacheTarget({ ...scope, turn }, async (target) => {
    for (const path of settings.sessions.carried) {
      const read = await d.files.read(scope, `${places.turn}${path}`);
      if (read.status === "read") await keepCached(target, d, turn, path, read.text);
    }
  });
}
/**
 * The owner's stops of the turns a close left (`Turn.stop` while the close goes on), which the close
 * waits for: one may stop its run in its database while the databases are still open (`seats`), and
 * any counts until the close is done (`open`), so the close writes nothing after.
 */
export class LeftStops {
  open = true;
  seats = true;
  readonly #pending = new Set<Promise<unknown>>();

  /** Follows a stop's work to its end. */
  add(work: Promise<unknown>): void {
    this.#pending.add(work);
    void work.finally(() => this.#pending.delete(work));
  }

  /** Settles once every stop begun so far has ended. */
  async settled(): Promise<void> {
    while (this.#pending.size > 0) await Promise.allSettled([...this.#pending]);
  }
}

type TurnHandoff = ReturnType<typeof import("./stock-producer").stockProducer>["turn"];
export interface TurnCore {
  turn?: TurnHandoff;
  evidence?: StockEvidence;
  workTools?: StockWorkTools;
  localBooks?: ReturnType<typeof import("./local-artifacts").localArtifacts>;
  contractTools?: import("./stock-contract-tools").ContractMount;
  replies?: import("./stock-reply").ReplyOwner;
  env: Environment;
  ids(): string;
  /** The models agents run on: the model layer's, or scripted ones. */
  models: ModelSource;
  /** What `picture_draw` draws and reads pictures with: the model layer's draw and the harness's one picture processor. */
  pictures: PictureMeans;
  /** The harness's sandbox for scripts in code mode, which an agent holds where the owner has switched code mode on; none: code mode is held by none. */
  scripts?: Scripts;
  /** The connections, to find the one a definition names. */
  connections: ModelsApi;
  hub: LiveHub;
  usage: UsageBook;
  sessions: Sessions;
  /** Pi-backed session store (task 4.90): the single source of truth for session records and turn conversations. */
  sessionStore: PiSessionStore;
  /** The harness's jobs, which `job_start` and `say` with `for: "owed"` start (§13.5, 4.45 (c)). */
  jobs: JobsWork & { oweFor?: TeamDeps["oweFor"] };
  /** His own tools and rule commands (C3). */
  external: External;
  /** The keepers of the values parts were rendered with (C17): each run's guidance is given one, and the harness waits for their writes as it closes. */
  fields: PartFields;
  /** The root sessions' seats (build 2): the turn's agents run on its session's, kept where the host gives it a place, else in memory. */
  seats: Seats;
  /** The watches on the files guidance is loaded from: what is read before each request is read again only where they say a file changed. None: it is read every time. */
  watches?: Watches;
  /** The owner's stops of turns the harness's close left: what the close waits for, and whether one still counts. None: no close leaves a turn. */
  leftStops?: LeftStops;
  /** The chat's standing sessions: the turn's run is the cause of the stretches its words wake, and its lead is the session `<its definition>` while it works. */
  standing: Standing;
  /** The process's shared windows, which every run of the harness reaches its windows through. None: the turn's have their own. */
  windows?: ProcessWindows;
  /** The ratio each connection's own reports show, every count of the turn's agents' is made at; none: every count is at `tokens.charsPerToken`. */
  ratios?: Ratios;
  /** Records runs that fell back to general keys for `DefinitionsApi.generalRuns`. */
  recordGeneralRun?: RecordGeneralRun;
}

/**
 * What a turn goes on giving each piece of a standing session's work tagged with it (and woken by no
 * job), while the turn's run is open (`Turn.open`), as it gave the pieces it ran as its guests: its
 * limits, its hold, its stop and its time; the chat's progress lines and thinking for what the
 * piece's agents do; the count of the agents its runs start, the handles the sessions' pieces take in
 * it and the names its characters are told by; the cache's marks; its facts and its rules' memory;
 * its reply draft, its reply's tools and the way its own tools read the prompt and keep lore. A
 * piece's run asks for it at each use, so that what the turn gives ends with its run.
 */
export interface OpenTurn {
  /** Its run: a piece is held while it is. */
  readonly run: string;
  /** Its limits, which a piece counts toward and is stopped at. */
  readonly limits: Budget;
  stopped(): boolean;
  /** The limit its time reached, once it has. */
  timeUp(): LimitHit | undefined;
  /** A record of a piece's agent, which the chat is told of as of the turn's own agents: its tools, its calls made again or refused, the rules that fired, and its thinking's stretches. */
  shown(record: AgentRecord): void;
  /** A piece of a piece's agent's thinking, for the chat's thinking block. */
  thinking(agent: AgentRef, call: number, text: string): void;
  /** A progress line about what a piece's team does (`TeamDeps.progress`). */
  progress(name: string, fields: Fields, about?: AgentRef): void;
  /** What the model layer places the cache's marks by (`TeamDeps.cache`). */
  cache(): { inPlay?: boolean };
  /** Its facts that are no agent's own: its reply's, its prompt's notices, its session's turns. */
  facts(): Pick<OwnFactValues, "reply.released" | "reply.owed" | "reply.parts" | "prompt.notices" | "session.turns">;
  /** Its rules, whose memory a piece's rules share. */
  rules(): RuleRun | undefined;
  /** An item named `reply:<part>` or `reply:*`: its draft as it stands. */
  draft(name: string): string | undefined;
  /** Settles once a view of it being written at `path` is. */
  written(path: string): Promise<void>;
  /** The agents its runs start (`limits.turn.agents`, counted with its own), the handles the sessions' pieces take in it, and the name each character is told by. */
  readonly team: { started: { n: number }; agents(): number | undefined; handles: Map<SessionKey, string[]>; names: Map<string, string>; playsUsers: Map<string, boolean>; stretches: Map<string, { key: SessionKey; woke?: import("../standing/api").StretchInput["woke"] }> };
  /** Its reply's tools' work. */
  readonly reply: Omit<ReplyWork, "write" | "release"> & {
    write(call: WriteCall, ctx: ToolCtx, callerWindow?: (name: string) => string | undefined): Promise<LoopToolResult>;
    release(call: ReleaseCall, ctx: ToolCtx, trace?: RunTrace): Promise<LoopToolResult>;
  };
  /** Its own tools' ways: a lore entry read whole kept for the session, the scene's copy of the prompt map, the prompt as it carries it, and how its lead keeps its lore. */
  keepLore(ctx: ToolCtx, entry: LoreEntry): void;
  readonly sceneMap: SceneMap;
  prompt(): Promise<TurnPrompt | undefined>;
  loreKept(id: string): boolean | undefined;
}

function errorWords(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Texts placed one after another in a message: each without the line break its file ends on, the empty ones left out. */
function joined(texts: readonly string[]): string {
  return texts
    .map((text) => text.trimEnd())
    .filter((text) => text.trim() !== "")
    .join("\n\n");
}

/** A path of the agents' tree by its parts, as a host finds it: empty parts and `.` left out, `..` taking the part before. */
function plainPath(path: string): string {
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (part === "..") parts.pop();
    else if (part !== "" && part !== ".") parts.push(part);
  }
  return parts.join("/");
}

/** Why a run ended unfinished, where it did and can be gone on with: a model's or RPH's own failure, a stop, one of the turn's limits; none for any other end. */
function haltCauseOf(outcome: RunOutcome): Exclude<HaltCause, "restart"> | undefined {
  if (outcome.status === "failed") return outcome.error?.code === "provider" || outcome.error?.code === "failed" ? "failed" : undefined;
  if (outcome.status === "stopped") return "stopped";
  return outcome.status === "limit" ? "limit" : undefined;
}

/** The turn's limits with what more a run that goes on with an earlier one is given added to each that is set (`ResumeOptions.more`); one not set stays none. `time` in milliseconds. */
function withMore(turn: Settings["turn"], more: TurnMore | undefined): Settings["turn"] {
  if (more === undefined) return turn;
  const add = (limit: number | undefined, by: number | undefined): number | undefined => (limit === undefined || by === undefined ? limit : limit + by);
  return { ...turn, calls: add(turn.calls, more.calls), tokensIn: add(turn.tokensIn, more.tokensIn), tokensOut: add(turn.tokensOut, more.tokensOut), toolRounds: add(turn.toolRounds, more.toolRounds), time: add(turn.time, more.seconds === undefined ? undefined : more.seconds * 1000) };
}

/** What the sink is told when the run ends without a reply released; where it ended with no reply, at a limit or stopped, the lead's last plain text outside any mark, where it wrote any. */
function replyError(outcome: RunOutcome, lastText: string | undefined): ReplyError {
  if (outcome.status === "failed") return outcome.error ?? { code: "failed" };
  const text = lastText !== undefined ? { text: lastText } : {};
  if (outcome.status === "limit") return { code: "limit", ...(outcome.limit !== undefined ? { limit: outcome.limit } : {}), ...text };
  if (outcome.status === "stopped") return { code: "stopped", ...text };
  return { code: "no-reply", ...text };
}

export class Turn {
  readonly run: string;
  readonly scope: TurnRequest["scope"];
  /** The scene the host says this turn belongs to, where it names one (`TurnRequest.scene`). */
  get scene(): string | undefined {
    return this.#req.scene;
  }
  readonly #c: TurnCore;
  /** The request; its lead, where it names one by a name that moved, the new one once the turn plays. */
  #req: TurnRequest;
  #admission?: Awaited<ReturnType<TurnHandoff>>;
  #opened?: ProducerLeadSession;
  readonly #sink: ReplySink;
  readonly #trace: RunTrace;
  readonly #lead: AgentRef;
  readonly #desk = new ReplyDesk();
  /** The families whose guide a tool search gave each agent of the turn but the lead (the lead's are the session's, in its cache). */
  readonly #guides = new Map<string, Set<string>>();
  /** The last runner of each agent of the turn, by its id, kept after its work ended: what its documents hold for the turn's run is read through it (`AgentRunner.todo`), and a classifier's spend on a question about what it wrote, answered after its work ended, is kept with its conversation. */
  readonly #runners = new Map<string, AgentRunner>();
  /** The workflows the lead's briefing was handed whole for a situation of the turn, by name. */
  #workflowsHanded: string[] = [];
  #chosen = new Set<string>();
  /** Every agent's work in flight, with its runner, so a stop or the turn's time reaches each. */
  readonly #working = new Set<{ runner: AgentRunner; work: Work }>();
  /** The turn's run as the cause of the stretches its words wake (`Standing.cause`). */
  #cause: CauseHandle | undefined;
  /** The shared windows the turn reaches: its own, its scene's and its chat's, and its reply as the window `reply`. */
  #shared: SharedWindows | undefined;
  /** The count of the agents the turn's runs start, the handles the sessions' pieces take in it, and the names its characters are told by: its own team's and every team of a piece tagged with it while its run is open. */
  readonly #teamShared = { started: { n: 0 }, handles: new Map<SessionKey, string[]>(), names: new Map<string, string>(), playsUsers: new Map<string, boolean>(), stretches: new Map<string, { key: SessionKey; woke?: import("../standing/api").StretchInput["woke"] }>() };
  /** Its run is open: the pieces tagged with it are given what it lends them (`open`). Shut as what its runs spent is written. */
  #open = true;
  /** What it lends the pieces tagged with it while its run is open, made once. */
  #lent: OpenTurn | undefined;
  /** What the host is being told, and what is being written for the turn, until it settles. */
  readonly #pending = new Set<Promise<unknown>>();
  /** The call each writer's work hangs under. */
  readonly #parents = new Map<string, ParentCall>();
  /** Each agent's call under way, by its handle. */
  readonly #calls = new Map<string, number>();
  /** Rules that fired, waiting to be told with what the agent did next. */
  #firings: { firing: RuleFiring; call: number }[] = [];
  /**
   * The turn's limits (`limits.turn.*`, the day's): what its own agents spend counts here, and so does
   * what each piece of a session's work tagged with the turn spends while the turn's run is open
   * (`limits`), so the turn's limits hold for those pieces too. One budget from the turn's making: a
   * piece counts into it from the moment the turn is open, before its run has read its limits, which
   * it is given then (`Budget.hold`). It holds limits alone: calls and tokens, never a cost, which the
   * turn's own count (`#budget`) reports.
   */
  readonly #limits = new Budget("turn", {}, undefined, { limits: true });
  /** What the turn's own agents spend, counted into `#limits`: the turn's usage and its report. */
  #budget = new Budget("turn", {});
  /** What the turn's earlier runs spent (N-22): this run counts on from it, its time too. */
  #earlier: { usage: Usage; ms: number; runs?: string[] } | undefined;
  #settings: Settings = DEFAULT_SETTINGS;
  #keep: KeepAlive | undefined;
  /** The agents' thinking on its way to the chat's thinking block, where the sink takes it (`progress.thinking`). */
  #thinking: ThinkingFeed | undefined;
  #progress: LinesPart | undefined;
  /** What each tool is doing in a person's words (its file's `doing`), by its name, as far as it is read: none where its file gives none. */
  readonly #doing = new Map<string, string | undefined>();
  /** The tool lines whose tool's file is being read, and the one after which the next goes out, so the lines keep the order the tools began in. */
  #toolLines: Promise<void> = Promise.resolve();
  #toolPending = 0;
  /** The turn's agents named so far, by their definition and what they play, in the order they were first named: the second and later are numbered. */
  readonly #nths = new Map<string, string[]>();
  /** The turn's agents whose calls went on the connection for refusals (`call_fallback`): one refused there too has none left. */
  readonly #fellBack = new Set<string>();
  #words: Words = () => undefined;
  #texts: RunnerTexts = { continueAfterRule: () => "" };
  /** The runners' texts as each definition words them, read once a turn (`#textsOf`). */
  readonly #textsBy = new Map<string, Promise<RunnerTexts>>();
  #guidance: Guidance | undefined;
  /** The note a prompt message whose role no model's API places goes as (`.prompts/role-note.md`), read as the turn starts. */
  #roleMark: RoleMark | undefined;
  #rules: RuleRun | undefined;
  #registry: Registry | undefined;
  /** The turn's sub-agents, the writer among them once `write_reply` starts it. */
  #team: Team | undefined;
  #places: Places | undefined;
  /** How each agent of the turn is made: its gate, its kept requests, its transcript. */
  #runs: AgentRuns | undefined;
  #opening: Opening | undefined;
  /** The scenario (`RunAs`) the turn's lead is resolved under. */
  #leadRun: RunAs = {};
  /** The turn's prompt, its parts named (§4.8): what `prompt`, a `prompt:` name and the views read. */
  #prompt: TurnPrompt | undefined;
  /** The views of the prompt being written in the turn's folder, alongside the lead's run (§10.1). */
  #views: ViewWrites | undefined;
  /** The views' texts as they are written: what a kept request points into. */
  #viewTexts: Promise<PromptView[]> | undefined;
  /** This run's briefing file in the turn's folder and its text, as the Author was told it. */
  #briefed: PointedFile | undefined;
  /** What the turn's agents reach: the host's, with a files port whose read of a view still being written waits for that write. */
  readonly #env: Environment;
  /** The session's loaded record (Pi entries + any read-only legacy prefix). */
  #loaded: LoadedSession | undefined;
  /** The current turn's `rph.turn` entry id, once begun in `PiSessionStore`. */
  #turnEntryId: string | undefined;
  /** Current lead call number, used to tag `rph.intent` entries cleanly before their assistant message. */
  #leadCall = 0;
  /** Count of completed whole assistant messages of the lead since `#workFrom` (for `leadWindow.point`). */
  #leadPoints = 0;
  /** Set of all RPH-owned filenames in the session cache folder (for `hostCached`). */
  #ownedCacheFiles = new Set<string>();
  /** Left turns of the session, for filtering `CACHE_DOC`. */
  #leftTurns = new Set<string>();
  /** The session's turns on this turn's path, this one with them: the fact `session.turns`. */
  #sessionTurns = 0;
  /** Why a legacy session file could not be read at this turn's start, where it could not (§17.2): the briefing says so. */
  #unreadable: Unreadable | undefined;
  /** The turn's reply draft (RPH 1.2.1.3.05), the window `reply`, once the turn's folder is known: what an earlier run of the turn left in that folder, read back. */
  #draft: ReplyWindow | undefined;
  /** The turn's one writer, once `write_reply` made it: every later call goes on with it. */
  #writer: TurnWriter | undefined;
  /** Whether the turn's primary writer is currently writing a part (or being made for its first part). */
  #primaryWriterBusy = false;
  /** Parts currently being written concurrently (`reply.partsAtOnce > 1`). */
  readonly #activeParts = new Set<string>();
  /** Concurrency slots for writing distinct parts at once (`reply.partsAtOnce > 1`). */
  #partSlots: PlaceLine | undefined;
  /** The writer that stands, once a `write_reply` of this turn found it: every call of the turn is words said to it. */
  #standingWriter: StandingWriter | undefined;
  /** The lead that stands (`standing: true`, 4.45 (a)), once resolved: its piece runs on its own standing session conversation, and `answer()` resolves at the reply's release. */
  #standingLead: StandingLead | undefined;
  /** Resolves the moment the reply is released (`Turn.#release`), so a standing lead's `answer()` returns immediately while its close continues (`4.45 (b)`). */
  readonly #releasedSignal = Promise.withResolvers<void>();
  /** A `write_reply` of this turn named a part: from then on a message to the writer writes no part but the one its own question left owed. */
  #parted = false;
  /** The part a stretch of the writer's work left owed by ending on its question: the stretch that answers it writes that part. */
  #owed: string | undefined;
  #released: { text: string; form: ReleaseForm; parts?: string[] } | undefined;
  /** Resolves once `#recordRelease` has snapshotted cursors and queued `rph.said` IDs, so post-reply `say` calls cannot race ahead of it. */
  #releaseRecorded: Promise<void> | undefined;
  /** The pictures drawn in this turn to go with the reply (`Release.pictures`), in the order they were drawn, each with the agent that drew it; on a seat, as a run that ended unfinished left them where this one goes on with it. */
  #pictures: ReplyPicture[] = [];
  /** Where the list is kept on the turn's seat; none in memory. */
  #picturesKept: TurnPictures | undefined;
  /** The judging model of the `question:` rules, once the turn's rules are loaded. */
  #judges: Judges | undefined;
  /** The facts the turn's rules test, which the briefing names too. */
  #facts: Facts | undefined;
  /** His hooks for the turn's run (§5.4 "Hooks"), once its settings are read. */
  #hooks: Hooks | undefined;
  /** What his turn-start hooks added, for the briefing. */
  #hooked = "";
  /** What the lead is told of its opening made afresh at this run's start, a file it was made from having changed (`guidance_changed`): for the briefing. */
  #guidanceChanged = "";
  /** The lead's runner, once made: what his after-release hooks add goes in with its next call. */
  #leadRunner: AgentRunner | undefined;
  /** The seat of the turn's session, where the harness has seats: held while the turn's work goes on. */
  #seat: HeldSeat | undefined;
  /** The run of this turn that ended unfinished, which this one goes on with (`TurnRequest.resume`). */
  #resuming: HaltedRun | undefined;
  /** The request's resume did not go on: nothing of the turn ran, and nothing of this run is written to the session file. */
  #refusedResume = false;
  /** What this run went on from, for its outcome. */
  #resumed: TurnOutcome["resumed"];
  /** Stops telling how far the carry of the chat's earlier databases is: once the turn holds its seat, or ends. */
  #unwatch: () => void = () => undefined;
  /** The run's `run_started` was traced. */
  #begun = false;
  /** The run told that its session's database could not be opened for it: once a run. */
  #toldUnkept = false;
  /** Why a durable host's database could not be opened for this turn, when it fell back to a memory seat. */
  #unkept: SeatUnkept | undefined;
  /** Where a lead with no seat keeps its thinking (`cache/thinking.jsonl` in the turn's folder); none on a seat, whose conversation keeps it. */
  #thoughts: string | undefined;
  /** The thinking of the lead's message that ended last, until the session file takes the message. */
  #thought: ThinkingContent[] | undefined;
  /** The entry of the session file after which the lead's work this run goes on with began (`HaltedEntry.from`). */
  #workFrom: string | undefined;
  /** The connection, model and effort the lead runs on this run, for a mark that it ended unfinished. */
  #leadOn: { connection: string; model: string; effort?: Effort } | undefined;
  /** The characters to a token the lead is counted at, once its connection is known: what the sizes of its briefing are told at. */
  #leadRatio: (() => number) | undefined;
  /** The characters to a token the lead's opening block is counted at: its connection's own reports' ratio as the turn starts, else `tokens.charsPerToken`. */
  #opensAt = 0;
  /** The channels the reply may be shown through this run: what of it the player was shown, for a mark that it ended unfinished. */
  readonly #channels: TextChannel[] = [];
  #intentWritten = false;
  /** Each agent's window this turn (series 1.2's plan, its section 7.2): what it holds, and what it let go of, kept whole in the turn's cache. */
  #windows: Windows | undefined;
  /** The keeps of lore in the session's cache, one after another (series 1.2's plan, its section 6.2). */
  #loreKeeping: Promise<void> = Promise.resolve();
  /** The text of each lore entry that activated this turn, as read for the lead, by its id: where an entry its window found no place for is looked for (`#loreAround`). */
  #loreRead = new Map<string, string>();
  /** The lead's last message that ended whole with any text outside every mark, that text, trimmed: what a run with no reply hands the host. */
  #lastText: string | undefined;
  #accepted: NonNullable<Release["accepted"]> = [];
  #placement?: Awaited<ReturnType<NonNullable<TurnCore["replies"]>["release"]>>;
  #notices = 0;
  /** What the turn knows that the model layer places the cache's marks by (plan 3.2 §5.1): whether the chat is in play, and the texts a mark at the end of the prompt's shared front goes by. */
  #inPlay = false;
  #front: string[] = [];
  #stopped = false;
  /** RPH stopped in order and left the run where it stood, parked in its database (`leave`): its end is told as `closed`, never as stopped. */
  #left = false;
  /** The conversation of the lead's run on the session's seat, once known. */
  #conversation: ConversationId | undefined;
  // A standing actor works in its own conversation. Session bookkeeping
  // stays on the turn's line, whose entry positions are local to that line.
  #turnConversation?: ConversationId;
  /** The owner's stop of the run a close left, once it is begun (`#stopLeft`): whether it won, the run kept to be ended at the next open or stopped in its database. */
  #stopKept: Promise<boolean> | undefined;
  /** Its end was kept as a restart's, the run left parked: a stop of it that wins after says it was stopped. */
  #keptAsLeft = false;
  /** In-flight `finishTurn` write, awaited by `#stopWins` before inspecting `#keptAsLeft` so a concurrent stop cannot read before `cause: "restart"` lands. */
  #finishingTurn: Promise<void> | undefined;
  /** The turn's work is over: nothing of it is kept warm after. */
  #played = false;
  /** Fires as the turn is stopped: what stops work the turn starts outside a tool call (a sub-agent made again as the run goes on). */
  readonly #halt = new AbortController();
  /** What a piece tagged with the turn holds of it, cut once the turn's run has ended (`#letGo`), so that nothing a piece holds reaches the turn after: the turn, for its writer's warm read, and the channels its writer's stretches were laid. */
  readonly #tie: { turn?: Turn } = { turn: this };
  readonly #lentChannels = new Set<SwitchedReply>();
  #timer: unknown;
  /** The turn's own time ran out, at this limit: nothing of the turn starts after it (§10.11). */
  #timeUp: LimitHit | undefined;
  #startedAt = 0;

  constructor(core: TurnCore, req: TurnRequest, sink: ReplySink) {
    this.#c = core;
    this.#req = req;
    this.#sink = sink;
    // Each run of the turn (its first, a continue, a "Settle now") has an id of its own, so its records are told apart by this id; the turn stays in their scope.
    this.run = core.ids();
    this.scope = req.scope;
    this.#trace = new RunTrace(core.hub.tee(core.env.trace, req.scope, () => this.#settings.liveBacklog), req.scope, this.run, core.env.clock, core.hub.holds.of(this.run, () => (req.scope.chat !== undefined ? [turnHold(req.scope.user, req.scope.chat, req.scope.turn)] : [])));
    this.#trace.watch((record) => this.#watch(record));
    this.#trace.watchThinking((agent, call, thinking) => this.#thinking?.piece(agent, call, thinking));
    // The lead is spoken to by its definition's name (`@<definition>`): its session's key while its run works.
    this.#lead = { id: core.ids(), definition: req.lead, key: req.lead };
    const files = core.env.files;
    // The names that moved, as the host gives them, reach every read of the turn's files.
    const moved = files.moved?.bind(files);
    this.#env = {
      ...core.env,
      files: {
        layers: (scope) => files.layers(scope),
        places: (scope, agent) => files.places(scope, agent),
        ...(moved !== undefined ? { moved } : {}),
        find: (scope, query) => files.find(scope, query),
        write: (scope, path, op, by) => {
          if (by !== "owner") this.#writing(path, by);
          return files.write(scope, path, op, by);
        },
        read: async (scope, path, range) => {
          await this.#views?.written(path);
          return files.read(scope, path, range);
        },
        readBytes: async (scope, path, span) => {
          await this.#views?.written(path);
          return files.readBytes(scope, path, span);
        },
      },
    };
    shareTreeWatches(files, this.#env.files);
  }

  /** Notifies this turn before a standing lead writes a file (emits `intent_began` on two-step intent writes). */
  standingWriting(path: string, by: Writer): void {
    if (this.#standingLead === undefined || typeof by === "string") return;
    this.#writing(path, by);
  }

  /** Notifies this turn after a standing lead writes a file (emits `intent` and tells the host on two-step intent writes). */
  async standingWritten(by: Writer, path: string): Promise<void> {
    if (this.#standingLead === undefined || typeof by === "string") return;
    await this.#written(by, path);
  }

  /** What the turn lends each piece of a session's work tagged with it while its run is open; none once what its run spent is written. */
  open(): OpenTurn | undefined {
    if (!this.#open) return undefined;
    this.#lent ??= this.#lend();
    return this.#lent;
  }

  #lend(): OpenTurn {
    return {
      run: this.run,
      limits: this.#limits,
      stopped: () => this.#stopped,
      timeUp: () => this.#timeUp,
      shown: (record) => this.#shown(record),
      thinking: (agent, call, text) => this.#thinking?.piece(agent, call, text),
      progress: (name, fields, about) => this.#say(name, about === undefined ? fields : { ...fields, ...this.#named(about) }),
      cache: () => ({ inPlay: this.#inPlay }),
      facts: () => this.#turnFacts(),
      rules: () => this.#rules,
      draft: (name) => this.#draftText(name),
      written: async (path) => {
        await this.#views?.written(path);
      },
      team: { started: this.#teamShared.started, agents: () => this.#settings.subAgents.agents, handles: this.#teamShared.handles, names: this.#teamShared.names, playsUsers: this.#teamShared.playsUsers, stretches: this.#teamShared.stretches },
      reply: { write: (call, ctx, callerWindow) => this.#write(call, ctx, callerWindow), edit: (call, ctx) => this.#editPart(call, ctx), release: (call, ctx, trace) => this.#releaseReply(call, ctx, trace), open: () => this.#released === undefined, picture: (path, agent) => this.#withReply(path, agent), dropped: (agent) => this.#unsend(agent) },
      keepLore: (ctx, entry) => this.#keepLore(ctx, entry),
      sceneMap: this.#sceneMap(),
      prompt: async () => this.#prompt,
      loreKept: (id) => this.#loreKept(id),
    };
  }

  /**
   * Runs the turn: the lead's run, then the host told the run ended; resolves once every agent of the
   * turn has ended. The reply goes to the sink at release, or the sink is told why there is none.
   */
  async answer(signal: AbortSignal): Promise<TurnOutcome> {
    const { env, hub, usage } = this.#c;
    this.#startedAt = env.clock.now();
    hub.started({ run: this.run, scope: this.scope, what: "turn", agents: [], started: this.#startedAt });
    beginControls(hub, this.#trace, "turn");
    usage.begin(this.run);
    // The run's first record, `run_started`, waits until what the request goes on with is known (`#begin`).
    const onAbort = (): void => this.stop();
    if (signal.aborted) this.stop();
    else signal.addEventListener("abort", onAbort, { once: true });
    let started: Promise<TurnOutcome> | undefined;
    const finish = (play: () => Promise<RunOutcome>) => started = this.#finish(play, signal, onAbort);
    try {
      const opened = await this.prepareLead();
      const refusal = opened.refused;
      if (refusal) return await finish(async () => refusal);
      const proceed = (lead?: ProducerLeadSession) => {
        this.#opened = lead;
        return finish(() => this.#play(opened));
      };
      return await (this.#admission ? this.#admission.enter(opened.begun, proceed, opened.standing) : proceed());
    } catch (error) {
      // A lost host return cannot replace a turn that actually ran.
      if (started) return await started;
      return await finish(async () => { throw error; });
    } finally { this.#admission?.release(); }
  }

  async #finish(play: () => Promise<RunOutcome>, signal: AbortSignal, onAbort: () => void): Promise<TurnOutcome> {
    const { env, hub, usage } = this.#c;
    let outcome: RunOutcome;
    try {
      outcome = await play();
    } catch (error) {
      // A wait of the turn on its seat that its stop cut short ends it stopped, as a stop does: the work it waited for goes on to its end under the seat's own context.
      // So does one the owner stopped while RPH's close left it, whatever the closing seat answered.
      const cut = this.#stopped && this.#halt.signal.aborted && ((error instanceof Error && error.name === "AbortError") || this.#left);
      if (!cut && !this.#left) env.log.error("A turn failed in the harness.", { turn: this.scope.turn, run: this.run, error: errorWords(error) });
      // A run that broke before it began says it began, its end after it.
      if (!this.#standingLead || this.#admission?.fresh) this.#begin();
      // One that broke because its session's database could not be opened (the session's lines are read from it first) says so, not hidden; for a copy not made, a record behind or one pi durable would not move on, in its line.
      const unopened = !cut && failedOpen(error) !== undefined;
      if (unopened) this.#tellUnkept(unkeptOf(error));
      const notices = unopened ? lines(await this.#guidance?.part("tool-notices").catch(() => undefined)) : undefined;
      outcome = cut ? this.#outcome({ status: "stopped" }) : this.#outcome({ status: "failed", error: { code: "failed", detail: seatFailureWords(error, (name, fields) => notices?.line(name, fields)) ?? errorWords(error) } });
    }
    // Left by RPH's orderly stop, its reply not out: the run is parked as it stood, and the host is told the application stopped and the turn can be gone on with. Stopped by the owner meanwhile, it ends stopped once his stop won (`#stopLeft`); where it could not, it is told as it is, left parked.
    if (this.#left && !this.#desk.released) outcome = (await this.#stopWon()) ? this.#outcome({ status: "stopped" }) : this.#outcome({ status: "failed", error: { code: "closed", ...(this.#lastText !== undefined ? { text: this.#lastText } : {}) } });
    this.#played = true;
    this.#keep?.stop();
    // One a close left is told last, once it is known whether his stop ended its run.
    const leftUntold = this.#left && !this.#desk.released;
    if (!this.#desk.released && !leftUntold) {
      this.#sink.error(replyError(outcome, this.#lastText));
    }
    // Every sub-agent ends with the turn's work, once what of it is still going has ended: its session closes.
    await this.#team?.over();
    // Nothing of the prompt's pictures is kept past the turn.
    this.#fits.clear();
    // The pieces of work its words woke are runs of their own and go on: the turn ends without them. The writer that stands, kept warm between its stretches, has its session ended with the turn, or with its piece still at work.
    this.#coldStanding();
    // Left by RPH's close, it still hears the owner's stop until the close is done: his stop of its parked run is kept for the next open.
    if (!this.#leftOnly()) signal.removeEventListener("abort", onAbort);
    if (this.#timer !== undefined) env.clock.clearTimeout(this.#timer);
    // Its run is over for the pieces tagged with it: what they spent from here is their own alone; one of its own work that begins after is held to how it ended; and nothing they hold reaches the turn.
    this.#open = false;
    this.#c.standing.turnEnded(this.scope, { stopped: this.#stopped, ...(this.#timeUp !== undefined ? { timeUp: this.#timeUp } : {}) });
    this.#letGo();
    // Its own version of each scratch file the session carries becomes the standing one, as its work (written into Pi's `CACHE_DOC` before releasing the seat).
    await this.#keepScratch().catch((error: unknown) => env.log.error("The session's cache could not keep the turn's scratch files.", { turn: this.scope.turn, run: this.run, error: errorWords(error) }));
    // Flush any pending Pi record appends (`rph.intent`, `rph.compacted`, `recordRelease`, cache keeps) before finalizing the turn.
    await this.#told();
    // What the turn's runs have spent, this run's added: a later run of the turn counts on from it (N-22). Its own agents' is what it reports; what its limits held counts the pieces tagged with it while its runs were open besides.
    const runs = [...new Set([...(this.#earlier?.runs ?? []), ...(!this.#refusedResume ? [this.run] : [])])];
    const stopWon = this.#left && (await this.#stopWon());
    const cause = this.#desk.released ? undefined : this.#left ? (stopWon ? "stopped" : "restart") : haltCauseOf(outcome);
    if (this.#turnEntryId !== undefined && !this.#refusedResume) {
      const spent = {
        usage: { ...this.#budget.used },
        rounds: this.#budget.rounds,
        limits: { usage: { ...this.#limits.used }, rounds: this.#limits.rounds },
        ...(runs.length > 0 ? { runs } : {}),
        ms: (this.#earlier?.ms ?? 0) + env.clock.now() - this.#startedAt,
      };
      let halted: { cause: HaltCause; error?: JsonObject; limit?: JsonObject; shown: string; lead: { definition: string; connection: string; model: string; effort?: Effort }; from: string; whole: boolean } | undefined;
      // A run that ended unfinished, its reply not released, is kept to be gone on with (`Harness.resumable`), as the settings say.
      if (cause !== undefined && this.#settings.resume.turns && this.#workFrom !== undefined && this.#leadOn !== undefined) {
        const shown = this.#channels.map((channel) => channel.shown).find((text) => text !== "") ?? "";
        if (cause === "restart" && this.#left) this.#keptAsLeft = true;
        halted = { cause, ...(!stopWon && outcome.error !== undefined ? { error: outcome.error as unknown as JsonObject } : {}), ...(outcome.limit !== undefined ? { limit: outcome.limit as unknown as JsonObject } : {}), shown, lead: { definition: this.#req.lead, ...this.#leadOn }, from: this.#workFrom, whole: this.#seat?.seat.kept === true };
      }
      const seatForFinish = this.#left ? undefined : this.#seat?.seat;
      const finishing = this.#c.sessionStore
        .finishTurn(seatForFinish, this.scope, this.#turnConversation, spent, halted)
        .catch((error: unknown) => env.log.error("The turn's end could not be kept in its session.", { turn: this.scope.turn, run: this.run, error: errorWords(error) }));
      this.#finishingTurn = finishing;
      await finishing;
    }
    if (this.#unkept !== undefined && this.#seat !== undefined && !this.#seat.seat.kept) {
      await this.#c.sessionStore.holdFromMemory(this.scope, this.#seat.seat, this.#unkept);
      if (outcome.status === "released") {
        outcome = this.#outcome({ status: "failed", error: { code: "failed", detail: this.#unkept.cause ?? this.#unkept.code } });
      }
    }
    await this.#picturesKept?.settled();
    await this.#runs?.close();
    this.#seat?.release();
    // What was written of its reply's draft, by it or by a piece tagged with it, is kept before its end.
    await this.#shared?.settled();
    await this.#settled();
    if (leftUntold) {
      // Left by the close and told what became of its run: stopped where his stop, asked meanwhile, ended it or was kept; else closed, its run parked. A stop after this is told nothing here, and the turn reads after as one he stopped.
      if (outcome.status !== "stopped" && (await this.#stopWon())) outcome = this.#outcome({ status: "stopped" });
      this.#sink.error(replyError(outcome, this.#lastText));
    }
    if (!this.#standingLead || this.#admission?.fresh) this.#trace.event(this.#lead, undefined, { kind: "run_ended", outcome });
    await this.#tell(env.events.ended(this.scope, outcome));
    usage.end(this.run);
    this.#unwatch();
    const retiring = endControls(this.#trace);
    if (retiring) await retiring;
    hub.ended(this.run);
    // Its cause keeps for the words that still carry it only what they need of it: nothing of the turn.
    this.#cause?.ended();
    // A run that went on with the turn and ended without sending its draft keeps it as its own, named in what it went on from.
    let unsent: string[] = [];
    try {
      if (this.#resumed && !this.#released?.parts) unsent = this.#draft?.parts().map(part => part.name) ?? [];
    } catch (error) {
      if (!this.#c.replies) throw error;
      // A withdrawn grant withholds even the names of the remaining parts.
    } finally {
      if (this.#draft) this.#c.replies?.detach(this.#draft);
    }
    const resumed = this.#resumed === undefined ? undefined : { ...this.#resumed, ...(unsent.length > 0 ? { draft: unsent } : {}) };
    return { ...outcome, reply: this.#released?.text ?? "", ...(this.#released !== undefined ? { form: this.#released.form } : {}), ...(resumed !== undefined ? { resumed } : {}) };
  }

  /** The shared windows the turn reaches, once its folder is known: where the owner's words into a window of the chat go while the turn is at work. */
  get windows(): SharedWindows | undefined {
    return this.#shared;
  }

  /** Stops every agent of the turn where it stands (the signal, or the turn left the path), and nothing more of it starts. */
  stop(): void {
    this.#stopped = true;
    this.#halt.abort();
    for (const { work } of this.#working) work.stop();
    // Stopped while RPH's close leaves it: his stop wins, kept for the next open.
    if (this.#left) void this.#stopLeft();
  }

  /**
   * RPH stops in order (its `close`, as an update stops it): the turn's run is left where it stands,
   * as a restart leaves it, never stopped. Its seat is closed, which cuts a model call under way and
   * leaves every task of the run live in its database: the next open finds it parked, and going on
   * with the turn takes it up whole. Its answer says so (`closed`). A turn whose seat keeps nothing, not
   * yet seated, or that the owner stopped, is stopped.
   */
  async leave(): Promise<void> {
    const held = this.#seat;
    if (held === undefined || !held.seat.kept || this.#stopped) {
      this.stop();
      return;
    }
    this.#left = true;
    await held.close();
    // The owner stopped it while it was being left: his stop stands, and its run, parked as the close left it, is stopped in its database too, so the next start finds nothing to take up.
    if (this.#stopped) await this.#stopLeft();
  }

  /** Left by RPH's orderly stop, and not stopped by the owner meanwhile. */
  #leftOnly(): boolean {
    return this.#left && !this.#stopped;
  }

  /**
   * The owner's stop of a run the close is leaving, or has left, parked: kept with the session's list
   * of runs, so that its database's next open ends it before anything can take it up (the database is
   * shut, or shutting, under the close); where the store would not keep it, the run is stopped in its
   * database, opened for it, while the close has not closed the databases. Begun at once, and waited
   * for by the close; once. One once the close is done wins nothing: the run stays parked, as the
   * close left it. A turn whose end was already kept as left parked is marked stopped once it won.
   */
  #stopLeft(): Promise<boolean> {
    if (this.#stopKept !== undefined) return this.#stopKept;
    const left = this.#c.leftStops;
    if (left !== undefined && !left.open) return (this.#stopKept = Promise.resolve(false));
    const work = this.#stopWins();
    this.#stopKept = work;
    left?.add(work);
    return work;
  }

  async #stopWins(): Promise<boolean> {
    const conversation = this.#conversation;
    const records = this.#c.seats.records;
    if (conversation === undefined) return false;
    const owner = { user: this.scope.user, ...(this.scope.chat !== undefined ? { chat: this.scope.chat } : {}), session: this.scope.session };
    let won = (await records?.stopAtOpen(owner, conversation, this.run)) === true;
    // Where the store would not keep it, the run is stopped in its database, while the close has not yet closed the databases.
    if (!won && this.#c.leftStops?.seats !== false) {
      try {
        const held = await this.#c.seats.hold(owner, this.#settings.durable);
        try {
          // Stopped there now, or already: the ordinary stop that reached the run before the close marked the turn left ended it.
          won = (await held.seat.stop(conversation, held.seat.own)) || !(await held.seat.live(held.seat.own)).includes(conversation);
        } finally {
          await held.letGo();
        }
      } catch (error) {
        this.#c.env.log.warn("The owner's stop of a turn RPH's close left could be neither kept in the host's store nor made in the session's database; the turn's run stays parked, and the next start offers it to be gone on with.", { session: this.scope.session, turn: this.scope.turn, error: errorWords(error) });
      }
    }
    if (won && this.#finishingTurn !== undefined) await this.#finishingTurn;
    if (won && this.#keptAsLeft) {
      const loaded = await this.#c.sessionStore.read(this.scope);
      const last = loaded.log.lastWorked(this.scope.turn);
      if (last?.type === "halted" && last.cause === "restart") {
        await this.#c.sessionStore.recordHalted(this.scope, {
          id: this.#c.ids(),
          at: this.#c.env.clock.now(),
          cause: "stopped",
          ...(last.error !== undefined ? { error: last.error } : {}),
          ...(last.limit !== undefined ? { limit: last.limit } : {}),
          shown: last.shown,
          lead: last.lead,
          from: last.from,
          whole: last.whole,
        });
      }
    }
    return won;
  }

  /** Whether the owner's stop of a run the close left won (false where he did not stop it). */
  async #stopWon(): Promise<boolean> {
    return this.#left && this.#stopped && (await (this.#stopKept ?? Promise.resolve(false)));
  }

  /** Whether the turn was stopped, or its own time ran out: nothing more of it starts. */
  #ended(): boolean {
    return this.#stopped || this.#timeUp !== undefined;
  }

  /** Whether the turn's writer is kept warm between its stretches: while the reply is not released and the turn is neither stopped nor over. */
  #warmBetween(): boolean {
    return !this.#desk.released && !this.#ended() && !this.#played;
  }

  /** Whether a stretch of the writer that stands is kept warm after it: its last this turn, between its `write_reply` calls, while the turn keeps its writer warm. */
  #warmFor(agent: AgentRef): boolean {
    const writer = this.#standingWriter;
    return writer !== undefined && writer.stretch === agent.id && writer.writing === undefined && this.#warmBetween();
  }

  /** The warm read a stretch of the writer that stands is laid: the turn's while its run is open, and no once it has ended. Made here, where nothing but what the turn lends is in reach. */
  static #warmRead(tie: { turn?: Turn }): (agent: AgentRef) => boolean {
    return (agent) => {
      const turn = tie.turn;
      return turn !== undefined && turn.#warmFor(agent);
    };
  }

  /** The turn's run has ended: what its writer's stretches were laid writes nowhere from here, and its warm read answers no; nothing a piece holds reaches the turn. */
  #letGo(): void {
    for (const channel of this.#lentChannels) channel.to = new SilentReply();
    this.#lentChannels.clear();
    this.#tie.turn = undefined;
  }

  /** The writer that stands is kept warm no more: its session with the model layer ends, as its stretch's end would have ended it; where a piece of it is at work, as that piece ends. */
  #coldStanding(): void {
    const writer = this.#standingWriter;
    const session = writer?.session;
    if (writer === undefined || session === undefined) return;
    if (!this.#c.standing.cold(this.scope.user, this.scope.chat, writer.key)) this.#c.models.ended?.(this.scope.user, session);
  }

  /** The run's first record, once: `resumes` where it goes on with the turn's run that ended unfinished. */
  #begin(resumes?: { after: HaltCause; from?: number }): void {
    if (this.#begun) return;
    this.#begun = true;
    this.#trace.event(this.#lead, undefined, { kind: "run_started", run: "turn", turn: this.#req.kind, lead: this.#req.lead, ...(resumes !== undefined ? { resumes } : {}) });
  }

  /** Tells, once a run, that the session's database could not be opened for it (a `session` record, `unkept`). */
  #tellUnkept(unkept: SeatUnkept): void {
    if (this.#toldUnkept) return;
    this.#toldUnkept = true;
    this.#trace.event(this.#lead, undefined, { kind: "session", session: this.scope.session, change: "unkept", ...(this.scope.turn !== undefined ? { turn: this.scope.turn } : {}), ...unkept });
  }

  private async prepareLead() {
    const { env } = this.#c;
    const original = this.#req;
    const scope = this.scope;
    // While the open of the chat's database carries its earlier databases (the turn's first read of its session's lines opens it), the turn says how far it is, on its trace (before its first record, which waits for the database) and in the live view; and while it waits on another process that reads the database alone, it says so in the live view; until it holds its seat.
    if (scope.chat !== undefined) {
      const waitedFrom = env.clock.now();
      const unwatch = this.#c.seats.watch(scope.user, scope.chat, (progress: CarryProgress) => {
        this.#trace.event(this.#lead, undefined, { kind: "carry", ...progress });
        this.#c.hub.waits(this.run, progress.done < progress.of ? { on: "carry", since: waitedFrom, ...progress } : undefined);
      });
      const unwatchHeld = this.#c.seats.watchHeld(scope.user, scope.chat, (since) => this.#c.hub.waits(this.run, since !== undefined ? { on: "held", since } : undefined));
      this.#unwatch = () => {
        unwatch();
        unwatchHeld();
        this.#c.hub.waits(this.run, undefined);
      };
    }
    await this.#c.watches?.ensure(scope);
    const guidance = loadGuidance(env.files, scope, { rendered: this.#c.fields.keeper(env.store, scope, env.log) });
    this.#guidance = guidance;
    // A lead its request names by a name that moved is the new one, from its ref on: its rules, its trace and its opening go by it.
    const moves = await guidance.moved();
    const named = moves.definition(this.#req.lead);
    if (named !== this.#req.lead) {
      this.#req = { ...this.#req, lead: named };
      Object.assign(this.#lead, { definition: named, key: named });
    }
    let req = this.#req;
    const [settings, places, initialDef, progress, notices, toolNotices, frame, contract, briefing, carried, roleNote] = await Promise.race([stoppedBy(this.#halt.signal), Promise.all([
      readSettings(guidance, env, scope),
      env.files.places(scope),
      guidance.definition(req.lead),
      guidance.part("progress"),
      guidance.part("notices"),
      guidance.part("tool-notices"),
      guidance.part("prompt-frame"),
      guidance.part("reply-contract"),
      guidance.part("briefing"),
      guidance.part("carried"),
      guidance.part("role-note"),
    ])]);
    this.#leadRun = {
      ...(initialDef?.standing === true ? { session: req.lead, ways: ["session"] as const } : {}),
      ...(req.purpose !== undefined ? { purpose: req.purpose } : {}),
    };
    const definition = Object.keys(this.#leadRun).length === 0 ? initialDef : await guidance.definition(req.lead, this.#leadRun);
    if (definition !== undefined && definition.standing !== true) {
      noteGeneralRun(definition, this.#leadRun, {
        scope,
        at: env.clock.now(),
        startedBy: "user",
        log: env.log,
        ...(this.#c.recordGeneralRun !== undefined ? { record: this.#c.recordGeneralRun } : {}),
      });
    }
    this.#settings = settings;
    // Its definition's lane and tier on the lead's ref, before its first record.
    Object.assign(this.#lead, laneOf(definition));
    const seats = this.#c.seats;
    /** Why the session's database could not be opened for this turn, told once the run has begun. */
    let unkept: SeatUnkept | undefined;
    const owner = { user: scope.user, ...(scope.chat !== undefined ? { chat: scope.chat } : {}), session: scope.session };
    this.#seat = await seats.hold(owner, settings.durable, "work", this.#halt.signal).finally(() => this.#unwatch()).catch((error: unknown) => {
      // Another process has the session's database open, or the database is below this build's schema and cannot be opened/copied/migrated: the turn is not played beside it, and says so in the refusal's own words. A stop while it waited ends it stopped.
      if (error instanceof SeatHeld || error instanceof SeatCopyFailed || error instanceof SeatBehind || error instanceof SeatMigrationRefused || (error instanceof Error && error.name === "AbortError")) throw error;
      if (scope.chat !== undefined) env.log.error("The chat's database could not be opened; the turn's agents run on a seat in memory.", { turn: scope.turn, chat: scope.chat, error: errorWords(error) });
      else env.log.error("The session's database could not be opened; the turn's agents run on a seat in memory.", { turn: scope.turn, error: errorWords(error) });
      unkept = unkeptOf(error);
      this.#unkept = unkept;
      // Its agents run on a seat in memory, which keeps nothing of their work past the harness's close (`seat.kept`).
      return seats.memory(owner, settings.durable);
    });
    if (this.#c.turn) {
      this.#admission = await this.#c.turn({ request: original, run: this.run, agent: this.#lead },
        this.#seat.seat, seats, settings.durable, this.#halt.signal, this.#c.sessionStore);
      if (this.#admission.fresh) {
        if (!definition) throw new Error("forbidden");
        this.#req = req = structuredClone(req);
      }
    }
    const loaded = await this.#c.sessionStore.read(scope, { seat: this.#seat.seat });
    this.#loaded = loaded;
    this.#ownedCacheFiles = new Set(loaded.ownedCacheFiles);
    this.#leftTurns = new Set(loaded.log.leftTurns());
    this.#roleMark = roleMark(roleNote);
    this.#places = places;
    // The shared windows the turn reaches, as the chat's line stands; its reply draft is the window `reply`, with what an earlier run of this turn left in its folder (a turn gone on with). Through the process's windows, which the pieces tagged with it reach too: one draft of its reply.
    // Earlier turns on the same line are passed for read-only fallback on carryable turn windows (`outline`, `play/*`, `sandbox`, `told`; never `reply`, 4.51).
    const sharedWindows = openWindows(
      {
        files: env.files,
        scope,
        ...(places.turn !== undefined ? { turn: places.turn } : {}),
        places: async () => places,
        line: this.#c.standing.line(scope),
        trace: this.#trace,
        track: (write) => void this.#tell(write),
        log: env.log,
        draft: env.authority || places.turn === undefined ? [] : await readDraft(env.files, scope, places.turn),
        matched: !!env.authority,
        ...(this.#c.windows !== undefined ? { inProcess: this.#c.windows } : {}),
        moves,
        earlierTurns: () => this.#earlierTurns(),
        windowRight: async (agent, name) => {
          const def = await guidance.definition(agent.definition, this.#runOf(agent));
          return def === undefined ? undefined : windowRight(def, name);
        },
      },
      async () => {
        const layout = template(await guidance.part("window-kept"));
        return layout === undefined ? undefined : (fields) => layout.render(fields).text;
      },
    );
    this.#shared = sharedWindows;
    if (!this.#admission) this.#draft = sharedWindows.reply();
    const hooks = new Hooks({ hooks: () => guidance.hooks(), switches: env.switches, shell: this.#c.external.shell, user: scope.user, settings: hookSettings(settings), trace: this.#trace, log: env.log });
    const windows = new Windows({ files: env.files, scope, places: async () => places, guidance, trace: this.#trace, weights: () => ({ cached: this.#settings.cachedWeight, write: this.#settings.cacheWriteWeight }), pictureTokens: () => this.#settings.tokens.pictureTokens, track: (write) => void this.#tell(write), log: env.log, shared: sharedWindows });
    this.#windows = windows;
    this.#hooks = hooks;
    this.#runs = new AgentRuns({
      env,
      scope,
      trace: this.#trace,
      places,
      guidance,
      sources: () => this.#sources(),
      shared: () => this.#shared,
      settings: () => this.#settings,
      rules: () => this.#rulesRun(),
      words: (name, fields) => this.#words(name, fields),
      tools: () => this.#registry?.all() ?? [],
      tell: (written) => void this.#tell(written),
      sessions: this.#c.sessionStore,
      seat: () => this.#seat?.seat,
      conversationOf: (id) => (id === this.#lead.id ? this.#conversation : undefined),
      hooks,
      // The lead's session is on Pi: what it keeps of each answer of the lead's.
      recorded: async (agent, callId) => {
        if (agent.id !== this.#lead.id) return undefined;
        return this.#c.sessionStore.recordedResult(scope, callId, {
          ...(this.#seat !== undefined ? { seat: this.#seat.seat } : {}),
          ...(this.#conversation !== undefined ? { conversationId: this.#conversation } : {}),
        });
      },
      runAs: (agent) => (agent.id === this.#lead.id || this.#team?.definitionOf(agent.id) === agent.definition ? this.#runOf(agent) : undefined),
      resolveRight: async (agent, tool) => {
        if (tool.right === undefined) return undefined;
        const def = await guidance.definition(agent.definition, this.#runOf(agent));
        return def === undefined ? undefined : rightState(def, tool.right, { ...(this.#registry !== undefined ? { registry: this.#registry } : {}), tool, played: agent.plays !== undefined });
      },
    });
    // A turn's counts run across its runs (N-22): a continue, or a run that settles, goes on from what its earlier runs spent, and its time from theirs. They are carried into its counts as soon as the session is read, before anything of this run can break: a run that breaks before it reads its limits marks what the turn spent with theirs in it, and the turn's next run counts on from all of it.
    // Its limits go on from what they held when the turn's earlier runs ended (a mark written before the two were kept apart held one), with what the pieces count into them since the turn was open besides; its own count, what it reports, from what its own agents had spent.
    // If resuming a parked turn from a crash/close, check refusal first before settling parked spend so `haltedRun` still sees the crashed entry.
    const earlier = loaded.log.spent(scope.turn);
    this.#earlier = earlier;
    const counts = earlier?.limits ?? (earlier !== undefined ? { usage: earlier.usage, rounds: earlier.rounds ?? 0 } : undefined);
    if (counts !== undefined) this.#limits.carry({ used: counts.usage, rounds: counts.rounds });
    const weighed = { cachedWeight: settings.cachedWeight };
    this.#budget = new Budget("turn", {}, this.#limits, { ...weighed, ...(earlier !== undefined ? { used: { ...earlier.usage }, rounds: earlier.rounds ?? 0 } : {}) });
    // A request that goes on with the turn's run that ended unfinished: it must be the session's newest, its turn on the path, kept as the settings say; else nothing of it runs.
    const refusal = req.resume === undefined ? undefined : await this.#resumeRefusal(loaded, req.resume, settings);
    if (refusal === undefined && this.#seat.seat.kept) {
      if (req.resume !== undefined && !(definition?.standing === true && this.#resuming?.cause === "restart")) {
        const conv = await this.#seat.seat.find(scope.session, this.#waits(this.#seat.seat));
        if (conv !== undefined) await this.#seat.seat.settleParked(conv, true, this.#waits(this.#seat.seat));
      }
      const ownDead = this.#seat.seat.takeTurnDead(scope.turn);
      const runs = [...(this.#earlier?.runs ?? [])];
      let addedMs = 0;
      for (const dead of ownDead) {
        if (runs.includes(dead.run)) continue;
        const summary = deadRunSummary(dead);
        this.#limits.carry({ used: summary.usage, rounds: summary.rounds });
        this.#budget.carry({ used: summary.usage, rounds: summary.rounds });
        addedMs += summary.ms;
        if (!this.#seat.seat.hasParkedRun(dead.run)) runs.push(dead.run);
      }
      if (ownDead.length > 0) this.#earlier = { usage: { ...this.#budget.used }, ms: (this.#earlier?.ms ?? 0) + addedMs, ...(runs.length > 0 ? { runs } : {}) };
      await flushTurnDead(this.#c.sessionStore, this.#seat.seat, this.#seat.seat.takeTurnDead());
    }
    // A lead whose definition stands (`standing: true`) runs as a piece of its own standing session (`4.45 (a)`), not in a turn's own run (`run: "turn"`).
    const leadStanding = refusal === undefined && definition?.standing === true ? await this.#c.standing.resolve(scope, definition.name, undefined) : undefined;
    const standingLeadKey = leadStanding !== undefined && "key" in leadStanding ? leadStanding.key : undefined;
    if (this.#admission?.fresh && definition?.standing && standingLeadKey !== this.#lead.key) throw new Error("forbidden");
    if (standingLeadKey !== undefined && definition !== undefined) {
      this.#standingLead = { key: standingLeadKey, definition, channel: new SwitchedReply(new SilentReply()), laid: false };
      if (!this.#admission?.fresh) {
        const retiring = endControls(this.#trace);
        if (retiring) await retiring;
        this.#c.hub.ended(this.run);
      }
    }
    // The run's first record says what it goes on with: why the run it resumes had stopped, and the call it goes back to.
    const going = this.#resuming;
    const begin = () => {
      if (!this.#standingLead || this.#admission?.fresh) this.#begin(going === undefined ? undefined : { after: going.cause, ...(req.resume?.from !== undefined ? { from: req.resume.from } : {}) });
    };
    if (!this.#admission?.fresh) begin();
    // A legacy file that could not be read is told, not hidden (§17.2): the trace and the live view have it, and the briefing says so; the turn goes on from what was read.
    if (loaded.unreadable !== undefined) {
      this.#unreadable = loaded.unreadable;
      this.#trace.event(this.#lead, undefined, { kind: "session", session: scope.session, change: "unreadable", turn: scope.turn, reason: "reason" in loaded.unreadable ? loaded.unreadable.reason : `lines ${loaded.unreadable.lines.join(", ")}` });
    }
    // A session's database that could not be opened is told, not hidden: the turn runs with nothing of it kept there.
    if (unkept !== undefined) this.#tellUnkept(unkept);
    // An earlier build's database of a session of the chat that the open of the chat's database could not carry is told by the first run after that open, on its trace.
    for (const one of this.#seat?.untold?.() ?? []) this.#trace.event(this.#lead, undefined, { kind: "session", session: one.session, change: "unkept", ...(scope.turn !== undefined ? { turn: scope.turn } : {}), ...one.unkept });
    if (refusal !== undefined) {
      this.#refusedResume = true;
      return { refused: this.#outcome({ status: "failed", error: { code: "resume", resume: refusal } }) };
    }
    // Optional sub-turn begin point for the lead (RPE 4.75): fork lead conversation at that exact entry before beginning the turn.
    if (this.#admission && !this.#admission.current()) throw new Error("forbidden");
    if (req.beginAt !== undefined) {
      await this.#c.sessionStore.beginLeadAt(scope, req.beginAt, this.#seat.seat, this.#admission?.current);
    }
    const resuming = this.#resuming;
    // A continue, and a run that goes on with one that ended unfinished, is the same turn, extended (§10.10).
    const continued = (req.kind === "continue" || resuming !== undefined) && loaded.log.turn(scope.turn) !== undefined;
    const legacyFrom = req.parent === undefined ? loaded.log.leaf : req.parent === null ? null : (loaded.log.tip(req.parent) ?? null);
    const legacyCache = loaded.doc === undefined && loaded.log.entries.length > 0 ? legacyStandingCache(loaded.log, legacyFrom) : undefined;
    if (this.#admission && !this.#admission.current()) throw new Error("forbidden");
    const begun = await this.#c.sessionStore.beginTurn(this.#seat.seat, scope, {
      kind: req.kind,
      lead: req.lead,
      parent: req.parent,
      continued,
      resuming: resuming !== undefined,
      ...(legacyCache !== undefined ? { legacyCache } : {}),
      legacyLog: loaded.log,
      current: this.#admission?.current,
    });
    const standing = this.#admission?.fresh && standingLeadKey !== undefined
      ? await this.#c.standing.openLead(scope, standingLeadKey) : undefined;
    this.#turnConversation = begun.conversationId;
    this.#conversation = standing?.conversation ?? begun.conversationId;
    this.#turnEntryId = begun.turnId;
    return { env, scope, guidance, req, settings, places, progress, notices, toolNotices, frame, contract, briefing, carried,
      definition, loaded, sharedWindows, hooks, windows, earlier, weighed, resuming, continued, begun, begin, standing };
  }

  async #play(opened: Awaited<ReturnType<Turn["prepareLead"]>>): Promise<RunOutcome> {
    if (opened.refused) return opened.refused;
    const { env, scope, guidance, req, settings, places, progress, notices, toolNotices, frame, contract, briefing, carried,
      definition, loaded, sharedWindows, hooks, windows, earlier, weighed, resuming, continued, begun, begin } = opened;
    if (!this.#seat) throw new Error("forbidden");
    if (this.#admission?.fresh) {
      begin();
      await this.#c.contractTools?.configured();
    }
    if (this.#admission) this.#draft = sharedWindows.reply();
    if (!this.#draft) throw new Error("forbidden");
    const afterBegin = await this.#c.sessionStore.read(scope, { seat: this.#seat.seat, conversationId: begun.conversationId });
    this.#loaded = afterBegin;
    this.#leftTurns = new Set(afterBegin.log.leftTurns());
    const turnEntry = afterBegin.log.turn(scope.turn)!;
    // Where this run's work starts on the path: before the turn, or after what a continued turn did already. What the session carries and what the rules remembered are read there.
    const from = !continued ? turnEntry.parent : (loaded.log.tip(scope.turn) ?? turnEntry.id);
    // Where the lead's work this run goes on with began in the session: the earlier run's, where it goes on with one; else this run's own start.
    this.#workFrom = resuming?.from ?? (!continued ? turnEntry.id : (from ?? turnEntry.id));
    this.#leadPoints = resuming !== undefined ? workPoints(afterBegin.log, scope.turn, this.#workFrom).points.length : 0;
    this.#sessionTurns = pathTurns(afterBegin.log, afterBegin.log.tip(scope.turn) ?? turnEntry.id).length;
    // The scratch files the session carries, as they stand on this turn's path, put in its own scratch (R-111): a swipe starts from its parent's (inherited automatically via Pi `fork: "asOf"` on `rph.cache`). A continue has its own already.
    if (!continued) await this.#carryIn(places, settings.sessions.carried);
    this.#progress = lines(progress);
    const answers = lines(toolNotices);
    this.#words = (name, fields) => answers?.line(name, fields);
    // A run that goes on with one that ended unfinished counts on from what the turn spent, with what more of its limits the request gives added to them.
    const { time: setTime, ...counted } = withMore(settings.turn, this.#resuming !== undefined ? req.resume?.more : undefined);
    // With no line to keep a silent turn alive, the chat application would end it after ten minutes of
    // silence: the turn's own time is held at the most the silence may be, and he is told by the trace
    // when the turn goes quiet (§10.7, READINGS R-124). Nothing is put in the file's place.
    const quiet = (this.#progress?.line("still", { elapsed: "0:00" }) ?? "").trim() === "";
    const kept = quiet ? Math.min(setTime ?? SILENCE_MOST_MS, SILENCE_MOST_MS) : undefined;
    const time = kept ?? setTime;
    this.#keep = new KeepAlive({
      sink: this.#sink,
      clock: env.clock,
      silenceMs: settings.silenceMs,
      still: (fields) => this.#progress?.line("still", fields),
      ...(kept !== undefined ? { missing: () => this.#trace.event(this.#lead, undefined, { kind: "progress_missing", time: kept }) } : {}),
      lined: () => this.#thinking?.lined(),
    });
    const shows = this.#keep.sink;
    // The agents' thinking goes to the chat as it is written, where the sink takes it, as the setting says whose; none once the reply has begun to go out.
    this.#thinking = shows.thinking === undefined ? undefined : new ThinkingFeed({ sink: { thinking: (piece) => shows.thinking?.(piece) }, shown: settings.thinking, lead: this.#lead.id, open: () => !this.#desk.released });
    this.#keep.start();
    this.#say("started");
    const day = await this.#c.usage.spend(scope.user);
    // Its limits count what its own agents spend and what the pieces tagged with it spend while its run is open; its own count, what it reports, its own agents' alone.
    this.#limits.hold(counted, new Budget("day", settings.day.tokens !== undefined ? { tokens: settings.day.tokens } : {}, undefined, { spent: day.all, ...weighed }), weighed);
    // Its time goes on from its earlier runs': a limit they spent already ends it at once.
    if (time !== undefined) {
      const left = time - (earlier?.ms ?? 0);
      if (left <= 0) this.#outOfTime(time);
      else this.#timer = env.clock.setTimeout(() => this.#outOfTime(time), left);
    }
    if (definition === undefined) return this.#outcome({ status: "failed", error: { code: "no-definition", agent: req.lead } });
    // The window `reply`: the lead its owner, its writers the definition its `writer:` names and every definition that holds `reply_edit`.
    const replyWriters = (await guidance.definitions()).filter((view) => !view.off && view.tools.includes("reply_edit")).map((view) => view.name);
    if (this.#c.replies) await this.#c.replies.change(scope, { by: this.#lead, run: this.run }, "make");
    else this.#draft.made(this.#lead, [...new Set([...(definition.writer !== undefined ? [definition.writer] : []), ...replyWriters])]);

    const session = this.#c.sessions.of(scope);
    // When the session's turn before this one began: the chat is in play where this one began within the cache's long lifetime of it, judged once the lead's model is known.
    const turnBefore = session.turnAt;
    const turnAt = env.clock.now();
    session.turnAt = turnAt;
    const facts = createFacts(env.facts, (_scope, agent) => this.#ownFacts(agent));
    this.#facts = facts;
    // The rules go on from what they remembered where this run starts in the session record, or at the turn it follows in the scene before, so a swipe starts where the attempt it replaces did, and a continue where its turn left off.
    const memory = await memoryAt(session, env, scope, afterBegin.log, from, req.parent);
    const watches = this.#c.watches;
    const rules = await guidance.ruleRun({
      facts,
      ...(watches !== undefined ? { fresh: (read) => watches.fresh(scope, read) } : {}),
      ...(settings.ruleWindow !== undefined ? { window: settings.ruleWindow } : {}),
      patternTime: settings.patternTime,
      // A rule's glob of tools matches a tool by a name it bore before that no tool of the run bears now, as the registry knows them.
      toolFormerly: (tool) => this.#registry?.formerly(tool) ?? [],
      // A pattern that ran out of time on a text counted as no match: the trace and the log say so.
      ranOut: (agent, rule, length) => {
        this.#trace.event(agent, this.#parents.get(agent.id), { kind: "rule_failed", rule: rule.rule, path: rule.path, why: "time", length });
        env.log.warn("A rule's pattern ran out of time on a text; that check counted as no match.", { turn: scope.turn, rule: rule.rule, path: rule.path, length });
      },
      // Whether a rule that interrupts stops the agent's call, by its connection's setting (`remind` reminds instead).
      stops: async (agent) => {
        const own = agent.id === this.#lead.id ? definition : await guidance.definition(agent.definition, this.#runOf(agent));
        // The lead and every agent it started, in the general run: the turn runs no standing session's piece.
        return interruptFor(settings, own === undefined ? { id: null, name: null } : (await this.#means(guidance, own.name)).connection) === "stop";
      },
      // An agent started by one of its own definition (a fork, an instance handed a piece) is its caller's work: the rules of a moment speak to the caller.
      instance: (agent) => agent.parent !== undefined && (agent.parent === this.#lead.id ? this.#lead.definition : this.#team?.definitionOf(agent.parent)) === agent.definition,
      command: this.#c.external.ruleCommands(scope.user, settings),
      commandFailed: (agent, rule, why) => {
        this.#trace.event(agent, this.#parents.get(agent.id), { kind: "rule_failed", rule: rule.rule, path: rule.path, why: "command", detail: why });
        env.log.warn("A rule's command could not answer; the rule did not fire.", { turn: scope.turn, rule: rule.rule, path: rule.path, why });
      },
      // A rule whose command waits to be switched on, or is off: the record says the rule would have asked, and by what name it is switched on.
      commandWaiting: (agent, rule, state) => this.#trace.event(agent, this.#parents.get(agent.id), { kind: "rule_waiting", rule: rule.rule, path: rule.path, thing: { kind: "rule-command", name: rule.rule, target: rule.command }, state }),
      ...(memory !== undefined ? { memory } : {}),
    });
    this.#rules = rules;
    for (const problem of rules.problems) env.log.warn("A rule cannot be used.", { path: problem.path, problem: problem.message });

    const texts = await ownTexts(guidance, this.#c.contractTools, !!this.#c.workTools);
    for (const [name, text] of texts) this.#doing.set(name, text.doing);
    // A `prompt:` name, given by `delegate` or a definition's `given:`, the lead's or a sub-agent's, read as the prompt tool reads it: `prompt:kind(lore)` as the lead keeps the lore.
    const slice = promptSlice(async () => this.#prompt, guidance, this.#reading());
    // Each slice of a kind by itself, for `at-hand:prompt:kind(<kind>)`.
    const slices = promptSlices(async () => this.#prompt, guidance, this.#reading());
    // The pictures for its reply, kept on its seat alone, given back to a run that goes on with the turn.
    if (this.#seat !== undefined) {
      this.#picturesKept = await turnPictures(this.#seat.seat, scope.session, scope.turn, this.#resuming !== undefined, env.log);
      this.#pictures = [...this.#picturesKept.pictures];
    }
    // One count of the agents the turn's runs start (`limits.turn.agents`), which its own team shares with the team of each piece tagged with it while its run is open, and one line of its own team's places (`limits.turn.agentsAtOnce`), beside the chat's line (`limits.chat.agentsAtOnce`).
    const standing = this.#c.standing;
    const shared = { ...this.#teamShared, places: new PlaceLine(settings.subAgents.agentsAtOnce) };
    const waitRelease = (): Promise<void> | undefined => this.#releaseRecorded;
    const standingView: StandingApi = new Proxy(standing, {
      get(target, prop, receiver) {
        if (prop === "say") {
          return async (input: Parameters<StandingApi["say"]>[0]) => {
            const pending = waitRelease();
            if (pending !== undefined) await pending;
            return target.say(input);
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const actor = this.#opened?.standing;
    const teamDeps: TeamDeps = {
      ...(actor && {
        key: actor.key, stretchWindows: { open: (agent, opened) => windows.open(agent, opened) },
        standingLead: { id: this.#lead.id, turn: {
          incarnation: actor.incarnation,
          current: selected => !!this.#leadRunner && selected.has(this.#leadRunner) && !this.#ended() &&
            [...this.#working].every(entry => selected.has(entry.runner)),
          stop: () => this.stop(),
        } },
      }),
      children: workChildren(this.#c.env),
      speech: stockSpeech(this.#c.hub), playerSpeech: localHubs.get(this.#c.hub)?.speech,
      evidence: stockRunner(this.#c.env, this.#c.evidence, () => this.#seat?.seat),
      cancelWork: this.#c.workTools?.cleanup(() => this.#seat?.seat),
      env: this.#env,
      ...(this.#c.watches !== undefined ? { watches: this.#c.watches } : {}),
      // A dropped agent's pictures do not go with the reply; their files stay.
      dropped: (agent) => this.#unsend(agent.id),
      trace: this.#trace,
      guidance,
      ids: () => this.#c.ids(),
      models: this.#c.models,
      means: (name, run) => this.#means(guidance, name, run),
      fallback: (definition) => this.#fallbackOf(guidance, definition).fallback,
      hold: (names) => this.#registry?.hold(names) ?? { tools: [], missing: [...names] },
      unregistered: (name, tools) => void this.#unregistered(name, tools, "Tools a sub-agent's definition lists are registered by nobody; it holds the rest."),
      gate: (agent, parent, _tools, own, options) => this.#agentRuns().gate(agent, parent, own, options),
      texts: (definition) => (definition === undefined ? this.#texts : this.#textsOf(definition)),
      rules: () => this.#rulesRun(),
      questions: () => this.#judges,
      budget: () => this.#budget,
      settings: () => this.#settings.subAgents,
      perCall: () => this.#settings.perCall,
      terms: (sampling) => callTerms(this.#settings, sampling, { ratios: this.#c.ratios, user: this.scope.user }),
      track: (entry) => this.#track(entry),
      gauge: (agent, limits) => this.#c.usage.gauge(scope, this.run, agent.id, limits.contextWindow?.tokens ?? 0, limits.maxTokens?.tokens ?? 0),
      progress: (name, fields, about) => this.#say(name, about === undefined ? fields : { ...fields, ...this.#named(about) }),
      keep: (agent, kind) => this.#keeper(agent, kind).keep,
      // Each agent the team makes is a session of its own; a standing session's stretch writes its own root's record.
      session: (agent, kind, by, laidAt, conversation) => this.#agentRuns().session(agent, kind, by, laidAt, conversation),
      laidAt: (session, standing) => this.#agentRuns().laidAt(session, standing),
      // Each sub-agent the lead starts by `delegate`, kept in the turn's folder by the call that started it: a run that goes on with the turn makes one a stop cut off again.
      delegated: (parent, started) => {
        if (parent.agent === this.#lead.id && places.turn !== undefined) this.#tell(env.files.write(scope, `${places.turn}${DELEGATED_FILE}`, { op: "append", text: `${JSON.stringify({ callId: parent.call, ...started })}\n` }, "harness"));
      },
      compacted: (agent, summary, facts) => this.#agentRuns().compacted(agent, summary, facts),
      compaction: () => this.#settings.compaction,
      atRunEnd: (agent, parent) => hooks.atRunEnd(scope, { agent, ...(parent !== undefined ? { parent } : {}) }),
      hooks,
      slice,
      slices,
      draft: (name) => this.#draftText(name),
      numbers: session.handles,
      end: (agent) => this.#agentRuns().end(agent),
      windows,
      // A fork of the lead starts from the lead's own work; a sub-agent's, the team keeps.
      runnerOf: (agent) => (agent.id === this.#lead.id ? this.#leadRunner : undefined),
      receiptTokens: () => this.#settings.taskReceiptTokens,
      answerReceiptTokens: () => this.#settings.answerReceiptTokens,
      reader: () => this.#settings.reader ?? undefined,
      readerSettings: () => readerSettingsOf(this.#settings),
      ...(standing.readerPlaces !== undefined ? { readerPlaces: (size: number) => standing.readerPlaces!(scope.user, scope.chat, size) } : {}),
      cache: () => ({ inPlay: this.#inPlay }),
      loops: this.#held().seat.teamLoops(this.scope.session),
      standing: standingView,
      sharedWindows,
      chatPlaces: () => standing.chatPlaces(scope.user, scope.chat, this.#settings.chat.agentsAtOnce),
      shared,
      cause: () => this.#cause,
      ...(this.#c.jobs.oweFor !== undefined ? { oweFor: (call, ctx) => this.#c.jobs.oweFor!(call, ctx) } : {}),
      registry: { all: () => this.#registry?.all() ?? [] },
      ...(this.#c.recordGeneralRun !== undefined ? { recordGeneralRun: this.#c.recordGeneralRun } : {}),
    };
    const team = new Team(teamDeps);
    this.#team = team;
    // The turn's run is the cause of every stretch its words wake, and tags every stretch that begins on words said under it: its trace, its stop, and what it lays in the writer that stands. Each stretch is a run of its own.
    const capture = actor && env.authority?.producer?.capture();
    if (actor && !capture) throw new Error("forbidden");
    this.#cause = standing.cause({ ids: { run: this.run, turn: scope.turn }, scope, trace: this.#trace, signal: this.#halt.signal, tags: true,
      ...(actor && capture && {
        places: teamDeps.chatPlaces,
        writer: key => this.#standingWriter?.key === key ? this.#standingWriter.writing?.delegate?.wake : undefined,
        lead: { key: actor.key, handle: this.#lead.id, enter: capture, team: {
          make: async input => {
            if (!this.#admission?.current() || input.session !== actor.session || input.loop.conversation !== actor.conversation ||
              input.handle !== this.#lead.id || input.definition !== this.#lead.definition || !input.fixed || this.#leadRunner)
              throw new Error("forbidden");
            return team.stretch(input);
          },
          over: () => team.over(),
        } },
      }),
      lay: (key, input) => this.#lay(key, input) });
    // His servers' tools are named clear of the names RPH's own and the host's hold; a name one of his tools bore before that no tool bears now finds that tool.
    // Code mode runs code: held only where the owner has switched it on for this user, as the turn starts.
    const scripts = this.#c.scripts !== undefined && (await codemodeAllowed(env.switches, scope.user)) ? this.#c.scripts : undefined;
    const [ownTools, hostTools] = [this.#ownTools(texts, team, guidance, scripts), await env.tools.all(scope)];
    const registry = new Registry(ownTools, hostTools, await this.#c.external.tools(guidance, settings, this.#words, [...ownTools, ...hostTools].map((tool) => tool.name)));
    this.#registry = registry;
    if (registry.shadowed.length > 0) this.#unheld("shadowed", req.lead, registry.shadowed, "Host tools that take the name of one of RPH's own are left out.");

    // The lead runs in its scenario (`#leadRun`): on its own connection, model and effort, held to its own limits, with its own sampling.
    const leadMeans = await this.#means(guidance, definition.name, this.#leadRun);
    this.#leadOn = {
      connection: leadMeans.connection.label,
      model: leadMeans.resolved.model.value ?? "",
      ...(leadMeans.resolved.effort.value !== null ? { effort: leadMeans.resolved.effort.value } : {}),
    };
    const { connection } = leadMeans;
    const judges = new Judges({
      env,
      trace: this.#trace,
      guidance,
      rules,
      ids: () => this.#c.ids(),
      models: this.#c.models,
      connections: this.#c.connections,
      settings,
      budget: this.#budget,
      // The Author's connection judges where neither the rule nor `rules.judge` names one: this turn's lead's (Appendix D.1).
      author: async () => connection,
      track: (entry) => this.#track(entry),
      late: (agent, judged) => this.#late(agent, judged),
      keep: (agent) => this.#agentRuns().keep(agent),
      loop: (agent) => this.#own(agent),
      // A classifier's spend on a question about what an agent wrote is kept with that agent's conversation, whenever it is answered; it stops with the turn.
      runner: (agent) => this.#runners.get(agent.id),
      signal: () => this.#halt.signal,
    });
    this.#judges = judges;
    if (this.#standingLead !== undefined) {
      return this.#playStandingLead(this.#standingLead, guidance, definition, contract, frame, briefing, places, leadMeans, afterBegin, scope);
    }
    // The block the session opened with: as memory holds it, or, after a restart or once the session is open again after a close, as its Pi session document keeps it. Made afresh, it is kept in `rph.session`.
    let opening = session.openings.get(req.lead) ?? keptOpening(afterBegin.log, req.lead);
    // Where a file or tool declaration it was made from changed since, weigh the changed share against `sessions.openingChangedShare`: past it (or at 0), remake the opening afresh and emit `guidance_changed`; otherwise keep the cached opening K and let Pi's prompt sections lay per-part updates after the briefing.
    this.#opensAt = ratioOn(callTerms(settings, undefined, { ratios: this.#c.ratios, user: this.scope.user }), connection.label);
    let openingUpdated = false;
    let currentLeadBlock: OpeningBlock | undefined;
    if (opening === undefined) {
      const opened = await leadOpening({ env: this.#env, scope, lead: this.#lead, guidance, definition, registry, settings, connection, ratio: this.#opensAt, contract: template(contract), slice, run: this.#leadRun });
      if (typeof opened === "string") return this.#outcome({ status: "failed", error: { code: opened, agent: req.lead } });
      opening = opened;
      await this.#c.sessionStore.recordOpening(this.#seat.seat, scope, req.lead, opening as unknown as JsonObject);
    } else {
      const [nowTools, sameToolsBlock] = await Promise.all([
        worded(filterPermittedTools(registry.hold(definition.tools).tools, definition, { registry, played: this.#lead.plays !== undefined }), guidance.as(definition.name)),
        this.#leadBlock(guidance, definition, template(contract), opening),
      ]);
      const nowOwn = await ownFolderOf(this.#env.files, this.scope, this.#lead, nowTools);
      const nowBlock = await openingOf({
        guidance,
        agent: req.lead,
        definition,
        tools: nowTools,
        ratio: this.#opensAt,
        isTool: (name) => registry.has(name),
        skills: definition.skills,
        ...(contract !== undefined ? { contract: { part: template(contract)!, form: opening.form } } : {}),
        ...(nowOwn !== undefined ? { own: nowOwn } : {}),
        run: this.#leadRun,
      });
      const measured = openingChangedShare(opening, nowBlock, nowTools.map(toToolDeclaration), this.#opensAt);
      const sameChange = guidanceChange(opening, sameToolsBlock);
      // An RPH own tool revoked by a server switch (such as code mode switched off) remakes the opening at once so its declaration does not linger behind the cache share.
      const keptDeclared = opening.declared;
      const ownToolRevoked = opening.snapshot.parts.some((p) => p.part.startsWith("tools/") && Object.hasOwn(keptDeclared, p.part.slice("tools/".length)) && !registry.has(p.part.slice("tools/".length)));
      if (ownToolRevoked || shouldRemakeOpening(settings.sessions.openingChangedShare, measured)) {
        const opened = await leadOpening({ env: this.#env, scope, lead: this.#lead, guidance, definition, registry, settings, connection, ratio: this.#opensAt, contract: template(contract), slice, run: this.#leadRun });
        if (typeof opened === "string") return this.#outcome({ status: "failed", error: { code: opened, agent: req.lead } });
        opening = opened;
        await this.#c.sessionStore.recordOpening(this.#seat.seat, scope, req.lead, opening as unknown as JsonObject);
        this.#guidanceChanged = guidanceChangedLine(sameChange ?? { changed: [definition.source.path], off: [] }, lines(notices));
      } else if (sameChange !== undefined || (opening.workflows ?? "") !== sameToolsBlock.workflows) {
        openingUpdated = true;
        currentLeadBlock = sameToolsBlock;
      }
    }
    session.openings.set(req.lead, opening);
    this.#opening = opening;
    this.#texts = await this.#textsOf(req.lead);

    let model: AgentModel;
    let leadOn: Connection = connection;
    try {
      // A run that goes on on another connection, model or effort makes its lead's calls there for the rest of the run.
      const on = this.#resuming !== undefined ? req.resume : undefined;
      const leadConnection = on !== undefined && on.connection !== undefined ? (await this.#means(guidance, definition.name, { connection: on.connection })).connection : connection;
      leadOn = leadConnection;
      model = await this.#c.models.agentModel({ ...leadConnection.choice, ...(on?.model !== undefined ? { model: on.model } : {}), ...(on?.effort !== undefined ? { effort: on.effort } : {}) });
    } catch (error) {
      return this.#outcome({ status: "failed", error: { code: "failed", detail: errorWords(error) } });
    }
    this.#c.usage.gauge(scope, this.run, this.#lead.id, model.limits.contextWindow?.tokens ?? 0, model.limits.maxTokens?.tokens ?? 0);
    this.#leadOn = { connection: leadOn.label, model: model.model.id, ...(model.asked !== undefined ? { effort: model.asked } : {}) };
    this.#inPlay = turnBefore !== undefined && model.cacheLong !== undefined && turnAt - turnBefore <= model.cacheLong;
    // The tools as the block declared them when it was made, each as it was declared then: one the host has withdrawn since stays declared and answers that it is gone (§6.8).
    await this.#unregistered(
      req.lead,
      definition.tools.filter((name) => !Object.hasOwn(opening.declared, name) && !registry.has(name)),
      "Tools the lead's definition lists are registered by nobody; it holds the rest.",
    );
    const held = registry.opened(opening.tools, opening.declared, async (tool) => answer(this.#words("withdrawn", { tool }), true));
    this.#unheld("withdrawn", req.lead, held.withdrawn, "Tools the lead's session declared as it opened are no longer offered by the host; each answers that it is gone.");
    const leadCanUse = (tool: { name: string; family: string; right?: string }): boolean => canUseTool(definition, tool, { registry, played: this.#lead.plays !== undefined });
    const leadReachable = reachableName(held.tools, opening.outOfReach, (name) => this.#registry?.hold([name]).tools[0], opening.states, leadCanUse);
    const leadReachesWindow = held.tools.some((tool) => tool.name === "window") || leadReachable("window");
    const declared = gateToolSchemas(held.tools, { reachesWindow: leadReachesWindow, isReader: false });
    // Every count of the lead's is made at the ratio its connection's own reports show, else the user's `tokens.charsPerToken`: its tool list's size the first.
    const leadTerms = callTerms(settings, leadMeans.sampling, { ratios: this.#c.ratios, user: this.scope.user });
    // Once its runner counts it, at the connection its calls go on now (`RunTrace.ratioOf`).
    const leadRatio = (): number => this.#trace.ratioOf(this.#lead.id) ?? ratioOn(leadTerms, leadOn.label);
    this.#leadRatio = leadRatio;
    const listSize = { tokens: tokensOf(JSON.stringify(declared.map((tool) => ({ name: tool.name, description: tool.description, parameters: tool.parameters }))), leadRatio()), most: settings.fixedTokens };

    const due = await rules.turnStart(this.#lead);
    for (const fired of due) if (fired.carried !== true) this.#trace.event(this.#lead, undefined, { kind: "rule_fired", firing: { ...fired.firing, agent: this.#lead, action: "briefing" } });
    // His turn-start hooks, before the lead's first call (§5.4): what they add goes into the briefing; a block ends the turn with the hook's reason.
    const started = await hooks.run("turn-start", { scope: scopeJson(scope), turn: { kind: req.kind, lead: req.lead }, agent: agentJson(this.#lead) }, { agent: this.#lead });
    if (started.blocked !== undefined) return this.#outcome({ status: "failed", error: { code: "hook", hook: started.blocked.hook, detail: started.blocked.reason } });
    this.#hooked = joined(started.added);
    // A request that carries no prompt (a run asked for to settle a turn's records, say) leaves the prompt's record as it was: nothing of it is compared, kept or saved, no view of it is written over the turn's, and its prompt tools find none.
    if (req.prompt.length > 0) {
      // The turn it follows may have been played in the chat this one was branched from: its prompt is compared with that turn's there.
      const parentChat = req.parent === undefined || req.parent === null ? undefined : afterBegin.log.turn(req.parent)?.played?.chat;
      const { prompt, located } = await promptTurn({ env, scope, messages: req.prompt, parent: req.parent, ...(parentChat !== undefined && parentChat !== scope.chat ? { parentChat } : {}), by: this.#lead, sceneMap: this.#sceneMap() });
      this.#prompt = prompt;
      this.#notices = located.notices.length;
      // Where nothing of it is shared with a turn before (a session's first turn, a prompt changed from its start), the mark at the front goes at the end of its own prompt, so that the turn after it reads all of it from the cache.
      // A prefilled start the prompt ends with is no history: the next turn's prompt has the reply in its place.
      const front = frontTexts(prompt, located.front);
      const own = req.prefill !== undefined && req.prompt.at(-1)?.role === "assistant" ? prompt.texts.slice(0, -1) : prompt.texts;
      this.#front = front.length > 0 ? front : frontTexts(prompt, { length: own.reduce((chars, text) => chars + text.length, 0) });
      if (located.notices.length > 0) this.#trace.event(this.#lead, undefined, { kind: "prompt_notices", notices: located.notices });
      // The views are written alongside the lead's run, not before its first call; a read of one waits for its write, and the turn's end for them all.
      if (places.turn !== undefined) {
        const views = promptViews(prompt, guidance, this.#lead, req.leftOut ?? []);
        this.#viewTexts = views;
        this.#views = writeViews(env.files, scope, places.turn, views, env.log);
        this.#tell(this.#views.done);
      }
    }

    const at = env.clock.now();
    // Its gate lays a large answer as its door's line, naming only the tools it holds or reaches.
    const ratio = leadRatio();
    const leadGate = this.#agentRuns().gate(this.#lead, undefined, ownOf(leadRatio, declared, leadReachable, (name) => this.#registry?.hold([name]).tools[0], (name) => leavesOf(guidance.as(this.#lead.definition), name)));
    const messages: Message[] = [];
    // What the run is handed, by name, as its start record names it: only what its requests hold; and each with its size and who chose it, its opening block's items first.
    const handed: string[] = [];
    const sent: SentItem[] = (opening.items ?? []).map(({ name, chars }) => ({ name, tokens: charsTokens(chars, ratio), from: "opening" }));
    // The prompt's messages by their places in it, for each request's parts.
    const promptAt = new Map<Message, number>();
    // A request that carries no prompt (a run that writes nothing into the chat) is given no frame introducing one.
    if (opening.given.some((ref) => ref.startsWith("prompt:*")) && req.prompt.length > 0) {
      const framing = joined([template(frame)?.render().text ?? ""]);
      if (framing !== "") messages.push(placed(systemMessage(framing, at), "frame"));
      const converted = promptMessages(req.prompt, model.model, at, this.#roleMark);
      const prompt = { ...converted, messages: await this.#fitPictures(converted.messages, model.model) };
      this.#picturesLeft(this.#lead, undefined, prompt.pictures);
      prompt.messages.forEach((message, index) => promptAt.set(message, index));
      messages.push(...prompt.messages.map((message) => placed(message, "prompt")));
      const refs = opening.given.filter((ref) => ref.startsWith("prompt:*"));
      handed.push(...refs);
      const tokens = promptTokens(prompt.messages, ratio, settings.tokens.pictureTokens);
      sent.push(...refs.map((name) => ({ name, tokens, from: "definition" as const })));
    }
    // What the session carries, from where this run's work starts: fixed for the turn, after the prompt, so it never moves the cached front (§10.2).
    const layout = template(carried);
    const record = layout?.header["record"];
    // How much of each call's answer is carried into later turns: the user's `sessions.carriedResultTokens`, none for the whole, counted at the lead's ratio. The message it is carried in follows the turn's prompt, which is new each turn, so a cut that moves with the ratio moves nothing the provider's cache holds.
    const results = { charsPerToken: ratio, ...(settings.sessions.carriedResult !== null ? { resultTokens: settings.sessions.carriedResult } : {}) };
    const carry: CarriedInput = { carry: req.carry, tree: afterBegin.log, from, scope, files: env.files, log: env.log, results, ...(typeof record === "string" ? { record } : {}) };
    let carryMessage: Message | undefined;
    let carriedNow: Fields | undefined;
    if (opening.given.includes("session:carry") && layout !== undefined) {
      carriedNow = await carriedFields(carry);
      const text = carriedNow === undefined ? "" : joined([layout.render(carriedNow).text]);
      if (text !== "") {
        carryMessage = placed(systemMessage(text, at), "session:carry");
        messages.push(carryMessage);
        handed.push("session:carry");
        sent.push({ name: "session:carry", tokens: tokensOf(text, ratio), from: "definition" });
      }
    }
    let briefingMessage: Message | undefined;
    if (opening.given.includes("briefing")) {
      const text = await this.#briefing(guidance, definition, template(contract), template(briefing), opening, due.map((fired) => fired.text), places);
      if (text !== undefined) {
        const briefed = joined([text]);
        briefingMessage = placed(systemMessage(briefed, at), "briefing");
        messages.push(briefingMessage);
        handed.push("briefing");
        sent.push({ name: "briefing", tokens: tokensOf(briefed, ratio), from: "definition" });
      }
    }
    // Every other name the lead is given, found as a sub-agent's is, and each file pinned for it, read
    // whole now, at each run's start (R-174): after the briefing, outside the cached front.
    const wanted: Wanted[] = [...opening.given.filter((ref) => !ref.startsWith("prompt:*") && ref !== "session:carry" && ref !== "briefing").map((ref) => ({ ref, from: "definition" as const })), ...(await pinsOf(guidance, req.lead, env.log, this.#leadRun))];
    let givenFound: readonly HandedText[] = [];
    let givenMessage: Message | undefined;
    if (wanted.length > 0) {
      // Given at hand where the lead holds `window`; a slice of the prompt it holds already is that thing, and is not laid again.
      const atHand = opening.tools.includes("window") ? { slices, holds: (thing: string) => promptAt.size > 0 && (this.#prompt?.slices.some((one) => `prompt:${one.marker}` === thing) ?? false) } : undefined;
      const given = await this.#given(guidance, this.#lead, wanted, slice, atHand);
      if (given.text !== "") {
        givenMessage = placed(systemMessage(given.text, at), wanted.map((item) => item.ref).join(", "));
        messages.push(givenMessage);
      }
      handed.push(...given.handed);
      givenFound = given.found;
      sent.push(...sentOf(given.found, wanted, ratio));
    }
    // The lore that activated, as the lead reads it (series 1.2's plan, its section 6.2): each entry's
    // text is kept in the session's cache, after the briefing listed the cache as it stood (one whose
    // text stands there is not written again), and the lead's window names each entry where the
    // prompt it is given holds its text: as the host says the prompt carries it (`carried`), else as
    // it is read.
    const activated = this.#prompt?.facts.activated ?? [];
    const byId = await this.#activate(activated.map((entry) => entry.id));
    const lore: LoreText[] = [];
    if (promptAt.size > 0) {
      const seen = new Set<string>();
      for (const entry of activated) {
        if (seen.has(entry.id)) continue;
        seen.add(entry.id);
        const variants = byId.get(entry.id);
        if (!variants) continue;
        // A carried passage belongs to the activation. Never assign it to an arbitrary member's reading.
        if (variants.length > 1 && entry.carried !== undefined) {
          lore.push({ id: entry.id, title: entry.title, carried: entry.carried });
          continue;
        }
        for (const whole of variants) lore.push({ id: entry.id, title: whole.title, text: whole.text, ...(entry.carried !== undefined ? { carried: entry.carried } : {}), ...(whole.gist !== undefined ? { gist: whole.gist } : {}) });
      }
    }
    // The lead's window (series 1.2's plan, its section 7.2): what it holds, by name, each lore entry
    // among it; and what the host asked the turn to start with let go (`letGo`), put in place before
    // its first call. A run that goes on with one that ended unfinished opens it as that run left it,
    // or as it stood at the point the run goes back to, as the session's conversation kept it (its kept file, where its seat is in memory): what
    // was let go stays let go. Each change is kept at the point of the lead's work it was made at, for
    // a later run that goes back there.
    const upTo = req.resume?.from;
    const resumedOn = resuming !== undefined ? this.#held().seat : undefined;
    const keptBefore = resumedOn !== undefined ? await resumedOn.windowKept(begun.conversationId, upTo, this.#waits(resumedOn)) : undefined;
    const leadWindow = await windows.open(this.#lead, {
      session: scope.session,
      ratio: leadRatio,
      rescue: rescueOf(leadGate, this.#lead),
      ...(this.#held().seat.kept ? {} : { files: true }),
      ...(resuming !== undefined ? { again: true, ...(upTo !== undefined ? { upTo } : {}), ...(keptBefore !== undefined ? { kept: keptBefore } : {}) } : {}),
      point: () => this.#leadPoints,
      placed: leadPlaced({
        ...(this.#prompt !== undefined && promptAt.size > 0 ? { prompt: { turn: this.#prompt, at: promptAt, lore } } : {}),
        ...(carryMessage !== undefined ? { carry: carryMessage } : {}),
        ...(briefingMessage !== undefined ? { briefing: { message: briefingMessage, blocks: req.briefing } } : {}),
        ...(givenMessage !== undefined ? { given: { message: givenMessage, found: givenFound } } : {}),
      }),
    });
    // The parts of a draft read back from the turn's folder go by `reply:<part>` again, each naming the thing of the lead's work that held it whole.
    for (const part of this.#draft?.parts() ?? []) if (part.held !== undefined) this.#nameIn(this.#lead.id, part.name, part.held.thing, part.held.edits);
    // What it is given at hand is a line in its given part from the first.
    if (givenMessage !== undefined) {
      const laid = await leadWindow.lay(givenMessage);
      if (laid !== givenMessage) messages.splice(messages.indexOf(givenMessage), 1, laid);
    }
    if (req.letGo !== undefined && req.letGo.length > 0) messages.splice(0, messages.length, ...(await leadWindow.start(req.letGo, messages)));
    // Compaction at the point before each of the lead's requests (§11): the session's earlier turns
    // first, then the run's own older calls. It is asked here first, before the first call, for the
    // reasons only a run's start has too (the host asked, the records fold), so what the Author is told
    // (`briefing.md`) is what is sent.
    let carrying = carry;
    const earlierPlan = () => {
      const log = this.#loaded?.log ?? afterBegin.log;
      const current = log.turn(scope.turn);
      return current === undefined || carrying.carry === "nothing" ? undefined : compactionAt(log, carrying.from, current, settings.compaction.keepTurns, carrying.compacted);
    };
    const earlierTurns: EarlierTurns | undefined =
      carryMessage === undefined || carriedNow === undefined || layout === undefined
        ? undefined
        : {
            starting: () => ((this.#loaded?.log ?? afterBegin.log).asked !== undefined ? "asked" : recordsTokens(carriedNow, leadRatio()) > settings.compaction.recordsTokens ? "fold" : undefined),
            // Earlier turns are left to summarize while the lead carries what the session carries as itself: one it let go stays let go.
            left: () => leadWindow.carried("carry") !== undefined && earlierPlan() !== undefined,
            compact: async (summarize, facts) => {
              const log = this.#loaded?.log ?? afterBegin.log;
              const current = log.turn(scope.turn);
              const plan = earlierPlan();
              const replaces = leadWindow.carried("carry");
              if (current === undefined || plan === undefined || replaces === undefined) return undefined;
              const material = await compactionMaterial(carrying, plan.turns);
              const summary = await summarize((before, turns) => materialFields(carrying.carry, before, turns), material.summary, material.turns);
              if (summary === undefined || this.#ended()) return undefined;
              // What the turn carries from here, laid out first so the entry keeps the request's size after it: a second compaction in the turn starts after this one.
              const was = joined([layout.render(carriedNow ?? {}).text]);
              const pendingCompacted = { type: "compacted" as const, id: "", parent: null, at: env.clock.now(), turn: scope.turn, summary, kept: plan.kept ?? current.id, turns: plan.turns.map((turn) => turn.entry.turn), reason: facts.reason, before: facts.before };
              const fields = (await carriedFields({ ...carrying, compacted: pendingCompacted })) ?? {};
              const now = joined([layout.render(fields).text]);
              const compacted = await this.#c.sessionStore.recordTurnsCompaction(this.#held().seat, scope, begun.conversationId, {
                summary,
                kept: plan.kept ?? current.id,
                turns: plan.turns.map((turn) => turn.entry.turn),
                ...(facts.reason !== undefined ? { reason: facts.reason } : {}),
                ...(facts.before !== undefined ? { before: facts.before } : {}),
                after: facts.before - tokensOf(was, ratio) + tokensOf(now, ratio),
              });
              this.#loaded = await this.#c.sessionStore.read(scope, { seat: this.#held().seat, conversationId: begun.conversationId });
              carrying = { ...carrying, tree: this.#loaded.log, compacted };
              carriedNow = fields;
              return { replaces, message: placed(systemMessage(now, env.clock.now()), "session:carry"), keptTurns: plan.keptTurns };
            },
          };
    const track = (entry: { runner: AgentRunner; work: Work }): (() => void) => this.#track(entry);
    const compactor = new RunCompactor({
      agent: this.#lead,
      trace: this.#trace,
      model,
      connection: connection.label,
      session: scope.session,
      terms: leadTerms,
      texts: this.#texts,
      budget: this.#budget,
      settings: settings.compaction,
      parts: async () => ({ compaction: template(await guidance.part("compaction")), carried: layout }),
      ids: () => this.#c.ids(),
      log: env.log,
      ended: (session) => this.#c.models.ended?.(scope.user, session),
      keep: (agent) => this.#keeper(agent).keep,
      loop: (agent) => this.#own(agent),
      track,
      stopped: () => this.#ended(),
      before: (ctx) => saveBeforeCompaction(ctx, { options: leadOptions, rules, saveCalls: settings.compaction.saveCalls, ...this.#keeper(this.#lead, "save"), loop: (agent) => this.#own(agent), track, stopped: () => this.#ended(), given: handed, sent }),
      ...(earlierTurns !== undefined ? { earlier: earlierTurns } : {}),
      // A summary of the lead's own older calls is kept in Pi's `pi.compaction` and indexed in `rph.session` (`4.86` Commit 8).
      written: (summary, facts) => {
        this.#leadPoints = 0;
        if (this.#seat !== undefined && !this.#left) {
          this.#tell(
            this.#c.sessionStore.recordRunCompaction(this.#seat.seat, scope, scope.turn, {
              ...facts,
              summary,
              kept: begun.turnId,
              conversationId: begun.conversationId as number,
            }),
          );
        }
      },
      hooks,
    });
    const streamRules = rules.stream(this.#lead);
    const holdBack = heldSentences(streamRules, settings.heldSentences);
    const second = this.#words("second_reply");
    const tagged = opening.form === "tags" && opening.tags !== undefined;
    const check = await this.#releaseCheck(this.#lead, tagged ? "tags" : "message");
    const made: TextChannel =
      opening.form === "tags" && opening.tags !== undefined
        ? new TagReply({
            tags: opening.tags,
            sink: this.#keep.sink,
            heldSentences: holdBack,
            tailSentences: settings.tailSentences,
            claim: () => this.#desk.claim("tags"),
            ...(second !== undefined ? { second } : {}),
            onBegin: () => this.#say("writing"),
            onIntentBegan: () => this.#trace.event(this.#lead, undefined, { kind: "intent_began" }),
            onIntent: (text) => this.#intent(text),
            onReleased: (text) => this.#release(text, "tags", this.#lead),
            ...(check !== undefined ? { beforeRelease: check } : {}),
          })
        : new MessageReply({
            sink: this.#keep.sink,
            stream: opening.stream,
            heldSentences: holdBack,
            tailSentences: settings.tailSentences,
            claim: () => this.#desk.claim("message"),
            onBegin: () => this.#say("writing"),
            onReleased: (text) => this.#release(text, "message", this.#lead),
            ...(check !== undefined ? { beforeRelease: check } : {}),
          });
    // A lead whose seat keeps nothing (in memory) keeps the thinking of each of its messages in the turn's folder, for a run that goes on with the turn to put back.
    this.#thoughts = this.#seat?.seat.kept !== true && places.turn !== undefined ? `${places.turn}${THINKING_FILE}` : undefined;
    const channel = this.#thoughts === undefined ? made : endsWatched(made, (message) => (this.#thought = message.content.filter((part): part is ThinkingContent => part.type === "thinking")));
    this.#channels.push(channel);
    // Each file pinned for the lead, handed again before its next request where it changed (4.103): read as it was at the start, laid by the given part after its work so far, in the place of the copy before it in its window.
    const watching = this.#c.watches;
    const handedAgain =
      watching === undefined
        ? undefined
        : pinsAgain({
            watches: watching,
            scope,
            handed: givenFound,
            pins: wanted.filter((item) => item.from === "pin").map((item) => item.ref),
            find: async (names) => await this.#given(guidance, this.#lead, names.map((ref) => ({ ref, from: "again" as const })), slice),
            lay: async (again) => layAgain(again, template(await guidance.part(GIVEN_PART)), leadWindow, env.clock.now()),
          });
    const initialLeadBlock = currentLeadBlock;
    let firstOpeningCheck = true;
    const checkLeadOpening = async () => {
      const fresh = loadGuidance(env.files, scope);
      const [curDef, curContract, curNotices] = await Promise.all([fresh.definition(req.lead), fresh.as(req.lead).part("reply-contract"), fresh.as(req.lead).part("notices")]);
      const curBlock = await this.#leadBlock(fresh, curDef ?? definition, template(curContract), opening);
      return { sections: desiredSections(opening, curBlock), ...(curNotices !== undefined ? { notices: curNotices } : {}) };
    };
    const keptLeadOpening = watching === undefined ? checkLeadOpening : watching.fresh(scope, checkLeadOpening);
    const leadOpeningConfig = {
      first: true,
      baseline: openingSectionsOf(opening),
      ...(notices !== undefined ? { notices } : {}),
      ...(openingUpdated ? { checkFirst: true } : {}),
      current: async () => {
        if (firstOpeningCheck && initialLeadBlock !== undefined) {
          firstOpeningCheck = false;
          return { sections: desiredSections(opening, initialLeadBlock), ...(notices !== undefined ? { notices } : {}) };
        }
        firstOpeningCheck = false;
        return keptLeadOpening();
      },
    };
    const leadOptions: Omit<RunnerOptions, "loop"> = {
      ...(handedAgain !== undefined ? { again: handedAgain } : {}),
      agent: this.#lead,
      trace: this.#trace,
      model: model.model,
      streamFn: model.streamFn,
      ...(model.next !== undefined ? { next: model.next } : {}),
      connection: leadOn.label,
      session: scope.session,
      thinkingLevel: model.thinkingLevel,
      ...(model.asked !== undefined ? { effortSet: model.asked } : {}),
      terms: leadTerms,
      opening: leadOpeningConfig,
      context: messages,
      tools: declared,
      // A tool it does not hold, but reaches through `tool_use`, is answered so when it calls it by name.
      reachable: leadReachable,
      texts: this.#texts,
      settings: () => (settings.leadSampling === "preset" && req.presetSampling !== undefined ? { sampling: req.presetSampling } : undefined),
      limits: leadMeans.limits,
      turn: this.#budget,
      stream: streamRules,
      runEnd: rules.runEnd,
      afterMessage: rules.afterMessage,
      runStart: rules.runStart,
      questions: judges,
      gate: leadGate,
      channel,
      ...this.#keeper(this.#lead),
      ...this.#fallbackOf(guidance, definition),
      listSize,
      // His run-end hooks, once a stretch, at the moment its work would end.
      atRunEnd: () => hooks.atRunEnd(scope, { agent: this.#lead }),
      operation: "lead",
      // Its session is read again at the next turn, whether or not it holds a tool.
      readAgain: true,
      reader: (ctx, question, sources) => team.reader(question, sources, ctx),
      cache: () => ({ inPlay: this.#inPlay, ...(this.#front.length > 0 ? { front: this.#front } : {}) }),
      // Its requests by part: the prompt by the kinds of its slices, the briefing by the host's blocks, each item given by name; a message its window changed by what it still holds.
      describe: windowed(leadWindow, partsOf({ prompt: { at: promptAt, turn: this.#prompt }, briefing: req.briefing, given: givenFound })),
      doorSaid: (entries, part, timestamp) => doorInboxEntries({ entries, inboxPart: part, gate: leadGate, window: leadWindow, holds: declared.some((tool) => tool.name === "window"), laidAt: ratio, timestamp, onlyIfDoored: true }),
    };
    // Window changes and rescue at the point before each request; Pi Durable handles run compaction (`4.86`).
    const modelWindow = model.limits.contextWindow?.tokens;
    const point = leadWindow.point({ ...(modelWindow !== undefined ? { window: modelWindow } : {}), reserve: settings.compaction.reserveTokens });
    if (earlierTurns?.left() === true) {
      const tokens = tokensOf(opening.text, ratio) + tokensOf(JSON.stringify(declared.map(({ name, description, parameters }) => ({ name, description, parameters }))), ratio) + promptTokens(messages, ratio, settings.tokens.pictureTokens);
      const compacted = await compactor.compactStart({ messages, tokens, ...(modelWindow !== undefined ? { window: modelWindow } : {}), signal: new AbortController().signal });
      if (compacted !== undefined) {
        const at = messages.indexOf(compacted.replaces);
        if (at >= 0) {
          messages[at] = compacted.message;
          leadWindow.replaceFixed(compacted.replaces, compacted.message);
        }
      }
    }
    // What the Author was told, as sent: what the session carried into the turn and the briefing (§5.3 l.489).
    if (places.turn !== undefined) await this.#writeBriefing(places.turn, sentMessages(messages));

    // On the session's seat the lead's work is on `begun.conversationId` (continued when parent is tip, forked via Pi when swiping/branching); a run that goes on with one that ended unfinished starts from that run's work.
    const { seat } = this.#held();
    const conversation = begun.conversationId;
    this.#conversation = conversation;
    let loop: WorkMaker;
    let first: Message[] = [];
    if (resuming === undefined || req.resume === undefined) {
      // A run of the session's last turn that a restart left parked is let go first, its work kept: this turn does not go on with it.
      if (await seat.endParked(conversation, this.#waits(seat))) env.log.info("A run left parked by a restart was ended: a new turn of its session began, and its work so far is kept.", { session: scope.session, turn: scope.turn });
      await flushTurnDead(this.#c.sessionStore, seat, seat.takeTurnDead());
      loop = await seat.loop(conversation, { fresh: true }, this.#waits(seat), this.#about());
    } else ({ loop, messages: first } = await this.#goingOn(resuming, req.resume, { seat, conversation, log: afterBegin.log, model: model.model, notices: lines(notices), connection: leadOn.label, channel }));
    const inboxPart = await guidance.part(INBOX_PART);
    // Check before `new AgentRunner(...)` resolves `Seat.#made` and unblocks any waking parked `listen` task.
    const parkedListen = resuming !== undefined && (await seat.hasLiveTool(conversation, "listen", seat.own));
    const runner = new AgentRunner({
      ...leadOptions,
      evidence: teamDeps.evidence?.(leadOptions, loop),
      point,
      compaction: compactor,
      loop,
      resumeParked: team.parkedRunner(conversation),
      cancelParked: team.parkCleanup(leadOptions, loop),
      ...(inboxPart !== undefined ? { inboxPart } : {}),
    });
    const enrolled = runnerControls(this.#trace, {
      runner, model, connection: leadOn,
      turn: {
        current: selected => this.#leadRunner === runner && !this.#ended() &&
          [...this.#working].every(entry => selected.has(entry.runner)),
        stop: () => this.stop(),
      },
    });
    if (enrolled) await enrolled;
    this.#leadRunner = runner;
    // While its run works the lead is the session `<its definition>`: words said to it while no run of it worked are laid out in its first request (`.prompts/inbox.md`).
    const asLead = this.#cause === undefined ? undefined : this.#c.standing.lead(scope, this.#lead, runner, this.#cause, conversation);
    let outcome: AgentOutcome | undefined;
    try {
      if (!this.#ended()) {
        const heard = parkedListen ? [] : ((await asLead?.waiting()) ?? []);
        if (heard.length > 0) {
          const waitedMessage = await doorInboxEntries({
            entries: heard.map(heardEntry),
            inboxPart,
            gate: leadGate,
            window: leadWindow,
            holds: declared.some((tool) => tool.name === "window"),
            laidAt: ratio,
            timestamp: env.clock.now(),
          });
          if (waitedMessage !== undefined) first = [...first, waitedMessage];
        }
        const work = runner.start({ messages: first }, { given: handed, sent, ...(resuming !== undefined ? { resumed: true } : {}) });
        const entry = { runner, work };
        this.#track(entry);
        outcome = await work.done;
        this.#working.delete(entry);
      }
    } finally {
      asLead?.end();
    }
    // Nothing more started: the turn was stopped, or its own time ran out on the way (during a compaction, say), and it ends at that limit.
    if (outcome === undefined) return this.#timeUp !== undefined ? this.#outcome({ status: "limit", limit: this.#timeUp }) : this.#outcome({ status: "stopped" });
    // What the rules remembered is kept once every judgment still running has come in: through the host's store, and in memory only for the turns a later turn can still follow.
    await judges.settled();
    const finalLog = this.#loaded?.log ?? afterBegin.log;
    await keepMemory(session, env, scope, rules.memory(), new Set(pathTurns(finalLog, finalLog.tip(scope.turn) ?? null).map((turn) => turn.entry.turn)));
    return this.#outcomeOf(outcome);
  }

  /**
   * Runs a turn whose lead definition stands (`standing: true`, 4.45 (a)): wakes a piece of the lead's
   * standing session on the chat's seat, laid with the turn's prompt, briefing, reply form and channel,
   * and returns as soon as the reply is released (`4.45 (b)`), while the piece runs on to its close.
   */
  async #playStandingLead(
    lead: StandingLead,
    guidance: Guidance,
    definition: AgentDefinition,
    contract: PromptPart | undefined,
    frame: PromptPart | undefined,
    briefing: PromptPart | undefined,
    places: Places,
    leadMeans: RunMeans,
    loaded: LoadedSession,
    scope: Scope & { turn: string },
  ): Promise<RunOutcome> {
    const { env } = this.#c;
    const req = this.#req;
    const contractPart = template(contract);
    const { form, stream } = formFor(this.#settings, leadMeans.connection);
    const tags = contractPart === undefined ? undefined : tagsOf(contractPart.header);
    if (form === "tags" && tags === undefined) return this.#outcome({ status: "failed", error: { code: "no-tags", agent: req.lead } });
    const intentFile = contractPart === undefined ? undefined : typeof contractPart.header["intent_file"] === "string" && contractPart.header["intent_file"] !== "" ? contractPart.header["intent_file"] : undefined;
    lead.form = form;
    lead.stream = stream;
    if (tags !== undefined) lead.tags = tags;
    if (intentFile !== undefined) lead.intentFile = intentFile;
    if (contractPart !== undefined) lead.contractPart = contractPart;
    lead.frameText = joined([template(frame)?.render().text ?? ""]);
    this.#opensAt = ratioOn(callTerms(this.#settings, undefined, { ratios: this.#c.ratios, user: this.scope.user }), leadMeans.connection.label);

    const rules = this.#rulesRun();
    const hooks = this.#hooks!;
    const due = await rules.turnStart(this.#lead);
    lead.due = due;
    const started = await hooks.run("turn-start", { scope: scopeJson(scope), turn: { kind: req.kind, lead: req.lead }, agent: agentJson(this.#lead) }, { agent: this.#lead });
    if (started.blocked !== undefined) return this.#outcome({ status: "failed", error: { code: "hook", hook: started.blocked.hook, detail: started.blocked.reason } });
    this.#hooked = joined(started.added);

    if (req.prompt.length > 0) {
      const parentChat = req.parent === undefined || req.parent === null ? undefined : loaded.log.turn(req.parent)?.played?.chat;
      const { prompt, located } = await promptTurn({ env, scope, messages: req.prompt, parent: req.parent, ...(parentChat !== undefined && parentChat !== scope.chat ? { parentChat } : {}), by: this.#lead, sceneMap: this.#sceneMap() });
      this.#prompt = prompt;
      this.#notices = located.notices.length;
      const front = frontTexts(prompt, located.front);
      const own = req.prefill !== undefined && req.prompt.at(-1)?.role === "assistant" ? prompt.texts.slice(0, -1) : prompt.texts;
      this.#front = front.length > 0 ? front : frontTexts(prompt, { length: own.reduce((chars, text) => chars + text.length, 0) });
      if (located.notices.length > 0) lead.promptNotices = located.notices;
      if (places.turn !== undefined) {
        const views = promptViews(prompt, guidance, this.#lead, req.leftOut ?? []);
        this.#viewTexts = views;
        this.#views = writeViews(env.files, scope, places.turn, views, env.log);
        this.#tell(this.#views.done);
      }
      await this.#activate(prompt.facts.activated.map((entry) => entry.id));
    }

    if (definition.given.includes("briefing")) {
      const opening: Opening = {
        text: "",
        sections: [],
        snapshot: { agent: definition.name, parts: [] },
        tools: [...definition.tools],
        given: [...definition.given],
        outOfReach: [...definition.outOfReach],
        ...(definition.toolStates !== undefined ? { states: definition.toolStates } : {}),
        declared: {},
        form,
        stream,
        ...(tags !== undefined ? { tags } : {}),
        ...(intentFile !== undefined ? { intentFile } : {}),
      };
      const text = await this.#briefing(guidance, definition, contractPart, template(briefing), opening, due.map((fired) => fired.text), places);
      if (text !== undefined) {
        lead.briefingText = joined([text]);
        if (places.turn !== undefined) await this.#writeBriefing(places.turn, sentMessages([placed(systemMessage(lead.briefingText, env.clock.now()), "briefing")]));
      }
    }

    if (this.#ended()) return this.#timeUp !== undefined ? this.#outcome({ status: "limit", limit: this.#timeUp }) : this.#outcome({ status: "stopped" });
    const wakeLead = this.#c.standing.wakeLead;
    if (wakeLead === undefined || this.#cause === undefined) return this.#outcome({ status: "failed", error: { code: "failed", detail: "Standing lead cannot wake without standing sessions." } });
    const lastUser = req.prompt.findLast((message) => message.role === "user");
    const lastAny = req.prompt.at(-1);
    const turnText = (lastUser !== undefined ? promptText(lastUser) : lastAny !== undefined ? promptText(lastAny) : req.asked?.join("\n") ?? "").trim() || req.kind;
    if (this.#opened?.standing && !this.#admission?.current()) throw new Error("forbidden");
    const woke = await wakeLead.call(this.#c.standing, { scope, key: lead.key, text: turnText, cause: this.#cause, ...(req.purpose !== undefined ? { purpose: req.purpose } : {}), ...(req.resume !== undefined ? { resume: true } : {}) });
    const halt = Promise.withResolvers<{ kind: "halt" }>();
    const onHalt = (): void => halt.resolve({ kind: "halt" });
    if (this.#halt.signal.aborted) halt.resolve({ kind: "halt" });
    else this.#halt.signal.addEventListener("abort", onHalt, { once: true });
    let winner: { kind: "released" } | { kind: "ended"; end: Awaited<typeof woke.done> } | { kind: "halt" };
    try {
      winner = await Promise.race([
        ...(!this.#opened?.standing ? [this.#releasedSignal.promise.then(() => ({ kind: "released" as const }))] : []),
        woke.done.then((end) => ({ kind: "ended" as const, end })),
        halt.promise,
      ]);
    } finally {
      this.#halt.signal.removeEventListener("abort", onHalt);
    }
    await this.#judges?.settled();
    await keepMemory(this.#c.sessions.of(scope), env, scope, rules.memory(), new Set(pathTurns(loaded.log, loaded.log.tip(scope.turn) ?? null).map((turn) => turn.entry.turn)));
    if (winner.kind === "released" || this.#desk.released) return this.#outcome({ status: "released" });
    if (winner.kind === "halt") return this.#timeUp !== undefined ? this.#outcome({ status: "limit", limit: this.#timeUp }) : this.#outcome({ status: "stopped" });
    const { end } = winner;
    if (end.status === "limit") return this.#outcome({ status: "limit", ...(end.limit !== undefined ? { limit: end.limit } : {}) });
    if (end.status === "stopped") return this.#outcome({ status: "stopped" });
    if (end.status === "failed") return this.#outcome({ status: "failed", error: { code: "failed", ...(end.error !== undefined && end.error !== "" ? { detail: end.error } : {}) } });
    return this.#outcome({ status: "no-reply" });
  }

  /**
   * The briefing (§10.2 block 4), laid out by its template, or undefined when it holds nothing. Its
   * parts of the instruction stack are those of the block made now from the files as they stand; an
   * opening made afresh at this run's start because a file it was made from changed is told as
   * `guidance_changed`; its reply contract is the briefing's `reply_contract`, never the copy the
   * block was made with.
   */
  async #briefing(guidance: Guidance, definition: AgentDefinition, contract: TemplatePart | undefined, layout: TemplatePart | undefined, opening: Opening, due: string[], places: Places): Promise<string | undefined> {
    if (layout === undefined) return undefined;
    const req = this.#req;
    const situations = this.#situations();
    const block = await this.#leadBlock(guidance, definition, contract, opening, situations);
    // The briefing's own parts as the block lays them out: an instruction file without its header block.
    const added = joined(block.parts.flatMap((part) => (part.where === "briefing" && part.left === undefined && part.text !== undefined ? [part.text] : [])));
    this.#handedWorkflows(block);
    const changed = this.#guidanceChanged;
    const rulesDue = joined(due);
    const noticesText = this.#prompt === undefined ? [] : noticeLines(this.#prompt, await noticeWords(guidance));
    // The host's parts by name, and by the same name with "-" as "_", as a template names a field.
    const hostParts: Record<string, string> = {};
    for (const part of req.briefing) {
      hostParts[part.name] = part.text;
      hostParts[part.name.replaceAll("-", "_")] = part.text;
    }
    // The facts the briefing's template names, as a rule text names them (`{{previous.run.stopped}}` its count, `{{story.from.range}}` a field), read for the lead now; the briefing's own fields stand over them.
    const named = this.#facts === undefined ? [] : factsNamed(layout.template.fields, new Set(this.#facts.defs().map((def) => def.name)));
    const factValues = named.length > 0 && this.#facts !== undefined ? await this.#facts.read(this.scope, this.#lead, named) : {};
    const fields: Fields = {
      ...factFields(factValues),
      ...hostParts,
      turn: { kind: req.kind, ...(req.speaker !== undefined ? { speaker: req.speaker } : {}) },
      ...(req.asked !== undefined && req.asked.length > 0 ? { asked: req.asked } : {}),
      ...(req.prefill !== undefined && req.prefill !== "" ? { prefill: req.prefill } : {}),
      ...(req.since.length > 0 ? { since: { items: req.since.map((item) => item.text) } } : {}),
      ...(changed !== "" ? { files_changed: changed } : {}),
      ...(added !== "" ? { files_added: added } : {}),
      ...(rulesDue !== "" ? { rules_due: rulesDue } : {}),
      ...(noticesText.length > 0 ? { prompt_notices: noticesText.join("\n") } : {}),
      ...(req.briefing.length > 0 ? { blocks: req.briefing.map((part) => ({ name: part.name, text: part.text })) } : {}),
      ...(places.turn !== undefined ? { turn_files: places.turn } : {}),
      // Where the lead writes its intent record itself, whole: in the tag form the record goes in its tag, and this turn's file is the harness's to write.
      ...(opening.form === "two-step" && opening.intentFile !== undefined && places.turn !== undefined ? { intent_path: `${places.turn}${opening.intentFile}` } : {}),
      // The reply contract as it stands now, rendered for the session's form: the template decides whether and where.
      ...(block.contract !== undefined && block.contract !== "" ? { reply_contract: block.contract } : {}),
      // What the session's cache holds (§11 l.1361): what it has kept, the lore that activated among it, where each is and its size.
      ...(await this.#cacheFields(places)),
      // The session's file could not be read, or some of its lines (§17.2): why, so the lead knows what it holds of the scene is short.
      ...(this.#unreadable !== undefined ? { session_unreadable: "reason" in this.#unreadable ? { reason: this.#unreadable.reason } : { lines: this.#unreadable.lines } } : {}),
      // What his turn-start hooks added (§5.4 "Hooks").
      ...(this.#hooked !== "" ? { hooks: this.#hooked } : {}),
    };
    const text = layout.render(fields).text;
    return text.trim() === "" ? undefined : text;
  }

  /**
   * The turn's situations, each once: its kind, the kind of each item that happened since, and each
   * the host names for it (`TurnRequest.situations`). They are matched against the config's
   * `stack.added`, an always-on rule's `turns:` and a workflow's `situations:`.
   */
  #situations(): string[] {
    const req = this.#req;
    return [...new Set([req.kind, ...req.since.map((item) => item.kind), ...(req.situations ?? [])])];
  }

  /** Each workflow the lead's briefing is handed whole for a situation of the turn: kept for the workflow tool, which says it is before the lead already, and recorded on the lead's trace with the situations that hold it. */
  #handedWorkflows(block: OpeningBlock): void {
    const handed = block.parts.filter((part) => part.kind === "workflow" && part.where === "briefing" && part.left === undefined && part.text !== undefined);
    this.#workflowsHanded = handed.map((part) => part.part.slice(part.part.indexOf("/") + 1));
    for (const [at, part] of handed.entries()) this.#trace.event(this.#lead, undefined, { kind: "workflow", workflow: this.#workflowsHanded[at]!, by: "situation", ...(part.situations !== undefined ? { situations: [...part.situations] } : {}) });
  }

  /**
   * The lead's block as it would be made now from the files as they stand, with its briefing's parts
   * for `situations` (none: every situation's): its tools the session's list with their descriptions
   * as they now read (§6.8), its own folder as the block the session opened with names it.
   */
  async #leadBlock(guidance: Guidance, definition: AgentDefinition, contract: TemplatePart | undefined, opening: Opening, situations?: readonly string[]): Promise<OpeningBlock> {
    const registry = this.#registry;
    const tools = await worded(registry?.hold(opening.tools).tools ?? [], guidance.as(this.#req.lead));
    const own = await ownFolderOf(this.#env.files, this.scope, this.#lead, tools);
    return openingOf({
      guidance,
      agent: this.#req.lead,
      definition,
      tools,
      ratio: this.#opensAt,
      isTool: (name) => registry?.has(name) ?? false,
      ...(situations !== undefined ? { situations } : {}),
      skills: definition.skills,
      ...(contract !== undefined ? { contract: { part: contract, form: opening.form } } : {}),
      ...(own !== undefined ? { own } : {}),
      run: this.#leadRun,
    });
  }

  /**
   * What an agent's definition names in `given:` beyond the lead's blocks of its own (§5.4, §10.2),
   * and the files pinned for it: files, stretches of the chat, lore, parts of the prompt and the
   * host's views, found as a sub-agent's are and the whole list given to the host to keep; laid out by
   * the given part, with each name nobody could give. Without the part, what was found goes as it is,
   * one after another. With it, the names of what was handed, and each item found, as found.
   */
  async #given(
    guidance: Guidance,
    reader: AgentRef,
    wanted: readonly Wanted[],
    slice: (ref: string, reader: AgentRef) => Promise<string | undefined>,
    atHand?: { slices: (kind: string, reader: AgentRef) => Promise<KindSlice[]>; holds(thing: string): boolean },
    moment?: Partial<AttachMoment>,
  ): Promise<{ text: string; handed: string[]; found: HandedText[]; missing: string[] }> {
    const [layout, delegation] = await Promise.all([guidance.part(GIVEN_PART), guidance.part(DELEGATION_PART)]);
    const given = await attach({ signal: this.#halt.signal, env: this.#env, scope: this.scope, lines: lines(delegation), most: this.#settings.perCall, moment: { task: "", ...moment }, slice, draft: (name) => this.#draftText(name), ...(atHand !== undefined ? { slices: atHand.slices, atHand: true as const } : {}), ...this.#sharedText() }, reader, wanted);
    // A slice of a kind given at hand that the reader's window holds already is that thing: nothing is laid twice.
    given.blocks = given.blocks.filter((block) => block.thing === undefined || atHand?.holds(block.thing) !== true);
    const handed = given.blocks.map((block) => block.name);
    const found = given.blocks.map((block): HandedText => ({ name: block.name, text: block.text, ...(block.thing !== undefined ? { thing: block.thing } : {}), ...(block.title !== undefined ? { title: block.title } : {}), ...(block.slice !== undefined ? { slice: block.slice } : {}), ...(block.atHand === true ? { atHand: {} } : {}) }));
    const part = template(layout);
    if (part === undefined) return { text: joined(given.blocks.map((block) => block.text)), handed, found, missing: given.missing };
    return { text: joined([part.render({ ...(given.blocks.length > 0 ? { attachments: headed(found) } : {}), ...(given.missing.length > 0 ? { missing: given.missing } : {}) }).text]), handed, found, missing: given.missing };
  }

  /** What an agent of a definition runs on and is held to in `run` (the general run where none is named), by the one order over the turn's files (`runMeans`). */
  #means(guidance: Guidance, agent: string, run: RunAs = {}) {
    return runMeans({ connections: this.#c.connections, scope: this.scope, log: this.#c.env.log, guidance, settings: this.#settings }, agent, run);
  }

  /** Where an agent of `definition` goes on once a call of its was refused and its retries are spent (`calls.refusalFallback`), as the runner's option: none where the setting names no connection. */
  #fallbackOf(guidance: Guidance, definition: AgentDefinition): { fallback?: NonNullable<RunnerOptions["fallback"]> } {
    const fallback = refusalFallback(this.#settings.model.refusalFallback, async (run) => (await this.#means(guidance, definition.name, run)).connection, this.#c.models);
    return fallback === undefined ? {} : { fallback };
  }

  /**
   * Why the request's resume cannot go on, or none, in which case the run it goes on with is kept
   * (`#resuming`): it must be the session's newest run, of this turn, on the path, ended unfinished,
   * within `resume.keepHours`, its work whole or `resume.fromRebuilt` on; a point it names must be one
   * of its work's, and a connection one of his.
   */
  async #resumeRefusal(file: { log: SessionLog }, options: ResumeOptions, settings: Settings): Promise<ResumeRefusal | undefined> {
    if (!settings.resume.turns) return { refused: "none" };
    const run = haltedRun(file.log, this.scope.turn);
    if ("refused" in run) return run;
    if (tooOld(run.at, settings.resume.keepHours, this.#c.env.clock.now())) return { refused: "left" };
    if (!((run.halted?.whole ?? true) && this.#seat?.seat.kept === true) && !settings.resume.fromRebuilt) return { refused: "none" };
    if (options.from !== undefined) {
      const { points } = workPoints(file.log, run.turn, run.from);
      if (!Number.isInteger(options.from) || options.from < 1 || options.from > points.length) return { refused: "point", call: options.from };
    }
    if (options.connection !== undefined) {
      const list = await this.#c.connections.list(this.scope.user).catch(() => undefined);
      if (list === undefined || connectionNamed(list, options.connection) === undefined) return { refused: "connection", connection: options.connection };
    }
    this.#resuming = run;
    return undefined;
  }

  /**
   * A run that goes on with one that ended unfinished: the lead's work as it stood (on the seat, as
   * the session's conversation holds it, thinking and all; else as the session file keeps it, without
   * its thinking), cut back to a point where the request names one, and the line it goes on under
   * (`.prompts/notices.md` `resumed_turn`); where the host keeps the reply the player was shown, the
   * lead goes on from the break under `continue-after-break`, its channel going on from that text.
   * Told to the trace (`resumed`) and the chat (`resuming`). Gives the lead's loop and its first messages.
   */
  async #goingOn(run: HaltedRun, options: ResumeOptions, d: { seat: Seat; conversation: ConversationId; log: SessionLog; model: AgentModel["model"]; notices: LinesPart | undefined; connection: string; channel: TextChannel }): Promise<{ loop: WorkMaker; messages: Message[] }> {
    const unfinished = (tool: string): string | undefined => this.#texts.unfinished?.({ tool });
    const { seat, conversation } = d;
    // Its work comes back whole only from a seat that keeps it.
    const whole = (run.halted?.whole ?? true) && seat.kept;
    // Else the work comes back from the session file, with the thinking the lead kept beside it in the turn's folder.
    const turnFolder = this.#places?.turn;
    const thoughts = whole || turnFolder === undefined ? undefined : await this.#c.env.files.read(this.scope, `${turnFolder}${THINKING_FILE}`).catch(() => undefined);
    const thinking = thoughts?.status === "read" ? thinkingKept(thoughts.text) : new Map<string, ThinkingContent[]>();
    const lossy = !whole && thinking.size === 0;
    const work = whole ? await seat.work(conversation, this.#waits(seat)) : keptWork(d.log, run.turn, d.model, unfinished, run.from, thinking);
    let kept = work;
    let back: { call: number; writes: number } | undefined;
    let stood: { tool: string; receipt?: string }[] = [];
    if (options.from !== undefined) {
      const cut = cutAt(work, options.from);
      if (cut === undefined) this.#c.env.log.warn("A turn that went back to one of its lead's calls could not find it in the lead's work; it goes on from where it stood.", { turn: this.scope.turn, call: options.from });
      else {
        const writing = new Set((this.#registry?.all() ?? []).flatMap((tool) => (tool.tier === "write" ? [tool.name] : [])));
        kept = cut.kept;
        stood = writesIn(cut.dropped, (tool) => writing.has(tool));
        back = { call: options.from, writes: stood.length };
      }
    }
    // A call under way when the run was stopped has no answer in the conversation: it is answered as cut off. One whose task the run left parked still works on (waiting on the owner's word) goes on to its own answer.
    kept = answerUnanswered(kept, whole ? await seat.callsUnderWay(conversation, seat.own) : undefined);
    const changed = options.connection !== undefined || options.model !== undefined || options.effort !== undefined ? { connection: d.connection, ...(options.model !== undefined ? { model: options.model } : {}), ...(options.effort !== undefined ? { effort: options.effort } : {}) } : undefined;
    // A sub-agent the lead had started by `delegate` and the break cut off goes on too, under its handle, from its own work.
    const going = await this.#cutDelegates(kept, unfinished);
    this.#trace.event(this.#lead, undefined, { kind: "resumed", run: "turn", agents: [this.#lead.id, ...going.map(({ started }) => started.id)], after: run.cause, ...(changed !== undefined ? { changed } : {}), ...(back !== undefined ? { back } : {}), ...(lossy ? { whole: false as const } : {}) });
    this.#say("resuming", changed !== undefined ? { changed: { connection: d.connection } } : {});
    kept = await this.#delegatesGoOn(kept, going, unfinished);
    const cutOff = holdsCutOff(kept, unfinished);
    // The reply the player was shown before the run ended, where the host adds to the message that holds it: the lead goes on from the break, as after a call that broke off,
    // and everything the run sends follows what was shown. Its reply holds the turn's place from the start, so an unsent draft in the turn's folder is not sent over it:
    // the lead is told the draft stays there (`draftKept`), and the run names it as its own as it ends. Where the run does not go on from what was shown, an unsent draft
    // is the reply in hand, and the lead goes on from it (`draft`).
    const shown = run.halted?.shown ?? "";
    const draft = this.#draft?.parts().map((part) => ({ part: part.name })) ?? [];
    const from = options.shown === "keep" && shown !== "" && d.channel.goOn !== undefined ? ("shown" as const) : draft.length > 0 ? ("draft" as const) : undefined;
    const line = d.notices?.line("resumed_turn", {
      is: { [run.cause]: true },
      ...(changed !== undefined ? { changed } : {}),
      ...(back !== undefined ? { back: { ...back, tools: stood } } : {}),
      ...(cutOff ? { cutOff: true } : {}),
      ...(lossy ? { lossy: true } : {}),
      ...(draft.length > 0 ? { [from === "shown" ? "draftKept" : "draft"]: { parts: draft } } : {}),
    });
    const now = this.#c.env.clock.now();
    const after: Message[] = line !== undefined && line.trim() !== "" ? [userMessage(line.trimEnd(), now)] : [];
    if (from === "shown" && d.channel.goOn !== undefined) {
      d.channel.goOn(shown);
      const goOn = this.#texts.continueAfterBreak?.({ shown: d.channel.tail(), ...d.channel.marks }) ?? "";
      if (goOn !== "") after.push(userMessage(goOn, now));
    }
    this.#resumed = { after: run.cause, ...(back !== undefined ? { back } : {}), ...(from !== undefined ? { from } : {}) };
    // On a seat that keeps it the work begins afresh from what the conversation holds, cut where the run went back, its messages known by their places there, so nothing of it is copied; else the session file's work goes in as the run's first messages.
    if (whole) return { loop: await seat.loop(conversation, { fresh: true, view: kept }, this.#waits(seat), this.#about()), messages: after };
    return { loop: await seat.loop(conversation, { fresh: true }, this.#waits(seat), this.#about()), messages: [...kept, ...after] };
  }

  /** What the lead's run is, for what a host is shown of it should a restart leave it to be taken up. */
  #about(): () => RunAbout {
    return () => ({ run: this.run, what: "turn", scope: this.scope, agent: this.#lead });
  }

  /** The context the turn waits on its seat under: the seat's own, cut short by the turn's stop. */
  #waits(seat: Seat): Context {
    return withAbortSignal(this.#halt.signal, seat.own);
  }

  /** The loop of a run of the turn's apart from any call (the writer, a judge, a compaction's save or summary): a conversation of its own on the turn's seat. */
  #own(agent: AgentRef): Promise<WorkMaker> {
    return this.#held().seat.teamLoops(this.scope.session).own(agent);
  }

  /** The turn's seat, held from its open until its work is over: nothing of its agents runs before. */
  #held(): HeldSeat {
    if (this.#seat === undefined) throw new Error(`Turn ${this.scope.turn ?? ""} has no seat yet: its agents run only once it is open.`);
    return this.#seat;
  }

  /**
   * Tracks a run of the turn's while it works, so that a stop or the turn's time reaches it; gives
   * what forgets it. A run made ready after the turn was stopped, or after its time ran out (a judge,
   * a summary, a member whose set-up was under way), is stopped, or held at that limit, at once:
   * nothing of it is sent.
   */
  #track(entry: { runner: AgentRunner; work: Work }): () => void {
    this.#working.add(entry);
    this.#runners.set(entry.runner.agent.id, entry.runner);
    if (this.#stopped) entry.work.stop();
    else if (this.#timeUp !== undefined) entry.runner.limit(this.#timeUp);
    return () => this.#working.delete(entry);
  }

  /**
   * The lead's `delegate` calls in `work` a break cut off whose sub-agent the turn's folder names
   * (`cache/delegated.jsonl`, the newest line for a call): where each stands in the work, and what
   * started it.
   */
  async #cutDelegates(work: readonly Message[], unfinished: (tool: string) => string | undefined): Promise<{ at: number; started: Delegated }[]> {
    const turn = this.#places?.turn;
    const cut = work.flatMap((message, at) => (message.role === "toolResult" && message.toolName === "delegate" && holdsCutOff([message], unfinished) ? [{ at, callId: message.toolCallId }] : []));
    if (cut.length === 0 || turn === undefined || this.#team === undefined) return [];
    const read = await this.#c.env.files.read(this.scope, `${turn}${DELEGATED_FILE}`).catch(() => undefined);
    if (read?.status !== "read") return [];
    const byCall = delegatedOf(read.text);
    return cut.flatMap(({ at, callId }) => {
      const started = byCall.get(callId);
      return started === undefined ? [] : [{ at, started }];
    });
  }

  /**
   * Each sub-agent of `going` made again under its handle, in its session, from its own work as its
   * session's file kept it (`Team.goOn`), all at once; the work with each one's answer, once it ends,
   * in place of its call's cut-off answer. One that cannot be made again leaves its call cut off.
   */
  async #delegatesGoOn(work: readonly Message[], going: readonly { at: number; started: Delegated }[], unfinished: (tool: string) => string | undefined): Promise<Message[]> {
    const team = this.#team;
    const out = [...work];
    if (team === undefined) return out;
    await Promise.all(
      going.map(async ({ at, started }) => {
        const parent = { agent: this.#lead.id, run: this.run, call: started.callId };
        const answer = await team.goOn(started.call, started, this.#lead, parent, this.#halt.signal, async (model) => {
          if (this.#seat !== undefined && started.conversation !== undefined) {
            const raw = await this.#seat.seat.work(started.conversation as ConversationId, this.#waits(this.#seat.seat));
            return answerUnanswered(raw);
          }
          const sub = await this.#c.sessionStore.read(sessionScope(this.scope, started.session), { ...(this.#seat !== undefined ? { seat: this.#seat.seat } : {}) });
          return keptWork(sub.log, this.scope.turn, model, unfinished);
        });
        if (answer === undefined) return;
        const content = [...answer.content.flatMap((part) => (part.type === "text" ? [{ type: "text" as const, text: part.text }] : [])), ...(answer.reports ?? []).map((text) => ({ type: "text" as const, text }))];
        out[at] = { role: "toolResult", toolCallId: started.callId, toolName: "delegate", content, isError: answer.error === true, timestamp: this.#c.env.clock.now() };
      }),
    );
    return out;
  }

  /** The texts the runners of an agent of `definition` send a model, as it words them. */
  #textsOf(definition: string): Promise<RunnerTexts> {
    let texts = this.#textsBy.get(definition);
    if (texts === undefined) {
      texts = runnerTextsOf(this.#guidance?.as(definition) ?? loadGuidance(this.#c.env.files, this.scope).as(definition), this.#settings.schemaShown);
      this.#textsBy.set(definition, texts);
    }
    return texts;
  }

  #ownTools(texts: ReadonlyMap<string, ToolText>, team: TeamWork, guidance: Guidance, scripts?: Scripts): OwnTool[] {
    return ownTools({
      assignmentTools: this.#c.workTools?.tools(guidance, texts, () => this.#seat?.seat),
      contractTools: this.#c.contractTools,
      // The agents' tools read through the turn's files, so a view still being written is waited for.
      env: this.#env,
      guidance,
      texts,
      settings: this.#settings,
      pictures: this.#c.pictures,
      // A job an agent starts is recorded as started in the session that agent belongs to.
      rootOf: (agent) => this.#agentRuns().rootOf(agent),
      ...(scripts !== undefined ? { scripts } : {}),
      ...(this.#c.models.classifyWhole !== undefined ? { classifyWhole: this.#c.models.classifyWhole } : {}),
      // What a tool tells an agent of the turn is counted at that agent's own ratio.
      ratioOf: (agent) => this.#trace.ratioOf(agent.id),
      keptSessions: (scope) => this.#c.sessionStore.searchableSessions(scope),
      words: (name, fields) => this.#words(name, fields),
      todoChanged: (agent, items) => this.#trace.event(agent, this.#parents.get(agent.id), { kind: "todo", items: [...items] }),
      written: (_scope, by, done) => this.#written(by, done.path),
      reply: { write: (call, ctx) => this.#write(call, ctx), edit: (call, ctx) => this.#editPart(call, ctx), release: (call, ctx) => this.#releaseReply(call, ctx), open: () => this.#released === undefined, picture: (path, agent) => this.#withReply(path, agent), dropped: (agent) => this.#unsend(agent) },
      team,
      jobs: this.#c.jobs,
      ids: () => this.#c.ids(),
      prompt: async () => this.#prompt,
      reach: { of: (agent) => this.#reach(agent), run: (tool, args, ctx) => this.#runAs(tool, args, ctx) },
      keepLore: (ctx, entry) => this.#keepLore(ctx, entry),
      sceneMap: this.#sceneMap(),
      guidesGiven: this.#guidesGiven(),
      ...(this.#windows !== undefined ? { windows: this.#windows } : {}),
      ...(this.#shared !== undefined ? { shared: this.#shared } : {}),
      member: (who) => this.#c.standing.member(this.scope, who),
      loreKept: (id) => this.#loreKept(id),
      skillsGiven: (agent) => this.#rules?.skillsGiven(agent) ?? [],
      // The lead's run is its scenario (`#leadRun`); each agent the team made, the one it was made for.
      runOf: (agent) => this.#runOf(agent),
      workflows: {
        admit: this.#c.contractTools?.workflow,
        traced: (agent: AgentRef, event: WorkflowEvent) => {
          if (event.by === "chosen") this.#chosen.add(event.workflow);
          this.#trace.event(agent, this.#parents.get(agent.id), event);
        },
        handed: (agent: AgentRef) => (agent.id === this.#lead.id ? this.#workflowsHanded : []),
      },
      session: {
        words: async () => {
          const parsed = lines(await guidance.part("session"));
          return (name, fields) => parsed?.line(name, fields);
        },
        definition: (name, agent) => guidance.definition(name, agent !== undefined ? this.#runOf(agent) : undefined),
        resolve: (scope, definition, plays) => this.#c.standing.resolve({ ...scope, chat: scope.chat ?? this.scope.chat }, definition, plays),
        ...(this.#shared?.ownsMember !== undefined ? { ownsMember: (caller, targetKey) => this.#shared!.ownsMember!(caller, targetKey) } : {}),
        holding: (scope, targetKey) => this.#c.standing.holding(scope.user, scope.chat ?? this.scope.chat, targetKey),
        doing: (scope, targetKey) => this.#c.standing.doing(scope.user, scope.chat ?? this.scope.chat, targetKey),
        tidy: async (ctx, targetKey, text) => {
          if (this.#releaseRecorded !== undefined) await this.#releaseRecorded;
          const from: Speaker = ctx.agent.key !== undefined ? { key: ctx.agent.key, agent: ctx.agent } : ctx.agent.id === this.#lead.id ? { key: this.#lead.definition, agent: ctx.agent } : { helper: ctx.agent };
          await this.#c.standing.say({
            scope: { ...ctx.scope, chat: ctx.scope.chat ?? this.scope.chat },
            ...(this.#cause !== undefined ? { cause: this.#cause } : {}),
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
        letGoWindow: (ctx, targetKey, items, actor, why) => this.#c.standing.letGoWindow(ctx.scope.user, ctx.scope.chat ?? this.scope.chat, targetKey, items, actor, why),
        handoffWindow: (ctx, targetKey, handoff, actor, why) => this.#c.standing.handoffWindow(ctx.scope.user, ctx.scope.chat ?? this.scope.chat, targetKey, handoff, actor, why),
        pause: (scope, targetKey) => this.#c.hub.holdStanding(scope.user, scope.chat ?? this.scope.chat, targetKey),
        resume: (scope, targetKey) => this.#c.hub.releaseStanding(scope.user, scope.chat ?? this.scope.chat, targetKey),
        stop: (scope, targetKey) => this.#c.hub.stopStanding(scope.user, scope.chat ?? this.scope.chat, targetKey),
      },
    });
  }

  /**
   * Whether the lead keeps an activated lore entry whole in its window (series 1.2's plan, its
   * section 6.2): `Window.keeps` of `lore:<id>`, so false also where its window found no place for
   * the entry and it holds none of the prompt. An entry its window found no place for (the host gave
   * no text the prompt carries, and its text as read is not in the prompt as it stands) is as the
   * slice of the prompt that holds it is: false where the lead let that go. Undefined where its
   * window holds no such entry otherwise, or it has none yet.
   */
  #loreKept(id: string): boolean | undefined {
    const window = this.#windows?.of(this.#lead);
    if (window === undefined) return undefined;
    const kept = window.keeps(`lore:${id}`);
    if (kept !== undefined) return kept;
    const around = this.#loreAround(id);
    return around !== undefined && window.keeps(around) === false ? false : undefined;
  }

  /**
   * The slice of the prompt, by its name in the lead's window, that holds an activated entry its
   * window found no place for: the one in which the most of the entry's lines as read stand as they
   * are, counted by their characters, where the prompt carries the rest of it worded otherwise. None
   * where no line of it stands in any, or two slices hold as much.
   */
  #loreAround(id: string): string | undefined {
    const prompt = this.#prompt;
    const text = this.#loreRead.get(id);
    if (prompt === undefined || text === undefined) return undefined;
    const lines = text.split("\n").flatMap((line) => (line.trim() === "" ? [] : [line.trim()]));
    let best: { name: string; chars: number } | undefined;
    let tied = false;
    for (const slice of prompt.slices) {
      if (slice.marker === "") continue;
      const held = prompt.text(slice);
      const chars = lines.reduce((sum, line) => (held.includes(line) ? sum + line.length : sum), 0);
      if (chars === 0 || (best !== undefined && chars < best.chars)) continue;
      tied = best !== undefined && chars === best.chars;
      if (!tied) best = { name: `prompt:${slice.marker}`, chars };
    }
    return tied ? undefined : best?.name;
  }

  /** The lead's note on an activated lore entry it let go: the note it let the entry go with, or the one on what it let go that holds it. None where it wrote none. */
  #loreNote(id: string): string | undefined {
    const window = this.#windows?.of(this.#lead);
    if (window === undefined) return undefined;
    const rows = new Map(window.ledger().rows.map((row) => [row.name, row] as const));
    const own = rows.get(`lore:${id}`) ?? rows.get(this.#loreAround(id) ?? "");
    if (own === undefined) return undefined;
    return own.state === "let_go" ? own.note : own.within !== undefined ? rows.get(own.within)?.note : undefined;
  }

  /** How a `prompt:` name is read for an agent of this turn: the lore as the lead keeps it, with its note on what it let go, each size at the reader's own ratio. */
  #reading(): Reading {
    return { signal: this.#halt.signal, kept: (id) => this.#loreKept(id), note: (id) => this.#loreNote(id), sizes: (agent, tool) => pullSizes(this.#settings, tool, this.#trace.ratioOf(agent.id) ?? this.#settings.tokens.charsPerToken) };
  }

  /** How much a part of a text holds, and the ratio a size is told at (`tools.partTokens`; the lead's ratio, which the briefing's sizes are told at). */
  #sizes(): PullSizes {
    return { partTokens: this.#settings.partTokens, charsPerToken: this.#leadRatio?.() ?? this.#settings.tokens.charsPerToken };
  }

  /**
   * What an agent may reach by searching (§6.8): every tool registered, the tools its requests carry,
   * and the families its definition keeps out of reach; the lead's as its opening block fixed them for
   * the session. A definition that keeps the reply tools from its agent names their family in
   * `out_of_reach:`, as it does any family (§10.6, Appendix C).
   */
  /** The scenario (`RunAs`) an agent of this turn runs under. */
  #runOf(agent: AgentRef): RunAs {
    return agent.id === this.#lead.id ? this.#leadRun : (this.#team?.runOf(agent.id) ?? {});
  }

  async #reach(agent: AgentRef): Promise<AgentReach> {
    const opening = this.#opening;
    const lead = agent.id === this.#lead.id ? opening : undefined;
    const definition = lead === undefined ? await this.#guidance?.definition(agent.definition, this.#runOf(agent)) : undefined;
    const fixed = lead?.tools ?? definition?.tools ?? [];
    const outOfReach = lead?.outOfReach ?? definition?.outOfReach ?? [];
    const states = lead !== undefined ? lead.states : definition?.toolStates;
    const tools = this.#registry?.all() ?? [];
    // For the lead, right-closed tools at session open are frozen into `opening.states`, while live revocations are refused by `TurnGate` with `not_held`.
    const canUse = lead !== undefined || definition === undefined ? undefined : (tool: { name: string; family: string; right?: string }) => canUseTool(definition, tool, { ...(this.#registry !== undefined ? { registry: this.#registry } : {}), played: agent.plays !== undefined });
    return { tools, fixed, outOfReach, ...(states !== undefined ? { states } : {}), ...(canUse !== undefined ? { canUse } : {}) };
  }

  /** A tool found by `tool_use`, run as itself by the runner of the agent whose call carries it. */
  #runAs(tool: LoopTool, args: JsonValue, ctx: LoopToolCtx): Promise<LoopToolResult> {
    for (const { runner } of this.#working) if (runner.agent === ctx.agent) return runner.runAs(tool, args, ctx);
    // Standing owns the lead's work. Only its live carrier on this turn's
    // enrolled conversation can lend the runner to the nested Pi call.
    const lead = this.#standingLead;
    const actor = this.#opened?.standing;
    const runner = lead?.runner;
    const seat = this.#seat?.seat;
    const call = seat?.current();
    if (actor && runner && runner === this.#leadRunner && runner.working && lead.ref === ctx.agent &&
      runner.agent === ctx.agent && ctx.agent.key === actor.key && ctx.agent.id === this.#lead.id &&
      lead.trace === this.#trace && ctx.run === this.run && ctx.scope === this.#trace.scope &&
      seat && !seat.closing && call && call.api === ctx.pi?.api && call.context === ctx.pi.context &&
      !call.api.parent && call.api.callId === ctx.callId && call.api.conversationId === actor.conversation &&
      runner.conversation === actor.conversation && !ctx.signal.aborted && !this.#halt.signal.aborted &&
      this.#open && !this.#played && !this.#left && !this.#desk.released && !this.#ended() && this.#admission?.current())
      return runner.runAs(tool, args, ctx);
    this.#c.env.log.error("A tool found by tool_use was called by an agent the turn has no work of.", { agent: ctx.agent.id, tool: tool.name });
    return Promise.resolve({ content: [], error: true });
  }

  /** What the turn lays in a stretch its words woke (`CauseRun.lay`): the lead that stands on its first piece of the turn, or the writer that stands while a `write_reply` waits on it. */
  #lay(key: SessionKey, input: StretchInput): { input: StretchInput; made(ref: AgentRef, trace?: RunTrace, runner?: AgentRunner): Promise<void> } | undefined {
    const lead = this.#standingLead;
    if (lead !== undefined && lead.key === key && !lead.laid) return this.#layStandingLead(lead, input);
    const writer = this.#standingWriter;
    const writing = writer?.key === key ? writer.writing : undefined;
    if (writer === undefined || writing === undefined) return undefined;
    writing.delegate?.attach(input);
    return { input: { ...input, ...this.#writerLaid(writer, input, writing) }, made: (ref) => this.#writerMade(writer, writing, ref) };
  }

  /** What a standing lead's stretch is made with (`4.45 (a)`): the turn's prompt, framing, briefing, reply contract, letGo, and reply channel. */
  #layStandingLead(lead: StandingLead, input: StretchInput): { input: StretchInput; made(ref: AgentRef, trace?: RunTrace, runner?: AgentRunner): Promise<void> } {
    lead.laid = true;
    const req = this.#req;
    const givesPrompt = lead.definition.given.some((item) => item.startsWith("prompt:*"));
    const prefill = givesPrompt && req.prefill !== undefined && req.prefill !== "" ? req.prefill : undefined;
    const last = req.prompt.at(-1);
    const messages = !givesPrompt ? [] : req.prefill !== undefined && last?.role === "assistant" && promptText(last) === req.prefill ? req.prompt.slice(0, -1) : req.prompt;
    const fixed: NonNullable<StretchInput["fixed"]> = {
      messages,
      openingFirst: true,
      givenProof: this.#opened && leadBriefings.get(this.#opened)?.stretch(input.stretch.id, input.window.kept, this.#windows),
      ...(this.#roleMark !== undefined ? { mark: this.#roleMark } : {}),
      fit: (laid, model) => this.#fitPictures(laid, model),
      ...(this.#prompt !== undefined ? { prompt: this.#prompt } : {}),
      ...(this.#settings.leadSampling === "preset" && req.presetSampling !== undefined ? { sampling: req.presetSampling } : {}),
      ...(prefill !== undefined ? { prefill } : {}),
      ...(lead.frameText !== undefined && lead.frameText !== "" ? { frame: lead.frameText } : {}),
      ...(lead.briefingText !== undefined ? { briefing: lead.briefingText, briefingBlocks: req.briefing } : {}),
      ...(lead.contractPart !== undefined && lead.form !== undefined ? { contract: { part: lead.contractPart, form: lead.form } } : {}),
      excludeGiven: ["briefing", "session:carry"],
      ...(req.letGo !== undefined && req.letGo.length > 0 ? { letGo: req.letGo } : {}),
    };
    this.#lentChannels.add(lead.channel);
    return {
      input: { ...input, fixed, channel: lead.channel },
      made: async (ref, trace, runner) => {
        lead.ref = ref;
        if (trace !== undefined) lead.trace = trace;
        if (runner !== undefined) lead.runner = runner;
        if (this.#opened?.standing) this.#leadRunner = runner;
        const useTrace = trace ?? this.#trace;
        for (const fired of lead.due ?? []) {
          if (fired.carried !== true) useTrace.event(ref, undefined, { kind: "rule_fired", firing: { ...fired.firing, agent: ref, action: "briefing" } });
        }
        if (lead.promptNotices !== undefined && lead.promptNotices.length > 0) {
          useTrace.event(ref, undefined, { kind: "prompt_notices", notices: [...lead.promptNotices] });
        }
        const streamRules = this.#rulesRun().stream(ref);
        const holdBack = heldSentences(streamRules, this.#settings.heldSentences);
        const second = this.#words("second_reply");
        const tagged = lead.form === "tags" && lead.tags !== undefined;
        const check = await this.#releaseCheck(ref, tagged ? "tags" : "message");
        if (!this.#lentChannels.has(lead.channel)) return;
        const made: TextChannel =
          tagged && lead.tags !== undefined
            ? new TagReply({
                tags: lead.tags,
                sink: this.#keep?.sink ?? this.#sink,
                heldSentences: holdBack,
                tailSentences: this.#settings.tailSentences,
                claim: () => this.#desk.claim("tags"),
                ...(second !== undefined ? { second } : {}),
                onBegin: () => this.#say("writing"),
                onIntentBegan: () => useTrace.event(ref, undefined, { kind: "intent_began" }),
                onIntent: (text) => this.#intent(text, ref, useTrace),
                onReleased: (text) => this.#release(text, "tags", ref, undefined, undefined, useTrace),
                ...(check !== undefined ? { beforeRelease: check } : {}),
              })
            : new MessageReply({
                sink: this.#keep?.sink ?? this.#sink,
                stream: lead.stream ?? false,
                heldSentences: holdBack,
                tailSentences: this.#settings.tailSentences,
                claim: () => this.#desk.claim("message"),
                onBegin: () => this.#say("writing"),
                onReleased: (text) => this.#release(text, "message", ref, undefined, undefined, useTrace),
                ...(check !== undefined ? { beforeRelease: check } : {}),
              });
        lead.channel.to = made;
        this.#channels.push(made);
      },
    };
  }

  /** How an item named `window:<name>` or `window:<name>/<part>` is found for the lead and the writer: as the agent given it may read that shared window. */
  #sharedText(): { windows?: (name: string, part: string | undefined, reader: AgentRef) => Promise<string | undefined> } {
    const shared = this.#shared;
    return shared === undefined ? {} : { windows: (name, part, reader) => shared.text(reader, name, part) };
  }

  #agentRuns(): AgentRuns {
    if (this.#runs === undefined) throw new Error("The turn's agents were made before its places were read.");
    return this.#runs;
  }

  #rulesRun(): RuleRun {
    if (this.#rules === undefined) throw new Error("The turn's rules were asked for before they were loaded.");
    return this.#rules;
  }

  /**
   * Tools a definition lists that the turn's registry does not hold: those no registration knows (a
   * misspelt name) are told as `#unheld` tells them; those this kind of run is not given, which RPH
   * or the host gives other runs (`ToolsPort.known`), are no fault, and the log has them at debug.
   */
  async #unregistered(definition: string, names: readonly string[], message: string): Promise<void> {
    const { unknown, absent } = await unheldTools(this.#c.env.tools, this.#c.env.log, names);
    this.#unheld("unregistered", definition, unknown, message);
    if (absent.length > 0) this.#c.env.log.debug(ABSENT_TOOLS, { agent: definition, tools: absent });
  }

  /**
   * Tools an agent's list names that it does not hold (§6.8): its definition lists a name nobody
   * registered, a host's tool takes one of RPH's names, or the host withdrew one its session declared.
   * The log and the trace are told once in the session, when each is first found, and not every turn.
   */
  #unheld(reason: "unregistered" | "shadowed" | "withdrawn", definition: string, names: readonly string[], message: string): void {
    if (names.length === 0) return;
    const fresh = unsaid(this.#c.sessions.of(this.scope), `${reason} ${definition}`, names);
    if (fresh.length === 0) return;
    this.#c.env.log.warn(message, { agent: definition, tools: fresh });
    for (const tool of fresh) this.#trace.event(this.#lead, undefined, { kind: "tool_unheld", tool, definition, reason });
  }

  /** What an agent's calls are sent, kept as `trace.requests` names them (`AgentRuns.keep`), as the runner's option. */
  #keeper(agent: AgentRef, kind?: "call" | "save"): { keep?: KeepRequest } {
    const keep = this.#agentRuns().keep(agent, kind);
    return keep === undefined ? {} : { keep };
  }

  /** RPH's own facts for an agent, now (§5.4 "Facts"). */
  async #ownFacts(agent: AgentRef): Promise<OwnFactValues> {
    const open = (this.#runners.get(agent.id)?.todo() ?? []).filter((item) => !item.done);
    // What is left to the agent at work under its own limits and the turn's.
    const runner = [...this.#working].find((entry) => entry.runner.agent.id === agent.id)?.runner;
    const left = leftFact(runner?.left() ?? {}, this.#limits.left());
    // How large the agent's window is, and how much of it the results of its own calls, as its next request would carry it.
    const size = runner?.windowSize();
    const def = size !== undefined ? await this.#guidance?.definition(agent.definition) : undefined;
    const over = windowOverFacts(size?.tokens, def?.sizes?.tellTokens, this.#windows?.of(agent));
    return {
      ...this.#turnFacts(),
      "todo.open": { count: open.length, names: open.map((item) => item.text) },
      ...(size !== undefined ? { "window.tokens": { count: size.tokens }, "window.resultTokens": { count: size.results } } : {}),
      ...over,
      ...(left !== undefined ? { "limits.left": left } : {}),
    };
  }

  /** The turn's facts that are no agent's own: its reply's, its prompt's notices and its session's turns, which a piece tagged with it reads too while its run is open. */
  #turnFacts(): Pick<OwnFactValues, "reply.released" | "reply.owed" | "reply.parts" | "prompt.notices" | "session.turns"> {
    return {
      "reply.released": { count: this.#desk.released ? 1 : 0 },
      // What the request says (§10.7) less what was released: a fact for the rules, which changes nothing of how a run ends.
      "reply.owed": { count: this.#req.owesReply !== false && !this.#desk.released ? 1 : 0 },
      "reply.parts": { count: this.#draft?.parts().length ?? 0, names: this.#draft?.parts().map((part) => part.name) ?? [] },
      "prompt.notices": { count: this.#notices },
      "session.turns": { count: this.#sessionTurns },
    };
  }

  /** Where the session's cache is, as the cache's functions take it: the session's own scope (a write there belongs to no turn) and its places. */
  #cacheDeps(places: Places): CacheDeps {
    const { env } = this.#c;
    return { files: env.files, scope: { user: this.scope.user, chat: this.scope.chat, session: this.scope.session }, places, log: env.log };
  }

  /** Target for writing `rph.cache` on the lead's Pi conversation. */
  #cacheTarget(): PiCacheTarget | undefined {
    if (this.#seat === undefined || this.#conversation === undefined || this.#left) return undefined;
    return {
      seat: this.#seat.seat,
      conversationId: this.#conversation,
      session: this.scope.session,
      ownedFiles: this.#ownedCacheFiles,
      ids: () => this.#c.ids(),
      now: () => this.#c.env.clock.now(),
    };
  }

  /** Standing cache entries on the lead's current Pi conversation (`rph.cache`), filtered by left turns. */
  async #standingCache(): Promise<Map<string, import("../sessions/file").CachedEntry>> {
    if (this.#seat === undefined || this.#conversation === undefined || this.#left) return new Map();
    return readConversationCache(this.#seat.seat, this.#conversation, this.#leftTurns);
  }

  /** Each scratch file the session carries that stands on this turn's conversation (`rph.cache`, inherited `asOf` on fork), written into this turn's own scratch. */
  async #carryIn(places: Places, carried: readonly string[]): Promise<void> {
    const at = places.turn;
    if (at === undefined || carried.length === 0) return;
    const d = this.#cacheDeps(places);
    const kept = await this.#standingCache();
    for (const path of carried) {
      const entry = kept.get(path);
      const text = entry === undefined ? undefined : await readCached(d, entry);
      if (text === undefined) continue;
      const written = await d.files.write(this.scope, `${at}${path}`, { op: "write", text }, "harness");
      if (written.status !== "written") d.log.warn("A scratch file the session carries could not be put in the turn's scratch.", { turn: this.scope.turn, path, status: written.status });
    }
  }

  /** At the turn's end: the turn's own version of each carried scratch file becomes the standing one, as its work. */
  async #keepScratch(): Promise<void> {
    const target = this.#cacheTarget();
    const places = this.#places;
    if (target === undefined || places?.turn === undefined) return;
    const d = this.#cacheDeps(places);
    for (const path of this.#settings.sessions.carried) {
      const read = await d.files.read(this.scope, `${places.turn}${path}`);
      if (read.status === "read") await keepCached(target, d, this.scope.turn, path, read.text);
    }
  }

  /** A lore entry read in full by an agent that plays no character, kept in the session's cache as this turn's work. */
  #keepLore(ctx: ToolCtx, entry: LoreEntry): void {
    if (!ctx.signal.aborted && shareable([entry], ctx.agent)) this.#keepEntry(entry);
  }

  /** One coherent activation. The shared cache cannot represent a reader-specific variant. */
  async #activate(ids: string[]): Promise<Map<string, LoreEntry[]>> {
    const readings = await loreBatch(this.#env.lore, this.scope, ids, this.#lead, this.#halt.signal);
    for (const [id, variants] of readings) {
      this.#loreRead.set(id, variants.map((entry) => entry.text).join("\n"));
      if (shareable(variants, this.#lead)) this.#keepEntry(variants[0]!);
    }
    return readings;
  }

  /**
   * Keeps a lore entry's text in the session's cache under its id, after every keep of lore before
   * it, so an entry kept twice at once (activated, and read in full in the same moment) is written
   * once; one whose text and fields stand there already is not written again.
   */
  #keepEntry(entry: LoreEntry): void {
    const target = this.#cacheTarget();
    const places = this.#places;
    if (target === undefined || places === undefined) return;
    const kept = this.#loreKeeping.then(() => keepCached(target, this.#cacheDeps(places), this.scope.turn, loreKey(entry.id), entry.text, { id: entry.id, title: entry.title, source: entry.source, ...(entry.revision !== undefined ? { revision: entry.revision } : {}) }));
    this.#loreKeeping = kept.then(
      () => undefined,
      () => undefined,
    );
    void this.#tell(kept);
  }

  /** The scene's copy of the prompt map in the session's cache (§11, §4.8): read as it stands on this turn's path, and kept as this turn's work. */
  #sceneMap(): SceneMap {
    return {
      standing: async () => {
        const places = this.#places;
        const entry = (await this.#standingCache()).get(PROMPT_MAP_KEY);
        const text = entry === undefined || places === undefined ? undefined : await readCached(this.#cacheDeps(places), entry);
        return text === undefined ? undefined : { text, ...(entry?.meta !== undefined ? { meta: entry.meta } : {}) };
      },
      keep: async (text, meta) => {
        const target = this.#cacheTarget();
        const places = this.#places;
        if (target !== undefined && places !== undefined) await keepCached(target, this.#cacheDeps(places), this.scope.turn, PROMPT_MAP_KEY, text, meta);
      },
    };
  }

  /** The families whose guide a tool search gave (`tool_search`): the lead's for the whole session, read on this turn's path from the session's cache and kept there as this turn's work; any other agent's for its run. */
  #guidesGiven(): GuidesGiven {
    const lead = (agent: AgentRef): boolean => agent.id === this.#lead.id;
    const leads = async (): Promise<Set<string>> => {
      const places = this.#places;
      const entry = (await this.#standingCache()).get(GUIDES_KEY);
      const text = entry === undefined || places === undefined ? undefined : await readCached(this.#cacheDeps(places), entry);
      let list: unknown = [];
      try {
        if (text !== undefined) list = JSON.parse(text);
      } catch {
        // A list someone spoiled is read as none: each guide is given again, once.
      }
      return new Set(Array.isArray(list) ? list.filter((family): family is string => typeof family === "string") : []);
    };
    return {
      given: async (agent) => (lead(agent) ? leads() : (this.#guides.get(agent.id) ?? new Set())),
      add: async (agent, families) => {
        if (!lead(agent)) {
          const given = this.#guides.get(agent.id) ?? new Set<string>();
          for (const family of families) given.add(family);
          this.#guides.set(agent.id, given);
          return;
        }
        const target = this.#cacheTarget();
        const places = this.#places;
        if (target === undefined || places === undefined) return;
        const given = await leads();
        for (const family of families) given.add(family);
        await keepCached(target, this.#cacheDeps(places), this.scope.turn, GUIDES_KEY, JSON.stringify([...given]));
      },
    };
  }

  /**
   * The briefing's `cache` field: the scratch files carried into this turn, the lore entries kept that
   * this turn's prompt does not hold (the prompt map names those, each with its size and whether the
   * lead keeps it whole), the prompt map, and the host's own files there, each with where it is and
   * its size in tokens, where the host gives a file's size.
   */
  async #cacheFields(places: Places): Promise<Fields> {
    if (this.#seat === undefined || this.#conversation === undefined) return {};
    const d = this.#cacheDeps(places);
    const folder = `${places.session}${CACHE}`;
    const kept = await this.#standingCache();
    const files = await cacheFiles(d);
    const sizes = this.#sizes();
    const size = (path: string): { tokens?: number } => {
      const bytes = files.get(path);
      return bytes === undefined ? {} : { tokens: tokensIn(bytes, sizes) };
    };
    const carried =
      places.turn === undefined
        ? []
        : this.#settings.sessions.carried.flatMap((path) => {
            const entry = kept.get(path);
            return entry === undefined ? [] : [{ path: `${places.turn}${path}`, ...size(`${folder}${entry.file}`) }];
          });
    // An entry this turn's prompt holds is in front of the lead already; the list names what the session keeps beside it.
    const held = new Set((this.#prompt?.facts.activated ?? []).map((entry) => entry.id));
    // A past cache hit is not authorization. Recheck only files we might list, once as today's lead.
    const candidates = [...kept.values()].flatMap((entry) => {
      const id = entry.meta?.["id"];
      return this.#lead.plays === undefined && typeof id === "string" && entry.key === loreKey(id)
        && !held.has(id) && files.has(folder + entry.file) ? [{ id, entry }] : [];
    });
    const current = await loreBatch(this.#env.lore, this.scope, candidates.map(({ id }) => id), this.#lead, this.#halt.signal).catch((error: unknown) => {
      if (!(error instanceof LoreRefused)) throw error;
      this.#env.log.warn("Cached lore could not be verified.", error.fields);
      return new Map<string, LoreEntry[]>();
    });
    const lore = candidates.flatMap(({ id, entry }) => {
      const variants = current.get(id) ?? [];
      if (!shareable(variants, this.#lead)) return [];
      const fresh = variants[0]!;
      if (entry.file !== keptLoreFile(id, fresh.text) || entry.meta?.["source"] !== fresh.source
        || entry.meta?.["title"] !== fresh.title || entry.meta?.["revision"] !== fresh.revision) return [];
      return [{ id, title: fresh.title, path: folder + entry.file, ...size(folder + entry.file) }];
    });
    const map = kept.get(PROMPT_MAP_KEY);
    const host = hostCached(files, d, this.#ownedCacheFiles).map((path) => ({ path, ...size(path) }));
    if (carried.length === 0 && lore.length === 0 && map === undefined && host.length === 0) return {};
    const mapSize = map === undefined ? {} : size(`${folder}${map.file}`);
    return {
      cache: {
        folder,
        ...(carried.length > 0 ? { carried } : {}),
        ...(lore.length > 0 ? { lore } : {}),
        ...(map !== undefined ? { prompt_map: `${folder}${map.file}`, ...(mapSize.tokens !== undefined ? { prompt_map_tokens: mapSize.tokens } : {}) } : {}),
        ...(host.length > 0 ? { host } : {}),
      },
    };
  }

  /**
   * Writes what the lead was told at this run's start, as sent (§5.3 l.489): what the session
   * carried into the turn and the briefing, to the turn folder's `briefing.md`; a later run of the
   * same turn (a continue) to a file of its own beside it, none written over.
   */
  async #writeBriefing(turn: string, sent: readonly KeptMessage[]): Promise<void> {
    const told = sent.filter((message) => message.block === "session:carry" || message.block === "briefing").map((message) => message.text);
    if (told.length === 0) return;
    const env = this.#c.env;
    const first = await env.files.read(this.scope, `${turn}${BRIEFING_FILE}`);
    const file = first.status === "read" ? `briefing.${this.run.replace(/[^A-Za-z0-9_-]/g, "-")}.md` : BRIEFING_FILE;
    const text = joined(told);
    this.#briefed = { file, text };
    this.#tell(env.files.write(this.scope, `${turn}${file}`, { op: "write", text }, "harness"));
  }

  /** The files of the turn's folder a kept request may point into: this run's briefing, and the prompt's views. */
  async #sources(): Promise<PointedFile[]> {
    return [...(this.#briefed !== undefined ? [this.#briefed] : []), ...((await this.#viewTexts) ?? [])];
  }

  /**
   * Pictures of the prompt an agent's request cannot carry: pi's system and assistant messages hold
   * text alone (§10.2). Which message held them and how many are the host's to hear, by the trace
   * alone, and to word for the agent if it will; RPH says nothing of them to any agent.
   */
  /** The prompt's messages with their pictures fitted to what `model` takes (`fitPrompt`), one that cannot be made ready standing as its line of `.prompts/notices.md`. */
  async #fitPictures(messages: readonly Message[], model: Model<Api>): Promise<Message[]> {
    const words = lines(await this.#guidance?.part("notices"));
    return fitPrompt(messages, model, this.#c.pictures.images.fitting(this.#c.env.clock, () => this.#settings.model.pictureFit), (type) => words?.line("notice_picture_left_out", { type }), this.#fits);
  }

  /** The fits of the prompt's pictures, kept for the turn's life: each agent handed the prompt gets the same bytes from one fit (`fitPrompt`). Let go as the turn ends. */
  readonly #fits: PictureFits = new Map();

  #picturesLeft(agent: AgentRef, parent: ParentCall | undefined, pictures: readonly { message: number; count: number }[]): void {
    if (pictures.length > 0) this.#trace.event(agent, parent, { kind: "prompt_notices", notices: [], pictures: [...pictures] });
  }

  /** The lead's intent record, the moment its tag closed (§10.3): to the host, to the trace, and into the turn's folder. Never read, and nothing waits for it. */
  #intent(text: string, by: AgentRef = this.#lead, trace: RunTrace = this.#trace): void {
    const { env } = this.#c;
    trace.event(by, undefined, { kind: "intent", text });
    this.#tell(env.events.intent(this.scope, text));
    const file = this.#opening?.intentFile ?? this.#standingLead?.intentFile;
    const turn = this.#places?.turn;
    if (file === undefined || turn === undefined) return;
    const op = this.#intentWritten ? { op: "append" as const, text: `\n\n${text}` } : { op: "write" as const, text };
    this.#intentWritten = true;
    this.#tell(env.files.write(this.scope, `${turn}${file}`, op, "harness"));
  }

  /** A write begins: where the lead writes its intent record into the turn's folder itself (§10.7), the record begins with it, as it does at its opening tag. */
  #writing(path: string, by: Writer): void {
    const file = this.#opening?.intentFile ?? this.#standingLead?.intentFile;
    const lead = this.#standingLead?.ref ?? this.#lead;
    const turn = this.#places?.turn;
    if (typeof by === "string" || by.id !== lead.id || file === undefined || turn === undefined || plainPath(path) !== plainPath(`${turn}${file}`)) return;
    (this.#standingLead?.trace ?? this.#trace).event(lead, undefined, { kind: "intent_began" });
  }

  /** A write went through: on a connection without tags, the lead writes its intent record into the turn's folder itself (§10.7), and the host is told it as it would be from the tag. */
  async #written(by: { id: string }, path: string): Promise<void> {
    const file = this.#opening?.intentFile ?? this.#standingLead?.intentFile;
    const lead = this.#standingLead?.ref ?? this.#lead;
    const turn = this.#places?.turn;
    if (by.id !== lead.id || file === undefined || turn === undefined || plainPath(path) !== plainPath(`${turn}${file}`)) return;
    const read = await this.#c.env.files.read(this.scope, path);
    if (read.status !== "read" || read.text === "") return;
    (this.#standingLead?.trace ?? this.#trace).event(lead, undefined, { kind: "intent", text: read.text });
    this.#tell(this.#c.env.events.intent(this.scope, read.text));
  }

  /** A picture drawn to go with the reply: it goes, where the reply is not out yet. */
  #withReply(path: string, agent: string): boolean {
    if (this.#released !== undefined) return false;
    this.#pictures.push({ path, agent });
    this.#picturesKept?.keep(this.#pictures);
    return true;
  }

  /** An agent's writes were dropped: its pictures no longer go with the reply. Their files are the harness's, and stay. */
  #unsend(agent: string): void {
    const left = this.#pictures.filter((picture) => picture.agent !== agent);
    if (left.length === this.#pictures.length) return;
    this.#pictures = left;
    this.#picturesKept?.keep(left);
  }

  /**
   * The reply went out: the sink is finished, the host and the trace are told at once, the reply is
   * kept in the turn's folder, and each question rule on the reply is put now, in every form (§5.4).
   */
  #release(text: string, form: ReleaseForm, by: AgentRef, path?: string, parts?: string[], trace: RunTrace = this.#trace): void {
    const { env } = this.#c;
    this.#desk.out();
    this.#draft?.out();
    this.#released = { text, form, ...(parts !== undefined ? { parts } : {}) };
    this.#keep?.sink.finish(this.#standingLead !== undefined ? { ...this.#limits.used } : { ...this.#budget.used });
    const release: Release = { by, form, ...(path !== undefined ? { path } : {}), ...(parts !== undefined ? { parts } : {}), length: text.length, ...(this.#pictures.length > 0 ? { pictures: this.#pictures.map((picture) => picture.path) } : {}) };
    trace.event(by, this.#parents.get(by.id), { kind: "released", release });
    const placed = this.#placement;
    this.#tell(env.events.released(this.scope, placed ? { ...release, accepted: this.#accepted,
      receipt: placed.receipt, sources: placed.sources } : release));
    const turn = this.#places?.turn;
    if (!this.#c.replies && turn !== undefined) this.#tell(env.files.write(this.scope, `${turn}${RELEASED_FILE}`, { op: "write", text }, "harness"));
    // Capture the turn's release mark synchronously for turn windows (before any post-reply tool calls in the same message can run) plus lead/standing entry cursors & queued `rph.said` IDs (RPE 4.75).
    const syncWindows = this.#shared?.turnWatermarks();
    const recording = this.#c.replies ? Promise.resolve() : this.#recordRelease(syncWindows, form, trace.run, this.#leadCall);
    this.#releaseRecorded = recording.catch(() => undefined);
    this.#tell(recording);
    for (const answer of this.#judges?.released(by, text) ?? []) {
      void answer.then(
        (judged) => {
          if (judged !== undefined) this.#replyJudged(by, judged);
        },
        // A judgment that failed fires nothing; the judge's run says why.
        () => undefined,
      );
    }
    // Each sub-agent not kept ends with the reply (§13.4).
    this.#team?.released();
    if (this.#standingWriter?.writing === undefined) this.#coldStanding();
    // His after-release hooks, with the reply as released (§5.4 "Hooks"): what they add goes to the lead's run, which may go on (§10.9).
    const hooks = this.#hooks;
    if (hooks !== undefined) {
      this.#tell(
        hooks.run("after-release", { scope: scopeJson(this.scope), release: { form, text, by: agentJson(by) } }, { agent: by }).then((hooked) => {
          if (hooked.added.length > 0) (this.#standingLead?.runner ?? this.#leadRunner)?.tell(joined(hooked.added));
        }),
      );
    }
    this.#releasedSignal.resolve();
  }

  /** Earlier turns on this turn's line (newest first) for read-only fallback on carryable turn windows (`outline`, `play/*`, `sandbox`, `told`; never `reply`, 4.51). */
  async #earlierTurns(): Promise<EarlierTurnFolder[]> {
    const log = this.#loaded?.log;
    if (log === undefined) return [];
    const tip = log.tip(this.scope.turn) ?? log.leaf;
    const onPath = pathTurns(log, tip)
      .filter((t) => t.entry.turn !== this.scope.turn)
      .reverse();
    const out: EarlierTurnFolder[] = [];
    for (const t of onPath) {
      const turnScope: TurnRequest["scope"] = {
        user: this.scope.user,
        chat: t.entry.played?.chat ?? this.scope.chat,
        session: t.entry.played?.session ?? this.scope.session,
        turn: t.entry.turn,
      };
      const turnPlaces = await this.#c.env.files.places(turnScope).catch(() => undefined);
      if (turnPlaces?.turn !== undefined) out.push({ turn: t.entry.turn, folder: turnPlaces.turn, scope: turnScope });
    }
    return out;
  }

  /** Records the turn's release mark (window watermarks + lead/standing entry cursors + queued `rph.said` IDs) on Pi's `rph.session` document (RPE 4.75). */
  async #recordRelease(syncWindows?: Record<string, number>, form?: ReleaseForm, releaseRun?: string, releaseCall?: number): Promise<void> {
    const seat = this.#seat?.seat;
    const conv = this.#turnConversation;
    if (seat === undefined || this.#left) return;
    const at = this.#c.env.clock.now();
    const turnFolder = this.#places?.turn;
    const windows = syncWindows !== undefined ? syncWindows : turnFolder !== undefined ? await snapshotTurnWindows(this.#c.env.files, this.scope, turnFolder) : {};
    let lead: { conversation: number; entry: number } | undefined;
    const queuedSaid: Record<string, string[]> = {};
    if (conv !== undefined) {
      const handle = await seat.harness.conversation(conv, seat.own);
      if (handle !== undefined) {
        let latest: number | undefined;
        if (form === "tags" || form === "message") {
          const all = await entriesOf(handle, seat.own);
          const cutIdx =
            releaseRun !== undefined && releaseCall !== undefined && releaseCall > 0
              ? all.findIndex((entry) => {
                  if (entry.kind !== "pi.assistant") return false;
                  const msg = entry.model?.[0];
                  if (msg?.role !== "assistant") return false;
                  const stamped = stampOf(msg);
                  return stamped?.run === releaseRun && stamped?.call === releaseCall;
                })
              : -1;
          if (cutIdx > 0) latest = all[cutIdx - 1]!.id as number;
          else if (cutIdx === -1) latest = all.at(-1)?.id as number | undefined;
        } else {
          const page = await handle.entries({ order: "descending" }, 1, undefined, seat.own);
          latest = page.items[0]?.id as number | undefined;
        }
        if (latest !== undefined && latest > 0) lead = { conversation: conv as number, entry: latest };
      }
      const queued = await seat.queuedSaid(conv, seat.own);
      queuedSaid[String(conv)] = queued.map((q) => q.data.id);
    }
    const standingSnap = await this.#c.standing.snapshotCursors(this.scope.user, this.scope.chat, seat);
    Object.assign(queuedSaid, standingSnap.queuedSaid);
    await this.#c.sessionStore.recordRelease(seat, this.scope, {
      turn: this.scope.turn,
      at,
      ...(lead !== undefined ? { lead } : {}),
      standing: standingSnap.standing,
      windows,
      ...(Object.keys(queuedSaid).length > 0 ? { queuedSaid } : {}),
    });
  }

  /**
   * A question about the reply fired: its text was held for the next briefing, the reply being
   * shown already. It is traced now; what its agent did next is told when it next acts, or at once
   * when its work has ended.
   */
  #replyJudged(agent: AgentRef, judged: Judged): void {
    if (![...this.#working].some(({ runner }) => runner.agent.id === agent.id)) {
      this.#late(agent, judged);
      return;
    }
    this.#trace.event(agent, this.#parents.get(agent.id), { kind: "rule_fired", firing: { ...judged.fired.firing, agent, action: "briefing" } });
  }

  /**
   * `write_reply` (§10.6; RPH 1.2.1.3.05, the reply written a part at a time): the turn's one writer,
   * made at the turn's first call on the prompt exactly as it was sent, with the preset's sampling and
   * prefill, and gone on with at every later one, writes the reply or one part of it from the brief
   * and what the call attaches. Its text is kept in the turn's reply draft under the part's name
   * (`reply` for a reply in one piece) and comes back to the caller with the part's name; live, it
   * goes out as it is written and no part is kept.
   */
  async #write(call: WriteCall, ctx: ToolCtx, callerWindow?: (name: string) => string | undefined): Promise<LoopToolResult> {
    const { env } = this.#c;
    const words = this.#words;
    if (this.#desk.released || (this.#desk.taken && (this.#desk.form !== "narrator" || call.live))) return answer(words("second_reply"), true);
    if (call.part !== undefined && !isPartName(call.part)) return answer(words("part_name", { part: call.part }), true);
    const guidance = this.#guidance;
    const draft = this.#draft;
    const part = call.part ?? WHOLE_PART;
    if (draft?.isReleased(part) === true) return answer(words("part_out", { part }), true);
    const partsAtOnce = this.#settings.partsAtOnce;
    const replyMoment = { part, ...(call.beats !== undefined ? { beats: call.beats } : {}) };
    // Resolve who writes before checking concurrency slots when needed for error wording.
    const writerNameForBusy = async (): Promise<string> =>
      this.#writer?.ref.definition ?? this.#standingWriter?.definition.name ?? (guidance === undefined ? "" : ((await guidance.definition(ctx.agent.definition, this.#runOf(ctx.agent)))?.writer ?? ""));
    if (partsAtOnce <= 1) {
      // The turn's writer, where one was made and has not ended: a stretch of its work under way is not set going again.
      const kept = this.#writer !== undefined && this.#team?.gone(this.#writer.ref.id) !== true ? this.#writer : undefined;
      if (kept?.runner.working === true || this.#primaryWriterBusy) return answer(words("writer_busy", { writer: await writerNameForBusy() }), true);
      if (this.#standingWriter !== undefined) return this.#writeStanding(call, ctx, this.#standingWriter);
    } else {
      if (this.#activeParts.has(part) || (call.live && this.#activeParts.size > 0)) {
        return answer(words("writer_busy", { writer: await writerNameForBusy() }), true);
      }
    }
    let freeSlot: (() => void) | undefined;
    if (partsAtOnce > 1) {
      this.#partSlots ??= new PlaceLine(partsAtOnce);
      const held = await this.#partSlots.take(ctx.signal, () => undefined);
      if (held === undefined || ctx.signal.aborted || this.#stopped) return { content: [] };
      freeSlot = held;
      if (this.#desk.released || (this.#desk.taken && (this.#desk.form !== "narrator" || call.live))) {
        freeSlot();
        return answer(words("second_reply"), true);
      }
      if (draft?.isReleased(part) === true) {
        freeSlot();
        return answer(words("part_out", { part }), true);
      }
      if (this.#activeParts.has(part) || (call.live && this.#activeParts.size > 0)) {
        freeSlot();
        return answer(words("writer_busy", { writer: await writerNameForBusy() }), true);
      }
    }
    this.#activeParts.add(part);
    let usePrimary = false;
    let kept: TurnWriter | undefined;
    let secondarySession: string | undefined;
    try {
      // At partsAtOnce > 1, if a standing writer exists and is free, use it; if busy, fall through to a concurrent session of its definition.
      if (partsAtOnce > 1 && this.#standingWriter !== undefined && this.#standingWriter.writing === undefined) {
        return await this.#writeStanding(call, ctx, this.#standingWriter);
      }
      const existing = this.#writer !== undefined && this.#team?.gone(this.#writer.ref.id) !== true ? this.#writer : undefined;
      if (!this.#primaryWriterBusy && (existing === undefined || !existing.runner.working)) {
        usePrimary = true;
        this.#primaryWriterBusy = true;
        kept = existing;
      }
      let ref: AgentRef;
      let fresh: AgentDefinition | undefined;
      if (kept !== undefined) ref = kept.ref;
      else if (this.#standingWriter !== undefined) {
        if (this.#c.replies && this.#opened?.standing) return answer(words("writer_busy", { writer: this.#standingWriter.definition.name }), true);
        // Concurrent secondary session for a standing writer definition when partsAtOnce > 1.
        fresh = this.#standingWriter.definition;
        ref = { id: this.#c.ids(), definition: fresh.name, parent: ctx.agent.id, ...laneOf(fresh) };
      } else {
        // Who writes is in the definitions (§10.6): the writer the caller's own definition names; code names none of its own.
        const writer = guidance === undefined ? undefined : (await guidance.definition(ctx.agent.definition, this.#runOf(ctx.agent)))?.writer;
        const writerRun: RunAs = { ways: ["helper"] };
        const definition = writer === undefined || guidance === undefined ? undefined : await guidance.definition(writer, writerRun);
        if (writer === undefined || guidance === undefined || definition === undefined) {
          // Why there is none, for the file's line to say: none is named, or the one named is missing, switched off or broken.
          const left = writer === undefined || guidance === undefined ? undefined : (await guidance.stack(writer, { run: writerRun })).entries.find((entry) => entry.kind === "definition")?.left;
          return answer(words("no_writer", { ...(writer !== undefined ? { writer } : {}), ...(left !== undefined ? { [left]: true } : {}) }), true);
        }
        // A writer that stands is the chat's session (RPH 4.1), where the host keeps standing sessions: each call is words said to it.
        const routed = usePrimary && definition.standing === true ? await this.#c.standing.route(this.scope, writer, undefined, ctx.agent) : undefined;
        if (definition.standing && this.#c.replies && this.#opened?.standing && !routed) throw new Error("forbidden");
        if (routed !== undefined) {
          const layout = template(await guidance.part(REPLY_PART));
          this.#standingWriter ??= { key: routed.key, definition, layout, shown: false };
          return await this.#writeStanding(call, ctx, this.#standingWriter);
        }
        // The writer carries its definition's lane and tier, as every agent does.
        ref = { id: this.#c.ids(), definition: writer, parent: ctx.agent.id, ...laneOf(definition) };
        fresh = definition;
      }
      // From the first call that names a part, a message to the writer writes no part but the one its own question left owed.
      if (call.part !== undefined && !call.live) this.#parted = true;
      const layout = kept?.layout ?? template(await guidance?.part(REPLY_PART));
      const handed = kept?.handed ?? new Map<string, string>();
      const attached = await this.#attached(ref, handed, call, ctx, replyMoment, callerWindow);
      // For a kept warm writer on part 2+, re-resolve any part-specific `given:` entries (such as `reply:part(<part>)`).
      let partGivenText = "";
      let partGivenFound: readonly HandedText[] = [];
      let partGivenWanted: Wanted[] = [];
      if (kept !== undefined && guidance !== undefined) {
        partGivenWanted = kept.definition.given
          .filter((item) => item.includes("<part>") || item === "reply:part" || item.startsWith("reply:part("))
          .map((item) => ({ ref: item.replaceAll("<part>", part), from: "definition" as const }));
        if (partGivenWanted.length > 0) {
          const resolved = await this.#given(guidance, ref, partGivenWanted, promptSlice(async () => this.#prompt, guidance, this.#reading()), undefined, { task: call.brief, reply: replyMoment });
          partGivenText = resolved.text;
          partGivenFound = resolved.found;
        }
      }
      // What was changed in the draft since the writer last saw it; a writer made anew is given the draft as it stands, as what it has written.
      const changed = draft?.seen() ?? [];
      const written = kept === undefined ? (draft?.parts().map(({ name, text }) => ({ name, text })) ?? []) : [];
      const brief = layout ? layout.render(partFields({ brief: call.brief, ...(call.part !== undefined ? { part: call.part, again: draft?.part(part) !== undefined } : {}), changed: kept === undefined ? [] : changed, written })).text.trim() : call.brief;
      const text = joined([brief, partGivenText, attached.text]);
      const message = placed(userMessage(text, env.clock.now()), WRITER_BRIEF);
      // Each item attached is a thing of the writer's window, which it can let go once its part stands.
      const things = briefPlaced(message, [...partGivenFound, ...attached.found]);
      const parent: ParentCall = { agent: ctx.agent.id, run: this.run, call: ctx.callId };
      this.#parents.set(ref.id, parent);
      let writer: TurnWriter;
      let input: WorkInput;
      const given: string[] = [];
      const sent: SentItem[] = [];
      // A start past its room, a writer's first or a part of one that goes on from all it wrote: nothing starts, and the caller is told the sizes, as a helper's is.
      const refused = async (name: string, size: number, room: number, ratio: number): Promise<LoopToolResult> => {
        env.log.info("A writer was not started: what it starts with would not fit its model.", { agent: ref.id, size, room });
        const said = lines(guidance === undefined ? undefined : await guidance.part(DELEGATION_PART));
        return { ...answer(said?.line("too_large", { agent: name, size, room, attachments: attached.found.map((block) => ({ name: block.name, tokens: tokensOf(block.text, ratio) })) }) ?? "", true), details: { tooLarge: { start: size, room } } };
      };
      if (kept === undefined && fresh !== undefined && guidance !== undefined) {
        const made = await this.#makeWriter(ref, fresh, guidance, parent, { brief: message, things, attached: attached.found, layout, handed, replyMoment, briefText: call.brief });
        if ("tooLarge" in made) return await refused(fresh.name, made.tooLarge.size, made.tooLarge.room, made.tooLarge.ratio);
        writer = made.writer;
        if (!usePrimary) secondarySession = writer.session;
        input = { messages: made.messages };
        given.push(...made.given);
        sent.push(...made.sent);
      } else if (kept !== undefined) {
        // Its next part's first request holds all it wrote and was told so far: weighed as its first was.
        if (kept.contextWindow !== undefined && kept.contextWindow > 0) {
          const size = kept.runner.startTokens(kept.runner.asking ? [userMessage(text, env.clock.now())] : [message]);
          const room = kept.contextWindow - this.#settings.compaction.reserveTokens;
          if (size > room) return await refused(kept.ref.definition, size, room, this.#trace.ratioOf(ref.id) ?? this.#settings.tokens.charsPerToken);
        }
        writer = kept;
        this.#team?.parented(ref.id, parent);
        // The answer to its own question goes as that answer; anything else is a message of its own, whose items its window holds.
        if (kept.runner.asking) input = { message: text };
        else {
          kept.window?.place(things.homes, things.things);
          input = { messages: [message] };
        }
      } else throw new Error("write_reply found neither the turn's writer nor a definition to make one from.");
      given.push(...partGivenFound.map((item) => item.name), ...attached.found.map((item) => item.name));
      // Each counted at the writer's own ratio, its runner made by now.
      const writerRatio = this.#trace.ratioOf(ref.id) ?? this.#settings.tokens.charsPerToken;
      sent.push(...sentOf(partGivenFound, partGivenWanted, writerRatio), ...sentOf(attached.found, attached.wanted, writerRatio));
      if (writer.briefGiven) {
        given.push(WRITER_BRIEF);
        sent.push({ name: WRITER_BRIEF, tokens: tokensOf(call.brief, writerRatio), from: "definition" });
      }
      const check = call.live ? await this.#releaseCheck(ref, "narrator-live") : undefined;
      const shown = call.live
        ? new MessageReply({
            sink: this.#keep?.sink ?? this.#sink,
            stream: true,
            heldSentences: heldSentences(writer.stream, this.#settings.heldSentences, writer.tools > 0),
            tailSentences: this.#settings.tailSentences,
            claim: () => this.#desk.claim("narrator-live"),
            onBegin: () => this.#say("writing"),
            onReleased: (text) => this.#release(text, "narrator-live", ref),
            ...(check !== undefined ? { beforeRelease: check } : {}),
          })
        : undefined;
      // A part shows nothing, and the rules on the reply look at it as it is written all the same.
      writer.channel.to = shown ?? new SilentReply();
      // What of a live reply the player was shown, for a mark that the run ended unfinished.
      if (shown !== undefined) this.#channels.push(shown);
      writer.live = call.live;
      if (!call.live) this.#say("writing");
      if (kept === undefined) {
        // The writer stands in the team as a sub-agent does: the user's limits hold for it and for what it
        // starts, and its question comes back as this call's answer, for the agent that called to answer.
        // Its session's cache is kept until it ends, so a later part does not pay for the prompt again.
        const refusedEnlist = await this.#team?.enlist(ref, writer.runner, parent, ctx, { session: writer.session, ended: (outcome, by) => this.#stretchEnded(writer, outcome, by), before: () => changesText(writer.layout, this.#draft?.seen() ?? []) });
        if (refusedEnlist !== undefined) return refusedEnlist;
        if (usePrimary) this.#writer = writer;
      }
      // A stop that came while the writer was being made fired before any listener was on it: from here
      // on nothing is awaited until the writer's work is tracked and listening, so this is the last look.
      if (ctx.signal.aborted || this.#stopped) return { content: [] };
      if (usePrimary) this.#owed = undefined;
      const hadBefore = this.#draft?.part(part) !== undefined;
      const beforeRev = this.#draft?.revision(part) ?? 0;
      const work = writer.runner.start(input, { parent, given, sent });
      const entry = { runner: writer.runner, work };
      this.#track(entry);
      const stop = (): void => work.stop();
      ctx.signal.addEventListener("abort", stop, { once: true });
      let outcome: AgentOutcome;
      try {
        outcome = await work.done;
      } finally {
        this.#working.delete(entry);
        ctx.signal.removeEventListener("abort", stop);
      }
      if (outcome.status === "asked" && this.#team !== undefined) {
        // The part waits for the answer: the stretch that answers the question writes it.
        if (!call.live && usePrimary) this.#owed = part;
        return this.#team.asked(ref, outcome);
      }
      // Why there is no reply is the file's to say, by how the writer's work ended; the error's own words are the model layer's or the provider's, for whoever runs the host.
      if (outcome.error !== undefined && outcome.error !== "") env.log.warn("The writer's work ended in an error.", { writer: ref.definition, status: outcome.status, error: outcome.error });
      const hit = outcome.limit;
      const floor: JsonObject = hit?.floor !== undefined ? { floor: hit.floor, left: hit.max - hit.value } : {};
      const failedWords = { writer: ref.definition, ...(outcome.status === "failed" || outcome.status === "limit" || outcome.status === "stopped" ? { [outcome.status]: true } : {}), ...(hit !== undefined ? { hit: { limit: hit.limit, is: { [hit.limit]: true }, per: hit.per, max: hit.max, value: hit.value, ...floor } } : {}) };
      // Stopped by the least room for an answer, with the limit not passed: its own line says what was left, and that its call was not made for it.
      const unwritten = outcome.status === "limit" && hit?.floor !== undefined ? "not_written_floor" : "not_written";
      if (shown !== undefined) return shown.released ? { content: [{ type: "text", text: shown.shown }] } : answer(words(unwritten, failedWords), true);
      const afterPart = this.#draft?.part(part);
      const wroteViaWindow = afterPart !== undefined && afterPart.text.trim() !== "" && (this.#draft?.revision(part) ?? 0) > beforeRev;
      if (outcome.status !== "done" || (!wroteViaWindow && outcome.text.trim() === "")) return answer(words(unwritten, failedWords), true);
      const prose = wroteViaWindow ? afterPart.text : outcome.text;
      const stood = wroteViaWindow ? this.#adoptPart(part, ref, parent, hadBefore, call.beats) : await this.#keepPart(part, outcome.text, ref, parent, call.beats);
      const head = words("part_written", { writer: ref.definition, agent: ref.id, part, order: stood.order, count: stood.count, ...(stood.file !== undefined ? { file: stood.file } : {}), ...(stood.again ? { again: true } : {}) });
      return { content: [{ type: "text", text: joined([head ?? "", prose, ...attached.reports]) }] };
    } finally {
      this.#activeParts.delete(part);
      if (usePrimary) this.#primaryWriterBusy = false;
      if (secondarySession !== undefined) this.#c.models.ended?.(this.scope.user, secondarySession);
      freeSlot?.();
    }
  }

  /**
   * `write_reply` to the writer that stands (RPH 4.1): the brief framed by `.prompts/reply-part.md`
   * as for the turn's writer (the draft as it stands at the turn's first call, what was changed in it
   * since at every later one, and the part), said to its session with `wait`, with what the call
   * attaches. Its stretch is laid the turn's prompt before its work (`#writerLaid`); its last words
   * are the part, kept in the draft as the turn's writer's are; live, they go out as they are written.
   */
  async #writeStanding(call: WriteCall, ctx: ToolCtx, writer: StandingWriter): Promise<LoopToolResult> {
    const words = this.#words;
    const name = writer.definition.name;
    if (writer.writing !== undefined) return answer(words("writer_busy", { writer: name }), true);
    const team = this.#team;
    if (team === undefined) throw new Error("write_reply was called before the turn's team was made.");
    const draft = this.#draft;
    const part = call.part ?? WHOLE_PART;
    if (ctx.signal.aborted || this.#stopped) return { content: [] };
    const writing: NonNullable<StandingWriter["writing"]> = { live: call.live, part, ...(call.beats !== undefined ? { beats: call.beats } : {}), channel: new SwitchedReply(new SilentReply()) };
    if (this.#c.replies && this.#opened?.standing) {
      if (!draft || call.live || !this.#admission?.current() || writer.key === this.#lead.key) throw new Error("forbidden");
      const destination = await this.#c.standing.openLead(this.scope, writer.key);
      writing.delegate = await this.#c.replies.delegate(this.scope, ctx, this.#opened, destination,
        { definition: name, ...laneOf(writer.definition) }, part, call.beats);
    }
    const { delegate } = writing;
    const layout = delegate ? template(await loadGuidance(this.#c.env.files, this.scope).part(REPLY_PART)) : writer.layout;
    const ready = async () => {
      const latest = await loadGuidance(this.#c.env.files, this.scope).layered("prompts", REPLY_PART);
      if (!latest) return !layout;
      return !!layout && !latest.off && !latest.broken && latest.path === layout.source.path &&
        latest.level === layout.source.level && createHash("sha256").update(latest.text).digest("hex") === layout.source.hash;
    };
    if (writer.writing || ctx.signal.aborted || this.#stopped) throw new Error("forbidden");
    const hadBefore = draft?.part(part) !== undefined;
    const beforeRev = draft?.revision(part) ?? 0;
    const parts = draft?.parts() ?? [];
    // A refused handoff must leave unseen changes available to the next call.
    const changed = delegate ? parts.filter(p => p.since.length).map(p => ({ part: p.name, edits: p.since })) : draft?.seen() ?? [];
    const fields = partFields({ brief: call.brief, ...(call.part !== undefined ? { part, again: hadBefore } : {}),
      changed: writer.shown ? changed : [], written: writer.shown ? [] : parts });
    const render = () => layout ? layout.render(fields).text.trim() : call.brief;
    const send = (text: string, frame?: import("../agents/player").WriterFrame) =>
      team.writeTo(writer.key, { text, attach: call.attach, purpose: "part" }, ctx, frame);
    if (!delegate) writer.shown = true;
    writer.writing = writing;
    if (!call.live) this.#say("writing");
    const said = await (delegate ? delegate.deliver(layout?.source ?? null, fields, render, ready, send) : send(render())).finally(() => {
      writer.writing = undefined;
    });
    const back = said.answer;
    // A question back, words that reached nobody: as `say` answers them.
    if (back.kind !== "answered") return said.said;
    if (delegate) {
      draft!.seen();
      writer.shown = true;
    }
    const failed = { writer: name, ...(back.status === "failed" || back.status === "limit" || back.status === "stopped" ? { [back.status]: true } : {}) };
    if (call.live) return writing.shown?.released === true ? { content: [{ type: "text", text: writing.shown.shown }] } : answer(words("not_written", failed), true);
    const afterPart = draft?.part(part);
    const wroteViaWindow = afterPart !== undefined && afterPart.text.trim() !== "" && (draft?.revision(part) ?? 0) > beforeRev;
    if (back.status !== "done" || (!wroteViaWindow && back.words.trim() === "")) return answer(words("not_written", failed), true);
    // Its stretch's agent wrote it; words taken into a stretch already at work were written by the session's.
    if (writing.delegate && (!writing.ref || wroteViaWindow || back.by !== writer.key)) throw new Error("forbidden");
    const by: AgentRef = writing.ref ?? { id: writer.key, definition: name, key: writer.key, ...laneOf(writer.definition) };
    const parent: ParentCall = { agent: ctx.agent.id, run: this.run, call: ctx.callId };
    const prose = wroteViaWindow ? afterPart.text : back.words;
    const stood = wroteViaWindow ? this.#adoptPart(part, by, parent, hadBefore, call.beats) :
      await this.#keepPart(part, back.words, by, parent, call.beats, delegate && (async () => {
        writer.accepted = await delegate.accept(by, back.stretch, back.words);
      }));
    const head = words("part_written", { writer: name, agent: by.id, part, order: stood.order, count: stood.count, ...(stood.file !== undefined ? { file: stood.file } : {}), ...(stood.again ? { again: true } : {}) });
    return { content: [{ type: "text", text: joined([head ?? "", prose, ...said.reports]) }] };
  }

  /**
   * What the writer's stretch is made with besides (`StretchInput.fixed`), as the turn's writer is
   * made: the prompt as sent where its definition is given it (`prompt:*`), its prefilled start kept
   * for the very end; the preset's sampling and the reply's longest answer; where its text goes; and
   * the brief its definition names left out of what it is handed, the brief being its inbox's words.
   */
  #writerLaid(writer: StandingWriter, input: StretchInput, writing: NonNullable<StandingWriter["writing"]>): Pick<StretchInput, "fixed" | "channel" | "leave" | "warmBetween" | "reply"> {
    const req = this.#req;
    const givesPrompt = writer.definition.given.some((item) => item.startsWith("prompt:*"));
    const prefill = req.prefill !== undefined && req.prefill !== "" ? req.prefill : undefined;
    const last = req.prompt.at(-1);
    const messages = !givesPrompt ? [] : req.prefill !== undefined && last?.role === "assistant" && promptText(last) === req.prefill ? req.prompt.slice(0, -1) : req.prompt;
    const fixed = { messages, ...(this.#roleMark !== undefined ? { mark: this.#roleMark } : {}), fit: (laid: readonly Message[], model: Model<Api>) => this.#fitPictures(laid, model), ...(this.#prompt !== undefined ? { prompt: this.#prompt } : {}), ...(req.presetSampling !== undefined ? { sampling: req.presetSampling } : {}), ...(req.replyMaxTokens !== undefined ? { maxTokens: req.replyMaxTokens } : {}), ...(prefill !== undefined ? { prefill } : {}) };
    const leave = writer.definition.given.includes(WRITER_BRIEF) ? [...(input.leave ?? []), WRITER_BRIEF] : input.leave;
    writer.session = input.session;
    this.#lentChannels.add(writing.channel);
    // Between its `write_reply` calls its last stretch is kept warm, as the turn's writer is, while the turn's run is open.
    return { fixed, channel: writing.channel, ...(leave !== undefined ? { leave } : {}), warmBetween: Turn.#warmRead(this.#tie), reply: { part: writing.part, ...(writing.beats !== undefined ? { beats: writing.beats } : {}) } };
  }

  /** The writer's stretch, made: its agent writes the part; live, its text goes to the player as it is written, as the turn's writer's does. */
  async #writerMade(writer: StandingWriter, writing: NonNullable<StandingWriter["writing"]>, ref: AgentRef): Promise<void> {
    writing.ref = ref;
    writer.stretch = ref.id;
    if (!writing.live || writing.shown !== undefined) return;
    const check = await this.#releaseCheck(ref, "narrator-live");
    // The turn's run ended while its check was read: its channel was let go, and stays so.
    if (!this.#lentChannels.has(writing.channel)) return;
    const shown = new MessageReply({
      sink: this.#keep?.sink ?? this.#sink,
      stream: true,
      heldSentences: heldSentences(this.#rulesRun().stream(ref), this.#settings.heldSentences, writer.definition.tools.length > 0),
      tailSentences: this.#settings.tailSentences,
      claim: () => this.#desk.claim("narrator-live"),
      onBegin: () => this.#say("writing"),
      onReleased: (text) => this.#release(text, "narrator-live", ref),
      ...(check !== undefined ? { beforeRelease: check } : {}),
    });
    writing.channel.to = shown;
    writing.shown = shown;
    this.#channels.push(shown);
  }

  /**
   * The turn's writer, made as any agent is (§10.6): its tools as its definition words them, its
   * opening block by the one builder, the prompt as it was sent, what its definition's `given:` names
   * and the files pinned for it, then the brief, and the prefilled start at the very end; its window
   * over the brief and the items attached to it, and its runner, whose channel each stretch sets.
   * Its session is its own, as a sub-agent's is: never the lead's cached front or thread (§10.2, §11).
   */
  async #makeWriter(ref: AgentRef, definition: AgentDefinition, guidance: Guidance, parent: ParentCall, start: { brief: Message; things: Placed; attached: readonly NamedText[]; layout: TemplatePart | undefined; handed: Map<string, string>; replyMoment: { part: string; beats?: string[] }; briefText: string }): Promise<{ writer: TurnWriter; messages: Message[]; given: string[]; sent: SentItem[] } | { tooLarge: { size: number; room: number; ratio: number } }> {
    const { env } = this.#c;
    const req = this.#req;
    const name = definition.name;
    const session = this.#c.ids();
    const writerRun: RunAs = { ways: ["helper"] };
    const held = this.#registry?.hold(definition.tools) ?? { tools: [], missing: [] };
    // Its tools as its definition words them, filtered by its rights.
    const permitted = filterPermittedTools(held.tools, definition, { ...(this.#registry !== undefined ? { registry: this.#registry } : {}), played: ref.plays !== undefined });
    const tools = await worded(permitted, guidance.as(name));
    // Its opening block is made as any agent's is, by the one builder (§10.6: an agent like the others), naming its own folder where its host gives it one.
    const own = await ownFolderOf(this.#env.files, this.scope, ref, tools);
    // The writer runs as a helper, with no sampling of its own: the preset's comes by its settings.
    const means = await this.#means(guidance, name, writerRun);
    const block = await openingOf({ guidance, agent: name, definition, tools, ratio: ratioOn(callTerms(this.#settings, undefined, { ratios: this.#c.ratios, user: this.scope.user }), means.connection.label), isTool: (tool) => this.#registry?.has(tool) ?? false, skills: means.skills, fields: fieldsOf(ref), log: env.log, ...(own !== undefined ? { own } : {}), run: writerRun });
    const { connection } = means;
    const model = await this.#c.models.agentModel(connection.choice);
    this.#c.usage.gauge(this.scope, this.run, ref.id, model.limits.contextWindow?.tokens ?? 0, model.limits.maxTokens?.tokens ?? 0);
    const at = env.clock.now();
    const messages: Message[] = [];
    // What it is handed, by name, as its start record names it: only what its request holds; and each with its size and who chose it.
    const given: string[] = [];
    const sent: SentItem[] = [];
    // The preset's sampling comes by its settings; a writer has none of its own. Its counts are made at its connection's own reports' ratio.
    const terms = callTerms(this.#settings, undefined, { ratios: this.#c.ratios, user: this.scope.user });
    const counted = (): number => this.#trace.ratioOf(ref.id) ?? ratioOn(terms, connection.label);
    const ratio = counted();
    // What it reaches through tool_use, judged as a sub-agent's is: by its fixed list, what is out of its reach, and its definition's tool states.
    const writerCanUse = (tool: { name: string; family: string; right?: string }): boolean => canUseTool(definition, tool, { ...(this.#registry !== undefined ? { registry: this.#registry } : {}), played: ref.plays !== undefined });
    const reachable = reachableName(tools, definition.outOfReach, (tool) => this.#registry?.hold([tool]).tools[0], definition.toolStates, writerCanUse);
    const gate = this.#agentRuns().gate(ref, parent, ownOf(counted, tools, reachable, (tool) => this.#registry?.hold([tool]).tools[0], (tool) => leavesOf(guidance.as(name), tool)));
    // The prompt's messages by their places in it, for each request's parts.
    const promptAt = new Map<Message, number>();
    const promptContext: Message[] = [];
    const givesPrompt = definition.given.some((item) => item.startsWith("prompt:*"));
    const prefilled = req.prefill !== undefined && req.prefill !== "";
    if (givesPrompt) {
      // A prefilled start is the prompt's last message; it is kept for the very end, where the writer goes on from it.
      const last = req.prompt.at(-1);
      const prompt = req.prefill !== undefined && last?.role === "assistant" && promptText(last) === req.prefill ? req.prompt.slice(0, -1) : req.prompt;
      const made = promptMessages(prompt, model.model, at, this.#roleMark);
      const converted = { ...made, messages: await this.#fitPictures(made.messages, model.model) };
      this.#picturesLeft(ref, parent, converted.pictures);
      converted.messages.forEach((message, index) => promptAt.set(message, index));
      promptContext.push(...converted.messages.map((message) => placed(message, "prompt")));
      if (req.prompt.length > 0) {
        const refs = definition.given.filter((item) => item.startsWith("prompt:*"));
        given.push(...refs);
        const tokens = promptTokens(converted.messages, ratio, terms.pictureTokens) + (prefilled ? tokensOf(req.prefill ?? "", ratio) : 0);
        sent.push(...refs.map((ref_) => ({ name: ref_, tokens, from: "definition" as const })));
      }
    }
    const writerOpening = { first: !givesPrompt || promptContext.length === 0, baseline: block.sections };
    // Everything else its definition's `given:` names but its own blocks (the prompt, the brief), and
    // each file pinned for it, read whole now, as a sub-agent's run is handed them (R-174).
    const wanted: Wanted[] = [...definition.given.filter((item) => !item.startsWith("prompt:*") && item !== WRITER_BRIEF).map((item) => ({ ref: item.replaceAll("<part>", start.replyMoment.part), from: "definition" as const })), ...(await pinsOf(guidance, name, env.log, writerRun))];
    let givenFound: readonly NamedText[] = [];
    if (wanted.length > 0) {
      const found = await this.#given(guidance, ref, wanted, promptSlice(async () => this.#prompt, guidance, this.#reading()), undefined, { task: start.briefText, reply: start.replyMoment });
      if (found.text !== "") messages.push(placed(systemMessage(found.text, at), wanted.map((item) => item.ref).join(", ")));
      given.push(...found.handed);
      givenFound = found.found;
      sent.push(...sentOf(found.found, wanted, ratio));
    }
    messages.push(start.brief);
    if (prefilled) {
      const prefill = placed(assistantMessage(req.prefill ?? "", model.model, at), "prompt");
      // In the prompt's place of its last message, where that message was the prefilled start.
      if (givesPrompt && promptAt.size < req.prompt.length) promptAt.set(prefill, req.prompt.length - 1);
      messages.push(prefill);
    }
    // Never cut, never silent (§10.5): its first request (the prompt, its block, what it is given, its brief and the prefilled start), as its runner will count it, against its model's window less the reserve for its reply; past it, it is not made and its caller is told the sizes, to decide.
    const contextWindow = model.limits.contextWindow?.tokens;
    if (contextWindow !== undefined && contextWindow > 0) {
      const size = firstRequestTokens({ opening: writerOpening, context: promptContext, tools, terms }, messages, ratio);
      const room = contextWindow - this.#settings.compaction.reserveTokens;
      if (size > room) return { tooLarge: { size, room, ratio } };
    }
    const rules = this.#rulesRun();
    const stream = rules.stream(ref);
    // Each stretch says where its text goes: a part of the draft, which shows nothing, or the reply live.
    const channel = new SwitchedReply(new SilentReply());
    await this.#unregistered(name, held.missing, "Tools the writer's definition lists are registered by nobody; it holds the rest.");
    // Its window holds the prompt and the brief as its own work: what it can let go of is what it was handed by name and the results of its own calls.
    const window = await this.#windows?.open(ref, { session, placed: start.things, ratio: counted, rescue: rescueOf(gate, ref) });
    const parts = partsOf({ prompt: { at: promptAt, turn: this.#prompt }, given: [...givenFound, ...start.attached] });
    const loop = await this.#own(ref);
    // Each file pinned for the writer, handed again before its next request where it changed (4.103), as the lead's are.
    const watching = this.#c.watches;
    const writerSlice = promptSlice(async () => this.#prompt, guidance, this.#reading());
    const handedAgain =
      watching === undefined
        ? undefined
        : pinsAgain({
            watches: watching,
            scope: this.scope,
            handed: givenFound,
            pins: wanted.filter((item) => item.from === "pin").map((item) => item.ref),
            find: async (names) => await this.#given(guidance, ref, names.map((item) => ({ ref: item, from: "again" as const })), writerSlice),
            lay: async (again) => layAgain(again, template(await guidance.part(GIVEN_PART)), window, this.#c.env.clock.now()),
          });
    const runner = new AgentRunner({
      evidence: stockRunner(this.#c.env, this.#c.evidence, () => this.#seat?.seat)?.({ agent: ref, trace: this.#trace, session }, loop),
      ...(handedAgain !== undefined ? { again: handedAgain } : {}),
      agent: ref,
      trace: this.#trace,
      model: model.model,
      streamFn: model.streamFn,
      ...(model.next !== undefined ? { next: model.next } : {}),
      connection: connection.label,
      session,
      thinkingLevel: model.thinkingLevel,
      ...(model.asked !== undefined ? { effortSet: model.asked } : {}),
      terms,
      opening: writerOpening,
      ...(promptContext.length > 0 ? { context: promptContext } : {}),
      tools,
      texts: await this.#textsOf(name),
      settings: () => ({ ...(req.presetSampling !== undefined ? { sampling: req.presetSampling } : {}), ...(req.replyMaxTokens !== undefined ? { maxTokens: req.replyMaxTokens } : {}) }),
      limits: means.limits,
      turn: this.#budget,
      stream,
      runEnd: rules.runEnd,
      afterMessage: rules.afterMessage,
      runStart: rules.runStart,
      ...(this.#judges !== undefined ? { questions: this.#judges } : {}),
      gate,
      ...this.#fallbackOf(guidance, definition),
      channel,
      ...this.#keeper(ref),
      ...(this.#hooks !== undefined ? { atRunEnd: () => this.#hooks?.atRunEnd(this.scope, { agent: ref, parent: this.#parents.get(ref.id) ?? parent }) ?? Promise.resolve(undefined) } : {}),
      operation: "writer",
      // The prompt's front, which its request holds where it is given the prompt: marked there as the lead's is. Whether the chat is in play it is not told, as before.
      cache: () => (this.#front.length > 0 ? { front: this.#front } : {}),
      // Its conversation is read again at its next part, whether or not it holds a tool; kept warm between its stretches while the reply is not released.
      readAgain: true,
      warmBetween: () => this.#warmBetween() && this.#team?.gone(ref.id) !== true,
      reader: async (ctx, question, sources) => (await this.#team?.reader(question, sources, ctx)) ?? { content: [] },
      describe: window !== undefined ? windowed(window, parts) : parts,
      ...(window !== undefined ? { point: window.point() } : {}),
      loop,
      resumeParked: () => (loop.conversation !== undefined && this.#team !== undefined ? this.#team.resumeParked(loop.conversation) : Promise.resolve()),
      cancelParked: this.#team?.parkCleanup({ agent: ref, operation: "writer", session }, loop),
    });
    const enrolled = runnerControls(this.#trace, { runner, model, connection });
    if (enrolled) await enrolled;
    const writer: TurnWriter = { conversation: () => loop.conversation, ref, definition, runner, channel, stream, session, window, tools: tools.length, layout: start.layout, handed: start.handed, briefGiven: definition.given.includes(WRITER_BRIEF), live: false, ...(contextWindow !== undefined ? { contextWindow } : {}) };
    return { writer, messages, given, sent };
  }

  /**
   * What `write_reply` attaches (`attach`), found as `delegate` finds it: the caller's own window
   * among it, whole even where let go, and the draft (`reply:<part>`, `reply:*`) as it stands. Each
   * item the writer was handed before with the same text is not handed again; one whose text changed
   * is handed again, marked so. Laid out by the given part; each name nobody could give is a line of
   * the call's answer, as `delegate` says it.
   */
  async #attached(ref: AgentRef, handed: Map<string, string>, call: WriteCall, ctx: ToolCtx, replyMoment?: { part: string; beats?: string[] }, callerWindow?: (name: string) => string | undefined): Promise<{ text: string; found: NamedText[]; wanted: Wanted[]; reports: string[] }> {
    const guidance = this.#guidance;
    if (call.attach.length === 0 || guidance === undefined) return { text: "", found: [], wanted: [], reports: [] };
    const [layout, delegation] = await Promise.all([guidance.part(GIVEN_PART), guidance.part(DELEGATION_PART)]);
    const said = lines(delegation);
    const wanted: Wanted[] = call.attach.map((name) => ({ ref: replyMoment !== undefined ? name.replaceAll("<part>", replyMoment.part) : name, from: "delegate" }));
    const callers = this.#windows?.of(ctx.agent);
    const windowRead = callers !== undefined ? (name: string) => callers.text(name) : callerWindow;
    const slice = promptSlice(async () => this.#prompt, guidance, this.#reading());
    const given = await attach({ signal: ctx.signal, env: this.#env, scope: this.scope, lines: said, most: this.#settings.perCall, moment: { task: call.brief, ...(replyMoment !== undefined ? { reply: replyMoment } : {}) }, slice, draft: (name) => this.#draftText(name), ...this.#sharedText(), ...(windowRead !== undefined ? { window: windowRead } : {}) }, ref, wanted);
    const fresh = given.blocks.filter((block) => handed.get(block.name) !== block.text).map((block) => ({ name: block.name, text: block.text, had: handed.has(block.name) }));
    for (const block of fresh) handed.set(block.name, block.text);
    const found = fresh.map(({ name, text }) => ({ name, text }));
    const part = template(layout);
    // Without the given part, what is handed goes as it is, one after another.
    const text = fresh.length === 0 ? "" : (part?.render({ attachments: fresh.map(({ name, text: body, had }) => ({ name: marksOff(name), text: body, ...(had ? { changed: true } : {}) })) }).text ?? joined(found.map((item) => item.text)));
    const reports = given.missing.flatMap((name) => said?.line("missing", { ...fieldsOf(ref), ref: name }) ?? []);
    return { text: joined([text]), found, wanted, reports };
  }

  /** A part of the reply draft by the name it is attached by (`reply:<part>`), or the whole draft (`reply:*`), as it stands now; none where the draft holds no such part. */
  #draftText(name: string): string | undefined {
    const draft = this.#draft;
    const part = name.slice("reply:".length);
    if (part !== "*") return draft?.part(part)?.text;
    return draft === undefined || draft.parts().length === 0 ? undefined : draft.joined("\n".repeat(this.#settings.partsJoin + 1));
  }

  /**
   * A stretch of the writer's work that a message set going ended (`agent_message`). In a turn in
   * which no `write_reply` named a part, its text is the reply's one part, as the writer's last draft
   * was before parts; once one has, a message to the writer is a talk and writes no part, but the
   * stretch that answers the writer's own question writes the part that question left owed.
   */
  #stretchEnded(writer: TurnWriter, outcome: AgentOutcome, parent: ParentCall): void {
    if (writer.live || outcome.status !== "done" || outcome.text.trim() === "") return;
    const part = this.#parted ? this.#owed : WHOLE_PART;
    if (part === undefined) return;
    this.#owed = undefined;
    this.#tell(this.#keepPart(part, outcome.text, writer.ref, parent));
  }

  /**
   * The writer's text kept in the draft as a part, under the call `parent` names: written, or written
   * again in its place; the trace told; and the call's answer, which holds the part whole, named
   * `reply:<part>` in the caller's window.
   */
  async #keepPart(name: string, text: string, by: AgentRef, parent: ParentCall, beats?: readonly string[], accept?: () => Promise<void>): Promise<{ order: number; count: number; file?: string; again: boolean }> {
    const draft = this.#draft;
    if (draft === undefined) return { order: 0, count: 0, again: false };
    const had = draft.part(name);
    const refusal = await this.#c.localBooks?.blocked(this.scope, [...this.#workflowsHanded, ...this.#chosen], "draft.accept");
    if (refusal) throw new Error(refusal);
    const owner = this.#c.replies;
    if (accept) await accept();
    else if (owner) await owner.change(this.scope, { by, run: this.run, call: parent.call }, "write", name, { text }, beats);
    const { part, again } = owner ? { part: draft.part(name)!, again: !!had } : draft.write(name, text, by, undefined, beats);
    const file = draft.file(part);
    this.#trace.event(by, this.#parents.get(by.id), { kind: "reply_part", part: name, order: part.order, op: again ? "rewritten" : "written", by, callId: parent.call, length: text.length, ...(file !== undefined ? { file } : {}) });
    this.#wholeIn(parent.agent, name, `call:${parent.call}`);
    return { order: part.order, count: draft.parts().length, ...(file !== undefined ? { file } : {}), again };
  }

  /** Adopts prose already written to `window:reply` during `write_reply`, recording trace and window metadata without overwriting the draft part. */
  #adoptPart(name: string, by: AgentRef, parent: ParentCall, again: boolean, beats?: readonly string[]): { order: number; count: number; file?: string; again: boolean } {
    const draft = this.#draft;
    const part = draft?.adoptWritten(name, by, beats);
    if (draft === undefined || part === undefined) return { order: 0, count: 0, again: false };
    const file = draft.file(part);
    this.#trace.event(by, this.#parents.get(by.id), { kind: "reply_part", part: name, order: part.order, op: again ? "rewritten" : "written", by, callId: parent.call, length: part.text.length, ...(file !== undefined ? { file } : {}) });
    this.#wholeIn(parent.agent, name, `call:${parent.call}`);
    return { order: part.order, count: draft.parts().length, ...(file !== undefined ? { file } : {}), again };
  }

  /**
   * The newest thing of an agent's window that holds a part whole goes by `reply:<part>` there, and
   * says how many changes were made to the part since; the one before is an earlier whole text. The
   * lead's is kept with the draft, so that a run that goes on with the turn names it again.
   */
  #wholeIn(agent: string, part: string, thing: string): void {
    if (agent === this.#lead.id) this.#draft?.hold(part, thing);
    this.#nameIn(agent, part, thing, this.#draft?.part(part)?.edits ?? 0);
  }

  /** `reply:<part>` in an agent's window names `thing`, which held the part whole when it had had `since` edits. */
  #nameIn(agent: string, part: string, thing: string, since: number): void {
    this.#windows?.of({ id: agent })?.name(
      `reply:${part}`,
      thing,
      () => {
        const edits = (this.#draft?.part(part)?.edits ?? since) - since;
        return { part, ...(edits > 0 ? { edits } : {}) };
      },
      { part, earlier: true },
    );
  }

  /**
   * `reply_edit` (RPH 1.2.1.3.05): a part of the draft mended in place, a passage or the whole; the
   * writer is shown the change the next time it is asked for anything. Its answer is short, the
   * change where it now stands, the part's size and the file that holds it whole, so that many small
   * edits add no copies of the part to the caller's window.
   */
  async #editPart(call: EditCall, ctx: ToolCtx): Promise<LoopToolResult> {
    const words = this.#words;
    if (ctx.right === "lent") {
      const role = this.#shared?.role(ctx.agent, "reply");
      if (role !== "owner" && role !== "writer") return answer(words("not_held", { tool: "reply_edit" }), true);
    }
    if (this.#desk.released || (this.#desk.taken && this.#desk.form !== "narrator")) return answer(words("second_reply"), true);
    if (!isPartName(call.part)) return answer(words("part_name", { part: call.part }), true);
    const draft = this.#draft;
    const names = draft?.parts().map((part) => part.name) ?? [];
    if (draft === undefined || draft.part(call.part) === undefined) return answer(words("no_part", { part: call.part, part_count: names.length, ...(names.length > 0 ? { parts: names } : {}) }), true);
    if (draft.isReleased(call.part)) return answer(words("part_out", { part: call.part }), true);
    const edit: PartEdit | undefined = call.text !== undefined ? { text: call.text } : call.old !== undefined && call.new !== undefined ? { old: call.old, new: call.new, all: call.all } : undefined;
    if (edit === undefined) return answer(words("part_unasked", { part: call.part }), true);
    const refusal = await this.#c.localBooks?.blocked(this.scope, [...this.#workflowsHanded, ...this.#chosen], "draft.edit");
    if (refusal) return answer(refusal, true);
    const owner = this.#c.replies;
    if (owner && (!ctx.admission || ctx.signal.aborted)) return answer(words("not_held", { tool: "reply_edit" }), true);
    const result = owner && mend(draft.part(call.part)!.text, edit);
    if (owner && result?.ok) await owner.change(this.scope, { by: ctx.agent, run: ctx.run, call: ctx.callId, admission: ctx.admission }, "edit", call.part, edit);
    const edited = !result ? draft.edit(call.part, edit, ctx.agent) : !result.ok ? result :
      { ok: true as const, part: draft.part(call.part)!, times: result.times, at: result.at === undefined ? undefined :
        lineAt(result.text, result.at) };
    if (!edited.ok) {
      if (edited.why === "part_out") return answer(words("part_out", { part: call.part }), true);
      return answer(words(edited.why === "ambiguous" ? "part_several" : "part_unmatched", { part: call.part, ...(edited.times !== undefined ? { times: edited.times } : {}) }), true);
    }
    const { part } = edited;
    const file = draft.file(part);
    this.#trace.event(ctx.agent, this.#parents.get(ctx.agent.id), { kind: "reply_part", part: part.name, order: part.order, op: "edited", by: ctx.agent, callId: ctx.callId, length: part.text.length, ...(file !== undefined ? { file } : {}) });
    const fields = { part: part.name, chars: part.text.length, ...(file !== undefined ? { file } : {}) };
    // The whole text the caller gave stands in its own call: that is the part's newest whole text in its window.
    if ("text" in edit) {
      this.#wholeIn(ctx.agent.id, part.name, `work:${ctx.callId}..${ctx.callId}`);
      return answer(words("part_replaced", fields));
    }
    return answer(words("part_edited", { ...fields, ...(edited.times > 1 ? { times: edited.times } : {}), at: edited.at ?? "" }));
  }

  /** `reply_release`: the draft's parts in their order as one reply, part by part through a named part (`reply.releaseParts`), or a file's text, sent whole (§10.7, 4.48). */
  async #releaseReply(call: ReleaseCall, ctx: ToolCtx, trace: RunTrace = this.#trace): Promise<LoopToolResult> {
    const words = this.#words;
    if (call.path !== undefined) {
      if (this.#desk.taken) return answer(words("second_reply"), true);
      const read = await this.#c.env.files.read(this.scope, call.path);
      // A stop that came while the file was read: the sink has had its error, and nothing follows it.
      if (ctx.signal.aborted || this.#stopped) return { content: [] };
      if (read.status === "refused") return answer(words(`refused_${read.reason}`, { path: read.path, writable: read.writable }), true);
      if (read.status === "missing") return answer(words(read.folder === true ? "folder" : "missing", { path: read.path }), true);
      const kept = await this.#heldBack(read.text, "file", ctx.agent);
      if (ctx.signal.aborted || this.#stopped) return { content: [] };
      if (kept !== undefined) return answer(kept, true);
      if (!this.#desk.claim("file")) return answer(words("second_reply"), true);
      await this.#place(read.text, "file", ctx.agent, [], true, () => !ctx.signal.aborted, ctx, { path: read.path, hash: read.hash });
      this.#release(read.text, "file", ctx.agent, read.path, undefined, trace);
      return answer(words("released"));
    }
    const joiner = "\n".repeat(this.#settings.partsJoin + 1);
    const draft = this.#draft;
    if (call.through !== undefined) {
      if (!this.#settings.releaseParts) return answer(words("parts_off"), true);
      if (this.#desk.released || (this.#desk.taken && this.#desk.form !== "narrator")) return answer(words("second_reply"), true);
      const parts = draft?.parts() ?? [];
      if (draft === undefined || parts.length === 0) return answer(words("no_draft"), true);
      const names = parts.map((part) => part.name);
      const targetIndex = parts.findIndex((part) => part.name === call.through);
      if (targetIndex < 0) return answer(words("no_part", { part: call.through, part_count: names.length, parts: names }), true);
      const pending = parts.slice(0, targetIndex + 1).filter((part) => part.releasedAt === undefined);
      if (pending.length === 0) return answer(words("part_out", { part: call.through }), true);
      const hadStreamed = parts.some((part) => part.releasedAt !== undefined);
      const chunk = draft.joinParts(pending, joiner);
      if (chunk.trim() === "") return answer(words("no_draft"), true);
      const by = pending.findLast((part) => part.by !== undefined)?.by ?? this.#writer?.ref ?? ctx.agent;
      const kept = await this.#heldBack(chunk, "narrator", by);
      if (ctx.signal.aborted || this.#stopped) return { content: [] };
      if (kept !== undefined) return answer(kept, true);
      if (!this.#desk.taken && !this.#desk.claim("narrator")) return answer(words("second_reply"), true);
      await this.#place(hadStreamed ? `${joiner}${chunk}` : chunk, "narrator", ctx.agent,
        pending.map(p => p.name), false, () => !ctx.signal.aborted, ctx);
      draft.markReleased(
        pending.map((part) => part.name),
        this.#c.env.clock.now(),
      );
      for (const part of pending) {
        const releasedPart: ReleasedPart = {
          part: part.name,
          order: part.order,
          text: part.text,
          ...(part.beats !== undefined ? { beats: [...part.beats] } : {}),
          ...(part.by !== undefined ? { by: part.by } : {}),
          final: false,
        };
        const partBy = part.by ?? by;
        trace.event(partBy, this.#parents.get(partBy.id), { kind: "part_released", ...releasedPart });
        this.#tell(Promise.resolve(this.#c.env.events.partReleased?.(this.scope, this.#placedPart(releasedPart))));
      }
      return answer(words("released_through", { through: call.through, parts: pending.map((part) => part.name) }));
    }
    if (this.#desk.released || (this.#desk.taken && this.#desk.form !== "narrator")) return answer(words("second_reply"), true);
    const parts = draft?.parts() ?? [];
    const text = draft?.joined(joiner) ?? "";
    if (draft === undefined || parts.length === 0 || text.trim() === "") return answer(words("no_draft"), true);
    const hadStreamed = parts.some((part) => part.releasedAt !== undefined);
    const remaining = parts.filter((part) => part.releasedAt === undefined);
    const chunk = remaining.length > 0 ? draft.joinParts(remaining, joiner) : "";
    // Its writer, by the part written last; a part read back from the folder has none, and then its writer is the turn's, or whoever sends it.
    const by = (remaining.length > 0 ? remaining : parts).findLast((part) => part.by !== undefined)?.by ?? this.#writer?.ref ?? ctx.agent;
    const checkText = hadStreamed ? chunk : text;
    if (checkText.trim() !== "") {
      const kept = await this.#heldBack(checkText, "narrator", by);
      if (ctx.signal.aborted || this.#stopped) return { content: [] };
      if (kept !== undefined) return answer(kept, true);
    }
    if (!this.#desk.taken && !this.#desk.claim("narrator")) return answer(words("second_reply"), true);
    if (remaining.length || this.#c.replies) await this.#place(hadStreamed && remaining.length ? `${joiner}${chunk}` : chunk,
      "narrator", ctx.agent, remaining.map(p => p.name), true, () => !ctx.signal.aborted, ctx);
    if (remaining.length > 0) {
      draft.markReleased(
        remaining.map((part) => part.name),
        this.#c.env.clock.now(),
      );
      for (const part of remaining) {
        const releasedPart: ReleasedPart = {
          part: part.name,
          order: part.order,
          text: part.text,
          ...(part.beats !== undefined ? { beats: [...part.beats] } : {}),
          ...(part.by !== undefined ? { by: part.by } : {}),
          final: true,
        };
        const partBy = part.by ?? by;
        trace.event(partBy, this.#parents.get(partBy.id), { kind: "part_released", ...releasedPart });
        this.#tell(Promise.resolve(this.#c.env.events.partReleased?.(this.scope, this.#placedPart(releasedPart))));
      }
    }
    this.#release(text, "narrator", by, undefined, parts.map((part) => part.name), trace);
    return answer(words("released"));
  }

  #placedPart(part: ReleasedPart): ReleasedPart {
    const placed = this.#placement;
    return placed ? { ...part, accepted: placed.accepted, receipt: placed.receipt, sources: placed.sources } : part;
  }

  async #place(text: string, form: ReleaseForm, by: AgentRef, names: string[], final: boolean,
    current: () => boolean, ctx?: ToolCtx, file?: { path: string; hash: string }) {
    const owner = this.#c.replies;
    if (!owner) { this.#keep?.sink.content(text); return; }
    const lead = this.#conversation;
    const seat = this.#seat?.seat;
    if (!lead || !seat || ctx && !ctx.admission || !this.#desk.claim(form)) throw new Error("forbidden");
    this.#placement = await owner.release(this.scope, { text, file, form, names, final, by, run: ctx?.run ?? this.run, call: ctx?.callId, admission: ctx?.admission,
      seat, lead, opened: this.#opened, standingWriter: this.#standingWriter?.accepted,
      writer: this.#standingWriter?.accepted?.conversation ?? this.#writer?.conversation(), sink: this.#sink, joiner: "\n".repeat(this.#settings.partsJoin + 1),
      current: () => (!this.#admission || this.#admission.current()) && !this.#stopped && !this.#left && !this.#halt.signal.aborted && !this.#desk.released && current() });
    this.#accepted.push(this.#placement.accepted);
  }

  async #releaseCheck(by: AgentRef, form: ReleaseForm): Promise<ReleaseCheck | undefined> {
    const hooks = this.#hooks;
    const active = hooks && await hooks.any("before-release");
    const books = this.#c.localBooks;
    const selected = books && (await this.#guidance?.workflows())?.some(w => Object.hasOwn(w.header, "contracts"))
      ? () => books.blocked(this.scope, [...this.#workflowsHanded, ...this.#chosen], "reply.release") : undefined;
    if (!active && !this.#c.replies && !selected) return undefined;
    return {
      ...((this.#c.replies || selected) && { place: (text: string, current: () => boolean) => this.#place(text, form, by, [], true, current) }),
      waits: () => { if (active) this.#say("hook_waits"); },
      check: async (text) => await selected?.() ?? (!active ? undefined : (await hooks.run("before-release", { scope: scopeJson(this.scope), reply: { form, text, by: agentJson(by) } }, { agent: by })).blocked?.reason),
    };
  }

  /** A reply sent whole (`reply_release`), seen first by his before-release hooks: the reason one kept it back with, or none. */
  async #heldBack(text: string, form: ReleaseForm, by: AgentRef): Promise<string | undefined> {
    const check = await this.#releaseCheck(by, form);
    if (check === undefined) return undefined;
    check.waits();
    return check.check(text);
  }

  /** A progress line (§10.7), from the progress part, while the reply is still to come; the setting may keep all but the silence line back. */
  #say(name: string, fields?: Fields): void {
    if (this.#desk.released || this.#keep === undefined || this.#settings.progress === "least") return;
    const line = this.#progress?.line(name, fields);
    if (line !== undefined) this.#keep.sink.progress(line);
  }

  /** What a person calls `agent` in a progress line: the host's fields for it (`names`), else its definition's name; with `nth` where the turn named another of its definition playing the same first. */
  #named(agent: AgentRef): Fields {
    const key = `${agent.definition}\u0000${agent.plays ?? ""}`;
    let seen = this.#nths.get(key);
    if (seen === undefined) this.#nths.set(key, (seen = []));
    if (!seen.includes(agent.id)) seen.push(agent.id);
    const nth = seen.indexOf(agent.id) + 1;
    return { ...(this.#c.env.names?.agent(this.scope, agent, nth) ?? { name: agent.definition }), ...(nth > 1 ? { nth } : {}) };
  }

  /**
   * A tool began: its progress line says what the tool is doing in a person's words, its file's `doing` (a tool whose file gives none
   * by its own name, `tool`), and who runs it. A tool not RPH's own has its file read the first time it runs in the turn; while one is
   * read, the tool lines after it wait for it, so they go out in the order the tools began.
   */
  #sayTool(agent: AgentRef, tool: string): void {
    const named = this.#named(agent);
    const fields = (doing: string | undefined): Fields => ({ tool, ...(doing !== undefined ? { doing } : {}), ...named });
    if (this.#doing.has(tool) && this.#toolPending === 0) {
      this.#say("tool", fields(this.#doing.get(tool)));
      return;
    }
    this.#toolPending += 1;
    this.#toolLines = this.#toolLines
      .then(async () => {
        if (!this.#doing.has(tool)) this.#doing.set(tool, toolTextOf(await this.#guidance?.tool(tool).catch(() => undefined))?.doing);
        this.#say("tool", fields(this.#doing.get(tool)));
      })
      .catch((error: unknown) => this.#c.env.log.warn("A tool's progress line could not be said.", { turn: this.scope.turn, tool, error: errorWords(error) }))
      .finally(() => {
        this.#toolPending -= 1;
      });
  }

  /** The turn's own time ran out: every agent ends where it stands, at that limit. */
  #outOfTime(max: number): void {
    const hit = { limit: "time" as const, per: "turn" as const, max, value: (this.#earlier?.ms ?? 0) + this.#c.env.clock.now() - this.#startedAt };
    this.#timeUp = hit;
    for (const { runner } of this.#working) runner.limit(hit);
    this.#c.standing.limit(this.scope, hit);
  }

  /** Every record of the run: the usage, the lead's entries in the session file, what the chat is told of it, and what each fired rule's agent did next. */
  #watch(record: AgentRecord): void {
    this.#c.usage.record(record);
    this.#record(record);
    this.#shown(record);
    const { event } = record;
    const agent = record.agent.id;
    // A stale writer loses its Pi claim. Stop here before the next request
    // can park behind a claim this turn can no longer hold.
    if (this.#opened?.standing && agent === this.#lead.id && !this.#ended() &&
      (event.kind === "call_ended" || event.kind === "tool_ended") && !this.#admission?.current()) this.stop();
    switch (event.kind) {
      case "call_started":
        this.#calls.set(agent, event.call);
        return;
      case "rule_fired":
        this.#firings.push({ firing: event.firing, call: this.#calls.get(agent) ?? 0 });
        return;
      case "call_ended": {
        // A call cut by a rule, broken off, or stopped did nothing a rule's firing waits to hear of: no tool runs from it.
        if (event.stop === "cut" || event.stop === "error" || event.stop === "aborted") return;
        const leadId = this.#standingLead?.ref?.id ?? this.#lead.id;
        if (agent === leadId && event.error === undefined) {
          // In the tag form, its marked parts (the intent record, a reply) taken out: never the record into the chat.
          const tags = this.#opening?.form === "tags" ? this.#opening.tags : this.#standingLead?.form === "tags" ? this.#standingLead.tags : undefined;
          const plain = (tags !== undefined ? outsideTags(event.text, tags) : event.text).trim();
          if (!this.#c.replies && plain !== "") this.#lastText = plain;
        }
        const then: RuleThen | undefined = event.toolCalls.length > 0 ? { did: "called", tools: event.toolCalls.map((call) => call.name) } : event.text !== "" ? { did: "wrote" } : undefined;
        if (then !== undefined) this.#then(agent, (firing) => event.call > firing.call, then);
        return;
      }
      case "released":
        this.#then(agent, (firing) => (this.#calls.get(agent) ?? 0) > firing.call, { did: "released" });
        return;
      case "agent_ended":
        this.#then(agent, () => true, { did: "ended" });
        return;
      default:
        return;
    }
  }

  /** What the chat is told of a record of an agent of the turn, or of a piece tagged with it while its run is open: a line for a tool, a call made again or refused, a rule that fired, and its thinking's stretches ended. */
  #shown(record: AgentRecord): void {
    const { event } = record;
    const agent = record.agent.id;
    switch (event.kind) {
      case "tool_started":
        this.#sayTool(record.agent, event.tool);
        return;
      case "rule_fired":
        // Said by what a person calls it (its title, its name where it has none), and whether it is one shipped with the application or one of the person's own.
        this.#say("rule", { rule: event.firing.rule, ...(event.firing.title !== undefined ? { title: event.firing.title } : {}), ...(event.firing.level === "shipped" ? { shipped: true } : {}) });
        return;
      case "call_failed":
        // The failed try's thinking is over; a try made again thinks under its own heading.
        this.#thinking?.ended(record.agent, event.call);
        // A request sent again smaller (too long for its model): said in its own words at every resend, with the wait made first where one was. Any other call made again: said with what broke it, the wait and the try it goes on to.
        // A request a restart cut, made again as the turn goes on: said in its own words, going on from what was shown where the turn does.
        if (event.failure === "restarted") this.#say("restarting", { ...this.#named(record.agent), ...(this.#resumed?.from === "shown" ? { shown: true } : {}) });
        else if (event.retried && event.failure === "too-long") this.#say("resending", { ...this.#named(record.agent), ...((event.wait ?? 0) > 0 ? { wait: durationWords(event.wait ?? 0) } : {}) });
        else if (event.retried) this.#say("retrying", { failure: event.failure, is: { [event.failure]: true }, ...((event.wait ?? 0) > 0 ? { wait: durationWords(event.wait ?? 0) } : {}), next: event.tries + 1, most: event.retries + 1 });
        // A refused call whose tries are spent, with no connection for refusals left to go on: said now. Where one is left, its `call_fallback` says it.
        else if (event.failure === "refused" && ((this.#settings.model.refusalFallback ?? "").trim() === "" || this.#fellBack.has(agent))) this.#say("refused", this.#named(record.agent));
        return;
      case "call_fallback":
        if (event.to !== undefined) this.#fellBack.add(agent);
        this.#say("refused", { ...this.#named(record.agent), ...(event.to !== undefined ? { fallback: event.to.connection } : {}) });
        return;
      case "picture_failed":
        // A picture's try made again: said with what broke it, the wait and the try it goes on to, as a call's.
        if (event.retried) this.#say("picture_retrying", { failure: event.failure, is: { [event.failure]: true }, ...((event.wait ?? 0) > 0 ? { wait: durationWords(event.wait ?? 0) } : {}), next: event.tries + 1, most: event.retries + 1 });
        return;
      case "call_ended":
        this.#thinking?.ended(record.agent, event.call);
        if (this.#standingLead !== undefined && agent === this.#standingLead.ref?.id && event.error === undefined && event.stop !== "cut" && event.stop !== "error" && event.stop !== "aborted") {
          const tags = this.#standingLead.form === "tags" ? this.#standingLead.tags : undefined;
          const plain = (tags !== undefined ? outsideTags(event.text, tags) : event.text).trim();
          if (!this.#c.replies && plain !== "") this.#lastText = plain;
        }
        return;
      case "agent_ended":
        this.#thinking?.agentEnded(record.agent);
        return;
      default:
        return;
    }
  }

  /**
   * The lead's work on Pi: Pi Durable already keeps `pi.assistant` and `pi.tool-result` entries on
   * the turn's conversation; here we track call numbers/points and write `rph.intent` entries onto
   * the lead's conversation so intents sit strictly before their assistant message.
   */
  #record(record: AgentRecord): void {
    if (record.agent.id !== this.#lead.id) return;
    const { event } = record;
    if (event.kind === "call_started") {
      this.#leadCall = event.call;
      return;
    }
    if (event.kind === "call_ended") {
      this.#thought = undefined;
      if (event.stop !== "error" && event.stop !== "aborted" && event.stop !== "cut" && event.cutToFit !== true) {
        this.#leadPoints += 1;
      }
      return;
    }
    if (event.kind === "intent") {
      const seat = this.#seat?.seat;
      const conv = this.#conversation;
      if (seat !== undefined && conv !== undefined && !this.#left) {
        this.#tell(this.#c.sessionStore.recordIntent(seat, conv, this.scope.turn, event.text, this.run, this.#leadCall));
      }
    }
  }

  /**
   * A `question:` rule the judging model's answer fired once its agent's work had ended. The lead's
   * text is held for its next briefing, as a rule on a reply already shown is; another agent's has
   * no way in front of it, and the log says so. Either is traced and told, its agent having ended.
   */
  #late(agent: AgentRef, judged: Judged): void {
    const leadId = this.#standingLead?.ref?.id ?? this.#lead.id;
    if (judged.deliver === "now" && agent.id !== leadId) {
      this.#c.env.log.info("A rule's question was answered yes after its agent's work had ended; its text went to no agent.", { agent: agent.id, rule: judged.fired.firing.rule });
      return;
    }
    if (judged.deliver === "now") this.#rulesRun().hold(agent, judged.fired);
    const trace = agent.id === this.#standingLead?.ref?.id ? (this.#standingLead?.trace ?? this.#trace) : this.#trace;
    trace.event(agent, this.#parents.get(agent.id), { kind: "rule_fired", firing: { ...judged.fired.firing, agent, action: "briefing" } });
    this.#then(agent.id, () => true, { did: "ended" });
  }

  /** Tells the host of each rule that fired for `agent` and that `which` takes, now that what the agent did next is known (§5.4). */
  #then(agent: string, which: (firing: { call: number }) => boolean, then: RuleThen): void {
    const waiting: { firing: RuleFiring; call: number }[] = [];
    for (const fired of this.#firings) {
      if (fired.firing.agent.id === agent && which(fired)) this.#tell(this.#c.env.events.ruleFired(this.scope, { ...fired.firing, then }));
      else waiting.push(fired);
    }
    this.#firings = waiting;
  }

  /** Tells the host something, or writes for the turn, without waiting: a failure is logged, and the turn's end waits for it to settle. */
  #tell(promise: Promise<unknown>): Promise<unknown> {
    const told = promise.catch((error: unknown) => this.#c.env.log.error("The host could not be told what the turn did.", { turn: this.scope.turn, run: this.run, error: errorWords(error) }));
    this.#pending.add(told);
    void told.finally(() => this.#pending.delete(told));
    return told;
  }

  /** Waits until everything the host is being told, and everything being written for the turn, has settled. */
  async #told(): Promise<void> {
    while (this.#pending.size > 0) await Promise.allSettled([...this.#pending]);
  }

  async #settled(): Promise<void> {
    await this.#told();
  }

  /** What this run spent: the turn's counts less what its earlier runs had spent (N-22). */
  #usage(): Usage {
    const used = this.#standingLead !== undefined ? this.#limits.used : this.#budget.used;
    const before = this.#earlier?.usage;
    return before === undefined ? { ...used } : usageSince(used, before);
  }

  #outcome(ended: Pick<RunOutcome, "status"> & Partial<RunOutcome>): RunOutcome {
    return { released: this.#desk.released, usage: this.#usage(), ...ended };
  }

  #outcomeOf(outcome: AgentOutcome): RunOutcome {
    if (outcome.status === "limit") return this.#outcome({ status: "limit", ...(outcome.limit !== undefined ? { limit: outcome.limit } : {}) });
    if (outcome.status === "stopped") return this.#outcome({ status: "stopped" });
    if (outcome.status === "failed") return this.#outcome({ status: "failed", error: { code: outcome.failure === "model" ? "provider" : "failed", ...(outcome.error !== undefined && outcome.error !== "" ? { detail: outcome.error } : {}), ...(outcome.broke !== undefined ? { broke: outcome.broke } : {}) } });
    return this.#outcome({ status: this.#desk.released ? "released" : "no-reply" });
  }
}
