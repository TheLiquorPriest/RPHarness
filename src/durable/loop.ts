// An agent's loop on a seat (build 2's design, §2): the surface of pi-agent-core's `Agent` that the
// runner drives (`AgentLoop`), over a conversation pi durable keeps, whose generation is the loop.
// The runner's hooks keep their places and their meaning: its request hook builds the whole of each
// request (pi durable's `beforeRequest`), its stream is the model call (the seat's `Models` hands it
// each request), each tool call runs through pi-agent-core's own `runToolCall` with the runner's
// hooks before and after it, inside the call's durable tool task, and the end of a round and an
// answer ask the runner's `finishTurn` and place what it queued, as pi-agent-core's loop does. The
// events the runner hears are pi-agent-core's, in its order.
//
// The agent's own work as the runner sees it (`state.messages`) is the loop's; what pi durable
// stores is the record it is rebuilt from after the storage is opened again (`view.ts`).
import { runToolCall, type AgentEvent, type AgentMessage, type AgentOptions, type AgentTool, type AgentToolResult, type AgentTurnDecision, type ThinkingLevel } from "@earendil-works/pi-agent-core";
import { createAssistantMessageEventStream, normalizeContext, type Api, type AssistantMessage, type AssistantMessageEvent, type AssistantMessageEventStream, type Message, type Model, type SimpleStreamOptions, type TextContent, type ToolCall, type ToolResultMessage, type TranscriptContext, type Usage as PiUsage, type UserMessage } from "@earendil-works/pi-ai";
import { type AgentLoop, CUT_OFF, type Joins, type SpentAside } from "../loop/types";
import type { ConversationId } from "@earendil-works/pi-durable";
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

export class DurableLoop implements AgentLoop {
  readonly conversation: ConversationId;
  /** Its conversation's provider session, by which the seat's model finds the loop a request is for. */
  provider: string | undefined;
  readonly #seat: Seat;
  readonly #o: AgentOptions;
  readonly #tools: AgentTool<any>[];
  readonly #listeners = new Set<(event: AgentEvent) => void>();
  readonly #steering: AgentMessage[] = [];
  readonly #followUps: AgentMessage[] = [];
  /** What was given to its agent before this loop was made and went into no request (after a restart, or a run that ended before taking it): it goes in first, before what its next run starts with. */
  readonly #left: AgentMessage[] = [];
  readonly #pending = new Set<string>();
  readonly #round = new Map<string, Ended>();
  /** Each call of the answer under way: when its steps before its tool are done, and when it has ended (`#turn`). */
  readonly #gates = new Map<string, { started: PromiseWithResolvers<void>; ended: PromiseWithResolvers<void> }>();
  #messages: AgentMessage[];
  #model: Model<Api>;
  #thinkingLevel: ThinkingLevel;
  #streaming = false;
  #prepared: Prepared | undefined;
  /** Aborts the call in flight at once, so a stop does not wait on pi durable's own abort. */
  #call: AbortController | undefined;
  /** The messages this run added, for its `agent_end`. */
  #added: AgentMessage[] = [];
  /** Set by `abort`: the run under way ends, and nothing it queued is placed. */
  #aborted = false;
  /** What threw before a request (`fail`): the request is not made, and the run fails with it, whole. */
  #failed: { error: unknown } | undefined;
  /** The runner's words for a call cut off before it finished. */
  readonly #unfinished: (tool: string) => string | undefined;
  /** The answer its last call ended in, where it ended whole: what pi durable's context ends in until something is written after it. */
  #answer: AssistantMessage | undefined;
  /** Its conversation configured to the model its runner last gave it (`configure`): a run starts once it is. */
  configured: Promise<void> = Promise.resolve();
  /** The model its runner last configured its conversation to (`configure`), which pi durable may ask the seat for though the user's models no longer list it; before any, the one it was made with. */
  configuredModel: Model<Api>;

  /** How each run of its work is made in its agent's span (`rph.agent`), where its seat keeps telemetry. */
  readonly span: AgentSpan | undefined;

  constructor(seat: Seat, conversation: ConversationId, options: AgentOptions, tools: readonly AgentTool<any>[], view: AgentMessage[], unfinished: (tool: string) => string | undefined, queued: readonly AgentMessage[] = [], span?: AgentSpan) {
    this.#seat = seat;
    this.span = span;
    this.conversation = conversation;
    this.#o = options;
    this.#tools = [...tools];
    this.#messages = view;
    this.#unfinished = unfinished;
    // What was given to it and went into no request before this loop was made (a message given at work, a talk's message whose run never took it): it goes in first at its next run, in the order given, since the work it was given to has ended.
    this.#left.push(...queued);
    const initial = options.initialState ?? {};
    if (initial.model === undefined) throw new Error("A seat's loop needs its agent's model.");
    this.#model = initial.model;
    this.configuredModel = initial.model;
    this.#thinkingLevel = initial.thinkingLevel ?? "off";
  }

  get state(): AgentLoop["state"] {
    const loop = this;
    return {
      get messages() {
        return loop.#messages;
      },
      set messages(messages: AgentMessage[]) {
        loop.#messages = [...messages];
      },
      get model() {
        return loop.#model;
      },
      get thinkingLevel() {
        return loop.#thinkingLevel;
      },
      get isStreaming() {
        return loop.#streaming;
      },
      get pendingToolCalls() {
        return loop.#pending;
      },
    };
  }

  /**
   * Whether the answer its last call ended in, whole, is no longer in its work: the runner took it
   * out (an answer its provider cut to fit and wrote nothing in). pi durable's context still ends in
   * it, so a run that goes on writes a start after it (`Seat.run`).
   */
  get answerTakenOut(): boolean {
    return this.#answer !== undefined && !this.#messages.includes(this.#answer);
  }

  /** The tools it holds, by the names its conversation offers them under. */
  get toolNames(): string[] {
    return this.#tools.map((tool) => tool.name);
  }

  /** Whether its loop ran the call `callId` of the round under way (else pi durable answered it itself). */
  ran(callId: string): boolean {
    return this.#round.has(callId);
  }

  /**
   * A call of the round under way that pi durable ended itself without its tool finishing (the process
   * stopped while it ran, or the work was stopped): answered in the runner's words for a call cut off,
   * never run again, and ended so in the trace (`CUT_OFF`). Its result joins the work with the round's others.
   */
  cutOff(callId: string): Ended {
    const found = this.#answerOf(callId);
    const tool = found?.call.name ?? "";
    const text = this.#unfinished(tool);
    const content: TextContent[] = text !== undefined && text !== "" ? [{ type: "text", text }] : [];
    const message: ToolResultMessage = { role: "toolResult", toolCallId: callId, toolName: tool, content, isError: true, timestamp: Date.now() };
    const ended = { message, terminate: false };
    this.#round.set(callId, ended);
    this.#emit({ type: "tool_execution_end", toolCallId: callId, toolName: tool, result: { content: [...content], details: { [CUT_OFF]: true } }, isError: true });
    this.passed(callId);
    return ended;
  }

  /**
   * The calls of one answer run as pi-agent-core runs them: each one's steps before its tool (its
   * arguments, the runner's hook) one call after another in the answer's order, the tools themselves
   * at once, and a tool that must run alone (`executionMode: "sequential"`) only once the call
   * before it has ended, and before the call after it begins. A call waits here for its turn.
   */
  async #turn(message: AssistantMessage, call: ToolCall): Promise<void> {
    const calls = message.content.filter((part): part is ToolCall => part.type === "toolCall");
    const before = calls[calls.indexOf(call) - 1];
    if (before === undefined) return;
    const gate = this.#gate(before.id);
    await gate.started.promise;
    if (this.#alone(call.name) || this.#alone(before.name)) await gate.ended.promise;
  }

  #alone(tool: string): boolean {
    return this.#tools.find((one) => one.name === tool)?.executionMode === "sequential";
  }

  #gate(callId: string): { started: PromiseWithResolvers<void>; ended: PromiseWithResolvers<void> } {
    let gate = this.#gates.get(callId);
    if (gate === undefined) {
      gate = { started: Promise.withResolvers<void>(), ended: Promise.withResolvers<void>() };
      this.#gates.set(callId, gate);
    }
    return gate;
  }

  /** A call is done with, however it ended (its tool, pi durable's own answer, a crash): the calls after it go on. */
  passed(callId: string): void {
    const gate = this.#gate(callId);
    gate.started.resolve();
    gate.ended.resolve();
  }

  subscribe(listener: (event: AgentEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #emit(event: AgentEvent): void {
    for (const listener of this.#listeners) listener(event);
  }

  async prompt(input: AgentMessage | AgentMessage[]): Promise<void> {
    const messages = Array.isArray(input) ? input : [input];
    await this.#run(messages);
  }

  async continue(): Promise<void> {
    await this.#run(undefined);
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
   * Something threw before a request (its hook: the run's point, the runner's request hook, the
   * seat's record of the work): the request is not made, pi durable ends the run as it ends one whose
   * call failed, and the run fails with this cause, whole, as it does off a seat.
   */
  fail(error: unknown): void {
    this.#failed = { error };
    this.#prepared = undefined;
  }

  /** One run of its conversation: `messages` written first where given, then a run on the context as it is; a run already under way (after a reopen) is waited for instead. */
  async #run(messages: AgentMessage[] | undefined): Promise<void> {
    this.#aborted = false;
    this.#failed = undefined;
    this.#added = [];
    this.#emit({ type: "agent_start" });
    let given = 0;
    if (messages !== undefined) {
      // What was given to it before this loop was made and went into no request goes first, in the order it was given. What is given after (a steer or a follow-up while this run opens) follows what the run starts with: at its next request, or once it would end.
      given = this.#place(this.#left).length;
      for (const message of messages) {
        this.#emit({ type: "message_start", message });
        this.#emit({ type: "message_end", message });
        this.#messages.push(message);
        this.#added.push(message);
      }
    }
    let thrown: { error: unknown } | undefined;
    try {
      await this.#seat.run(this, messages, given > 0);
    } catch (error) {
      thrown = { error };
    } finally {
      this.#streaming = false;
      this.#emit({ type: "agent_end", messages: this.#added });
    }
    // What threw before a request is the run's failure, over whatever pi durable made of the call it ended.
    const failed = this.#failed ?? thrown;
    this.#failed = undefined;
    if (failed !== undefined) throw failed.error;
  }

  /** Before each request (pi durable's `beforeRequest`): what was left from before this loop (where a run that goes on after a reopen first places it), then what was steered in, then the runner's request hook, whose answer is the whole request. */
  configure(model: Model<Api>, thinkingLevel: ThinkingLevel | null): Promise<void> {
    this.configuredModel = model;
    const change = { model: { provider: model.provider, modelId: model.id }, thinkingLevel };
    this.configured = this.configured.catch(() => undefined).then(() => this.#seat.configure(this, change));
    return this.configured;
  }

  async beforeRequest(): Promise<Message[]> {
    this.#place(this.#left);
    this.#place(this.#steering);
    const update = await this.#o.prepareRequest?.({ context: { messages: this.#messages, tools: this.#tools }, model: this.#model, thinkingLevel: this.#thinkingLevel });
    const context = update?.context?.messages ?? this.#messages;
    if (update?.model !== undefined) this.#model = update.model;
    if (update?.thinkingLevel !== undefined) this.#thinkingLevel = update.thinkingLevel;
    const converted = this.#o.convertToLlm !== undefined ? await this.#o.convertToLlm([...context]) : context.filter(isMessage);
    this.#prepared = { context: normalizeContext({ messages: converted }), model: this.#model, thinkingLevel: this.#thinkingLevel };
    return [...this.#prepared.context.messages];
  }

  /** The request pi durable makes (the seat's `Models`): the runner's own model call, with what its request hook chose, its events heard as pi-agent-core's loop hears them. */
  spent(usage: PiUsage, aside: SpentAside): void {
    this.#seat.spent(this, usage, aside);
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
      const message: AssistantMessage = Object.assign(await response.result(), { thinkingLevel });
      if (!started) this.#emit({ type: "message_start", message: { ...message } });
      this.#streaming = false;
      this.#messages.push(message);
      this.#added.push(message);
      this.#emit({ type: "message_end", message });
      this.#answer = message.stopReason !== "error" && message.stopReason !== "aborted" ? message : undefined;
      // The runner took an answer cut to fit out of the work as it ended (its verdict, with the model's window): no record of the work holds it.
      if (this.#answer !== undefined && this.#messages.includes(message)) this.#seat.answered(this, message);
      // An answer that failed or was stopped ends the work, after the runner's `finishTurn`, as in pi-agent-core's loop.
      if (message.stopReason === "error" || message.stopReason === "aborted") {
        await this.#o.finishTurn?.({ message, toolResults: [], context: { messages: this.#messages, tools: this.#tools }, newMessages: this.#added });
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
   * One tool call, in its durable tool task: pi-agent-core's steps for it (its arguments prepared and
   * checked against its tool, the runner's hook before it, the tool, the hook after), with the
   * events pi-agent-core gives around them. `signal` is the task's own.
   */
  async tool(callId: string, signal: AbortSignal | undefined): Promise<Ended> {
    const found = this.#answerOf(callId);
    if (found === undefined) {
      const message: ToolResultMessage = { role: "toolResult", toolCallId: callId, toolName: "", content: [], isError: true, timestamp: Date.now() };
      return { message, terminate: false };
    }
    const { message: assistantMessage, call } = found;
    await this.#turn(assistantMessage, call);
    this.#emit({ type: "tool_execution_start", toolCallId: call.id, toolName: call.name, args: call.arguments });
    this.#pending.add(call.id);
    const before = this.#o.beforeToolCall;
    let outcome: Awaited<ReturnType<typeof runToolCall>>;
    try {
      outcome = await runToolCall(call, {
        tools: this.#tools,
        assistantMessage,
        context: { messages: this.#messages, tools: this.#tools },
        // Its steps before the tool are done once the runner's hook lets it run: the next call's begin then. One it holds back ends first.
        beforeToolCall: async (...args) => {
          const held = await before?.(...args);
          if (held?.block !== true) this.#gate(call.id).started.resolve();
          return held;
        },
        ...(this.#o.afterToolCall !== undefined ? { afterToolCall: this.#o.afterToolCall } : {}),
        ...(signal !== undefined ? { signal } : {}),
        onUpdate: (partialResult) => this.#emit({ type: "tool_execution_update", toolCallId: call.id, toolName: call.name, args: call.arguments, partialResult }),
      });
    } catch (error) {
      this.passed(call.id);
      throw error;
    }
    this.#pending.delete(call.id);
    const result: AgentToolResult<any> = outcome.result;
    this.#emit({ type: "tool_execution_end", toolCallId: call.id, toolName: call.name, result, isError: outcome.isError, ...(outcome.durationMs !== undefined ? { durationMs: outcome.durationMs } : {}) });
    this.passed(call.id);
    // The result message is made after its end is heard: the runner may change what the model reads of it there.
    const message: ToolResultMessage = {
      role: "toolResult",
      toolCallId: call.id,
      toolName: call.name,
      content: result.content ?? [],
      details: result.details,
      ...(result.usage !== undefined ? { usage: result.usage } : {}),
      isError: outcome.isError,
      ...(outcome.durationMs !== undefined ? { durationMs: outcome.durationMs } : {}),
      timestamp: Date.now(),
    };
    const ended = { message, terminate: result.terminate === true };
    this.#round.set(call.id, ended);
    return ended;
  }

  /**
   * A round's tools are done (pi durable's `afterTools`): their results join its work in the order
   * of the calls, the runner's `finishTurn` is asked, and what was steered in meanwhile is placed.
   * Whether the work ends here.
   */
  async afterTools(): Promise<boolean> {
    const last = this.#messages.findLast((message) => message.role === "assistant");
    if (last?.role !== "assistant") return false;
    const results: ToolResultMessage[] = [];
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
    this.#round.clear();
    const decision: AgentTurnDecision | undefined = (await this.#o.finishTurn?.({ message: last, toolResults: results, context: { messages: this.#messages, tools: this.#tools }, newMessages: this.#added })) ?? undefined;
    this.#emit({ type: "turn_end", message: last, toolResults: results });
    if (decision?.action === "end" || this.#aborted) return true;
    return false;
  }

  /**
   * An answer (pi durable's `onYield`), as pi-agent-core's loop ends a turn: the calls of an answer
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
    const decision: AgentTurnDecision | undefined = (await this.#o.finishTurn?.({ message, toolResults: results, context: { messages: this.#messages, tools: this.#tools }, newMessages: this.#added })) ?? undefined;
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

function isMessage(message: AgentMessage): message is Message {
  if (!("role" in message)) return false;
  const role: unknown = message.role;
  return role === "user" || role === "assistant" || role === "toolResult" || role === "system";
}
