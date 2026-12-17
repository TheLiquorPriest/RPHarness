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
import { createHash } from "node:crypto";
import type { AgentRef, ApprovalAnswer, ApprovalAsk, ApprovalsPort, CallLane, CallPermission, Clock, FilesPort, HostTool, JsonObject, JsonValue, LanePermission, Log, Places, RunAs, RunScope, SwitchesPort, ToolContent, ToolsPort, Writer } from "../contract";
import { key } from "../evidence/storage";
import { agentJson, type Hooks, scopeJson } from "../external/hooks";
import type { RuleRun } from "../files/api";
import { loadGuidance } from "../files/guidance";
import { rightState } from "../files/rights";
import type { Fired } from "../loop/rules";
import type { ParentCall, RunTrace } from "../loop/trace";
import type { AnswerSize, Bounded, GateAfter, GateBefore, GateCall, LoopToolResult, ToolGate } from "../loop/types";
import { contentTokens, scaledTokens, tokensOf } from "../model/tokens";
import { ASKED, LANES, QUESTION, SETTING, SETTLED } from "../loop/questions";
import type { RecordedAnswer } from "../sessions/file";
import type { HeldTool } from "../tools/registry";
import { toolState } from "../tools/search/reach";
import { answer, type Words } from "../tools/kit";
import { allowReaderPath, keptReaches, pictureEnding } from "../tools/files";
import type { SharedWindows, WindowAnswer, WindowLife } from "../windows/api";
import { isWindowName } from "../windows/kept";
import { heldTo, lineChars, outlineLines } from "./door";
import { FailingWrites } from "./failing";
import { agentFileName } from "./requests";

/** Where a clipped result's whole is kept, or one past the door, inside the turn's own `cache/` folder, or the session's. */
const KEPT_RESULTS = "cache/results/";
/** Where a thing handed by name past the door is kept whole: in the turn's (the session's) `cache/`, or the agent's own folder where its file tools reach no other. */
const KEPT_GIVEN = "cache/given/";
/** What a kept rescue's whole is named after its call by, where nothing held that answer whole: never a name another whole is kept under. */
const RESCUED = ".rescued";
/** Where every read and search is saved, beside the gap checks (§5.3). */
const QUERIES = "queries/";

/** Exact kept `cache/given/` path recorded for each `(agent, name)` attachment written by `TurnGate.attached`. */
const ATTACHED_PATHS = new WeakMap<AgentRef, Map<string, string>>();

/** Returns the exact `cache/given/` path written for `(agent, name)` by `TurnGate.attached`, if any. */
export function attachedPathFor(agent: AgentRef, name: string): string | undefined {
  return ATTACHED_PATHS.get(agent)?.get(name);
}

/**
 * Strips harness-added `into` from reading tools' declared schemas when the agent cannot reach
 * `window` (leaving `added` intact so stray `into` arguments are still stripped before tool runs
 * without emitting `left_out`), and strips `question` (and `into` when unreachable) from every
 * tool's `parameters.properties` and `parameters.required` when running as a `reader` or when
 * readers are disabled for the agent (`noReader`).
 */
export function gateToolSchemas<T extends { parameters: JsonObject; added?: readonly string[] }>(tools: readonly T[], options: { reachesWindow: boolean; isReader: boolean; noReader?: boolean }): T[] {
  const stripQuestion = options.isReader || options.noReader === true;
  if (options.reachesWindow && !stripQuestion) return [...tools];
  return tools.map((tool) => {
    const strip: string[] = [];
    if (!options.reachesWindow && (tool.added ?? []).includes("into")) strip.push("into");
    if (stripQuestion) strip.push("question");
    if (strip.length === 0) return tool;
    const properties = tool.parameters["properties"];
    if (typeof properties !== "object" || properties === null || Array.isArray(properties)) return tool;
    const rawRequired = tool.parameters["required"];
    const hasProp = strip.some((name) => Object.hasOwn(properties, name));
    const hasReq = Array.isArray(rawRequired) && rawRequired.some((name) => typeof name === "string" && strip.includes(name));
    if (!hasProp && !hasReq) return tool;
    const kept: JsonObject = {};
    for (const [name, schema] of Object.entries(properties)) if (!strip.includes(name)) kept[name] = schema;
    const nextParams: JsonObject = { ...tool.parameters, properties: kept };
    if (Array.isArray(rawRequired)) {
      const keptReq = rawRequired.filter((name) => typeof name !== "string" || !strip.includes(name));
      if (keptReq.length > 0) nextParams["required"] = keptReq;
      else delete nextParams["required"];
    }
    return { ...tool, parameters: nextParams };
  });
}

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
   * `results.doorTokens`; undefined: laid whole), the door for every tool, the most lines of its
   * outline and the most characters of one. None: every answer is laid whole.
   */
  door?: { tokens(tool: string): number | undefined; every: number | undefined; outlineLines: number | null; outlineLineChars: number | null };
  /** The tokens a picture in an answer counts as (`tokens.pictureTokens`), as the request counts it: what the door counts. */
  pictureTokens: number;
  /** The characters to a token the caller is counted at: its runner's, at the connection its calls go on now (`RunTrace.ratioOf`). */
  ratio(): number;
  /** Whether the caller holds a tool, or reaches it through `tool_use`: what the door's lines may name. */
  reaches(tool: string): boolean;
  /** Whether the caller's own schema of a tool, as it was declared to it (or handed it by `tool_search`), has an argument: what the gate acts on and what the door's lines may name (`ownOf`). */
  takes(tool: string, argument: string): Promise<boolean>;
  /** Whether a question asked of a reading tool has a reader to answer it (`tools.reader` names one, and the caller is not a reader). */
  reader: boolean;
  /** What the caller's session keeps of a call's answer (`ResultEntry`): the file that holds it whole, where one does; undefined where the session keeps nothing of it. */
  recorded?(callId: string): Promise<RecordedAnswer | undefined>;
  /** The run's shared windows, which a reading tool's answer may go into (`into`); none: there are none here. */
  shared?: SharedWindows;
  /** Resolves a tool's declared `right` (`permissions.yml` key) for the calling agent (`4.01-definitions.md`, section 5): returns its state string when open, or `undefined` when closed. */
  resolveRight?(tool: HeldTool): Promise<string | undefined>;
  /** Trusted scenario and live host registrations, independent of the session's cached declaration. */
  runAs?(): RunAs | undefined;
  hostTools?: ToolsPort;
}

// Keep the digest beside Pi's lane/answer memos. The seat still needs the original
// lane array to take down outstanding questions.
const WRITE_BINDING = "rph.writeBinding";
const TALK_ORIGIN = "rph.writeTalkOrigin";

function registration(tool: HostTool | HeldTool): string {
  // Compare the host schema before session wording or harness arguments.
  const parameters = "general" in tool && tool.general ? tool.general.parameters : tool.parameters;
  return key(tool.name, tool.family, tool.tier, tool.right, tool.rightStates, tool.lane, !!tool.lanes,
    tool.switchable, tool.admission, tool.reading, tool.replay, parameters);
}

// A watch may still be reporting an edit. Give each check a distinct view so neither
// a cached definition nor an earlier in-flight tree read supplies the grant.
function currentFiles(files: FilesPort): FilesPort {
  return {
    layers: files.layers.bind(files),
    places: files.places.bind(files),
    read: files.read.bind(files),
    readBytes: files.readBytes.bind(files),
    find: files.find.bind(files),
    write: files.write.bind(files),
    moved: files.moved?.bind(files),
    carried: files.carried?.bind(files),
  };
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

/** What a call asked, as the door's line says it: its arguments, without those the harness added to its tool (`added`). */
function askedOf(args: JsonValue, added: readonly string[]): string {
  if (typeof args !== "object" || args === null || Array.isArray(args)) return JSON.stringify(args ?? null);
  const own: JsonObject = {};
  for (const [key, value] of Object.entries(args)) if (!added.includes(key)) own[key] = value;
  return JSON.stringify(own);
}

export class TurnGate implements ToolGate {
  readonly #d: GateDeps;
  /** What a hook before a call added, by its id: it comes back with the call's result. */
  readonly #added = new Map<string, string[]>();
  readonly #failing: FailingWrites;
  /** Each answer as this gate laid it, by its call: the file that holds it whole, where one does (its `kept`), or that it was cut and its whole kept nowhere (`notKept`); one with neither was laid whole. */
  readonly #laid = new Map<string, RecordedAnswer>();

  constructor(deps: GateDeps) {
    this.#d = deps;
    this.#failing = deps.failing ?? new FailingWrites(deps.log);
  }

  /** Bind the exact scenario and write to the live grant, including an unrestricted grant
   * on a tool that can also write under a restricted one. Never upgrade a waiting call. */
  async #writeBinding(tool: HeldTool, call: GateCall, right: string, prior?: string): Promise<string | undefined> {
    const d = this.#d;
    if (!d.runAs || !d.hostTools || !tool.right) return;
    const scenario = d.runAs();
    if (!scenario) return;
    const stamp = key(scenario);
    const [definition, tools] = await Promise.all([
      loadGuidance(currentFiles(d.files), d.scope).definition(d.agent.definition, scenario),
      d.hostTools.all(d.scope),
    ]);
    const current = tools.filter((t) => t.name === tool.name);
    const registered = registration(tool);
    if (!definition || current.length !== 1 || registration(current[0]!) !== registered) return;
    if (definition.toolStates && toolState(definition.toolStates, tool) === "off") return;
    if (rightState(definition, tool.right, { tool, played: d.agent.plays !== undefined }) !== right) return;
    if (stamp !== key(d.runAs()) || key(call.agent) !== key(d.agent)) return;
    // A resumed lead gets a new run and handle. The same Pi conversation/task,
    // scoped session key and definition identify it across a restart.
    const task = call.pass?.question(QUESTION);
    const binding = (run: string) => {
      const caller = task && d.agent.key && d.agent.parent === undefined ? { ...d.agent, id: undefined } : [run, d.agent];
      return key(d.scope, caller, task, stamp, call.callId, registered, !!d.approvals, right, call.args);
    };
    const currentBinding = binding(d.trace.run);
    if (!prior || prior === currentBinding || !d.trace.previousTalk || !task || !call.pass ||
        d.agent.parent !== undefined || d.agent.key !== undefined || d.parent) return currentBinding;
    // A talk changes its run id on restart. Match the original digest on this
    // very Pi task, including the grant, tool schema, caller and arguments.
    // Keep the first verified origin if the same question parks a second time.
    const kept = await call.pass.kept<string>(TALK_ORIGIN);
    const origin = kept ?? d.trace.previousTalk;
    if (binding(origin) !== prior) return;
    if (kept === undefined) await call.pass.keep(TALK_ORIGIN, origin);
    return prior;
  }

  async before(call: GateCall, signal: AbortSignal): Promise<GateBefore> {
    const d = this.#d;
    const tool = d.tools.get(call.tool);
    // Tool right check (`4.01-definitions.md`, section 5): defense-in-depth if a closed tool is invoked (e.g. from an opened session whose permissions changed or a script), and resolves `ToolCtx.right` when open.
    let right: string | undefined;
    if (tool?.right !== undefined && d.resolveRight !== undefined) {
      right = await d.resolveRight(tool);
      if (right === undefined) {
        return { refuse: answer(d.words("not_held", { tool: call.tool }), true), refused: { by: "right", right: tool.right }, remind: [] };
      }
    }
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
    let recheck: GateBefore["recheck"];
    const prior = await call.pass?.kept<string>(WRITE_BINDING);
    if (prior !== undefined || (tool?.from === "host" && tool.tier === "write" && tool.right === "records.world")) {
      const closed = (): GateBefore => ({ refuse: answer(d.words("not_held", { tool: call.tool }), true), refused: { by: "right", right: "records.world" }, remind: [] });
      if (tool?.from !== "host" || tool.tier !== "write" || tool.right !== "records.world" || !call.pass || right === undefined) return closed();
      const binding = await this.#writeBinding(tool, call, right, prior).catch(() => undefined);
      if (!binding || (prior !== undefined && prior !== binding)) return closed();
      if (prior === undefined) {
        // Older previews and questions have no proof of their original grant.
        if (await call.pass.kept(LANES) !== undefined || await call.pass.kept(`${ASKED}:${QUESTION}`) !== undefined) return closed();
        await call.pass.keep(WRITE_BINDING, binding);
      }
      recheck = async (args, ctx) => {
        if (ctx.right !== right || ctx.run !== d.trace.run || key(ctx.scope) !== key(d.scope)) return false;
        // A provider call id alone does not identify a Pi task or its nested calls.
        if (!ctx.pi || await ctx.pi.api.memo<string>(WRITE_BINDING, ctx.pi.context) !== binding) return false;
        if (thing && await d.switches?.state(d.scope.user, thing) !== "on") return false;
        if (await d.resolveRight?.(tool) !== right) return false;
        return await this.#writeBinding(tool, { ...call, agent: ctx.agent, callId: ctx.callId, args }, right, binding) === binding;
      };
    }
    let permission: CallPermission | undefined;
    let permissions: CallPermission[] | undefined;
    const lanes = tool?.tier === "write" ? tool.lanes : undefined;
    if (lanes !== undefined) {
      // A tool that gives its lanes: each lane's setting, and his word on each set to Confirm, for the tool to act on; nothing refuses the call.
      const given = await this.#lanesOf(call, lanes, signal, right);
      const waits: string[] = [];
      permissions = [];
      for (const one of given) {
        const setting = d.approvals === undefined ? "auto" : await this.#settingOf(call, d.approvals, one.lane);
        if (setting !== "confirm" || d.approvals === undefined) {
          permissions.push({ lane: one.lane, setting });
          continue;
        }
        const word = await this.#word(d.approvals, call, one.lane, one.args, `${QUESTION}:${one.lane}`);
        if ("wait" in word) waits.push(word.wait);
        else permissions.push({ lane: one.lane, setting, answer: word.answer });
      }
      if (waits.length > 0) return { wait: waits, remind: [] };
    } else {
      const lane = laneOf(tool);
      if (lane !== undefined) {
        // Without the host's approvals port every lane is Auto (Appendix D.1), and the record says so.
        const approvals = d.approvals;
        const setting = approvals === undefined ? "auto" : await this.#settingOf(call, approvals, lane);
        permission = { lane, setting };
        if (setting === "never") return { refuse: answer(d.words("never", { tool: call.tool, lane }), true), refused: { by: "never", lane }, remind: [], permission };
        if (setting === "confirm" && approvals !== undefined) {
          const word = await this.#word(approvals, call, lane, call.args, QUESTION);
          if ("wait" in word) return { wait: [word.wait], remind: [], permission };
          const said = word.answer;
          permission = { lane, setting, answer: said };
          if (!said.go) return { refuse: answer(d.words("declined", { tool: call.tool, ...(said.reason !== undefined ? { reason: said.reason } : {}) }), true), refused: { by: "declined", lane, ...(said.reason !== undefined ? { reason: said.reason } : {}) }, remind: [], permission };
        }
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
    return { ...(fired.hold !== undefined ? { hold: fired.hold } : {}), remind: fired.remind, ...(permission !== undefined ? { permission } : {}), ...(permissions !== undefined ? { permissions } : {}), ...(args !== call.args ? { args } : {}), ...(right !== undefined ? { right } : {}), ...(recheck ? { recheck } : {}) };
  }

  /**
   * The user's setting of `lane` for a call, read when the call first comes to the gate and kept with
   * it, as its lanes are: a lane switched while its question waits changes nothing for that question.
   */
  async #settingOf(call: GateCall, approvals: ApprovalsPort, lane: string): Promise<LanePermission> {
    const key = `${SETTING}:${lane}`;
    const kept = await call.pass?.kept<LanePermission>(key);
    if (kept !== undefined) return kept;
    const setting = await approvals.permission(this.#d.scope, lane);
    await call.pass?.keep(key, setting);
    return setting;
  }

  /**
   * The lanes a call of a tool that gives them writes to (`HostTool.lanes`), asked once per call: an
   * earlier pass's answer stands, so the question asked is the question answered even where what
   * the host keeps changed meanwhile.
   */
  async #lanesOf(call: GateCall, lanes: NonNullable<HeldTool["lanes"]>, signal: AbortSignal, right?: string): Promise<readonly CallLane[]> {
    const kept = await call.pass?.kept<JsonValue>(LANES);
    if (Array.isArray(kept)) return kept.flatMap((one) => (typeof one === "object" && one !== null && !Array.isArray(one) && typeof one["lane"] === "string" ? [{ lane: one["lane"], args: one["args"] ?? null }] : []));
    const d = this.#d;
    const given = await lanes(call.args, { scope: d.scope, agent: d.agent, run: d.trace.run, callId: call.callId, signal, onUpdate: () => undefined, ...(right !== undefined ? { right } : {}) });
    // A lane named twice is the tool's fault, as lanes that throw are: one question per lane, and one outcome.
    const twice = given.find((one, at) => given.findIndex((other) => other.lane === one.lane) !== at);
    if (twice !== undefined) throw new Error(`Tool ${call.tool} gave the lane ${twice.lane} twice for one call.`);
    const copied: CallLane[] = given.map((one) => ({ lane: one.lane, args: one.args }));
    await call.pass?.keep(LANES, copied.map((one) => ({ lane: one.lane, args: one.args })));
    return copied;
  }

  /**
   * The user's word on a call's lane set to Confirm, under `key`. Record each presentation once
   * the host has taken it, including a re-telling after a restart. The call's task keeps the one
   * question; its answer comes from the host at once or from the signal on a later pass.
   */
  async #word(approvals: ApprovalsPort, call: GateCall, lane: string, args: JsonValue, key: string): Promise<{ answer: ApprovalAnswer } | { wait: string }> {
    const d = this.#d;
    const pass = call.pass;
    const kept = await pass?.kept<{ ask: ApprovalAsk & JsonObject }>(`${ASKED}:${key}`);
    if (kept === undefined) {
      const ask: ApprovalAsk = { id: pass?.question(key) ?? `${call.callId}.${key}`, agent: d.agent, callId: call.callId, tool: call.tool, lane, args, at: d.clock.now() };
      // Kept before the host is told it, so whatever ends the call from then on finds the question and takes it down.
      await pass?.keep(`${ASKED}:${key}`, { ask: ask as unknown as JsonObject, scope: d.scope as unknown as JsonObject });
      pass?.tell(ask.id);
      const said = await approvals.asked(d.scope, ask);
      d.trace.event(d.agent, d.parent, { kind: "approval_asked", question: ask.id, callId: call.callId, tool: call.tool, lane });
      if (said !== undefined) {
        d.trace.event(d.agent, d.parent, { kind: "approval_answered", question: ask.id, callId: call.callId, tool: call.tool, lane, answer: said });
        // The host answered it as it was asked: it keeps nothing to be told of.
        await pass?.keep(`${SETTLED}:${key}`, true);
        return { answer: said };
      }
      // Nothing keeps a question where the call's engine keeps no task for it: it cannot wait, and is answered as a step that could not be asked.
      if (pass === undefined) throw new Error(`The question of call ${call.callId} on ${lane} has nowhere to wait for the user's word.`);
      return { wait: key };
    }
    const said = await pass?.answer(key);
    if (said === undefined) {
      // Told again only where this process has not told it: after a restart, by the same id; a wake tells nothing.
      if (pass?.tell(kept.ask.id) === true) {
        await approvals.asked(d.scope, kept.ask);
        d.trace.event(d.agent, d.parent, { kind: "approval_asked", question: kept.ask.id, callId: call.callId, tool: call.tool, lane });
      }
      return { wait: key };
    }
    d.trace.event(d.agent, d.parent, { kind: "approval_answered", question: kept.ask.id, callId: call.callId, tool: call.tool, lane, answer: said });
    await pass?.keep(`${SETTLED}:${key}`, true);
    await approvals.settled(d.scope, kept.ask.id, { answered: said });
    return { answer: said };
  }

  async permissionOf(call: GateCall): Promise<CallPermission | undefined> {
    const d = this.#d;
    const lane = laneOf(d.tools.get(call.tool));
    if (lane === undefined) return undefined;
    return { lane, setting: d.approvals === undefined ? "auto" : await d.approvals.permission(d.scope, lane) };
  }

  async after(call: GateCall, given: LoopToolResult, signal?: AbortSignal, added: readonly string[] = [], room?: number): Promise<GateAfter> {
    const d = this.#d;
    // Receipts stay on the private result. Rules and hooks only see the answer.
    const { receipts, ...answer } = given;
    const result = ownAnswer(answer);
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
    // Into a window of the caller's own (`into`), only where the harness gave its tool that argument and the caller's schema has it: the answer stands there, and the context is given its line; where it cannot be, the line says why, and the answer follows as any other. An error is laid as any error is.
    const into = own && result.error !== true && (await this.#acts(call.tool, "into")) ? intoOf(call.args) : undefined;
    // Where it could not be written, the line that says why goes before the answer, which follows it.
    let ahead: ToolContent[] = [];
    if (into !== undefined) {
      const put = await this.#into(call, read, into);
      if (put !== undefined && "line" in put) {
        const kept = read.kept ?? saved;
        const { receipt } = put;
        const evidence = receipt ? [...(receipts ?? []).filter(r => r.op !== receipt.op || r.index !== receipt.index), receipt] : receipts;
        // Runner also records the original tool result. A frozen result still
        // carries its authoritative receipt back through GateAfter.
        if (receipt) Reflect.set(given, "receipts", evidence);
        this.#laid.set(call.callId, kept !== undefined ? { file: kept } : {});
        const lines = (shown: readonly string[]): ToolContent[] => shown.map((text) => ({ type: "text", text }));
        return { result: { content: lines([put.line, ...beside]), ...(evidence && { receipts: evidence }),
          ...(read.details !== undefined ? { details: read.details } : {}), ...(kept !== undefined ? { kept } : {}) },
          read: lines([put.line, ...texts, ...beside]), remind };
      }
      if (put?.not !== undefined) ahead = [{ type: "text", text: put.not }];
    }
    // Past the door, unless the call asked for the whole where its schema takes `whole`: its line and its outline, the whole kept.
    const door = own && !((await this.#acts(call.tool, "whole")) && wholeAsked(call.args)) ? { saved } : undefined;
    const bounded = await this.#bound(call, read, texts, room, beside, door);
    // Where the answer stands whole, kept with it: the file its own tool named or the one a cut kept (both on the answer already), else the read as saved.
    const final = bounded.result.kept !== undefined || saved === undefined ? bounded : { ...bounded, result: { ...bounded.result, kept: saved } };
    const path = final.result.kept;
    this.#laid.set(call.callId, path !== undefined ? { file: path } : final.result.notKept === true ? { notKept: true } : {});
    if (receipts) final.result = { ...final.result, receipts };
    if (ahead.length === 0) return { ...final, remind };
    return { result: { ...final.result, content: [...ahead, ...final.result.content] }, read: [...ahead, ...(final.read ?? final.result.content)], remind };
  }

  /** Whether the harness added `argument` to the tool (`whole`, `into`) and the caller's own schema of it has it: only then does the gate act on it. `into` also requires reaching `window`. */
  async #acts(tool: string, argument: string): Promise<boolean> {
    if (argument === "into" && !this.#d.reaches("window")) return false;
    return (this.#d.tools.get(tool)?.added ?? []).includes(argument) && (await this.#d.takes(tool, argument));
  }

  /** The characters to a token the caller is counted at. */
  #ratio(): number {
    return this.#d.ratio();
  }

  /**
   * A reading tool's answer written into a window of the caller's own (`into`, release 3.2.2's means,
   * section 2.4): its part of that name replaced, or a part named after the tool where the call names
   * none; where no window has that name, one is made for it, of the life the call names, else the
   * narrowest the run has (the turn's; the scene's in a run with no turn). Gives the line the context
   * is given, or the line that says why it was not written, its cause and no other; undefined where
   * the run has no shared windows (it offers no `into`).
   */
  async #into(call: GateCall, result: LoopToolResult, into: Into): Promise<{ line: string; receipt?: WindowAnswer["receipt"] } | { not: string | undefined } | undefined> {
    const d = this.#d;
    const shared = d.shared;
    if (shared === undefined) return undefined;
    const text = [...result.content.flatMap((part) => (part.type === "text" ? [part.text] : [])), ...(result.reports ?? [])].join("\n");
    const part = into.part ?? call.tool;
    const fields = { tool: call.tool, window: into.name };
    const not = (cause: JsonObject): { not: string | undefined } => ({ not: d.words("into_not", { ...fields, ...cause }) });
    const written = (more: JsonObject): { line: string } | { not: string | undefined } => {
      const line = d.words("into_written", { ...fields, tokens: tokensOf(text, this.#ratio()), part, ...more });
      return line === undefined ? { not: undefined } : { line };
    };
    const refused = (answer: Exclude<WindowAnswer, { ok: unknown }>): { not: string | undefined } => {
      switch (answer.refused) {
        case "exists":
          return not({ taken: true });
        case "no_part":
          return not({ bad_part: true, part: answer.part ?? part });
        case "no_window":
          return not(isWindowName(into.name) ? { gone: true } : { bad_name: true });
        case "no_reason":
          // Only its owner writes here (any other is told it is not theirs first), and a write past a lock asks the owner's reason, which into never gives.
          return not({ locked: true, yours: true });
        default:
          return not({ not_yours: true });
      }
    };
    if (!isWindowName(into.name)) return not({ bad_name: true });
    if (shared.forCall) {
      const admission = (call as GateCall & { admission?: import("../contract").ToolAdmission }).admission;
      if (!admission) return not({ not_yours: true });
      const bound = shared.forCall(admission);
      if (!bound.into) return not({ not_yours: true });
      const life = into.life ?? (d.places.turn ? "turn" : "scene");
      const put = await bound.into(d.agent, into.name, part, text, life);
      if (put.receipt?.state === "committed") {
        try {
          const notice = written({});
          return { line: "line" in notice ? notice.line : "", receipt: put.receipt };
        } catch {
          return { line: "", receipt: put.receipt };
        }
      }
      return "refused" in put ? refused(put) : not({ failed: true });
    }
    const read = await shared.read(d.agent, into.name);
    if (!("ok" in read)) {
      if (read.refused !== "no_window") return refused(read);
      const turn = d.places.turn !== undefined;
      if (into.life === "turn" && !turn) return not({ no_turn: true });
      const life = into.life ?? (turn ? "turn" : "scene");
      const made = await shared.make(d.agent, into.name, { life, parts: [{ name: part, text }] });
      if ("ok" in made) return written({ made: true, [life]: true });
      // A life whose place the run has is checked above, so a window not made for want of its place is one whose places could not be read (`SharedWindows.make`'s `no_window`).
      return made.refused === "no_window" ? not({ failed: true }) : refused(made);
    }
    if (shared.role(d.agent, into.name) !== "owner") return not({ not_yours: true });
    const replaced = read.ok.parts.some((one) => one.name === part);
    const wrote = await shared.write(d.agent, into.name, part, { text });
    if (!("ok" in wrote)) return refused(wrote);
    return written(replaced ? { replaced: true } : {});
  }

  /**
   * The line that stands for an answer past the door (`.prompts/tool-notices.md`'s `door`), its
   * outline under it: the tool and what was asked, the whole's size (at `ratio` characters to a token,
   * corrected by `scale` where a provider's refusal said how far past the harness's count it counted),
   * where the whole is kept, and the ways on the caller can take, each naming only a tool the caller
   * holds or reaches and an argument its own schema of that tool has. `whole`: the text the whole is
   * (its size and its outline), and the file it stands in or is to be kept at. `rescued`: the rescue's
   * line, which never asks for the call again. `picturesAt`: the files its pictures are kept in, where
   * they are let go with it. Undefined where the words have none.
   */
  async #doorLine(call: GateCall, whole: { text: string; path: string }, door: number, ratio: number, rescued: boolean, scale = 1, size?: AnswerSize, picturesAt: readonly string[] = []): Promise<{ text: string; path: string } | undefined> {
    const d = this.#d;
    const { text, path } = whole;
    const terms = { tokens: door, outlineLines: d.door?.outlineLines ?? null, outlineLineChars: d.door?.outlineLineChars ?? null, ratio };
    const reading = d.tools.get(call.tool)?.reading === true;
    const fileRead = d.reaches("file_read") && keptReaches(await d.files.places(d.scope, d.agent), path);
    const readWhole = fileRead && (await d.takes("file_read", "whole"));
    const intoWindow = d.reaches("window");
    const ways = fileRead ? { file_read: true, ...(d.reader && (await d.takes("file_read", "question")) ? { read_question: true } : {}), ...(intoWindow && (await d.takes("file_read", "into")) ? { read_into: true } : {}), ...(readWhole ? { read_whole: true } : {}) } : {};
    const again = reading && !rescued && !readWhole && (await d.takes(call.tool, "whole")) ? { again: true, ...(intoWindow && (await d.takes(call.tool, "into")) ? { into: true } : {}) } : {};
    const asked = heldTo(askedOf(call.args, d.tools.get(call.tool)?.added ?? []), lineChars(terms));
    // Its size as the door weighed it: with pictures, the whole count and how many there are; else its text's, as it always read.
    const pictured = size !== undefined && size.pictures.length > 0 ? { tokens: scaledTokens(size.tokens, scale), pictures: size.pictures.length } : { tokens: scaledTokens(tokensOf(text, ratio), scale) };
    const kept = picturesAt.length > 0 ? { pictures_kept: true, pictures_at: picturesAt.map((at) => ({ path: at })) } : {};
    const line = d.words("door", { tool: call.tool, ...pictured, chars: text.length, door, ...(asked !== "{}" ? { asked } : {}), ...(!reading ? { done: true } : {}), ...ways, ...again, path, ...kept });
    if (line === undefined || line === "") return undefined;
    return { text: [line, ...outlineLines(d.words, text, terms)].join("\n"), path };
  }

  /**
   * The line the rescue turns an answer of this agent's into (the window's `rescue`): the door's line
   * for it, at its tool's door (the door for every tool where its own lays it whole; none at all, any
   * answer). It names the file its whole stands in, as this gate laid it or as the agent's session
   * keeps that answer (`recorded`), and gives the size and the outline of what that file holds. Only
   * an answer that names no such file is kept, under its call's name and `.rescued`: such an answer was
   * laid whole, and `text` is its whole. Its pictures are let go with it only where each is kept in a
   * file of its own beside that file (`#keepPictures`), which the line names. Where nothing is known of
   * it, its file cannot be read, it was cut and its whole kept nowhere (`notKept`), or a picture of it
   * could not be kept, there is no line that would be true of it. `size`: the answer as the request
   * counted it, its pictures among it, which is what the door weighs, on every path. `scale`: how far
   * the provider's own count of the refused request is past the harness's, which its size is
   * corrected by. Undefined for an answer within that door.
   */
  async door(call: GateCall, text: string, size: AnswerSize, scale = 1): Promise<{ text: string; path: string } | undefined> {
    const d = this.#d;
    const at = d.door?.tokens(call.tool) ?? d.door?.every ?? 0;
    const ratio = this.#ratio();
    const laid = this.#laid.get(call.callId) ?? (await d.recorded?.(call.callId));
    // Nothing known of it, or a cut whose whole is kept nowhere: no line would be true of it; nor where the request holds it within the door.
    if (laid === undefined || laid.notKept === true || scaledTokens(size.tokens, scale) <= at) return undefined;
    const stands = laid.file;
    if (stands !== undefined) {
      const read = await d.files.read(d.scope, stands).catch(() => undefined);
      if (read?.status !== "read") return undefined;
      const picturesAt = await this.#keepPictures(call, read.path, size.pictures);
      if (picturesAt === undefined) return undefined;
      return this.#doorLine(call, { text: read.text, path: read.path }, at, ratio, true, scale, size, picturesAt);
    }
    const file = `${call.callId}${RESCUED}`;
    const path = this.#keptAt(file);
    const picturesAt = await this.#keepPictures(call, path, size.pictures);
    if (picturesAt === undefined) return undefined;
    const line = await this.#doorLine(call, { text, path }, at, ratio, true, scale, size, picturesAt);
    if (line === undefined) return undefined;
    return (await this.#keep(call, text, file)) === undefined ? undefined : line;
  }

  /** What the agent is told when the rescue turned answers into their lines (`rescued`), each named, in the ways on it can take: `file_read` where it reaches the file of every one. */
  async rescued(items: readonly { name: string; path: string }[]): Promise<string | undefined> {
    const d = this.#d;
    const places = await d.files.places(d.scope, d.agent);
    const fileRead = d.reaches("file_read") && items.every((item) => keptReaches(places, item.path));
    return d.words("rescued", { names: items.map((item) => item.name).join(", "), ...(d.reaches("window") ? { window: true } : {}), ...(fileRead ? { file_read: true } : {}) });
  }

  /**
   * A thing handed to this agent by name, or a source handed its reader, past the door for every tool
   * (`results.doorTokens`; release 3.2.2's means, section 2.1): the line that stands for it
   * (`door_attached`) with its outline, naming it as `name`, the whole kept by the harness as every
   * kept answer is, in the turn's `cache/given/` (the session's, for a run with no turn); only where
   * this agent's file tools reach no such folder and it has a folder of its own, there. `atHand`: it
   * stands at hand in this agent's window, so that `window` brings it whole by that name. Undefined
   * where it is not past the door, its line is not smaller than it, or no line could be laid (no
   * words, or the whole could not be kept): it is given whole.
   */
  async attached(name: string, text: string, atHand: boolean, laidAt?: number): Promise<string | undefined> {
    const d = this.#d;
    const door = d.door?.every;
    // Counted at the ratio the agent's fixed context is laid at, where it has one: laid again, an unchanged thing is the same bytes.
    const ratio = laidAt ?? this.#ratio();
    if (door === undefined || tokensOf(text, ratio) <= door) return undefined;
    const places = await d.files.places(d.scope, d.agent);
    const shared = `${d.places.turn ?? d.places.session}${KEPT_GIVEN}`;
    const file = `${agentFileName(d.agent)}.${name}`;
    // Its own folder is the agent's to write, not the harness's: kept there, it is kept as the agent.
    const ownFolder = !keptReaches(places, keptName(shared, file)) && places.own !== undefined;
    const folder = ownFolder ? `${places.own}${KEPT_GIVEN}` : shared;
    const path = keptName(folder, file);
    const terms = { tokens: door, outlineLines: d.door?.outlineLines ?? null, outlineLineChars: d.door?.outlineLineChars ?? null, ratio };
    const line = d.words("door_attached", { name, tokens: tokensOf(text, ratio), door, ...(atHand && d.reaches("window") ? { window: true } : {}), ...(d.reaches("file_read") && keptReaches(places, path) ? { file_read: true } : {}), path });
    if (line === undefined || line === "") return undefined;
    const laid = [line, ...outlineLines(d.words, text, terms)].join("\n");
    if (laid.length >= text.length) return undefined;
    const keptPath = await this.#keepAt(folder, file, text, { tool: "attached", callId: name }, ownFolder ? d.agent : "harness");
    if (keptPath === undefined) return undefined;
    let byAgent = ATTACHED_PATHS.get(d.agent);
    if (byAgent === undefined) {
      byAgent = new Map();
      ATTACHED_PATHS.set(d.agent, byAgent);
    }
    byAgent.set(name, keptPath);
    return laid;
  }

  /** A read or a search, saved whole in the turn's `queries/` (the session's, for a run with no turn), named by agent, call and tool, each of its pictures beside it in a file of its own (`#keepPictures`): where it was saved, or undefined, logged, when it could not be. */
  async #saveRead(call: GateCall, result: LoopToolResult): Promise<string | undefined> {
    const d = this.#d;
    const folder = `${d.places.turn ?? d.places.session}${QUERIES}`;
    const at = keptName(folder, `${agentFileName(d.agent)}.${call.callId}.${call.tool}`);
    const text = [...result.content.flatMap((part) => (part.type === "text" ? [part.text] : [])), ...(result.reports ?? [])].join("\n");
    const failed = "A read's result could not be saved in queries/.";
    try {
      const written = await d.files.write(d.scope, at, { op: "write", text }, "harness");
      if (written.status === "written") {
        this.#failing.landed(folder, "Reads' results are saved in queries/ again; those that failed before are not there.", { agent: d.agent.id, folder });
        allowReaderPath(d.agent, written.path);
        await this.#keepPictures(call, written.path, result.content.flatMap((part) => (part.type === "image" ? [part] : [])));
        return written.path;
      }
      this.#failing.failed(folder, failed, { agent: d.agent.id, tool: call.tool, callId: call.callId, path: at, status: written.status, reason: written.reason });
    } catch (error) {
      this.#failing.failed(folder, failed, { agent: d.agent.id, tool: call.tool, callId: call.callId, path: at, error: errorText(error) });
    }
    return undefined;
  }

  /**
   * Keeps each of an answer's pictures in a file of its own beside the file its whole is kept at
   * (`whole`), named after it with `.picture-<n>` and the picture's kind (`picturePath`), as the
   * harness writes, so that `file_read` with its path brings it back. Each is written every time,
   * over whatever stands at its name, so that a line never names a file that holds something else.
   * The files, in the pictures' order; undefined, logged, where one could not be kept (its kind is
   * none a model takes, or the write failed).
   */
  async #keepPictures(call: GateCall, whole: string, pictures: readonly { data: string; mimeType: string }[]): Promise<string[] | undefined> {
    const d = this.#d;
    const paths: string[] = [];
    const failed = "An answer's picture could not be kept beside its whole; the answer is not let go.";
    for (const [n, picture] of pictures.entries()) {
      const at = picturePath(whole, n, picture.mimeType);
      if (at === undefined) {
        d.log.warn(failed, { agent: d.agent.id, tool: call.tool, callId: call.callId, path: whole, mimeType: picture.mimeType });
        return undefined;
      }
      try {
        const written = await d.files.write(d.scope, at, { op: "bytes", data: Buffer.from(picture.data, "base64") }, "harness");
        if (written.status !== "written") {
          this.#failing.failed(at, failed, { agent: d.agent.id, tool: call.tool, callId: call.callId, path: at, status: written.status, reason: written.reason });
          return undefined;
        }
        allowReaderPath(d.agent, written.path);
        paths.push(written.path);
      } catch (error) {
        this.#failing.failed(at, failed, { agent: d.agent.id, tool: call.tool, callId: call.callId, path: at, error: errorText(error) });
        return undefined;
      }
    }
    return paths;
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
    return this.#bound(call, ownAnswer(result), added, room, []);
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
    // The answer as the request counts it, its pictures among it: what the door weighs. A picture is no text to lay as a line, and stays.
    const counted = contentTokens([...result.content, ...lines(reports)], this.#ratio(), d.pictureTokens);
    if (door !== undefined && at !== undefined && counted > at) {
      // Its whole stands where its own tool or the saved read keeps it; else it is kept now, once its line is found smaller than it.
      const stands = result.kept ?? door.saved;
      const line = await this.#doorLine(call, { text: answered, path: stands ?? this.#keptAt(call.callId) }, at, this.#ratio(), false, 1, { tokens: counted, pictures: result.content.flatMap((part) => (part.type === "image" ? [part] : [])) });
      // A line with its outline that is not smaller than the answer is not laid: the answer goes as it would with no door. Nor is one past the owner's ceiling or the call's room (`most`): the answer is cut there, its whole kept, as with no door.
      if (line !== undefined && line.text.length < answered.length && line.text.length <= most && (stands !== undefined || (await this.#keep(call, answered)) !== undefined)) {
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
    const kept = path === undefined ? { notKept: true as const } : { kept: path };
    if (reports.length > 0) return { result: { ...result, ...kept, content, reports: [...shownReports, ...said] }, read };
    return { result: { ...result, ...kept, content: [...content, ...lines(said)] }, read };
  }

  /** Keeps a clipped answer's whole, or one past the door, in the turn's `cache/results/`, or the session's for a run with no turn (§11), named after its call (`file`); where it went, or undefined, logged, when it could not be kept. */
  #keep(call: GateCall, text: string, file = call.callId): Promise<string | undefined> {
    return this.#keepAt(this.#results(), file, text, call);
  }

  /** The turn's `cache/results/`, or the session's for a run with no turn. */
  #results(): string {
    return `${this.#d.places.turn ?? this.#d.places.session}${KEPT_RESULTS}`;
  }

  /** The path `#keep` keeps a whole at, under `file`. */
  #keptAt(file: string): string {
    return keptName(this.#results(), file);
  }

  /** Keeps a whole in `folder`, as `file` made a file's name, written by `by` (the harness, else the agent in its own folder); where it went, or undefined, logged, when it could not be kept. */
  async #keepAt(folder: string, file: string, text: string, call: { tool: string; callId: string }, by: Writer = "harness"): Promise<string | undefined> {
    const d = this.#d;
    const at = keptName(folder, file);
    const failed = "A clipped tool answer's whole could not be kept.";
    try {
      const written = await d.files.write(d.scope, at, { op: "write", text }, by);
      if (written.status === "written") {
        this.#failing.landed(folder, "Clipped tool answers' wholes are kept again; those that failed before are not.", { agent: d.agent.id, folder });
        allowReaderPath(d.agent, written.path);
        return written.path;
      }
      this.#failing.failed(folder, failed, { agent: d.agent.id, tool: call.tool, callId: call.callId, path: at, status: written.status, reason: written.reason });
    } catch (error) {
      this.#failing.failed(folder, failed, { agent: d.agent.id, tool: call.tool, callId: call.callId, path: at, error: errorText(error) });
    }
    return undefined;
  }
}

/** A tool's answer as it is its own: without `notKept`, which RPH alone sets (`ToolResult.notKept`). */
function ownAnswer(result: LoopToolResult): LoopToolResult {
  if (result.notKept === undefined) return result;
  const { notKept: _set, ...own } = result;
  return own;
}

const MAX_STEM = 80;
const PREFIX_STEM = 64;

/**
 * A filesystem-safe ASCII stem bounded well below OS filename limits (leaving headroom for `.md`
 * and `.picture-<n>.<ext>`): stems up to 80 bytes stay readable as-is; longer stems keep a 64-byte
 * prefix plus `-<12-hex-sha256>` of the full original string so raw JSON / long call ids stay
 * deterministic, collision-free, and immune to ENAMETOOLONG.
 */
function boundedStem(raw: string): string {
  const safe = raw.replace(/[^A-Za-z0-9._-]/g, "_");
  if (safe.length <= MAX_STEM) return safe;
  const hash = createHash("sha256").update(raw).digest("hex").slice(0, 12);
  return `${safe.slice(0, PREFIX_STEM)}-${hash}`;
}

/** The path a whole is kept at in `folder`, as `file` made a file's name. */
export function keptName(folder: string, file: string): string {
  return `${folder}${boundedStem(file)}.md`;
}

/** The file the `n`th (from 0) picture of a whole kept at `whole` is kept in beside it: its name, `.picture-<n>` from 1, and the ending of the picture's kind; undefined for a kind no picture's file has. */
function picturePath(whole: string, n: number, mimeType: string): string | undefined {
  const ending = pictureEnding(mimeType);
  return ending === undefined ? undefined : `${whole.replace(/\.md$/, "")}.picture-${n + 1}.${ending}`;
}

/** The lane a tool's permission is asked under: the external tier's own setting whatever lane it names; a write, its lane's. */
function laneOf(tool: HeldTool | undefined): string | undefined {
  return tool?.tier === "external" ? "external" : tool?.tier === "write" ? tool.lane : undefined;
}
