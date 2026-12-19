// CONTRACT-SPEC §§2,8. Pi multiplex owns membership, mailboxes, signals and
// stage queues. Pi Durable admits one conversation per delivery transaction.
import type { Context } from "@earendil-works/chord/context";
import { defineDoc, defineDocFamily, defineTask, LiveDoc, type ConversationId, type Harness,
  type TaskId, type ToolExecutionApi, type ToolPark, type Tx } from "@earendil-works/pi-durable";
import { addChannelMember, canSeatObserveChannel, canSeatObserveMessage, createChannel, drainStage,
  MuxChannelDocFamily, MuxMessageDocFamily, MuxSeatsDocToken, MuxWaitSignal, parkSeatTurn, postChannelMessage,
  removeChannelMember, resolveLineageDocumentsByKind, SeatFaultSignal, updateSeatStatus, waitForMessages,
  type CreateChannelOptions, type DrainStageOptions, type MuxChannelDoc, type MuxDeliveryMode, type MuxMessageDoc,
  type MuxSeatsDoc } from "pi-multiplex";
import { asMessage, asRoom, project } from "../../multiplex/adapter/views.ts";
import { actorIdOf, seatId, type Multiplex } from "../../multiplex/adapter/index.ts";
import type { RoomMessage, RoomSummary } from "rp-harness/contracts";
import type { GuidanceResolver } from "../../guidance/index.ts";
import { resolveAttachments, recordEvidence, type Attachment, type AttachmentLimits, type EvidenceItem } from "../../context/index.ts";
import { Actors, ActorState, type ActorRegistry } from "../actors/registry.ts";

const session = { version: 1, scope: "session", checkpointWhen: () => true } as const;
const family = { ...session, family: true } as const;
export const Rooms = defineDoc<{ byId: Record<string, RoomSummary> }>({
  ...session, kind: "rph.rooms", initial: () => ({ byId: {} }),
});
const Speech = defineDocFamily<RoomMessage, RoomMessage>({ ...family, kind: "rph.room.message", initial: seed => seed });
const Part = defineDocFamily<{ text: string }, string>({ ...family, kind: "rph.room.part", initial: text => ({ text }) });
export const RoomInbox = defineDocFamily<{ received: number }, null>({
  ...family, kind: "rph.room.inbox", initial: () => ({ received: 0 }),
});
export { MuxWaitSignal as RoomSpeechSignal };
const inboxKey = (id: ConversationId) => "actor:" + id;
type Delivery = { recipient: ConversationId; message: RoomMessage; content: string; evidence: EvidenceItem[];
  wake: boolean; urgent: boolean };
type Phase = { phase: "deliver" };
const complete = { status: "terminal", outcome: { status: "completed", result: null } } as const;

export const RoomDelivery = defineTask<Delivery, Phase, null>({
  name: "rph.room.delivery", version: 1, initial: () => ({ phase: "deliver" }),
  phases: {
    async deliver({ input }, runtime, ctx) {
      const { recipient, message, content, evidence, wake, urgent } = input;
      const conversation = await runtime.conversation(recipient, ctx);
      if (!conversation) throw new Error("actor_missing");
      await runtime.commit(async tx => {
        const inbox = await tx.doc(RoomInbox, inboxKey(recipient), null);
        const { id, actorId, roomId } = message;
        const data = { roomId, id, actorId, text: message.text, urgent, evidence,
          ...(evidence.length ? { attachment: evidence[0].state } : {}) };
        const entry = { kind: "rph.room.speech", data };
        const receipt = await conversation.admit(tx, wake
          ? { type: "input", entry, content, whenBusy: urgent ? "steer" : "followUp", onAbort: "keep",
            ...(message.delivery === "steer" && { whenIdle: "reject" as const }) }
          : { type: "write", entry: { ...entry, model: [{ role: "user", content, timestamp: message.at }] } });
        inbox.received++;
        await recordEvidence(tx, recipient, String(receipt), evidence);
        return complete;
      }, ctx);
    },
  },
  async abort(_, runtime, ctx) {
    await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
  },
});

function knot(id: string) {
  const match = /^play\/([^/]+)\/([^/]+)$/.exec(id);
  if (!match) return undefined;
  return match[2].includes("+") ? match[2].split("+") : [match[1], match[2]];
}
export function visibleRoom(room: RoomSummary, actor: string) {
  return (room.observers ?? room.members).includes(actor);
}
export function emptyRoom(id: string): RoomSummary {
  return { id, members: [], parts: {}, revision: 0, messageCount: 0 };
}
function requireMember(doc: RoomSummary, actor: string) {
  if (!visibleRoom(doc, actor)) throw new Error("room_member_required");
}
export type Say = { to: string | string[]; room?: string; text: string; attach?: Attachment[]; wake?: boolean;
  urgent?: boolean; delivery?: MuxDeliveryMode; stage?: string };
export type Listen = { room?: string; from?: string; until?: number };

export function createRoomEngine(harness: Harness, actors: ActorRegistry, mux: Multiplex, guidance: GuidanceResolver,
  limits: AttachmentLimits = {}) {
  async function change<T>(ctx: Context, fn: (tx: Tx, byId: Record<string, RoomSummary>, seats: MuxSeatsDoc["seats"]) => Promise<T>) {
    return harness.commit(async tx => {
      await mux.bind(tx, ctx);
      return fn(tx, (await tx.doc(Rooms)).byId, (await tx.doc(MuxSeatsDocToken, "roster", null)).seats);
    }, ctx);
  }
  function index(byId: Record<string, RoomSummary>, seats: MuxSeatsDoc["seats"], channel: MuxChannelDoc) {
    const key = "room:" + channel.id;
    const doc = asRoom(channel, byId[key]);
    doc.revision = (byId[key]?.revision ?? 0) + 1;
    doc.observers = channel.members.filter(id => canSeatObserveChannel(seats[id], channel));
    byId[key] = doc;
  }
  async function initialize(ctx: Context) {
    const existing = Object.values((await harness.snapshot(Rooms, ctx))!.byId);
    const inherited = mux.lineage.ancestry.length && mux.source && !existing.length
      ? await resolveLineageDocumentsByKind<MuxChannelDoc>(mux.source, mux.lineage, "mux.channel", ctx) : [];
    if (inherited.length) await change(ctx, async (_, byId, seats) => {
      for (const channel of inherited) index(byId, seats, channel);
    });
    // Keep the original room intact until its immutable speech has been
    // imported. The committed channel head resumes a partial import exactly.
    for (const room of existing) {
      if (room.archetype) continue;
      const { id, messageCount } = room;
      const saved = await harness.snapshot(MuxChannelDocFamily, id, ctx);
      const members = room.members.map(seatId);
      const channel = saved ?? await change(ctx, tx => createChannel(tx, { id, members,
        archetype: knot(id) ? "private" : "public" }));
      for (let start = channel.headMsgSeq + 1; start <= messageCount; start += 32) {
        const page = await Promise.all(Array.from({ length: Math.min(32, messageCount - start + 1) },
          (_, i) => harness.snapshot(Speech, "room:" + id + ":" + (start + i), ctx)));
        await change(ctx, async tx => {
          for (const old of page) {
            if (!old) throw new Error("room_message_missing");
            const fromSeatId = seatId(old.actorId);
            const former = !members.includes(fromSeatId);
            if (former) await addChannelMember(tx, id, fromSeatId);
            await postChannelMessage(tx, { channelId: id, fromSeatId, delivery: "passive", payload: old.text, now: old.at });
            if (former) await removeChannelMember(tx, id, fromSeatId);
          }
        });
      }
      await change(ctx, async (_, byId, seats) => {
        index(byId, seats, { ...channel, headMsgSeq: messageCount });
        byId["room:" + id].revision = room.revision;
      });
    }
  }
  async function create(input: CreateChannelOptions, ctx: Context) {
    return change(ctx, async (tx, byId, seats) => {
      const channel = await createChannel(tx, input);
      index(byId, seats, channel);
      return channel;
    });
  }
  async function view(id: string, actor: string, ctx: Context) {
    const room = (await harness.snapshot(Rooms, ctx))?.byId["room:" + id];
    if (!room) throw new Error("room_missing");
    requireMember(room, seatId(actor));
    return room;
  }
  async function messages(id: string, actor: string, ctx: Context, before?: number, limit = 50) {
    const room = await view(id, actor, ctx);
    const viewerSeatId = seatId(actor);
    if (mux.source) {
      const result = await project(mux.source, { id: mux.id, viewerSeatId, channelId: id, limit,
        ...(before !== undefined && { beforeSeq: before }) }, ctx);
      if (!result?.visibleChannels.length) throw new Error("room_member_required");
      return result.messages.map(asMessage);
    }
    const seat = (await harness.snapshot(MuxSeatsDocToken, "roster", ctx))!.seats[viewerSeatId];
    const end = Math.min(room.messageCount + 1, before ?? Infinity);
    const start = Math.max(1, end - limit);
    const page = await Promise.all(Array.from({ length: end - start }, (_, i) =>
      harness.snapshot(MuxMessageDocFamily, id + ":" + (start + i), ctx)));
    return page.flatMap(m => m && canSeatObserveMessage(seat, m) ? [asMessage(m)] : []);
  }
  async function addMember(id: string, actorId: string, ctx: Context) {
    const allowed = knot(id);
    if (allowed && !allowed.includes(actorId)) throw new Error("room_member_required");
    const key = seatId(actorId);
    const roster = await harness.snapshot(MuxSeatsDocToken, "roster", ctx);
    if (!roster?.seats[key]) await actors.ensure({ id: actorId }, ctx);
    return change(ctx, async (tx, byId, seats) => {
      const current = byId["room:" + id];
      if (current?.members.includes(key)) return false;
      const channel = current ? await addChannelMember(tx, id, key)
        : await createChannel(tx, { id, archetype: allowed ? "private" : "public", members: [key] });
      index(byId, seats, channel);
      return true;
    });
  }
  async function deliver(tx: Tx, seats: MuxSeatsDoc["seats"], message: MuxMessageDoc, recipients: string[],
    content: string, evidence: EvidenceItem[], urgent = false) {
    const tasks: TaskId<null>[] = [];
    const roster = (await tx.doc(Actors)).byId;
    for (const key of recipients) {
      const seat = seats[key];
      if (seat.status === "faulted" || key === message.fromSeatId) continue;
      if (seat.kind !== "pi_agent") {
        if (message.delivery === "staged") {
          const turn = await parkSeatTurn(tx, { targetSeatId: key, kind: "turn_input",
            prompt: message.payload, metadata: { channelId: message.channelId, seq: message.seq } });
          await mux.turns.park(tx, message.channelId, turn);
        }
        continue;
      }
      const recipient = roster["actor:" + actorIdOf(key)]?.conversationId as ConversationId;
      if (!recipient) throw new Error("actor_missing");
      tasks.push(await tx.createTask(RoomDelivery, { recipient, message: asMessage(message), content,
        wake: message.delivery !== "passive", urgent: urgent || message.delivery === "steer", evidence },
      { conversationId: recipient, ownership: { kind: "conversation" }, background: true }));
    }
    return tasks;
  }
  async function wait(tasks: TaskId<null>[], ctx: Context) {
    for (const task of await Promise.all(tasks.map(task => harness.waitForTask(task, ctx)))) {
      if (task.state.outcome.status !== "completed") throw new Error("room_delivery_failed");
    }
  }
  async function ensureLocal(recipients: string[], ctx: Context) {
    if (!mux.lineage.ancestry.length) return;
    const roster = (await harness.snapshot(MuxSeatsDocToken, "roster", ctx))!.seats;
    for (const key of recipients) {
      const id = actorIdOf(key);
      if (roster[key]?.kind === "pi_agent" && !await actors.find(id, ctx)) await actors.ensure({ id, name: roster[key].name }, ctx);
    }
  }
  async function say(actorId: string, speech: Say, ctx: Context) {
    const direct = [...new Set(Array.isArray(speech.to) ? speech.to : [speech.to])];
    const members = [...new Set([actorId, ...direct])].sort();
    const id = speech.room ?? (speech.to === "*" ? "play/default" : "play/default/" + members.join("+"));
    if (!speech.room && speech.to !== "*") {
      await change(ctx, async (tx, byId, seats) => {
        if (byId["room:" + id]) return;
        if (members.some(member => !seats[seatId(member)])) throw new Error("actor_missing");
        index(byId, seats, await createChannel(tx, { id, members: members.map(seatId), archetype: "private" }));
      });
    }
    const before = await view(id, actorId, ctx);
    const sender = seatId(actorId);
    const recipients = speech.to === "*" ? (before.observers ?? before.members).filter(m => m !== sender) : direct.map(seatId);
    for (const to of recipients) requireMember(before, to);
    const delivery = speech.delivery ?? (speech.wake === false ? "passive" : "wake");
    if (delivery !== "staged") await ensureLocal(recipients, ctx);
    const attached = await resolveAttachments(guidance, speech.attach ?? [], limits);
    const at = Date.now();
    const content = await guidance.prompt("inbox", { words: { items: [{
      from: actorId, text: speech.text, window: id, urgent: speech.urgent || delivery === "steer", at, attached,
    }] } });
    const { message, tasks } = await change(ctx, async (tx, byId, seats) => {
      const room = byId["room:" + id];
      if (delivery === "steer") {
        for (const to of recipients) {
          const seat = seats[to];
          if (seat.kind !== "pi_agent" || !seat.conversationId || seat.status === "faulted") continue;
          const running = (await tx.doc(LiveDoc, seat.conversationId as ConversationId)).run;
          if (running && seat.status === "idle") await updateSeatStatus(tx, to, "running");
          if (!running && seat.status === "running") await updateSeatStatus(tx, to, "idle");
        }
      }
      const result = await postChannelMessage(tx, { channelId: id, fromSeatId: sender, toSeatIds: recipients,
        delivery, ...(speech.stage !== undefined && { stage: speech.stage }), payload: speech.text, now: at });
      if (seats[sender].kind !== "pi_agent" && seats[sender].status === "parked") {
        await mux.turns.finish(tx, sender, id, speech.text);
      }
      for (const turn of result.turns) await mux.turns.park(tx, id, turn);
      room.messageCount = result.message.seq;
      room.revision++;
      if (content === undefined) throw new Error("room_guidance_missing");
      const admitted = delivery === "passive" ? recipients : result.admissions.map(a => a.seatId);
      const tasks = await deliver(tx, seats, result.message, admitted, content, attached.map(item => item.evidence), speech.urgent);
      return { message: asMessage(result.message), tasks };
    });
    await wait(tasks, ctx);
    return message;
  }
  async function drain(input: DrainStageOptions, ctx: Context) {
    if (mux.lineage.ancestry.length) await ensureLocal(input.seatIds ??
      Object.keys((await harness.snapshot(MuxSeatsDocToken, "roster", ctx))!.seats), ctx);
    const { batch, tasks } = await change(ctx, async (tx, _, seats) => {
      const batch = await drainStage(tx, input);
      const tasks: TaskId<null>[] = [];
      for (const message of batch) {
        const content = await guidance.prompt("inbox", { words: { items: [{ from: message.fromSeatId,
          text: asMessage(message).text, window: message.channelId, at: message.createdAt, attached: [] }] } });
        if (content === undefined) throw new Error("room_guidance_missing");
        tasks.push(...await deliver(tx, seats, message, message.toSeatIds!, content, []));
      }
      return { batch, tasks };
    });
    await wait(tasks, ctx);
    return batch;
  }
  async function listen(args: Listen, api: ToolExecutionApi, ctx: Context): Promise<ToolPark | RoomMessage | undefined> {
    const state = await api.snapshot(ActorState, api.conversationId, ctx);
    if (!state?.id) throw new Error("actor_missing");
    if (args.until !== undefined && args.until <= api.now()) return;
    if (api.wake?.reason === "signal" && api.wake.signal === SeatFaultSignal.name) throw new Error("seat_fault");
    const key = seatId(state.id);
    return api.commit(async tx => {
      await mux.bind(tx, ctx);
      const rooms = (await tx.doc(Rooms)).byId;
      const id = args.room ?? Object.values(rooms).find(r => visibleRoom(r, key) &&
        (!args.from || visibleRoom(r, seatId(args.from))))?.id;
      if (!id || !rooms["room:" + id]) throw new Error("room_missing");
      const result = await waitForMessages(tx, { seatId: key, channelId: id, mode: { kind: "any" },
        ...(args.from && { fromSeats: [seatId(args.from)] }), taskId: api.taskId, now: api.now(),
        ...(args.until !== undefined && { timeoutMs: Math.max(0, args.until - api.now()) }) });
      if (result.status === "faulted") throw new Error("seat_fault");
      return result.status === "ready" ? asMessage(result.messages.at(-1)!) : result.park;
    }, ctx);
  }
  return { addMember, create, initialize, view, messages, say, listen, drain,
    removeMember: (id: string, actor: string, ctx: Context) => change(ctx, async (tx, byId, seats) => {
      const key = seatId(actor);
      if (!byId["room:" + id]?.members.includes(key)) return false;
      index(byId, seats, await removeChannelMember(tx, id, key));
      if (seats[key].kind !== "pi_agent") await mux.turns.finish(tx, key, id);
      return true;
    }),
    updatePart: (id: string, actor: string, part: string, text: string, revision: number, ctx: Context) =>
      change(ctx, async (tx, byId) => {
        const doc = byId["room:" + id];
        requireMember(doc, seatId(actor));
        if (doc.revision !== revision || !part || Object.hasOwn(Object.prototype, part)) return false;
        doc.parts[part] = text;
        doc.revision++;
        await tx.doc(Part, JSON.stringify([id, part, revision + 1]), text);
        return true;
      }),
    async partAt(id: string, actor: string, part: string, revision: number, ctx: Context) {
      await view(id, actor, ctx);
      return (await harness.snapshot(Part, JSON.stringify([id, part, revision]), ctx))?.text;
    },
  };
}
export type RoomEngine = ReturnType<typeof createRoomEngine>;
