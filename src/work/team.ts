// §5.delegation. An existing Team owns an existing Pi member. The link
// lives only for this opening. Custody and the submission survive in Pi.
import type { ConversationId, JsonObject, SubmissionId, TaskId, Tx } from "@earendil-works/pi-durable";
import type { AgentRunner } from "../loop/runner";
import type { AssignmentMember, WorkLimits } from "../contract";
import { KEYS, type Seat } from "../durable/seat";
import { ownedInput, type rejoin } from "./pi";
import { digest } from "./records";

export type Placement = NonNullable<Awaited<ReturnType<typeof rejoin>>>;
export interface WorkTeam {
  standing?: string;
  status(member: AssignmentMember, data: JsonObject, limits: WorkLimits): "ready" | "held" | undefined;
  resume(member: AssignmentMember, data: JsonObject, placed: Placement, current: () => boolean, validate: () => Promise<boolean>): Promise<void>;
}
export type AttachWork = (parent: ConversationId, actor: string, team: WorkTeam) => Promise<() => void>;

export type Successor = (previous: TaskId, task: TaskId, turns: number, current: () => boolean) => Promise<boolean>;

export class WorkTeams {
  readonly #teams = new Map<ConversationId, {
    parent: ConversationId; actor: string; team: WorkTeam;
    retiring?: { previous?: AgentRunner; proof: string; request: string; input: SubmissionId; checking?: boolean };
  }>();
  readonly #pins = new Map<ConversationId, {
    placed: Placement; task: TaskId; turns: number; owns(task: TaskId): boolean; successor: Successor;
  }>();
  attached(conversation: ConversationId) { return this.#teams.has(conversation); }
  pin(conversation: ConversationId, placed: Placement, task: TaskId, turns: number,
    owns: (task: TaskId) => boolean, successor: Successor) {
    if (this.#pins.has(conversation) || !owns(task)) throw new Error("work_claim");
    const pin = { placed, task, turns, owns, successor };
    this.#pins.set(conversation, pin);
    return () => { if (this.#pins.get(conversation) === pin) this.#pins.delete(conversation); };
  }
  // Pi hands the same submission to a new generation after a tool round.
  // Keep the original claim. A delayed answer cannot promote a replaced pin.
  async advance(conversation: ConversationId, placed: Placement, input: SubmissionId, task: TaskId,
    owned: () => boolean) {
    const pin = this.#pins.get(conversation);
    if (!pin || pin.placed !== placed || placed.id !== input) return false;
    const previous = pin.task;
    const current = () => this.#pins.get(conversation) === pin && pin.task === previous && owned() &&
      pin.owns(previous) && pin.owns(task);
    if (!current()) return false;
    if (previous === task) return true;
    const turns = pin.turns + 1;
    if (!await pin.successor(previous, task, turns, current) || !current()) return false;
    pin.task = task;
    pin.turns = turns;
    return true;
  }

  pinned(conversation: ConversationId, placed: Placement, task: TaskId) {
    const pin = this.#pins.get(conversation);
    return pin?.placed === placed && pin.task === task;
  }

  // Only the active sponsored generation can project its revalidated fields.
  sources(conversation: ConversationId, input: SubmissionId, task: TaskId) {
    const pin = this.#pins.get(conversation);
    if (pin && this.accepts(conversation, input, task)) return pin.placed;
  }
  accepts(conversation: ConversationId, input?: SubmissionId, task?: TaskId) {
    const pin = this.#pins.get(conversation);
    return !pin || pin.placed.id === input && (task === undefined || pin.task === task) && pin.owns(pin.task);
  }

  // The old observer must disappear before the new one can be installed.
  // Retain comparison facts on this attachment until publication succeeds.
  handoff(conversation: ConversationId, placed: Placement, previous: AgentRunner | undefined, prior: boolean, selection: string) {
    const owner = this.#teams.get(conversation);
    const pin = this.#pins.get(conversation);
    if (!owner || pin?.placed !== placed || !pin.owns(pin.task)) throw new Error("work_claim");
    const proof = digest([pin.task, placed, selection]);
    const pending = owner.retiring;
    if (pending) {
      if (prior || pending.previous !== previous || pending.proof !== proof) throw new Error("work_claim");
    } else if (!!previous !== prior) throw new Error("work_claim");
    const marker = owner.retiring ??= { previous, proof, request: placed.request, input: placed.id };
    return () => {
      if (owner.retiring === marker) delete owner.retiring;
    };
  }

  // A matching command replay can notify an unclaimed input once more.
  // The original writer still has to independently acquire and check it.
  recheck(conversation: ConversationId, request: string) {
    const marker = this.#teams.get(conversation)?.retiring;
    if (!marker || marker.request !== request || marker.checking || this.#pins.has(conversation) ||
        this.seat.closing || this.seat.isTaken(conversation)) return;
    marker.checking = true;
    void this.ready(conversation, marker.input).catch(() => {
      if (!this.seat.closing) this.seat.activity?.uncertain();
    }).finally(() => { marker.checking = false; });
  }

  async owns(conversation: ConversationId, input: SubmissionId) {
    return this.seat.harness.commit(async tx => {
      const sub = await tx.submission(input);
      return sub?.type === "input" && sub.status === "placed" && sub.conversationId === conversation &&
        !!sub.requestId && ownedInput(tx, conversation, sub.requestId, input);
    }, this.seat.own);
  }

  async require(conversation: ConversationId, placed?: Placement) {
    const live = await this.seat.liveGeneration(conversation, this.seat.own);
    return this.requireRun(conversation, placed, live);
  }

  async requireRun(conversation: ConversationId, placed: Placement | undefined,
    live?: { inputs: readonly SubmissionId[]; taskId: TaskId }) {
    const input = live?.inputs[0];
    const pin = this.#pins.get(conversation);
    if (placed || pin) {
      if (!pin || pin.placed !== placed || !this.accepts(conversation, input, live?.taskId)) throw new Error("work_claim");
    } else if (input && await this.owns(conversation, input)) throw new Error("work_claim");
  }

  constructor(readonly seat: Seat, readonly ready: (conversation: ConversationId, input: SubmissionId) => Promise<void>) {}

  readonly attach: AttachWork = async (parent, actor, team) => {
    const raw = await this.seat.harness.commit(tx => this.seat.workMember(tx, parent, actor), this.seat.own);
    const id = raw?.conversation as ConversationId;
    if (this.seat.closing || !Number.isSafeInteger(id) || !id || this.#teams.has(id)) throw new Error("work_member");
    const owner = { parent, actor, team };
    this.#teams.set(id, owner);
    const release = () => { if (this.#teams.get(id) === owner) this.#teams.delete(id); };
    try {
      const run = await this.seat.liveGeneration(id, this.seat.own);
      if (run?.inputs[0] && !this.seat.isTaken(id)) {
        void this.ready(id, run.inputs[0]).catch(() => this.seat.activity?.uncertain());
      }
      return release;
    } catch (error) { release(); throw error; }
  };

  async resolve(tx: Tx, member: AssignmentMember, limits = member.limits) {
    const id = member.conversation as ConversationId;
    const owner = this.#teams.get(id);
    if (!owner || owner.actor !== member.agent?.id || owner.parent !== member.parent) return;
    const data = await this.seat.workMember(tx, owner.parent, owner.actor);
    const active = () => !this.seat.closing && this.#teams.get(id) === owner;
    if (!active() || !data) return;
    if (limits.lifetime === "standing" && (!owner.team.standing || member.scope.chat === undefined ||
        (await tx.doc(KEYS, "standing:" + owner.team.standing, 0)).id !== owner.parent)) return;
    const status = owner.team.status(member, data, limits);
    if (status) return { status, active, data, team: owner.team };
  }
}
