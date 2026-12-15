// §5.1. Chord checks and detaches the JSON presented to the host. Pi Durable
// document addresses partition commands by owner and waits by execution.
import { copyJson } from "@earendil-works/chord/json";
import { defineDocFamily, type JsonObject } from "@earendil-works/pi-durable";
import { createHash } from "node:crypto";
import type { Control, OwnerCandidate, OwnerCommand, OwnerScope, TrustedScope } from "../../contract";

export function family(kind: string) {
  return defineDocFamily<JsonObject, null>({
    kind, version: 1, scope: "session", family: true, initial: () => ({}), checkpointWhen: () => true,
  });
}

export function digest(value: unknown): string {
  const text = JSON.stringify(value, (_, field) => {
    if (!field || typeof field !== "object" || Array.isArray(field)) return field;
    return Object.fromEntries(Object.keys(field).sort().map((key) => [key, field[key]]));
  });
  return createHash("sha256").update(text).digest("hex");
}

export function scopeOf<T extends TrustedScope>(scope: T): T {
  if (!Object.hasOwn(scope, "chat")) throw new TypeError("scope_chat");
  return { ...copyJson(scope, { omitUndefinedProperties: true }) as object, chat: scope.chat } as T;
}

export function candidateOf(scope: OwnerScope, control: Control, variant: OwnerCommand): OwnerCandidate {
  const data = { scope: scopeOf(scope), control: copyJson(control), variant: copyJson(variant) };
  return { ...data, argsDigest: digest(data) } as unknown as OwnerCandidate;
}

export function spaceOf(scope: TrustedScope) {
  return [scope.host, scope.user, scope.chat ?? null, scope.path.space];
}

export function execution(scope: TrustedScope) {
  return digest([spaceOf(scope), scope.path, scope.generation]);
}

export function named(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function validScope(scope: TrustedScope): boolean {
  return [scope.host, scope.user, scope.principal, scope.generation, scope.path.space, scope.path.epoch,
    scope.path.branch, scope.grant?.id, scope.grant?.rev, scope.grant?.digest].every(named)
    && (scope.chat === undefined ? scope.path.turn === undefined : named(scope.chat));
}

export function validCommand({ scope, control, variant: v }: OwnerCandidate): boolean {
  if (!validScope(scope) || ![scope.intent?.id, scope.intent?.rev, scope.intent?.digest, control.op, control.expectedRev].every(named)
    || scope.path.epoch !== control.epoch || (scope.path.attempt !== undefined && control.attempt !== scope.path.attempt)
    || (scope.path.turn !== undefined && control.turn !== scope.path.turn)
    || ("run" in v && (!named(v.run) || v.run !== control.run))
    || ("turn" in v && v.turn !== undefined && v.turn !== control.turn)
    || ("incarnation" in v && (!named(v.incarnation) || v.incarnation !== control.sessionIncarnation))) return false;
  switch (v.kind) {
    case "pauseLane": case "letGoLane": case "stopLane":
      return scope.chat !== undefined && named(v.lane);
    case "pauseSession": case "letGoSession": case "stopSession": case "forgetStanding":
      return scope.chat !== undefined && named(v.key);
    case "pauseTurn": case "letGoTurn": case "stopTurn":
      return scope.chat !== undefined && named(v.turn);
    case "pause": case "letGo": return named(v.run);
    case "retry": return named(v.agent);
    case "answer": return [v.question, v.call, v.agent].every(named) && typeof v.text === "string";
    case "runOn":
      return named(v.agent) && (named(v.on.connection) || named(v.on.model) || named(v.on.effort))
        && Object.keys(v.on).every((key) => ["connection", "model", "effort"].includes(key))
        && Object.values(v.on).every(named)
        && (v.on.effort === undefined || ["off", "minimal", "low", "medium", "high", "xhigh", "max"].includes(v.on.effort));
    case "say": return named(v.text);
    case "tell": return named(v.to) && named(v.text) && scope.chat !== undefined;
    case "stopTalk": return named(v.session) && v.generation === scope.generation && v.rev === control.expectedRev;
    case "approval":
      return [v.target.id, v.target.run, v.target.agent, v.target.callId, v.target.tool, v.target.lane, v.target.argsDigest].every(named)
        && v.target.run === control.run && v.target.rev === control.expectedRev && v.target.generation === scope.generation;
    case "handoff": case "letGoItems": {
      const items = v.kind === "handoff" ? v.keep : v.items;
      return scope.chat !== undefined && named(v.target.key) && named(v.target.incarnation)
        && control.sessionIncarnation === v.target.incarnation && control.expectedRev === v.target.rev
        && items.every((item) => named(item.name) && named(item.rev)) && new Set(items.map((item) => item.name)).size === items.length;
    }
    case "answerJob": case "cancelJob": case "pauseJob": case "letGoJob":
      return named(v.target.job) && v.target.generation === scope.generation && (control.run ?? null) === v.target.run
        && v.target.rev === control.expectedRev && (v.kind !== "answerJob" || [v.target.question, v.target.questionRev, v.target.run].every(named));
    default: return false;
  }
}
