// An agent's work on a seat (build 2's design, §2; task 4.85): what the runner holds of its agent's
// conversation, whose run is Pi Durable's generation, one run for a stretch of work with every try of
// a call inside it. It is no loop: nothing here starts a second run after a failure or a cut. The
// runner's steps are the harness's extension of that generation, asked by the seat's hooks: its
// request hook lays out each request (Pi's `beforeRequest`), the call is the connection's own stream
// with what the run asks of it (the seat's `Models` hands each request to the work whose provider
// session it names, `stream`), the end of a call is heard as its stream ends (Pi's hook after a
// response returns nothing, so nothing after the stream could change what follows), the decision
// after a failed try is the runner's, given to Pi through its `onFailedAttempt` (`failed`), and the
// end of a round and an answer ask the runner's `finishTurn` and place what it queued. Each tool call
// is Pi's own tool task, whose hooks before and after it and whose tool's `execute` ask the runner's
// steps for it (`LoopCalls`), for an agent's own call, a found tool's and a script's alike. The calls
// of one answer are Pi's to order: each is asked about at once, and a tool that runs alone makes its
// whole round run one call after another.
//
// The agent's own work as the runner sees it (`state.messages`) is the work's; what pi durable
// stores is the record it is rebuilt from after the storage is opened again (`view.ts`), and the
// messages given at work are queued here (`rph.queued`) until 4.88 lays a request from Pi's context
// and 4.89 makes them Pi's inputs. The events the runner hears are the ones pi-agent-core's loop gave
// it, in the same order, so that the runner reads one shape from first to last.
//
// Waits a hook still holds, each of a task that parks it in Pi: the owner's hold (the gate before a
// request) and a judge's answer and the reply's hooks before release (the end of a round or an
// answer) are 4.89's; the run's point, which may make room in the request hook and after a request
// refused as too long, is 4.86's.
import type { AgentEvent, AgentMessage, AgentToolResult, AgentTurnDecision, ThinkingLevel } from "@earendil-works/pi-agent-core";
import { createAssistantMessageEventStream, normalizeContext, type Api, type AssistantMessage, type AssistantMessageEvent, type AssistantMessageEventStream, type Message, type Model, type SimpleStreamOptions, type TextContent, type Tool, type ToolCall, type ToolResultMessage, type TranscriptContext, type Usage as PiUsage, type UserMessage } from "@earendil-works/pi-ai";
import type { EstimateOptions } from "@earendil-works/pi-ai/utils/estimate";
import { type AgentWork, type FoundCall, type KeptDocs, type RepeatsKept, type CallBefore, type CallEnding, type CallPass, CUT_OFF, type GateHold, type Joins, type LoopCalls, type LoopHeldTool, type LoopOptions, type PiCall, type SpentAside } from "../loop/types";
import type { ConversationId, JsonObject, RetryDecision, TaskId, ToolExecutionResult, ToolPark } from "@earendil-works/pi-durable";
import type { JsonValue, ToolContent } from "../contract";
import type { TelemetrySpan } from "@earendil-works/pi-telemetry";
import type { AgentSpan } from "../loop/telemetry";
import type { Seat } from "./seat";

/** One call of the round under way, as it ended: its result message, and whether it asked to end the work. */
interface Ended {
  message: ToolResultMessage;
  terminate: boolean;
}

/** What the runner's request hook chose for the request being made, which the stream makes it with. */
interface Prepared {
  context: TranscriptContext;
  model: Model<Api>;
  thinkingLevel: ThinkingLevel;
}

export class SeatWork implements AgentWork {
  readonly conversation: ConversationId;
  readonly kept: KeptDocs;
  /** Its conversation's provider session, by which the seat's model finds the work a request is for. */
  provider: string | undefined;
  /** The owner's hold on its run, as its runner answers it, asked by its seat's gate before each request. */
  heldAt: (() => GateHold | undefined) | undefined;
  readonly #seat: Seat;
  readonly #o: LoopOptions;
  readonly #tools: LoopHeldTool[];
  readonly #listeners = new Set<(event: AgentEvent) => void>();
  readonly #steering: AgentMessage[] = [];
  readonly #followUps: AgentMessage[] = [];
  /** What was given to its agent before this work was made and went into no request (after a restart, or a run that ended before taking it): it goes in first, before what its next run starts with. */
  readonly #left: AgentMessage[] = [];
  readonly #pending = new Set<string>();
  readonly #round = new Map<string, Ended>();
  /** The calls of the round under way that have begun (`tool_execution_start` given), and when each one's tool began to run. */
  /** How many pictures each call in flight gave, by its id, until its steps after it have run. */
  readonly #pictures = new Map<string, number>();
  readonly #begun = new Map<string, number | undefined>();
  /** The calls scripts made that have begun and not ended, by id: each begins once, whatever wakes it. */
  readonly #scriptBegun = new Set<string>();
  /** Settles once a run of its work has begun in this process: a call a restart left to run again waits for it. */
  readonly #running = Promise.withResolvers<void>();
  #messages: AgentMessage[];
  #model: Model<Api>;
  #thinkingLevel: ThinkingLevel;
  #streaming = false;
  #prepared: Prepared | undefined;
  /** Aborts the call in flight at once, so a stop does not wait on pi durable's own abort, and a rule's cut ends that call alone (`cut`). */
  #call: AbortController | undefined;
  /** The call in flight was ended by a rule's cut (`cut`), not by a stop of the run: its answer is marked so (`CUT`). */
  #cutting = false;
  /** The messages this run added, for its `agent_end`. */
  #added: AgentMessage[] = [];
  /** Set by `abort`: the run under way ends, and nothing it queued is placed. */
  #aborted = false;
  /** What threw before a request (`fail`): the request is not made, and the run fails with it, whole. */
  #failed: { error: unknown } | undefined;
  /** The runner's steps around each call. */
  readonly #calls: LoopCalls;
  /** Its conversation configured to the model its runner last gave it (`configure`): a run starts once it is. */
  configured: Promise<void> = Promise.resolve();
  /** The model its runner last configured its conversation to (`configure`), which pi durable may ask the seat for though the user's models no longer list it; before any, the one it was made with. */
  configuredModel: Model<Api>;

  /** How each run of its work is made in its agent's span (`rph.agent`), where its seat keeps telemetry. */
  readonly span: AgentSpan | undefined;

  constructor(seat: Seat, conversation: ConversationId, options: LoopOptions, tools: readonly LoopHeldTool[], view: AgentMessage[], calls: LoopCalls, kept: KeptDocs, queued: readonly AgentMessage[] = [], span?: AgentSpan) {
    this.#seat = seat;
    this.kept = kept;
    this.span = span;
    this.conversation = conversation;
    this.#o = options;
    this.#tools = [...tools];
    this.#messages = view;
    this.#calls = calls;
    // What was given to it and went into no request before this work was made (a message given at work, a talk's message whose run never took it): it goes in first at its next run, in the order given, since the work it was given to has ended.
    this.#left.push(...queued);
    const initial = options.initialState ?? {};
    if (initial.model === undefined) throw new Error("A seat's work needs its agent's model.");
    this.#model = initial.model;
    this.configuredModel = initial.model;
    this.#thinkingLevel = initial.thinkingLevel ?? "off";
  }

  /** The count its agent's requests are made at, as its runner has it now: what the seat gives Pi Durable with the model its conversation is configured to. None where its runner gave none. */
  estimate(): EstimateOptions | undefined {
    return this.#o.estimate?.();
  }

  get state(): AgentWork["state"] {
    const work = this;
    return {
      get messages() {
        return work.#messages;
      },
      set messages(messages: AgentMessage[]) {
        work.#messages = [...messages];
      },
      get model() {
        return work.#model;
      },
      get thinkingLevel() {
        return work.#thinkingLevel;
      },
      get isStreaming() {
        return work.#streaming;
      },
      get pendingToolCalls() {
        return work.#pending;
      },
    };
  }

  /** The tools it holds, as its agent holds them, in its definition's order. */
  get tools(): readonly LoopHeldTool[] {
    return this.#tools;
  }

  /** The tools its conversation offers, as Pi resolves them, each as a request declares it: what its requests open with. */
  declared(): Promise<Tool[]> {
    return this.#seat.declared(this);
  }

  /**
   * A call of the round under way that pi durable ended itself without its tool finishing (the process
   * stopped while it ran, or the work was stopped): answered in the runner's words for a call cut off,
   * never run again, and ended so in the trace (`CUT_OFF`). Its result joins the work with the round's others.
   */
  cutOff(callId: string): Ended {
    const found = this.#answerOf(callId);
    const tool = found?.call.name ?? "";
    const text = this.#calls.unfinished(tool);
    const content: TextContent[] = text !== undefined && text !== "" ? [{ type: "text", text }] : [];
    const message: ToolResultMessage = { role: "toolResult", toolCallId: callId, toolName: tool, content, isError: true, timestamp: Date.now() };
    const ended = { message, terminate: false };
    this.#begin(callId, tool, found?.call.arguments ?? {});
    this.#round.set(callId, ended);
    this.#pending.delete(callId);
    this.#emit({ type: "tool_execution_end", toolCallId: callId, toolName: tool, result: { content: [...content], details: { [CUT_OFF]: true } }, isError: true });
    return ended;
  }

  /** A call begins, once: the event the runner hears it begin by, before anything is asked about it. */
  #begin(callId: string, tool: string, args: unknown): void {
    if (this.#begun.has(callId)) return;
    this.#begun.set(callId, undefined);
    this.#pending.add(callId);
    this.#emit({ type: "tool_execution_start", toolCallId: callId, toolName: tool, args });
  }

  /**
   * Before a call (Pi's `beforeTool`): it begins, and the runner's steps before it decide whether it
   * runs, and with what arguments. A block's mark is the harness's own; the words for it are given after.
   */
  async before(callId: string, tool: string, args: JsonObject, pass: CallPass, signal: AbortSignal | undefined): Promise<Decided> {
    this.#begin(callId, tool, args);
    return decidedOf(await this.#calls.before(callId, tool, args, signal, pass));
  }

  /** How a question of a call the work's end cut off is taken down: `stopped` where the work was stopped, else `ended`. */
  takenDown(): "stopped" | "ended" {
    return this.#calls.takenDown();
  }

  /** Settles once a run of its work has begun in this process: what a call a restart left waits for, past its work's making, before its steps are asked. */
  begun(): Promise<void> {
    return this.#running.promise;
  }

  /** A call's tool (Pi's `execute`), with its arguments as Pi hands them, once a run of its work has begun in this process (one a restart left to run again waits for it). */
  async execute(callId: string, tool: string, args: JsonObject, signal: AbortSignal | undefined): Promise<ToolExecutionResult | ToolPark> {
    await this.#running.promise;
    this.#begin(callId, tool, args);
    if (this.#begun.get(callId) === undefined) this.#begun.set(callId, Date.now());
    const ran = await this.#calls.execute(callId, tool, args, signal);
    // A carrier that started its found tool's call waits on it, holding nothing, and runs again once it has ended.
    if (ran.parked !== undefined) return { kind: "wait", on: [ran.parked as TaskId], policy: "allSettled" };
    // How many pictures it gave, for what is said of them once they are fitted to the model.
    const pictures = ran.content.filter((part) => part.type === "image").length;
    if (pictures > 0) this.#pictures.set(callId, pictures);
    // A search's tools loaded for its agent are offered to its model from its next request, as Pi offers tools a tool loads.
    const loaded = ran.load?.map((one) => one.name) ?? [];
    return { output: ran.content, ...(ran.error === true ? { isError: true } : {}), ...(ran.data !== undefined ? { structuredOutput: ran.data } : {}), ...(ran.usage !== undefined ? { usage: ran.usage } : {}), ...(loaded.length > 0 ? { control: { addTools: loaded } } : {}) };
  }

  /**
   * After a call (Pi's `afterTool`), however it ended: `code`, the diagnostic Pi ended it with where
   * it ran no tool of its own or cut it off. One cut off is answered in the runner's words for that;
   * any other is put through the runner's steps after it. What the model reads replaces Pi's result
   * whole, with no diagnostic of Pi's; its result message joins the work with the round's others.
   */
  async after(callId: string, tool: string, args: JsonObject, result: ToolExecutionResult, code: string | undefined, signal: AbortSignal | undefined): Promise<ToolExecutionResult> {
    if (code === "interrupted" || code === "restart_limit" || code === "aborted" || code === "abandoned") {
      // A tool a restart cut off may have done its work: a write of it breaks the row of the same call.
      if (code === "interrupted" || code === "restart_limit") await this.#calls.cut(callId, tool);
      const ended = this.cutOff(callId);
      return { output: ended.message.content, isError: true };
    }
    this.#begin(callId, tool, args);
    const given = this.#pictures.get(callId);
    this.#pictures.delete(callId);
    const answer = await this.#calls.after(callId, tool, args, endingOf(result, code, given), signal);
    const began = this.#begun.get(callId);
    const durationMs = began === undefined ? undefined : Date.now() - began;
    this.#pending.delete(callId);
    const made: AgentToolResult<unknown> = { content: [...answer.content], details: answer.details };
    this.#emit({ type: "tool_execution_end", toolCallId: callId, toolName: tool, result: made, isError: answer.isError, ...(durationMs !== undefined ? { durationMs } : {}) });
    // The result message is made after its end is heard: the runner may change what the model reads of it there.
    const message: ToolResultMessage = {
      role: "toolResult",
      toolCallId: callId,
      toolName: tool,
      content: made.content,
      details: answer.details,
      ...(result.usage !== undefined ? { usage: result.usage } : {}),
      isError: answer.isError,
      ...(durationMs !== undefined ? { durationMs } : {}),
      timestamp: Date.now(),
    };
    this.#round.set(callId, { message, terminate: answer.terminate });
    return {
      output: message.content,
      isError: answer.isError,
      ...dataOf(result, answer.isError),
      ...(answer.details !== undefined ? { details: answer.details } : {}),
      ...(result.usage !== undefined ? { usage: result.usage } : {}),
      ...(answer.terminate ? { control: { terminate: true } } : {}),
    };
  }

  /** Runs a tool found through `tool_use` as a call nested under the carrier's call `callId` (Pi's `executeTool`); settles once it ended. */
  found(callId: string, tool: LoopHeldTool, args: JsonObject): Promise<FoundCall> {
    return this.#seat.found(this, callId, tool, args);
  }

  load(tools: readonly LoopHeldTool[]): Promise<Tool[]> {
    return this.#seat.load(this, tools);
  }

  offer(names: readonly string[]): Promise<void> {
    return this.#seat.offer(this, names);
  }

  repeats(run: string, agent: string): RepeatsKept {
    return this.#seat.repeats(run, agent);
  }

  /** Before a found tool's call nested under the carrier's call `parent` (Pi's `beforeTool`): the runner's steps before it, under the carrier's call. */
  async beforeFound(parent: string, tool: string, args: JsonObject, pass: CallPass, signal: AbortSignal | undefined): Promise<Decided> {
    return decidedOf(await this.#calls.before(parent, tool, args, signal, pass));
  }

  /** A found tool's call nested under the carrier's call `parent` (Pi's `execute`): its tool, in the carrier's place. */
  async executeFound(parent: string, tool: string, args: JsonObject, signal: AbortSignal | undefined): Promise<ToolExecutionResult> {
    const ran = await this.#calls.execute(parent, tool, args, signal);
    return { output: ran.content, ...(ran.error === true ? { isError: true } : {}), ...(ran.data !== undefined ? { structuredOutput: ran.data } : {}), ...(ran.usage !== undefined ? { usage: ran.usage } : {}) };
  }

  /** After a found tool's call nested under the carrier's call `parent` (Pi's `afterTool`): the runner's steps after it, under the carrier's call, whose answer the carrier gives. */
  async afterFound(parent: string, tool: string, args: JsonObject, result: ToolExecutionResult, code: string | undefined, signal: AbortSignal | undefined): Promise<ToolExecutionResult> {
    if (code === "interrupted" || code === "restart_limit") await this.#calls.cut(parent, tool);
    const answer = await this.#calls.after(parent, tool, args, endingOf(result, code), signal);
    // What the model reads of it is kept with its record too, where its carrier, run again after a restart, reads it.
    return { output: answer.content, isError: answer.isError, ...dataOf(result, answer.isError), details: { [FOUND_READ]: answer.content as unknown as JsonValue, [FOUND_FAILED]: answer.isError, ...(answer.details !== undefined ? { [FOUND_DETAILS]: answer.details } : {}) } };
  }

  /**
   * Before a call a script of the codemode call `codemode` made (Pi's `beforeTool` of a call nested
   * under it, by a key other than a found tool's, as Pi's record of its parent says): it begins, once, traced as the script's (`via: "codemode"`), and the
   * runner's steps before it decide whether it runs, under its own id, as for a call of the agent's own.
   */
  async beforeScript(callId: string, codemode: string, tool: string, args: JsonObject, pass: CallPass, signal: AbortSignal | undefined): Promise<Decided> {
    this.#calls.script(callId, codemode);
    if (!this.#scriptBegun.has(callId)) {
      this.#scriptBegun.add(callId);
      this.#emit({ type: "tool_execution_start", toolCallId: callId, toolName: tool, args });
    }
    return decidedOf(await this.#calls.before(callId, tool, args, signal, pass));
  }

  /** A call a script made (Pi's `execute` of the nested call): its tool, run by the runner as a call of the agent's own. */
  async executeScript(callId: string, codemode: string, tool: string, args: JsonObject, signal: AbortSignal | undefined): Promise<ToolExecutionResult> {
    await this.#running.promise;
    this.#calls.script(callId, codemode);
    const ran = await this.#calls.execute(callId, tool, args, signal);
    return { output: ran.content, ...(ran.error === true ? { isError: true } : {}), ...(ran.data !== undefined ? { structuredOutput: ran.data } : {}), ...(ran.usage !== undefined ? { usage: ran.usage } : {}) };
  }

  /**
   * After a call a script made (Pi's `afterTool` of the nested call), however it ended: the runner's
   * steps after it, whose answer the script gets; it never joins the round, since the model reads no
   * answer of a script's calls. One a restart or a stop cut off is answered in the runner's words for
   * a call cut off, which the script gets as a failure.
   */
  async afterScript(callId: string, codemode: string, tool: string, args: JsonObject, result: ToolExecutionResult, code: string | undefined, signal: AbortSignal | undefined): Promise<ToolExecutionResult> {
    this.#calls.script(callId, codemode);
    let answer: { content: ToolContent[]; isError: boolean; details?: JsonValue };
    if (code === "interrupted" || code === "restart_limit" || code === "aborted" || code === "abandoned") {
      // A tool a restart cut off may have done its work: a write of it breaks the row of the same call.
      if (code === "interrupted" || code === "restart_limit") await this.#calls.cut(callId, tool);
      const text = this.#calls.unfinished(tool);
      answer = { content: text !== undefined && text !== "" ? [{ type: "text", text }] : [], isError: true, details: { [CUT_OFF]: true } };
    } else answer = await this.#calls.after(callId, tool, args, endingOf(result, code), signal);
    this.#scriptBegun.delete(callId);
    this.#emit({ type: "tool_execution_end", toolCallId: callId, toolName: tool, result: { content: [...answer.content], details: answer.details }, isError: answer.isError });
    this.#calls.script(callId, undefined);
    // A failure's words are what the script's call rejects with: Pi reads a tool that gives data by its diagnostics, never its text.
    const said = answer.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
    return { output: answer.content, isError: answer.isError, ...dataOf(result, answer.isError), ...(answer.details !== undefined ? { details: answer.details } : {}), ...(result.usage !== undefined ? { usage: result.usage } : {}), ...(answer.isError && said !== "" ? { diagnostics: [{ severity: "error" as const, code: SCRIPT_FAILED, message: said }] } : {}) };
  }

  /** The runner's words for the arguments a call sent that its tool was handed without (`left_out`); none says nothing. */
  leftOut(tool: string, names: readonly string[]): string | undefined {
    return this.#calls.leftOut(tool, names);
  }

  subscribe(listener: (event: AgentEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #emit(event: AgentEvent): void {
    for (const listener of this.#listeners) listener(event);
  }

  /** One run of its conversation, Pi's, for a stretch of work: `messages` written first where given, else a run on the context as it is. */
  async run(messages?: AgentMessage[]): Promise<void> {
    await this.#run(messages);
  }

  /** A message for it while it works, stored at once (`rph.queued`), so a crash before a request carries it does not lose it. */
  steer(message: AgentMessage): void {
    this.#steering.push(message);
    this.#seat.queue(this, message, "steer");
  }

  /** A message for it once it would end, stored at once as a steer is. */
  followUp(message: AgentMessage): void {
    this.#followUps.push(message);
    this.#seat.queue(this, message, "follow-up");
  }

  abort(): void {
    this.#aborted = true;
    this.#call?.abort();
    this.#seat.abort(this.conversation);
  }

  /**
   * A rule's cut: the call in flight ends at once, and the run does not. Its answer, ended `aborted`
   * while the run was not, is a failed try of Pi's, marked a cut (`CUT`), and the decision after it
   * (`failed`) goes on under the rule's line.
   */
  cut(): void {
    this.#cutting = true;
    this.#call?.abort();
  }

  /**
   * Pi's decision after a failed try of its run (`onFailedAttempt`): the runner's, from what it knows
   * of the try and the tries before it in this row, as Pi's record of the run keeps them (`earlier`,
   * oldest first). A request whose hook failed (`fail`), or a run stopped, is made no more.
   */
  async failed(earlier: readonly AssistantMessage[]): Promise<RetryDecision> {
    if (this.#failed !== undefined || this.#aborted) return { retry: false };
    try {
      return (await this.#o.failedAttempt?.(earlier)) ?? { retry: false };
    } catch (error) {
      this.#failed = { error };
      return { retry: false };
    }
  }

  /**
   * Something threw before a request (its hook: the run's point, the runner's request hook, the
   * seat's record of the work): the request is not made, pi durable ends the run as it ends one whose
   * call failed, and the run fails with this cause, whole, as it does off a seat.
   */
  fail(error: unknown): void {
    this.#failed = { error };
    this.#prepared = undefined;
  }

  /** One run of its conversation: `messages` written first where given, then a run on the context as it is; a run already under way (after a reopen) is waited for instead. Every try of every call of it is inside it. */
  async #run(given: AgentMessage[] | undefined): Promise<void> {
    let messages = given;
    // A run taken up whose calls still work (one a restart left waiting on the owner's word) is told what it starts with at its next request, after those calls' answers, as a steer is.
    if (messages !== undefined && messages.length > 0 && (await this.#seat.callsUnderWay(this.conversation, this.#seat.own)).size > 0) {
      for (const message of messages) this.steer(message);
      messages = undefined;
    }
    this.#aborted = false;
    this.#failed = undefined;
    this.#added = [];
    this.#running.resolve();
    this.#emit({ type: "agent_start" });
    let placed = 0;
    if (messages !== undefined) {
      // What was given to it before this work was made and went into no request goes first, in the order it was given. What is given after (a steer or a follow-up while this run opens) follows what the run starts with: at its next request, or once it would end.
      placed = this.#place(this.#left).length;
      for (const message of messages) {
        this.#emit({ type: "message_start", message });
        this.#emit({ type: "message_end", message });
        this.#messages.push(message);
        this.#added.push(message);
      }
    }
    let thrown: { error: unknown } | undefined;
    try {
      await this.#seat.run(this, messages, placed > 0);
    } catch (error) {
      thrown = { error };
    } finally {
      this.#streaming = false;
      // A stopped round never reaches its end: the calls of it that ended keep their answers in the work, in the order of the calls, as each was answered.
      if (this.#aborted) this.#placeRound();
      this.#emit({ type: "agent_end", messages: this.#added });
    }
    // What threw before a request is the run's failure, over whatever pi durable made of the call it ended.
    const failed = this.#failed ?? thrown;
    this.#failed = undefined;
    if (failed !== undefined) throw failed.error;
  }

  /** Before each request (pi durable's `beforeRequest`): what was left from before this work (where a run that goes on after a reopen first places it), then what was steered in, then the runner's request hook, whose answer is the whole request. */
  configure(model: Model<Api>, thinkingLevel: ThinkingLevel | null): Promise<void> {
    this.configuredModel = model;
    const change = { model: { provider: model.provider, modelId: model.id }, thinkingLevel };
    this.configured = this.configured.catch(() => undefined).then(() => this.#seat.configure(this, change));
    return this.configured;
  }

  async beforeRequest(restart?: { partial?: AssistantMessage }): Promise<Message[]> {
    // A request a restart cut, made again now: told first, before anything of the request is laid.
    if (restart !== undefined) this.#o.restarted?.(restart.partial);
    this.#place(this.#left);
    this.#place(this.#steering);
    const update = await this.#o.prepareRequest?.({ context: { messages: this.#messages }, model: this.#model, thinkingLevel: this.#thinkingLevel });
    const context = update?.context?.messages ?? this.#messages;
    if (update?.model !== undefined) this.#model = update.model;
    if (update?.thinkingLevel !== undefined) this.#thinkingLevel = update.thinkingLevel;
    const converted = this.#o.convertToLlm !== undefined ? await this.#o.convertToLlm([...context]) : context.filter(isMessage);
    this.#prepared = { context: normalizeContext({ messages: converted }), model: this.#model, thinkingLevel: this.#thinkingLevel };
    return [...this.#prepared.context.messages];
  }

  /** The request pi durable makes (the seat's `Models`): the runner's own model call, with what its request hook chose, its events heard in the order pi-agent-core's loop gave them. */
  spent(usage: PiUsage, aside: SpentAside): void {
    this.#seat.spent(this, usage, aside);
  }

  /** The Pi tool call being run here, on this work's seat. */
  piCall(): PiCall | undefined {
    return this.#seat.current();
  }

  callTelemetry(): TelemetrySpan | undefined {
    return this.#seat.telemetry !== undefined ? this.#seat.current()?.context.telemetry : undefined;
  }

  stream(options: Pick<SimpleStreamOptions, "signal" | "telemetry"> | undefined): AssistantMessageEventStream {
    const out = createAssistantMessageEventStream();
    const prepared = this.#prepared;
    if (prepared === undefined) {
      // A request whose hook failed is not made: it ends as a call that failed, with the cause whole, so pi durable ends the run, and the run fails with that cause (`#run`).
      if (this.#failed !== undefined) void this.#pump(Promise.reject(this.#failed.error), out, this.#thinkingLevel);
      else out.end();
      return out;
    }
    this.#prepared = undefined;
    const call = new AbortController();
    this.#call = call;
    this.#cutting = false;
    const outer = options?.signal;
    if (outer !== undefined) {
      if (outer.aborted) call.abort();
      else outer.addEventListener("abort", () => call.abort(), { once: true });
    }
    if (this.#aborted) call.abort();
    const o = this.#o;
    const reasoning = prepared.thinkingLevel === "off" ? undefined : prepared.thinkingLevel;
    const made: SimpleStreamOptions = {
      ...(reasoning !== undefined ? { reasoning } : {}),
      ...(o.sessionId !== undefined ? { sessionId: o.sessionId } : {}),
      ...(o.thinkingBudgets !== undefined ? { thinkingBudgets: o.thinkingBudgets } : {}),
      ...(o.transport !== undefined ? { transport: o.transport } : {}),
      ...(o.maxRetryDelayMs !== undefined ? { maxRetryDelayMs: o.maxRetryDelayMs } : {}),
      ...(o.identity !== undefined ? { identity: o.identity } : {}),
      // pi-ai's span of the call goes under the span Pi made the request in.
      ...(options?.telemetry !== undefined ? { telemetry: options.telemetry } : {}),
      signal: call.signal,
    };
    void this.#pump(Promise.resolve(o.streamFn(prepared.model, prepared.context, made)), out, prepared.thinkingLevel);
    return out;
  }

  async #pump(source: Promise<AssistantMessageEventStream>, out: AssistantMessageEventStream, thinkingLevel: ThinkingLevel): Promise<void> {
    this.#streaming = true;
    let started = false;
    try {
      const response = await source;
      for await (const event of response) {
        if (event.type === "start") {
          started = true;
          this.#emit({ type: "message_start", message: { ...event.partial } });
        } else if (event.type !== "done" && event.type !== "error") {
          this.#emit({ type: "message_update", message: event.partial, assistantMessageEvent: event });
        }
        out.push(event);
      }
      const ended: AssistantMessage = Object.assign(await response.result(), { thinkingLevel });
      // A call a rule's cut ended is marked so on its answer, which Pi keeps among the run's tries: the tries counted from that record pass over it.
      const message: AssistantMessage = this.#cutting && ended.stopReason === "aborted" ? { ...ended, diagnostics: [...(ended.diagnostics ?? []), { type: CUT, timestamp: ended.timestamp }] } : ended;
      if (!started) this.#emit({ type: "message_start", message: { ...message } });
      this.#streaming = false;
      this.#messages.push(message);
      this.#added.push(message);
      this.#emit({ type: "message_end", message });
      if (message.stopReason !== "error" && message.stopReason !== "aborted") this.#seat.answered(this, message);
      // An answer that failed or was stopped asks the runner's `finishTurn` as an answer does; what follows it is the decision after a failed try (`failed`).
      if (message.stopReason === "error" || message.stopReason === "aborted") {
        await this.#o.finishTurn?.({ message, toolResults: [], context: { messages: this.#messages }, newMessages: this.#added });
        this.#emit({ type: "turn_end", message, toolResults: [] });
      }
      out.end(message);
    } catch (error) {
      this.#streaming = false;
      const message: AssistantMessage = {
        role: "assistant",
        content: [],
        api: this.#model.api,
        provider: this.#model.provider,
        model: this.#model.id,
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        stopReason: "error",
        errorMessage: error instanceof Error ? error.message : String(error),
        timestamp: Date.now(),
      };
      this.#messages.push(message);
      this.#added.push(message);
      this.#emit({ type: "message_end", message });
      out.push({ type: "error", reason: "error", error: message } as AssistantMessageEvent);
      out.end(message);
    } finally {
      this.#call = undefined;
      this.#cutting = false;
    }
  }

  /** The assistant message of its work that made `callId`. */
  #answerOf(callId: string): { message: AssistantMessage; call: ToolCall } | undefined {
    for (let at = this.#messages.length - 1; at >= 0; at -= 1) {
      const message = this.#messages[at];
      if (message?.role !== "assistant") continue;
      const call = message.content.find((part): part is ToolCall => part.type === "toolCall" && part.id === callId);
      if (call !== undefined) return { message, call };
    }
    return undefined;
  }

  /**
   * A round's tools are done (pi durable's `afterTools`): their results join its work in the order
   * of the calls, the runner's `finishTurn` is asked, and what was steered in meanwhile is placed.
   * Whether the work ends here.
   */
  async afterTools(): Promise<boolean> {
    const last = this.#messages.findLast((message) => message.role === "assistant");
    if (last?.role !== "assistant") return false;
    const results = this.#placeRound();
    const decision: AgentTurnDecision | undefined = (await this.#o.finishTurn?.({ message: last, toolResults: results, context: { messages: this.#messages }, newMessages: this.#added })) ?? undefined;
    this.#emit({ type: "turn_end", message: last, toolResults: results });
    if (decision?.action === "end" || this.#aborted) return true;
    return false;
  }

  /** The results of the round under way's calls that ended, into its work, in the order of the calls; the round is done with. */
  #placeRound(): ToolResultMessage[] {
    const last = this.#messages.findLast((message) => message.role === "assistant");
    const results: ToolResultMessage[] = [];
    if (last?.role === "assistant") {
      for (const part of last.content) {
        if (part.type !== "toolCall") continue;
        const ended = this.#round.get(part.id);
        if (ended === undefined) continue;
        results.push(ended.message);
        this.#messages.push(ended.message);
        this.#added.push(ended.message);
        this.#emit({ type: "message_start", message: ended.message });
        this.#emit({ type: "message_end", message: ended.message });
      }
    }
    this.#round.clear();
    this.#begun.clear();
    return results;
  }

  /**
   * An answer (pi durable's `onYield`), as pi-agent-core's loop ended a turn: the calls of an answer
   * cut at its length limit are never run, each answered as not run (the runner words it); then the
   * runner's `finishTurn`, then what was steered in. The run goes on after such calls, with what
   * was steered or, where none was, followed up, or where the runner asked it to. The content pi
   * durable writes for its record; the messages themselves are this work's own.
   */
  async onYield(answer: AssistantMessage): Promise<UserMessage["content"] | undefined> {
    const last = this.#messages.at(-1) ?? answer;
    const message = last.role === "assistant" ? last : answer;
    const cut = message.stopReason === "length" ? message.content.filter((part): part is ToolCall => part.type === "toolCall") : [];
    const results = cut.map((call) => this.#unrun(call));
    const decision: AgentTurnDecision | undefined = (await this.#o.finishTurn?.({ message, toolResults: results, context: { messages: this.#messages }, newMessages: this.#added })) ?? undefined;
    this.#emit({ type: "turn_end", message, toolResults: results });
    if (decision?.action === "end" || this.#aborted) return undefined;
    const steered = this.#place(this.#steering);
    const placed = steered.length > 0 || results.length > 0 ? steered : this.#place(this.#followUps);
    if (placed.length === 0 && results.length === 0 && decision?.action !== "continue") return undefined;
    return placed.flatMap((one) => (one.role === "user" ? (typeof one.content === "string" ? [{ type: "text" as const, text: one.content }] : one.content) : []));
  }

  /** A call of an answer cut at its length limit: never run, and answered so, with pi-agent-core's events for it; the runner gives its words. */
  #unrun(call: ToolCall): ToolResultMessage {
    this.#emit({ type: "tool_execution_start", toolCallId: call.id, toolName: call.name, args: call.arguments });
    const result: AgentToolResult<any> = { content: [], details: {} };
    this.#emit({ type: "tool_execution_end", toolCallId: call.id, toolName: call.name, result, isError: true });
    const message: ToolResultMessage = { role: "toolResult", toolCallId: call.id, toolName: call.name, content: result.content, details: result.details, isError: true, timestamp: Date.now() };
    this.#messages.push(message);
    this.#added.push(message);
    this.#emit({ type: "message_start", message });
    this.#emit({ type: "message_end", message });
    return message;
  }

  /** Places what was queued into its work, every message at once (`steeringMode` and `followUpMode` "all"), as pi-agent-core places them. */
  #place(queue: AgentMessage[]): AgentMessage[] {
    const placed = queue.splice(0, queue.length);
    for (const message of placed) {
      this.#emit({ type: "message_start", message });
      this.#emit({ type: "message_end", message });
      this.#messages.push(message);
      this.#added.push(message);
    }
    return placed;
  }
}

/** What the steps before a call decided, as the seat's hook gives it to Pi: a block (its mark the harness's own), the keys it waits on, or the arguments it runs with. */
export type Decided = { block?: string; sleep?: string[]; arguments?: JsonObject } | undefined;

function decidedOf(decided: CallBefore): Decided {
  if (decided === undefined) return undefined;
  if ("block" in decided) return { block: BLOCKED };
  if ("sleep" in decided) return { sleep: decided.sleep };
  return { arguments: decided.args };
}

/** How a call ended before the steps after it, from Pi's result and the diagnostic code it ended the call with (none where its tool ran); a call Pi cut off is a failure here, its words the runner's. */
/**
 * How a call ended, from Pi's result and the code it ended the call with. Where Pi's `fit-images`
 * fitted its pictures (its diagnostic `FITTED`), how many the result holds now, and how many of
 * those it gave (`given`, where this process ran it) were left out.
 */
function endingOf(result: ToolExecutionResult, code: string | undefined, given?: number): CallEnding {
  if (code === undefined) {
    const output = result.output ?? [];
    const fitted = result.diagnostics?.some((diagnostic) => diagnostic.code === FITTED) === true ? output.filter((part) => part.type === "image").length : undefined;
    return { ran: output, isError: result.isError === true, ...(fitted !== undefined ? { pictures: { fitted, left: given === undefined ? 0 : Math.max(0, given - fitted) } } : {}) };
  }
  return { not: code === "tool_unavailable" ? "unavailable" : code === "invalid_arguments" ? "invalid" : code === "blocked" ? "blocked" : "failed" };
}

/**
 * The data a tool's answer gave (Pi's `structuredOutput`), passed on beside what the steps after the
 * call made of its words, which never touch it; none where those steps made a failure of an answer its
 * tool did not fail.
 */
function dataOf(result: ToolExecutionResult, isError: boolean): { structuredOutput?: JsonValue } {
  if (result.structuredOutput === undefined || (isError && result.isError !== true)) return {};
  return { structuredOutput: result.structuredOutput };
}

/** What a found tool's call keeps of what the model read of it, with its record (`NestedToolExecutionResult.details`): the read, and the tool's own details. */
export const FOUND_READ = "rph.read";
/** Whether a found tool's call failed as the steps after it answered it, kept beside its read: what its carrier gives the model. */
export const FOUND_FAILED = "rph.failed";
export const FOUND_DETAILS = "rph.details";
/** The code of the diagnostic a script's call that failed carries its answer's words under, which the script's call rejects with (`afterScript`). */
export const SCRIPT_FAILED = "rph.scriptFailed";

/** The code of the diagnostic Pi's `fit-images` says a result's pictures were fitted with: its words are Pi's, and the runner says it in its own (`pictures_fitted`). */
export const FITTED = "image";

/** The code of the diagnostic a call's answer carries where a rule's cut ended it (`SeatWork.cut`): the harness's own, read by nobody but the harness. */
export const CUT = "rph.ruleCut";

/** Whether an answer is one a rule's cut ended (`CUT`). */
export function wasCut(answer: { diagnostics?: readonly { type: string }[] }): boolean {
  return answer.diagnostics?.some((diagnostic) => diagnostic.type === CUT) === true;
}

/** The mark a call the runner's steps before it blocked is blocked with: the harness's own, never read by a model (its words are given after it). */
const BLOCKED = "rph.blocked";

function isMessage(message: AgentMessage): message is Message {
  if (!("role" in message)) return false;
  const role: unknown = message.role;
  return role === "user" || role === "assistant" || role === "toolResult" || role === "system";
}
