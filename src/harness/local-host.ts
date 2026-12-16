// The embedding app authenticates the user and chooses the actual RunScope.
// This is a reproducible address for that local seat, never a bearer token.
import { randomBytes } from "node:crypto";
import type { AuthorityLimits, Environment, RunScope, Scope, StreamPiece, TraceDelta, TraceRecord, TrustedChatScope, TrustedRunScope, TrustedScope } from "../contract";
import type { Seats } from "../durable/seats";
import type { ReadHost } from "../durable/read-index";
import type { TalkWriter } from "../durable/talk-index";
import type { Projection, TraceRecorder } from "../durable/trace";
import { digest, named, sameScope } from "./authority";
import { eventOf } from "./stock-reads";

export function localScope(host: string, scope: Scope): TrustedChatScope;
export function localScope(host: string, scope: RunScope): TrustedRunScope;
export function localScope(host: string, { user, chat, session, turn }: RunScope): TrustedRunScope {
  if (![host, user, session].every(named) || chat !== undefined && !named(chat) ||
      turn !== undefined && (!chat || !named(turn))) throw new Error("forbidden");
  const space = digest([host, user, chat ?? null]);
  const generation = digest(["local", space]);
  const path = { space, branch: chat ?? space, epoch: generation, ...(turn && { turn }) };
  const grant = { space, kind: "local", id: user, rev: generation, digest: digest([path, session, user]) };
  return { user, chat, session, ...(turn && { turn }), host, principal: user, generation, path, grant } as TrustedRunScope;
}

export function localHost(env: Environment, seats: () => Seats, closing: () => boolean) {
  const { id, durable, store } = env;
  const cursorKey = randomBytes(32);
  const limits: AuthorityLimits = {
    rows: 100, scan: 512, bytes: 512 * 1024, preview: 512, chunk: 16384, nodes: 4096, depth: 64,
    documentBytes: 8 * 1024 * 1024, inputBytes: 1024 * 1024, pieces: 128, observers: 128,
    graph: 2048, minCheckMs: 100, maxCheckMs: 86400000, retryMs: 1000,
  };
  const scope = (s: RunScope) => localScope(id, s);
  const owned = (s: TrustedScope): s is TrustedRunScope => {
    try {
      return env.authority === undefined && env.id === id && env.durable === durable &&
        env.store === store && sameScope(s, scope(s as TrustedRunScope));
    } catch { return false; }
  };
  const current = (s: TrustedScope): s is TrustedRunScope => !closing() && owned(s);
  async function hold(s: TrustedScope) {
    if (!current(s)) throw new Error("forbidden");
    const { user, chat, session } = s;
    const pool = seats();
    const held = await pool.hold({ user, chat, session }, await pool.settingsOf?.(user) ?? pool.latest);
    if (!current(s) || held.seat.chat !== chat || held.seat.closing) {
      await held.letGo();
      throw new Error("forbidden");
    }
    return held;
  }
  const reads: ReadHost = {
    signingKey: cursorKey, hold, limits: () => ({ ...limits, ingestBytes: limits.documentBytes }),
    allowed: (s, seat, _, target) => current(s) && !seat.closing && seat.chat === s.chat &&
      (!target || target.generation === s.generation),
  };
  const writer: TalkWriter = { scope, limits: reads.limits,
    writable: (s, seat) => !seat.readOnly && owned(s) && seat.chat === s.chat };
  const calls = new Map<string, Map<string, { number: number; attempt: number; seq: number; text: number; thinking: number }>>();
  const address = (s: TrustedRunScope, run: string) => JSON.stringify([s.grant.digest, run]);
  function project(r: TraceRecord): Projection | undefined {
    if (!r.scope.session || !r.run || r.seq < 1 || durable?.readOnly) return;
    const s = scope(r.scope);
    const event = eventOf(r.event);
    const key = address(s, r.run);
    const agent = r.agent?.id;
    let call = agent ? calls.get(key)?.get(agent) : undefined;
    if (agent && event.kind === "call_started") {
      const run = calls.get(key) ?? new Map();
      call = { number: event.call, attempt: call?.number === event.call ? call.attempt + 1 : 1, seq: r.seq, text: 0, thinking: 0 };
      run.set(agent, call);
      calls.set(key, run);
    }
    if (event.kind === "run_ended") calls.delete(key);
    const attempt = call && "call" in event && call.number === event.call && call.attempt;
    return { scope: s, limits: reads.limits(s),
      record: { ...r, event, generation: s.generation, path: s.path, ...(attempt && { attempt }) } };
  }
  function stream(recorder: TraceRecorder, request: RunScope, delta: TraceDelta) {
    if (!request.session || closing() || durable?.readOnly) return;
    const s = scope(request);
    const call = calls.get(address(s, delta.run))?.get(delta.agent);
    if (!call || call.number !== delta.call || delta.text === undefined && delta.thinking === undefined) return;
    const piece = { ...delta, scope: request, path: s.path, generation: s.generation, attempt: call.attempt,
      fromSeq: call.seq, toSeq: call.seq, ...(delta.text !== undefined && { textAt: call.text }),
      ...(delta.thinking !== undefined && { thinkingAt: call.thinking }) } as StreamPiece;
    recorder.stream(s, piece, reads.limits(s), writer.writable);
    call.text += delta.text?.length ?? 0;
    call.thinking += delta.thinking?.length ?? 0;
  }
  return { env, scope, current, hold, limits, reads, writer, project, stream, cursorKey };
}

export type LocalHost = ReturnType<typeof localHost>;
