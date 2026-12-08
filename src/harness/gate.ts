// What is asked around each of an agent's tool calls (§13.3), from pi's own hooks through the
// runner: before the call (`beforeToolCall`), the host's switches for a tool that runs a command or
// calls out (§16), the user's permission for what it writes (Auto, Confirm or Never per lane, and the
// external tier's own setting, §6.8), and the user's rules on its arguments; after it
// (`afterToolCall`), the rules on its result, and the user's bound on what the model reads of one
// call (R-118): its answer and reports, the rules' texts after it, and a refusal's or a hold's words,
// with the whole kept in the turn's folder (`cache/results/`), or the session's where the run has no
// turn. A tool found through `tool_use` is asked about as itself. His hooks (§5.4 "Hooks") run around
// each call too: before it, after the permission, a block is the call's answer, a change of its
// arguments is what the rules and the tool see, and what a hook adds comes back with the result;
// after it, a block puts the hook's reason in place of what the model reads, the whole kept in the
// turn's folder, and what a hook adds goes after the answer. Every word the model is told comes
// from the tool answers' file, or from his hooks. A tool's own answer stands whatever fails around
// it: a rule on its result that could not be asked, or a whole that could not be kept, is a line
// beside it, and the log names what failed, said once while the place it is kept at goes on failing
// (`FailingWrites`). Every refusal says why, as a fact, for the call's end record. Every read and
// search a call makes is saved whole in the turn's `queries/` (the session's, for a run with no turn).
// The door (release 3.2.2's means, sections 2.1 and 2.4): an answer larger than `results.doorTokens`
// (or `results.door.<tool>`), counted at the ratio its connection's reports show, reaches the model as
// one line and its outline (`door.ts`), the whole kept as a cut answer's is, unless the call asked
// for the whole (`whole: true`); a reading tool's answer may go into a window of the caller's own in
// place of its context (`into`), the context given a line that says where it is and how large.
import type { AgentRef, ApprovalsPort, CallPermission, Clock, FilesPort, JsonObject, JsonValue, Log, Places, RunScope, SwitchesPort, ToolContent } from "../contract";
import { agentJson, type Hooks, scopeJson } from "../external/hooks";
import type { RuleRun } from "../files/api";
import type { Fired } from "../loop/rules";
import type { ParentCall, RunTrace } from "../loop/trace";
import type { Bounded, GateAfter, GateBefore, GateCall, LoopToolResult, ToolGate } from "../loop/types";
import type { HeldTool } from "../tools/registry";
import { answer, DOOR_ARGUMENTS, type Words } from "../tools/kit";
import { keptReaches } from "../tools/files";
import type { SharedWindows, WindowLife } from "../windows/api";
import { heldTo, lineChars, outlineLines, pastDoor } from "./door";
import { FailingWrites } from "./failing";
import { agentFileName } from "./requests";
import { DEFAULT_SETTINGS } from "./settings";

/** Where a clipped result's whole is kept, or one past the door, inside the turn's own `cache/` folder, or the session's. */
const KEPT_RESULTS = "cache/results/";
/** Where a thing handed by name past the door is kept whole: in its agent's own folder, or the turn's (the session's) `cache/`. */
const KEPT_GIVEN = "cache/given/";
/** Where every read and search is saved, beside the gap checks (§5.3). */
const QUERIES = "queries/";

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface GateDeps {
  scope: RunScope;
  agent: AgentRef;
  parent?: ParentCall;
  trace: RunTrace;
  clock: Clock;
  files: FilesPort;
  approvals?: ApprovalsPort;
  /** The host's registry of what is switched on; without it, every tool that runs a command or calls out is off. */
  switches?: SwitchesPort;
  places: Places;
  rules: RuleRun;
  words: Words;
  /** The agent's tools by name, with their tier and lane. */
  tools: ReadonlyMap<string, HeldTool>;
  /** The owner's own ceiling on the characters of one call that the model reads (`results.clipChars`); none by default. */
  clipChars?: number;
  /** Where what failed around a tool is named: a rule that could not be asked, a whole that could not be kept. */
  log: Log;
  /** The places the run's saves fail at now, shared by every gate of the run, so each is said once while it lasts; none: this gate's own. */
  failing?: FailingWrites;
  /** His hooks before and after a tool; none runs none. */
  hooks?: Hooks;
  /**
   * The door: the tokens past which a tool's answer is laid as its line (`results.door.<tool>`, else
   * `results.doorTokens`; undefined: laid whole), the door for every tool, and the most lines of its
   * outline. None: every answer is laid whole.
   */
  door?: { tokens(tool: string): number | undefined; every: number | undefined; outlineLines: number | null };
  /** The characters to a token the caller's connection is counted at (`model/ratio.ts`); none: the setting as shipped. */
  ratio?(): number;
  /** Whether the caller holds a tool, or reaches it through `tool_use`: what the door's line and the rescue's may name. None: whether the run has it. */
  reaches?(tool: string): boolean;
  /** The run's shared windows, which a reading tool's answer may go into (`into`); none: there are none here. */
  shared?: SharedWindows;
}

/** Where a call asked its answer to go (`into`): a window of the caller's own, a part of it, and the life of a window it makes. */
interface Into {
  name: string;
  part?: string;
  life?: WindowLife;
}

function intoOf(args: JsonValue): Into | undefined {
  if (typeof args !== "object" || args === null || Array.isArray(args)) return undefined;
  const into = args["into"];
  if (typeof into !== "object" || into === null || Array.isArray(into)) return undefined;
  const name = typeof into["name"] === "string" ? into["name"].trim() : "";
  if (name === "") return undefined;
  const part = typeof into["part"] === "string" && into["part"].trim() !== "" ? into["part"].trim() : undefined;
  const life = into["life"] === "turn" || into["life"] === "scene" || into["life"] === "chat" ? into["life"] : undefined;
  return { name, ...(part !== undefined ? { part } : {}), ...(life !== undefined ? { life } : {}) };
}

/** Whether a call asked for its whole answer, past the door (`whole: true`). */
function wholeAsked(args: JsonValue): boolean {
  return typeof args === "object" && args !== null && !Array.isArray(args) && args["whole"] === true;
}

/** What a call asked, as the door's line says it: its arguments, without the two the harness adds. */
function askedOf(args: JsonValue): string {
  if (typeof args !== "object" || args === null || Array.isArray(args)) return JSON.stringify(args ?? null);
  const own: JsonObject = {};
  for (const [key, value] of Object.entries(args)) if (!Object.hasOwn(DOOR_ARGUMENTS, key)) own[key] = value;
  return JSON.stringify(own);
}

export class TurnGate implements ToolGate {
  readonly #d: GateDeps;
  /** What a hook before a call added, by its id: it comes back with the call's result. */
  readonly #added = new Map<string, string[]>();
  readonly #failing: FailingWrites;

  constructor(deps: GateDeps) {
    this.#d = deps;
    this.#failing = deps.failing ?? new FailingWrites(deps.log);
  }

  async before(call: GateCall, signal: AbortSignal): Promise<GateBefore> {
    const d = this.#d;
    const tool = d.tools.get(call.tool);
    // A tool that runs a command or calls out does nothing until the host's switches have its thing on for this user, pinned or found (§16, C31).
    const thing = tool?.switchable;
    if (thing !== undefined) {
      const state = d.switches === undefined ? "off" : await d.switches.state(d.scope.user, thing);
      if (state !== "on") {
        // Its record still names the lane and the permission it would have run under.
        const would = await this.permissionOf(call);
        return { refuse: answer(d.words("not_switched_on", { tool: call.tool, name: thing.name, kind: thing.kind, ...(state === "waiting" ? { waiting: true } : {}) }), true), refused: { by: "switch", thing, state }, remind: [], ...(would !== undefined ? { permission: would } : {}) };
      }
    }
    const lane = laneOf(tool);
    let permission: CallPermission | undefined;
    if (lane !== undefined) {
      // Without the host's approvals port every lane is Auto (Appendix D.1), and the record says so.
      const approvals = d.approvals;
      const setting = approvals === undefined ? "auto" : await approvals.permission(d.scope, lane);
      permission = { lane, setting };
      if (setting === "never") return { refuse: answer(d.words("never", { tool: call.tool, lane }), true), refused: { by: "never", lane }, remind: [], permission };
      if (setting === "confirm" && approvals !== undefined) {
        d.trace.event(d.agent, d.parent, { kind: "approval_asked", callId: call.callId, tool: call.tool, lane });
        const said = await approvals.ask(d.scope, { agent: d.agent, callId: call.callId, tool: call.tool, lane, args: call.args, at: d.clock.now() }, signal);
        d.trace.event(d.agent, d.parent, { kind: "approval_answered", callId: call.callId, tool: call.tool, lane, answer: said });
        permission = { lane, setting, answer: said };
        if (!said.go) return { refuse: answer(d.words("declined", { tool: call.tool, ...(said.reason !== undefined ? { reason: said.reason } : {}) }), true), refused: { by: "declined", lane, ...(said.reason !== undefined ? { reason: said.reason } : {}) }, remind: [], permission };
      }
    }
    // His hooks before the call, one after another (R-200): a block is its answer, in the hook's words.
    let args = call.args;
    if (d.hooks !== undefined) {
      const hooked = await d.hooks.run("before-tool", { scope: scopeJson(d.scope), agent: agentJson(d.agent), tool: call.tool, callId: call.callId, args }, { agent: d.agent, ...(d.parent !== undefined ? { parent: d.parent } : {}), callId: call.callId }, signal);
      if (hooked.blocked !== undefined) return { refuse: answer(hooked.blocked.reason, true), refused: { by: "hook", hook: hooked.blocked.hook, reason: hooked.blocked.reason }, remind: [], ...(permission !== undefined ? { permission } : {}) };
      if (hooked.input !== undefined) args = hooked.input;
      if (hooked.added.length > 0) this.#added.set(call.callId, hooked.added);
    }
    const fired = await d.rules.toolCall(d.agent, { id: call.callId, tool: call.tool, args });
    return { ...(fired.hold !== undefined ? { hold: fired.hold } : {}), remind: fired.remind, ...(permission !== undefined ? { permission } : {}), ...(args !== call.args ? { args } : {}) };
  }

  async permissionOf(call: GateCall): Promise<CallPermission | undefined> {
    const d = this.#d;
    const lane = laneOf(d.tools.get(call.tool));
    if (lane === undefined) return undefined;
    return { lane, setting: d.approvals === undefined ? "auto" : await d.approvals.permission(d.scope, lane) };
  }

  async after(call: GateCall, result: LoopToolResult, signal?: AbortSignal, added: readonly string[] = [], room?: number): Promise<GateAfter> {
    const d = this.#d;
    // Every search and read is saved whole beside the gap checks, so another agent, a query, the live view and he can see what was looked at (§5.3).
    const saved = d.tools.get(call.tool)?.tier === "read" ? await this.#saveRead(call, result) : undefined;
    // The rules see the result whole; the model reads it held to the bound, with every rule's text after it.
    let remind: Fired[] = [];
    const beside: string[] = [];
    try {
      remind = await d.rules.toolResult(d.agent, { id: call.callId, tool: call.tool }, result);
    } catch (error) {
      // The tool's answer stands: a write that went through is never told as failed, so it is not made again.
      d.log.warn("The rules on a tool's answer could not be asked; the answer stands as the tool gave it.", { agent: d.agent.id, tool: call.tool, callId: call.callId, error: errorText(error) });
      const line = d.words("rule_unasked", { tool: call.tool });
      if (line !== undefined) beside.push(line);
    }
    // What a hook before the call added, then his hooks after it: a block puts its reason in place of what the model reads, the whole kept.
    const hookAdded = this.#added.get(call.callId) ?? [];
    this.#added.delete(call.callId);
    let read = result;
    if (d.hooks !== undefined) {
      const text = [...result.content.flatMap((part) => (part.type === "text" ? [part.text] : [])), ...(result.reports ?? [])].join("\n");
      const hooked = await d.hooks.run("after-tool", { scope: scopeJson(d.scope), agent: agentJson(d.agent), tool: call.tool, callId: call.callId, args: call.args, result: { text, ...(result.error === true ? { error: true } : {}) } }, { agent: d.agent, ...(d.parent !== undefined ? { parent: d.parent } : {}), callId: call.callId }, signal);
      hookAdded.push(...hooked.added);
      if (hooked.blocked !== undefined) {
        // The whole is kept, unless its own tool kept it already (`ToolResult.kept`).
        const whole = result.kept ?? (await this.#keep(call, text));
        read = { content: [{ type: "text", text: hooked.blocked.reason }], ...(result.details !== undefined ? { details: result.details } : {}), ...(whole !== undefined ? { kept: whole } : {}) };
      }
    }
    const texts = [...added, ...hookAdded, ...remind.map((fired) => fired.text.trimEnd())];
    // What a hook put in place of the answer is no answer of the tool's: it goes as it is, neither through the door nor into a window.
    const own = read === result;
    const reading = d.tools.get(call.tool)?.reading === true;
    // Into a window of the caller's own (`into`): the answer stands there, and the context is given its line; where it cannot be, the line says why, and the answer follows as any other.
    const into = own && reading ? intoOf(call.args) : undefined;
    if (into !== undefined) {
      const put = await this.#into(call, read, into);
      if ("line" in put) {
        const kept = read.kept ?? saved;
        const lines = (shown: readonly string[]): ToolContent[] => shown.map((text) => ({ type: "text", text }));
        return { result: { content: lines([put.line, ...beside]), ...(read.error === true ? { error: true as const } : {}), ...(read.details !== undefined ? { details: read.details } : {}), ...(kept !== undefined ? { kept } : {}) }, read: lines([put.line, ...texts, ...beside]), remind };
      }
      if (put.not !== undefined) beside.unshift(put.not);
    }
    // Past the door, unless the call asked for the whole: its line and its outline, the whole kept.
    const door = own && !(reading && wholeAsked(call.args)) ? { saved } : undefined;
    const bounded = await this.#bound(call, read, texts, room, beside, door);
    // Where the answer stands whole, kept with it: the file its own tool named or the one a cut kept (both on the answer already), else the read as saved.
    if (bounded.result.kept !== undefined || saved === undefined) return { ...bounded, remind };
    return { ...bounded, result: { ...bounded.result, kept: saved }, remind };
  }

  /** The characters to a token the caller's connection is counted at: its reports' ratio, else the setting as shipped where the run gives none. */
  #ratio(): number {
    return this.#d.ratio?.() ?? DEFAULT_SETTINGS.tokens.charsPerToken;
  }

  /**
   * A reading tool's answer written into a window of the caller's own (`into`, release 3.2.2's means,
   * section 2.4): its part of that name replaced, or a part named after the tool where the call names
   * none; where no window has that name, one is made for it, of the life the call names or the turn's.
   * Gives the line the context is given, or the line that says why it was not written (another's
   * window, or one locked).
   */
  async #into(call: GateCall, result: LoopToolResult, into: Into): Promise<{ line: string } | { not: string | undefined }> {
    const d = this.#d;
    const text = [...result.content.flatMap((part) => (part.type === "text" ? [part.text] : [])), ...(result.reports ?? [])].join("\n");
    const part = into.part ?? call.tool;
    const fields = { tool: call.tool, window: into.name };
    const notYours = { not: d.words("into_not", { ...fields, not_yours: true }) };
    const shared = d.shared;
    if (shared === undefined) return notYours;
    const written = (more: JsonObject): { line: string } | { not: string | undefined } => {
      const line = d.words("into_written", { ...fields, tokens: Math.ceil(text.length / this.#ratio()), part, ...more });
      return line === undefined ? notYours : { line };
    };
    const read = await shared.read(d.agent, into.name);
    if (!("ok" in read)) {
      if (read.refused !== "no_window") return notYours;
      const life = into.life ?? "turn";
      const made = await shared.make(d.agent, into.name, { life, parts: [{ name: part, text }] });
      return "ok" in made ? written({ made: true, [life]: true }) : notYours;
    }
    if (shared.role(d.agent, into.name) !== "owner") return notYours;
    const replaced = read.ok.parts.some((one) => one.name === part);
    const wrote = await shared.write(d.agent, into.name, part, { text });
    if (!("ok" in wrote)) return wrote.refused === "locked" || wrote.refused === "no_reason" ? { not: d.words("into_not", { ...fields, locked: true }) } : notYours;
    return written(replaced ? { replaced: true } : {});
  }

  /**
   * The line that stands for an answer past the door (`.prompts/tool-notices.md`'s `door`), its
   * outline under it: the tool and what was asked, its size (at `ratio` characters to a token), where
   * the whole is kept, and the ways on the caller can take. The whole is kept where nothing holds it
   * yet. Undefined where no line could be laid: the words have none, or the whole could not be kept.
   */
  async #doorLine(call: GateCall, text: string, kept: string | undefined, door: number, ratio: number): Promise<{ text: string; path: string } | undefined> {
    const d = this.#d;
    const path = kept ?? (await this.#keep(call, text));
    if (path === undefined) return undefined;
    const terms = { tokens: door, outlineLines: d.door?.outlineLines ?? null, ratio };
    const reading = d.tools.get(call.tool)?.reading === true;
    const reaches = (tool: string): boolean => d.reaches?.(tool) ?? d.tools.has(tool);
    const fileRead = reaches("file_read") && keptReaches(await d.files.places(d.scope, d.agent), path);
    const asked = heldTo(askedOf(call.args), lineChars(terms));
    const line = d.words("door", { tool: call.tool, tokens: Math.ceil(text.length / ratio), chars: text.length, door, ...(asked !== "{}" ? { asked } : {}), ...(!reading ? { done: true } : {}), ...(fileRead ? { file_read: true } : {}), ...(reading && !fileRead ? { again: true } : {}), path });
    if (line === undefined || line === "") return undefined;
    return { text: [line, ...outlineLines(d.words, text, terms)].join("\n"), path };
  }

  /**
   * The line the rescue turns an answer of this agent's into (the window's `rescue`): the door's line
   * for it, at its tool's door (the door for every tool where its own lays it whole; none at all, any
   * answer), its whole kept. `scale`: how far the provider's own count of the refused request is past
   * the harness's, which its size is counted with. Undefined for an answer within that door: its line
   * would not be true of it.
   */
  async door(call: GateCall, text: string, scale = 1): Promise<string | undefined> {
    const door = this.#d.door;
    const at = door?.tokens(call.tool) ?? door?.every ?? 0;
    const ratio = this.#ratio() / Math.max(1, scale);
    if (!pastDoor(text.length, at, ratio)) return undefined;
    return (await this.#doorLine(call, text, undefined, at, ratio))?.text;
  }

  /** What the agent is told when the rescue turned answers into their lines (`rescued`), each named, in the ways on it can take. */
  rescued(names: readonly string[]): string | undefined {
    const d = this.#d;
    const reaches = (tool: string): boolean => d.reaches?.(tool) ?? d.tools.has(tool);
    return d.words("rescued", { names: names.join(", "), ...(reaches("window") ? { window: true } : {}), ...(reaches("file_read") ? { file_read: true } : {}) });
  }

  /**
   * A thing handed to this agent by name, or a source handed its reader, past the door for every tool
   * (`results.doorTokens`; release 3.2.2's means, section 2.1): the line that stands for it
   * (`door_attached`) with its outline, naming it as `name`, the whole kept where this agent may read
   * it and nobody it reads as could not: in its own folder where it has one, else the turn's
   * `cache/given/` (the session's, for a run with no turn). `atHand`: it stands at hand in this agent's
   * window, so that `window` brings it whole by that name. Undefined where it is not past the door, or
   * no line could be laid (no words, or the whole could not be kept): it is given whole.
   */
  async attached(name: string, text: string, atHand: boolean): Promise<string | undefined> {
    const d = this.#d;
    const door = d.door?.every;
    const ratio = this.#ratio();
    if (door === undefined || !pastDoor(text.length, door, ratio)) return undefined;
    const places = await d.files.places(d.scope, d.agent);
    const own = places.own;
    const folder = own !== undefined ? `${own}${KEPT_GIVEN}` : `${d.places.turn ?? d.places.session}${KEPT_GIVEN}`;
    const path = await this.#keepAt(folder, `${agentFileName(d.agent)}.${name}`, text, { tool: "attached", callId: name }, own !== undefined ? d.agent : "harness");
    if (path === undefined) return undefined;
    const reaches = (tool: string): boolean => d.reaches?.(tool) ?? d.tools.has(tool);
    const terms = { tokens: door, outlineLines: d.door?.outlineLines ?? null, ratio };
    const line = d.words("door_attached", { name, tokens: Math.ceil(text.length / ratio), door, ...(atHand && reaches("window") ? { window: true } : {}), ...(reaches("file_read") && keptReaches(places, path) ? { file_read: true } : {}), path });
    if (line === undefined || line === "") return undefined;
    return [line, ...outlineLines(d.words, text, terms)].join("\n");
  }

  /** A read or a search, saved whole in the turn's `queries/` (the session's, for a run with no turn), named by agent, call and tool: where it was saved, or undefined, logged, when it could not be. */
  async #saveRead(call: GateCall, result: LoopToolResult): Promise<string | undefined> {
    const d = this.#d;
    const name = `${agentFileName(d.agent)}.${call.callId}.${call.tool}`.replace(/[^A-Za-z0-9._-]/g, "_");
    const folder = `${d.places.turn ?? d.places.session}${QUERIES}`;
    const at = `${folder}${name}.md`;
    const text = [...result.content.flatMap((part) => (part.type === "text" ? [part.text] : [])), ...(result.reports ?? [])].join("\n");
    const failed = "A read's result could not be saved in queries/.";
    try {
      const written = await d.files.write(d.scope, at, { op: "write", text }, "harness");
      if (written.status === "written") {
        this.#failing.landed(folder, "Reads' results are saved in queries/ again; those that failed before are not there.", { agent: d.agent.id, folder });
        return written.path;
      }
      this.#failing.failed(folder, failed, { agent: d.agent.id, tool: call.tool, callId: call.callId, path: at, status: written.status, reason: written.reason });
    } catch (error) {
      this.#failing.failed(folder, failed, { agent: d.agent.id, tool: call.tool, callId: call.callId, path: at, error: errorText(error) });
    }
    return undefined;
  }

  /**
   * What the model reads of one call, cut only where it is longer than the room the call that reads
   * it has (`room`: the model's window less the reserve and less the request as it stands, and the
   * agent's prompt per call where it has one) or the owner's own ceiling (`results.clipChars`, where he set
   * one). It reads the answer's text, then its reports, one line each, then the texts that go after it
   * (the rules' texts), in that order, and the cut counts them all: no more than that of any call
   * reaches the model, the trace, the session file or a later request. Its whole is kept in the
   * turn's folder (the session's, for a run with no turn), and the file's line says how much was left
   * out and where: it comes after all that is shown, and the answer as it is kept ends with it, among
   * its reports where it has any. A whole that could not be kept is said beside it, and logged.
   */
  bound(call: GateCall, result: LoopToolResult, added: readonly string[] = [], room?: number): Promise<Bounded> {
    return this.#bound(call, result, added, room, []);
  }

  /**
   * `bound`, with lines that go beside the answer whatever the cut: what could not be done around it.
   * With `door` (a tool's own answer, its whole not asked for), an answer past the door is laid as its
   * line and its outline (`#doorLine`), the whole kept where `door.saved` or its own tool keeps none,
   * and nothing of it is cut; the texts after it and the lines beside it follow.
   */
  async #bound(call: GateCall, result: LoopToolResult, added: readonly string[], room: number | undefined, beside: readonly string[], door?: { saved: string | undefined }): Promise<Bounded> {
    const d = this.#d;
    // Cut only where the whole would not fit the call that reads it (`room`), or past the owner's own ceiling where he set one (§10.2).
    const most = Math.min(d.clipChars ?? Number.POSITIVE_INFINITY, room ?? Number.POSITIVE_INFINITY);
    const texts = result.content.flatMap((part) => (part.type === "text" ? [part.text] : []));
    const reports = result.reports ?? [];
    const whole = [...texts, ...reports, ...added];
    const length = whole.reduce((sum, text) => sum + text.length, 0);
    const lines = (shown: readonly string[]): ToolContent[] => shown.map((text) => ({ type: "text", text }));
    const at = door === undefined ? undefined : d.door?.tokens(call.tool);
    const answered = [...texts, ...reports].join("\n");
    if (door !== undefined && at !== undefined && pastDoor(answered.length, at, this.#ratio())) {
      const line = await this.#doorLine(call, answered, result.kept ?? door.saved, at, this.#ratio());
      if (line !== undefined) {
        // A picture is no text to count: it stays, before the line.
        const content = [...result.content.filter((part) => part.type !== "text"), ...lines([line.text])];
        const { reports: _reports, content: _content, ...rest } = result;
        return { result: { ...rest, content: [...content, ...lines(beside)], kept: line.path }, read: [...content, ...lines([...added, ...beside])] };
      }
    }
    if (length <= most) {
      const read = [...result.content, ...lines([...reports, ...added, ...beside])];
      if (beside.length === 0) return { result, read };
      return reports.length > 0 ? { result: { ...result, reports: [...reports, ...beside] }, read } : { result: { ...result, content: [...result.content, ...lines(beside)] }, read };
    }
    let left = most;
    const cut = (text: string): string | undefined => {
      if (left <= 0) return undefined;
      const kept = text.slice(0, left);
      left -= kept.length;
      return kept;
    };
    const content = result.content.flatMap((part): ToolContent[] => {
      if (part.type !== "text") return [part];
      const kept = cut(part.text);
      return kept === undefined ? [] : [{ ...part, text: kept }];
    });
    const shownReports = reports.flatMap((report) => {
      const kept = cut(report);
      return kept === undefined ? [] : [kept];
    });
    const shownAdded = added.flatMap((text) => {
      const kept = cut(text);
      return kept === undefined ? [] : [kept];
    });
    const shown = most - left;
    const reportsLeft = reports.length - shownReports.filter((kept, at) => kept.length === reports[at]?.length).length;
    // An answer its own tool kept whole is not kept again: the line names that file, where the caller's file tools reach it. Where they
    // do not, the line says how much was shown and left out, and names nowhere; the whole is kept as ever, for the user and the record.
    const path = result.kept ?? (await this.#keep(call, whole.join("\n")));
    const named = path !== undefined && keptReaches(await d.files.places(d.scope, d.agent), path) ? path : undefined;
    const line = d.words("clipped", { shown, length, left: length - shown, ...(reportsLeft > 0 ? { reports: reports.length, reports_left: reportsLeft } : {}), ...(named !== undefined ? { path: named } : {}) });
    const notKept = path === undefined ? d.words("not_kept", { tool: call.tool }) : undefined;
    const said = [line, notKept, ...beside].filter((text): text is string => text !== undefined);
    const read = [...content, ...lines([...shownReports, ...shownAdded, ...said])];
    // The answer as it is kept names the file that holds it whole.
    const kept = path === undefined ? {} : { kept: path };
    if (reports.length > 0) return { result: { ...result, ...kept, content, reports: [...shownReports, ...said] }, read };
    return { result: { ...result, ...kept, content: [...content, ...lines(said)] }, read };
  }

  /** Keeps a clipped answer's whole, or one past the door, in the turn's `cache/results/`, or the session's for a run with no turn (§11); where it went, or undefined, logged, when it could not be kept. */
  #keep(call: GateCall, text: string): Promise<string | undefined> {
    const d = this.#d;
    return this.#keepAt(`${d.places.turn ?? d.places.session}${KEPT_RESULTS}`, call.callId, text, call, "harness");
  }

  /** Keeps a whole in `folder`, as `file` made a file's name, written by `by` (the harness, or the agent in its own folder); where it went, or undefined, logged, when it could not be kept. */
  async #keepAt(folder: string, file: string, text: string, call: { tool: string; callId: string }, by: AgentRef | "harness"): Promise<string | undefined> {
    const d = this.#d;
    const at = `${folder}${file.replace(/[^A-Za-z0-9._-]/g, "_")}.md`;
    const failed = "A clipped tool answer's whole could not be kept.";
    try {
      const written = await d.files.write(d.scope, at, { op: "write", text }, by);
      if (written.status === "written") {
        this.#failing.landed(folder, "Clipped tool answers' wholes are kept again; those that failed before are not.", { agent: d.agent.id, folder });
        return written.path;
      }
      this.#failing.failed(folder, failed, { agent: d.agent.id, tool: call.tool, callId: call.callId, path: at, status: written.status, reason: written.reason });
    } catch (error) {
      this.#failing.failed(folder, failed, { agent: d.agent.id, tool: call.tool, callId: call.callId, path: at, error: errorText(error) });
    }
    return undefined;
  }
}

/** The lane a tool's permission is asked under: the external tier's own setting whatever lane it names; a write, its lane's. */
function laneOf(tool: HeldTool | undefined): string | undefined {
  return tool?.tier === "external" ? "external" : tool?.tier === "write" ? tool.lane : undefined;
}
