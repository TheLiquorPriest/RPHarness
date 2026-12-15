// §5.1. Select current owners under the Pi transaction. An address selects
// roots only. Only an explicit ownership edge can add a descendant to Stop.
import type { AgentRef, ApprovalTarget, Control, HeldTarget, JobQuestionTarget, JobTarget, LiveCommand, OwnerCandidate, RunScope } from "../../contract";
import type { GenerationPin } from "../../durable/retry";
import type { HoldSelector } from "../../jobs/hold";
import { digest } from "./identity";

export interface LiveMember {
  id: string;
  run: string;
  generation: string;
  scope: RunScope;
  agent: AgentRef;
  kind: "lead" | "stretch" | "helper" | "job" | "talk";
  incarnation?: string;
  /** Independent work has no owner edge, even if started by a named agent. */
  ownedBy?: string;
  /** Only the effective tag, never a job's originating turn. */
  tag?: string;
  job?: string;
}

/** Current, trusted read. rev covers selection membership, including the exact
 * stretch and any dependencies. Missing or incomplete selection is unavailable. */
export interface ControlHead extends Omit<Control, "op" | "expectedRev"> {
  generation: string;
  rev: string;
  target: string;
  members: readonly LiveMember[];
  /** Independent mapping of the observed revision and opaque attempt. */
  pi?: GenerationPin;
  /** Only the standing checkpoint owner can prove exhaustion. */
  exhausted?: { checkpoint: string };
  job?: JobTarget | JobQuestionTarget;
  approval?: ApprovalTarget;
  items?: readonly HeldTarget[];
}

export function matches(c: OwnerCandidate, head: ControlHead) {
  const { control, scope, variant: v } = c;
  if (!head.target || head.generation !== scope.generation || head.epoch !== control.epoch || head.rev !== control.expectedRev
    || head.run !== control.run || head.turn !== control.turn || head.attempt !== control.attempt
    || head.sessionIncarnation !== control.sessionIncarnation) return false;
  if (v.kind === "pauseJob" || v.kind === "letGoJob" || v.kind === "answerJob" || v.kind === "cancelJob") {
    const job = head.job;
    if (v.kind === "answerJob" && (!job || digest(v.target) !== digest(job))) return false;
    return !!job && job.job === v.target.job && job.run === v.target.run && job.generation === v.target.generation
      && job.rev === v.target.rev && head.target === job.job;
  }
  if (v.kind === "pauseLane" || v.kind === "letGoLane" || v.kind === "stopLane") return v.lane === head.target;
  if (v.kind === "pauseSession" || v.kind === "letGoSession" || v.kind === "stopSession" || v.kind === "forgetStanding")
    return v.key === head.target;
  if (v.kind === "approval") return v.target.id === head.target && !!head.approval && digest(head.approval) === digest(v.target);
  if (v.kind === "handoff" || v.kind === "letGoItems") {
    if (v.target.key !== head.target || !head.items) return false;
    const items = new Map(head.items.map(({ name, rev }) => [name, rev]));
    return items.size === head.items.length && (v.kind === "handoff" ? v.keep : v.items).every(({ name, rev }) => items.get(name) === rev);
  }
  if (v.kind === "answer") return v.question === head.target;
  if (v.kind === "retry" || v.kind === "runOn") return v.agent === head.target;
  if (v.kind === "stopTalk") return v.session === head.target;
  if (v.kind === "tell") return !!head.target;
  if (v.kind === "pauseTurn" || v.kind === "letGoTurn" || v.kind === "stopTurn") return v.turn === head.target;
  return "run" in v && v.run === head.target;
}

export function selector(c: OwnerCandidate): HoldSelector | undefined {
  const { scope, variant: v } = c;
  switch (v.kind) {
    case "pauseLane": case "letGoLane": return { kind: "lane", id: v.lane, chat: scope.chat! };
    case "pauseSession": case "letGoSession": return { kind: "session", id: v.key, chat: scope.chat!, incarnation: v.incarnation };
    case "pauseTurn": case "letGoTurn": return { kind: "turn", id: v.turn, chat: scope.chat! };
    case "pauseJob": case "letGoJob": return { kind: "job", id: v.target.job, generation: v.target.generation };
    case "pause": case "letGo": return { kind: "run", id: v.run, generation: scope.generation };
  }
}

function chosen(v: LiveCommand, m: LiveMember) {
  switch (v.kind) {
    case "stopLane": return (m.kind === "stretch" || m.kind === "lead") && m.agent.agentLane === v.lane;
    case "pauseLane": case "letGoLane": return m.agent.agentLane === v.lane;
    case "stopSession": case "pauseSession": case "letGoSession":
      return m.agent.key === v.key && m.incarnation === v.incarnation && (v.kind !== "stopSession" || m.kind === "stretch" || m.kind === "lead");
    case "stopTurn": case "pauseTurn": case "letGoTurn": return m.tag === v.turn;
    case "pauseJob": case "letGoJob": return m.job === v.target.job;
    case "pause": case "letGo": return m.run === v.run;
    default: return false;
  }
}

export function selection(c: OwnerCandidate, head: ControlHead) {
  const v = c.variant;
  if (v.kind === "approval" || v.kind === "forgetStanding" || v.kind === "closeTalk") return undefined;
  const stopping = v.kind === "stopLane" || v.kind === "stopSession" || v.kind === "stopTurn";
  const ids = new Set<string>();
  const selected = new Set<LiveMember>();
  const children = new Map<string, LiveMember[]>();
  for (const m of head.members) {
    if (!m.id || ids.has(m.id) || m.scope.user !== c.scope.user || m.scope.chat !== c.scope.chat
      || !m.generation || (m.run === c.control.run && m.generation !== head.generation)) return undefined;
    ids.add(m.id);
    const within = (!c.control.run || c.control.run === m.run) && (!c.control.turn || m.tag === c.control.turn);
    if (chosen(v, m) && (!stopping || within)) selected.add(m);
    if (m.ownedBy && m.kind !== "job" && m.kind !== "talk" && m.kind !== "lead") {
      const list = children.get(m.ownedBy) ?? [];
      list.push(m);
      children.set(m.ownedBy, list);
    }
  }
  if (stopping) {
    if (v.kind === "stopSession" && selected.size !== 1) return undefined;
    for (const m of selected) for (const child of children.get(m.id) ?? []) selected.add(child);
    if (!selected.size) return undefined;
  }
  return { selected: [...selected], survivors: head.members.filter((m) => !selected.has(m)).map((m) => m.id) };
}
