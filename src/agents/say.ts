// `say` (release 1.2.2's design, section 6.2): words to a standing session of the chat (`@gm`,
// `@character:Mara`, the turn's lead as `@<its definition>`) or into a shared window by its name,
// with what goes with them by name. Described by `.tools/say.md`; what it does is the team's
// (`TeamWork.say`).
import { createHash } from "node:crypto";
import { defineSignal, type TaskId, type Tx } from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import type { JsonValue, PlayerAsk, Receipt, TraceEvent, TrustedRunScope } from "../contract";
import { saidDraft, SAID_REPORTER, SAID_UPDATE, type SaidReporterInput } from "../durable/said";
import type { AgentDefinition } from "../files/api";
import { permittedNames, speakPermission } from "../files/definitions";
import type { LoopTool, LoopToolCtx, LoopToolResult } from "../loop/types";
import type { ParkedSayPlan } from "../standing/api";
import { answer, argumentsOf, fieldsOf, type OwnTool, text, type ToolText, type Words } from "../tools/kit";
import { filled, namesOf, type SayCall, type TeamWork, yesNo } from "./tools";

const PLAYER = "@player";

/** §5.1. Pi owns the tool's sleep and wake. Only the service's committed
 * decision can supply an answer. A signal carries no words or authority. */
export const PLAYER_SIGNAL = defineSignal({ name: "rph.player", version: 1, schema: obj({ id: str(), rev: str() }) });

type Question = Pick<PlayerAsk, "id" | "rev">;
/** Recovery may locate the waiting task with these fields. The service still
 * authenticates the run and compares its own open question inside the write. */
export type PlayerCheckpoint = Question & {
  rphPlayer: 1;
  op: string;
  generation: string;
  run: string;
  agent: string;
  call: string;
  binding: string;
  attached: string;
};

export function isPlayerCheckpoint(value: unknown): value is PlayerCheckpoint {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const fields = value as Record<string, unknown>;
  return fields["rphPlayer"] === 1 && ["op", "generation", "run", "agent", "call", "binding", "attached", "id", "rev"]
    .every((name) => typeof fields[name] === "string" && fields[name] !== "");
}

export interface PlayerDelivery {
  op: string;
  binding: string;
  task: TaskId;
  run: string;
  agent: PlayerAsk["agent"];
  event: Extract<TraceEvent, { kind: "spoke" }> & { callId: string };
  /** On wake, read only this exact question, without opening a replacement. */
  question?: Question;
}

export type PlayerResult =
  | { state: "anonymous" | "revoked" | "stopped" | "interrupted" | "unanswered" }
  | { state: "shown"; opened?: true; receipt: Receipt }
  | { state: "open"; opened?: true; question: Question; receipt: Receipt; until?: number }
  | { state: "answered"; question: Question; receipt: Receipt; text: string };

/** Constructed privately by Team for one authenticated invocation. The service
 * checks its own binding, grants and attachments inside the Pi commit, dedupes
 * the spoke event, and persists the question and wait together. */
export interface PlayerCaller {
  scope: TrustedRunScope;
  op: string;
  speaker: AgentDefinition | undefined;
  reserved: boolean;
  notices: Words;
  words: Words;
  handed(refs: string[], text: string): Promise<{ attached: { name: string }[]; reports: string[] }>;
  deliver(tx: Tx, delivery: PlayerDelivery): Promise<PlayerResult>;
  withdraw?(task: TaskId, cp: PlayerCheckpoint): Promise<void>;
  projected?(task: TaskId): Promise<void>;
  current?(): boolean;
  spoke?(event: PlayerDelivery["event"]): void;
  answered?(text: string): void;
  away(task: TaskId, cp: PlayerCheckpoint): void;
  back(task: TaskId): Promise<void>;
}

type Speech = Pick<TeamWork, "say" | "named"> & {
  withSpeech?(ctx: LoopToolCtx, run: () => Promise<LoopToolResult>): Promise<LoopToolResult>;
  playerRight?(ctx: LoopToolCtx): Promise<string | undefined>;
  player?(ctx: LoopToolCtx): Promise<PlayerCaller | undefined> };

// Resolve only the built-in handler's own Team, never a name supplied by a host.
const speakers = new WeakMap<LoopTool["run"], NonNullable<Speech["playerRight"]>>();
export function playerSpeaker(tool: LoopTool, args: JsonValue) {
  if (tool.name === "say" && tool.from === "rph" && tool.tier === "read" && tool.right === "speak" &&
      (text(fieldsOf(args), "to") ?? "").trim() === PLAYER && yesNo(fieldsOf(args), "wait") === true) {
    return speakers.get(tool.run);
  }
}

async function toPlayer(work: Speech, call: SayCall, ctx: LoopToolCtx): Promise<LoopToolResult> {
  const pi = ctx.pi;
  const caller = await work.player?.(ctx);
  const extra = (state: string) => ({ details: { said: PLAYER, answer: state } });
  const failed = (state: string) => ({ ...answer(caller?.notices("player_unanswered"), true), ...extra(state) });
  if (!caller) return failed(ctx.signal.aborted ? "stopped" : isPlayerCheckpoint(pi?.api.checkpoint) ? "revoked" : "anonymous");
  const { scope, speaker } = caller;
  if (!pi) return failed("interrupted");
  const { api, context } = pi;
  const saved = api.checkpoint;
  const withdraw = async () => {
    if (isPlayerCheckpoint(saved)) await caller.withdraw?.(api.taskId, saved);
  };
  const { grant, path } = scope;
  // Compare the authenticated invocation again on wake. Neither a checkpoint nor a
  // signal grants access, and neither needs a copy of the caller's credentials.
  const binding = createHash("sha256").update(JSON.stringify([
    scope.host, scope.principal, scope.user, scope.chat, scope.session, scope.turn, scope.generation,
    grant.space, grant.kind, grant.id, grant.rev, grant.part, grant.digest,
    path.space, path.branch, path.epoch, path.reality, path.scene, path.input, path.turn, path.attempt, path.take,
    ctx.agent.definition, ctx.agent.key, ctx.agent.plays, call.text, call.attach, call.wait === true,
  ])).digest("hex");
  let question: Question | undefined;
  if (saved !== undefined) {
    await caller.back(api.taskId);
    if (!isPlayerCheckpoint(saved) || saved.run !== ctx.run || saved.agent !== ctx.agent.id ||
        saved.call !== ctx.callId || saved.generation !== scope.generation || saved.op !== caller.op) return failed("interrupted");
    if (saved.binding !== binding) {
      await withdraw();
      return failed("revoked");
    }
    question = { id: saved.id, rev: saved.rev };
    const wake = await api.readSignal(PLAYER_SIGNAL, question.id, context);
    if (wake?.kind === "value" && (wake.value.id !== question.id || wake.value.rev !== question.rev)) {
      await withdraw();
      return failed("interrupted");
    }
  }
  if (ctx.signal.aborted) return failed("stopped");
  if (!scope.principal || !scope.user || !scope.host || !scope.generation || !grant.digest || !path.epoch || !caller.op || !ctx.agent.id || !ctx.callId || !ctx.run) return failed("anonymous");
  if (scope.user !== ctx.scope.user || scope.session !== ctx.scope.session || scope.chat !== ctx.scope.chat || scope.turn !== ctx.scope.turn) return failed("revoked");
  const permitted = speaker && await speakPermission(speaker, [PLAYER]);
  const explicit = speaker?.form === "file" ? speaker.speaks?.includes(PLAYER)
    : speaker?.keys.entries("permissions", "speak").some((entry) => entry.name === PLAYER && entry.state === "yes");
  if (!caller.reserved || !speaker || speaker.name !== ctx.agent.definition || !permitted?.allowed || !explicit) {
    await withdraw();
    const speaks = speaker ? permittedNames(speaker, "speak") : [];
    const closed = permitted && !permitted.allowed ? permitted.closed : undefined;
    const reason = closed ? { closed: true, file: closed.path, level: closed.level } : { speaks, ...(speaks.length ? { listed: true } : {}) };
    return { ...answer(caller.words("speaks", { to: PLAYER, ...reason }), true), ...extra("revoked") };
  }
  const { attached, reports } = await caller.handed(call.attach, call.text);
  const attach = attached.map(({ name }) => name);
  const attachmentDigest = createHash("sha256").update(JSON.stringify(attach)).digest("hex");
  if (isPlayerCheckpoint(saved) && saved.attached !== attachmentDigest) {
    await withdraw();
    return failed("revoked");
  }
  const wait = call.wait === true;
  const event = { kind: "spoke" as const, to: PLAYER, callId: ctx.callId, text: call.text, ...(attach.length ? { attach } : {}), wait, wake: false, urgent: false };
  const result = await api.commit((tx) => ctx.signal.aborted ? { state: "stopped" as const }
    : caller.deliver(tx, { op: caller.op, binding, task: api.taskId, run: ctx.run, agent: ctx.agent, event, ...(question ? { question } : {}) }), context);
  if ("opened" in result && result.opened) caller.spoke?.(event);
  if (wait) await caller.projected?.(api.taskId);
  if (!("receipt" in result)) return failed(result.state);
  const { receipt } = result;
  if (receipt.op !== caller.op || receipt.state !== "committed" || !receipt.attempt ||
      (path.attempt !== undefined && path.attempt !== receipt.attempt)) return failed("interrupted");
  const done = { ...extra(result.state), receipts: [receipt], ...(reports.length ? { reports } : {}) };
  if (result.state === "shown") return wait ? failed("interrupted") : { ...answer(caller.notices("player_shown")), ...done };
  const { id, rev } = result.question;
  if (!wait || !id || !rev || (question && (question.id !== id || question.rev !== rev))) return failed("interrupted");
  if (result.state === "answered") {
    if (ctx.signal.aborted) return failed("stopped");
    if (caller.current && !caller.current()) return failed("revoked");
    const { text } = result;
    caller.answered?.(text);
    return { ...answer(caller.notices("player_answered", { text, ...(text.trim() === "" ? { go_on: true } : {}) }) ?? text), ...done };
  }
  // An abort between publication and Pi's park needs the checkpoint too.
  // Pi runs cancel on the refused park, while a session close keeps it replayable.
  if (question) return failed("interrupted");
  const checkpoint: PlayerCheckpoint = {
    rphPlayer: 1, binding, attached: attachmentDigest, op: caller.op, generation: scope.generation, run: ctx.run, agent: ctx.agent.id, call: ctx.callId, id, rev,
  };
  caller.away(api.taskId, checkpoint);
  return { content: [], park: { kind: "sleep", signals: [PLAYER_SIGNAL.key(id)], ...(result.until !== undefined ? { until: result.until } : {}), checkpoint } };
}

export function sayTool(work: Speech, own: ToolText | undefined): OwnTool {
  const names = { type: "array", items: { type: "string" } };
  const tool: OwnTool = {
    name: "say",
    // It says words to whom its `to` names, as it finds them (a session by its name or the host's id for it, or a shared window): calls of one answer to the same one take effect in the answer's order.
    touches: (args, agent, callId) => {
      const to = (text(fieldsOf(args), "to") ?? "").trim();
      return to === PLAYER ? [] : work.named("say", to, agent, callId);
    },
    family: "agents",
    tier: "read",
    right: "speak",
    replay: "safe",
    description: own?.description ?? "",
    parameters: argumentsOf(
      {
        to: { type: "string" },
        text: { type: "string" },
        attach: names,
        hear: names,
        wait: { type: "boolean" },
        wake: { type: "boolean" },
        urgent: { type: "boolean" },
        for: { type: "string" },
        leave: names,
      },
      ["to", "text"],
      own,
    ),
    run: (args, ctx) => {
      const given: Readonly<Record<string, JsonValue>> = fieldsOf(args);
      const purpose = filled(given, "for");
      const leave = namesOf(given, "leave");
      const hear = Array.isArray(given["hear"]) ? namesOf(given, "hear") : undefined;
      const wait = yesNo(given, "wait");
      const wake = yesNo(given, "wake");
      const urgent = yesNo(given, "urgent");
      const call: SayCall = {
        to: (text(given, "to") ?? "").trim(),
        text: text(given, "text") ?? "",
        attach: namesOf(given, "attach"),
        ...(hear !== undefined ? { hear } : {}),
        ...(wait !== undefined ? { wait } : {}),
        ...(wake !== undefined ? { wake } : {}),
        ...(urgent !== undefined ? { urgent } : {}),
        ...(purpose !== undefined ? { for: purpose.trim() } : {}),
        ...(leave.length > 0 ? { leave } : {}),
      };
      const invoke = () => call.to === PLAYER ? toPlayer(work, call, ctx) : work.say(call, ctx);
      return work.withSpeech?.(ctx, invoke) ?? invoke();
    },
  };
  if (work.playerRight) speakers.set(tool.run, work.playerRight.bind(work));
  return tool;
}

/** Pi compares a keyed child task's entire input on replay. Keep the order
 * and ids the reporter actually received, even if a slot disappeared. */
export async function registerSayTargets(plan: Extract<ParkedSayPlan, { kind: "park" }>, pi: NonNullable<LoopToolCtx["pi"]>) {
  const { api, context } = pi;
  try {
    const input: SaidReporterInput = {
      ...(plan.writer ? { authenticated: true } : {}),
      callerTaskId: api.taskId, callerConversation: api.conversationId,
      callerKey: plan.callerKey, turn: plan.turn, session: plan.session,
      ...(plan.window !== undefined ? { window: plan.window } : {}),
      targets: plan.targets.map(({ key, conversation, signalKey, data }) => ({ key, conversation, signalKey, itemId: data.id })),
    };
    const saved = JSON.parse(await api.memo("rph.said.reporter", JSON.stringify(input), context)) as SaidReporterInput;
    if (saved.callerTaskId !== input.callerTaskId || saved.callerConversation !== input.callerConversation ||
        saved.callerKey !== input.callerKey || saved.turn !== input.turn || saved.session !== input.session ||
        saved.window !== input.window || saved.authenticated !== input.authenticated) throw new Error("speech_binding");
    const reporter = await api.createTask(SAID_REPORTER, saved,
      { ownership: { kind: "conversation" }, background: true, abandonOnRestart: false, key: `said:${api.callId}` }, context);
    const current = new Map(plan.targets.map(t => [t.key, t]));
    const selected: typeof plan.targets = [];
    const nobody = [...(plan.nobody ?? [])];
    for (const slot of saved.targets) {
      const target = current.get(slot.key);
      if (!target || slot.conversation !== target.conversation || (plan.writer && target.data.id !== slot.itemId)) {
        await api.commit(tx => tx.signal(reporter, SAID_UPDATE, slot.signalKey, { action: "status", status: "stopped", words: "" }), context);
        if (!nobody.some(n => n.who === slot.key)) nobody.push({ who: slot.key });
        continue;
      }
      selected.push({ ...target, signalKey: slot.signalKey });
      current.delete(slot.key);
    }
    for (const target of current.values()) target.drop();
    return { reporter, selected: { ...plan, targets: selected, ...(nobody.length ? { nobody } : {}) } };
  } catch (error) {
    for (const target of plan.targets) target.drop();
    throw error;
  }
}

/** §5.1. Team registers the entire reporter selection first. Admit one recipient
 * per commit (Pi's request lookup must precede writes). Close a vanished slot in
 * the same transaction that rules it out so the reporter cannot wait forever.
 * A matching prior submission already owns its settlement notification. */
export async function admitSayTargets(
  plan: Extract<ParkedSayPlan, { kind: "park" }>,
  reporter: TaskId,
  { api, context }: NonNullable<LoopToolCtx["pi"]>,
  current: (tx: Tx, key: string, requestId: string, membershipRev?: string) => Promise<boolean>,
): Promise<ParkedSayPlan> {
  const nobody = [...(plan.nobody ?? [])];
  const targets: typeof plan.targets = [];
  const pending = new Set(plan.targets);
  const { afterAdmit, ...rest } = plan;
  try {
    for (const target of plan.targets) {
      const { key, conversation, signalKey, requestId } = target;
      const handle = await api.conversation(conversation, context);
      const allowed = handle && !target.passive && target.data.wake && await target.eligible();
      const admitted = await api.commit(async (tx) => {
        const existing = await tx.submissionByRequest(conversation, requestId);
        const live = allowed && await current(tx, key, requestId, target.membershipRev) &&
          (!plan.writer || await plan.writer.current(tx, key, conversation));
        if (existing?.notify?.taskId === reporter && existing.notify.key === signalKey) return live ? "existing" : "lost";
        if (!existing && live && handle) {
          await handle.admit(tx, saidDraft(target.data, {
            requestId, notify: { taskId: reporter, key: signalKey },
            ...(target.whenBusy ? { whenBusy: target.whenBusy } : {}),
          }));
          await plan.writer?.sent?.(tx, key, requestId, target.data);
          if (plan.writer && !plan.writer.pinned(key)) throw new Error("speech_revoked");
          return "new";
        }
        await tx.signal(reporter, SAID_UPDATE, signalKey, { action: "status", status: "stopped", words: "" });
        return "lost";
      }, context);
      pending.delete(target);
      if (admitted !== "new") target.drop();
      if (admitted === "lost") nobody.push({ who: target.who });
      else targets.push(target);
    }
  } finally {
    for (const target of pending) target.drop();
    if (targets.length) afterAdmit?.();
  }
  const waitingOn = [...targets.map((t) => t.key), ...plan.directTargets];
  if (!waitingOn.length) return { kind: "immediate", answer: { kind: "off", why: "no-session", nobody } };
  return { ...rest, targets, waitingOn, ...(nobody.length ? { nobody } : {}) };
}
