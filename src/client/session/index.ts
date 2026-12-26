// PLAN §§3–4. One Chord reference per open view. Pi Durable supplies the transcript
// and live documents. A child borrows the root's controls and shared observations.
import type { Host, Reference } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT, withCancel, type Context } from "@earendil-works/chord/context";
import type { NativeWatchable, Watchable } from "@earendil-works/chord/watch";
import { ConfigContract, ConversationContract, RoomContract, SessionContract, type RphSessionClient,
  type SessionSnapshot, type SessionTranscript } from "rp-harness/contracts";
import { createTranscriptHandle } from "../transcript/index.ts";

type Status = SessionSnapshot["status"];
type SessionRef = Reference<typeof SessionContract>;
type RoomArgs<M extends keyof Reference<typeof RoomContract>> =
  Reference<typeof RoomContract>[M] extends (args: infer A, ctx: Context) => unknown ? A : never;

export interface SessionClient extends RphSessionClient {
  getSnapshot(): SessionSnapshot & { lastEventSeq: number };
  openRoom(roomId: string): Promise<RoomClient>;
  openChild(conversationId: number, transcript?: SessionTranscript): Promise<SessionClient>;
}
export type RoomClient = Awaited<ReturnType<typeof openRoomClient>>;

export function statusOf(ref: Pick<SessionRef, "state">): Status {
  switch (ref.state.value.kind) {
    case "live": return "live";
    case "loading": return "disconnected";
    default: return "failed";
  }
}

// All pending gets, watches and calls belong to this reference's lifetime. Cancelling
// the parent also releases children still opening, including a collapsed task card.
export function lifetime(parent: Context = BACKGROUND_CONTEXT) {
  const { context, cancel } = withCancel(parent);
  const cleanup = new Set<() => void>();
  const listeners = new Set<() => void>();
  const signal = context.abortSignal!;
  function own(dispose: () => void) {
    if (signal.aborted) dispose();
    else cleanup.add(dispose);
  }
  signal.addEventListener("abort", () => {
    listeners.clear();
    for (const dispose of cleanup) dispose();
    cleanup.clear();
  }, { once: true });

  async function observe<T extends { status: Status }>(sources: (Watchable<unknown> | NativeWatchable<unknown>)[],
    read: () => T, changed?: (next: T, previous: T) => void) {
    const watches = await Promise.all(sources.map(source => source.watch(context)));
    signal.throwIfAborted();
    let snapshot = read();
    // A failed watch belongs only to the binding that acquired it. Successful
    // updates to another property cannot conceal a still-failed watch.
    const failed = new Set<number>();
    // Keep the last complete snapshot through short browser rebinds.
    // Failures publish immediately and repeated notifications cannot extend it.
    let grace: ReturnType<typeof setTimeout> | undefined;
    own(() => clearTimeout(grace));
    function refresh(expired = false) {
      if (signal.aborted) return;
      const next = failed.size ? { ...snapshot, status: "failed" as const } : read();
      if (!expired && typeof document !== "undefined" && snapshot.status === "live"
          && (next.status === "disconnected" || next.status === "connecting")) {
        grace ??= setTimeout(() => refresh(true), 1500);
        return;
      }
      clearTimeout(grace);
      grace = undefined;
      const keys = Object.keys(next) as (keyof T)[];
      if (keys.every(key => Object.is(snapshot[key], next[key]))) return;
      const previous = snapshot;
      snapshot = next;
      changed?.(next, previous);
      for (const listener of listeners) listener();
    }
    // Read a complete revision after attaching. Several properties can change in
    // one Chord batch, and their callbacks must not publish mixed revisions.
    watches.forEach((watch, index) => {
      watch.start(async call => {
        if (call.kind === "failed") failed.add(index);
        else failed.delete(index);
        refresh();
      });
      void watch.closed.then(end => {
        if (signal.aborted || end.kind === "stopped" || end.kind === "aborted") return;
        failed.add(index);
        refresh();
      });
    });
    return {
      refresh,
      getSnapshot: () => snapshot,
      subscribe(listener: () => void) {
        if (!signal.aborted) listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
  }
  return { context, own, observe, cancel, close: async () => cancel() };
}

export async function openRoomClient(host: Host, id: string, roomId: string, parent?: Context) {
  const { context, own, observe, close } = lifetime(parent);
  try {
    const ref = await host.get(RoomContract, { id, roomId }, context);
    own(() => ref.release());
    const { getSnapshot, subscribe } = await observe([ref.room, ref.state],
      () => ({ room: ref.room.value, status: statusOf(ref) }));
    return {
      getSnapshot, subscribe, close,
      postMessage: (args: RoomArgs<"postMessage">) => ref.postMessage(args, context),
      listMessages: (args: RoomArgs<"listMessages"> = {}) => ref.listMessages(args, context),
      updatePart: (args: RoomArgs<"updatePart">) => ref.updatePart(args, context),
      addMember: (args: RoomArgs<"addMember">) => ref.addMember(args, context),
      removeMember: (args: RoomArgs<"removeMember">) => ref.removeMember(args, context),
    };
  } catch (error) {
    await close();
    throw error;
  }
}

type SessionScope = () => Record<string, string> | undefined;
export async function openSessionClient(host: Host, id: string, parent?: Context, sessionScope?: SessionScope,
  transcript?: SessionTranscript): Promise<SessionClient> {
  const root = lifetime(parent);
  try {
    const ref = await host.get(SessionContract, { id }, root.context);
    root.own(() => ref.release());
    return await bindSession(host, id, root, ref, sessionScope, transcript);
  } catch (error) {
    await root.close();
    throw error;
  }
}

async function bindSession(host: Host, id: string, scope: ReturnType<typeof lifetime>,
  ref: SessionRef, sessionScope?: SessionScope, sharedTranscript?: SessionTranscript,
  child?: { ref: Reference<typeof ConversationContract>; parent: SessionClient; conversationId: number }) {
  const { context, observe, own, close } = scope;
  const current = child?.ref ?? ref;
  const target = child ? { conversationId: child.conversationId } : {};
  const shared = child ? [] : [
    ref.pid, ref.headEventSeq, ref.taskGraph, ref.waitGraph, ref.holds,
    ref.actors, ref.rooms, ref.multiplexSummary, ref.pendingApprovals, ref.pendingQuestions,
  ];
  // Each binding owns its replay cursor. Child views share the session's
  // published head but consuming events in one view never advances another.
  let lastEventSeq = 0;
  let headEventSeq = 0;
  let complete: SessionSnapshot | undefined;
  const read = (): SessionSnapshot & { lastEventSeq: number } => {
    const source = child?.parent.getSnapshot();
    const status = source && source.status !== "live" ? source.status : statusOf(current);
    headEventSeq = Math.max(headEventSeq, source?.headEventSeq ?? ref.headEventSeq.value);
    if (complete && status !== "live") return { ...complete, status, headEventSeq, lastEventSeq };
    complete = {
      id, pid: source?.pid ?? ref.pid.value,
      headEventSeq, status,
      view: current.view.value, contextInventory: current.contextInventory.value,
      taskGraph: source?.taskGraph ?? ref.taskGraph.value,
      waitGraph: source?.waitGraph ?? ref.waitGraph.value,
      holds: source?.holds ?? ref.holds.value,
      rooms: source?.rooms ?? ref.rooms.value,
      multiplexSummary: source?.multiplexSummary ?? ref.multiplexSummary.value,
      actors: source?.actors ?? ref.actors.value,
      pendingQuestions: source?.pendingQuestions ?? ref.pendingQuestions.value,
      pendingApprovals: source?.pendingApprovals ?? ref.pendingApprovals.value,
    };
    return { ...complete, lastEventSeq };
  };
  const transcript = sharedTranscript ?? createTranscriptHandle((query, limit, ctx) =>
    ref.entries({ ...target, ...query, limit }, ctx), current.view.value, undefined, context);
  const store = await observe([...shared, current.state, current.view, current.contextInventory], read,
    (next, prev) => { if (next.view !== prev.view) transcript.merge(next.view); });
  if (child) {
    own(child.parent.subscribe(store.refresh));
    store.refresh();
  }
  transcript.merge(store.getSnapshot().view);

  const client: SessionClient = {
    getSnapshot: store.getSnapshot, subscribe: store.subscribe, close, transcript,
    openRoom: roomId => openRoomClient(host, id, roomId, context),
    async openChild(conversationId, transcript) {
      const branch = lifetime(context);
      try {
        const branchRef = await host.get(ConversationContract, { id, conversationId }, branch.context);
        branch.own(() => branchRef.release());
        return await bindSession(host, id, branch, ref, sessionScope, transcript, { ref: branchRef, parent: client, conversationId });
      } catch (error) {
        await branch.close();
        throw error;
      }
    },
    ping: args => ref.ping(args, context),
    submit: args => ref.submit({ ...target, ...args }, context),
    editQueuedSubmission: args => ref.editQueuedSubmission({ ...target, ...args }, context),
    withdrawQueuedSubmission: args => ref.withdrawQueuedSubmission({ ...target, ...args }, context),
    wakeActorNow: args => ref.wakeActorNow(args, context),
    wakeActors: args => ref.wakeActors(args, context),
    joinActors: args => ref.joinActors(args, context),
    continueRun: args => ref.continueRun({ ...target, ...args }, context),
    abort: args => ref.abort({ ...target, ...args }, context),
    abortEpoch: args => ref.abortEpoch(args, context),
    cutoffActors: args => ref.cutoffActors(args, context),
    async readActorEvents(args) {
      const result = await ref.readActorEvents({ ...(child && { conversationId: String(child.conversationId) }), ...args }, context);
      context.abortSignal?.throwIfAborted();
      if (result.headEventSeq > headEventSeq) {
        headEventSeq = result.headEventSeq;
        store.refresh();
      }
      return result;
    },
    holdScope: args => ref.holdScope(args, context),
    hotSwapModel: args => ref.hotSwapModel(args, context),
    async readEvents(args) {
      const result = await ref.readEvents(args, context);
      context.abortSignal?.throwIfAborted();
      headEventSeq = Math.max(headEventSeq, result.headEventSeq);
      lastEventSeq = Math.max(lastEventSeq, result.events.at(-1)?.eventSeq ?? 0);
      store.refresh();
      return result;
    },
    entries: args => ref.entries({ ...target, ...args }, context),
    configure: args => ref.configure({ ...target, ...args }, context),
    ensureActor: args => ref.ensureActor(args, context),
    invalidateGuidance: args => ref.invalidateGuidance(args, context),
    registerSeat: args => ref.registerSeat(args, context),
    reportSeatFault: args => ref.reportSeatFault(args, context),
    retrySeat: args => ref.retrySeat(args, context),
    createChannel: args => ref.createChannel(args, context),
    drainStage: args => ref.drainStage(args, context),
    promoteArtifacts: args => ref.promoteArtifacts(args, context),
    discardBranch: args => ref.discardBranch(args, context),
    fork: args => ref.fork("entryId" in args ? { ...target, ...args } : args, context),
    compact: args => ref.compact({ ...target, ...args }, context),
    windowOp: args => ref.windowOp({ ...target, ...args }, context),
    excise: args => ref.excise({ ...target, ...args }, context),
    setWorkflow: args => ref.setWorkflow({ ...target, ...args }, context),
    listArtifacts: args => ref.listArtifacts({ ...target, ...args }, context),
    readArtifact: args => ref.readArtifact({ ...target, ...args }, context),
    mutateArtifact: args => ref.mutateArtifact("artifactId" in args ? args : { ...target, ...args }, context),
    listRoomsForActor: args => ref.listRoomsForActor(args, context),
    answerApproval: args => ref.answerApproval(args, context),
    answerQuestion: args => ref.answerQuestion(args, context),
    async listModels() {
      const cfg = await host.get(ConfigContract, {}, context);
      try { return await cfg.listModels({ sessionId: id, scope: sessionScope?.() }, context); }
      finally { cfg.release(); }
    },
  };
  return client;
}
