// §5.1. Chord checks and detaches the JSON presented to the host. Pi Durable
// document addresses partition commands by owner and waits by execution.
import { copyJson } from "@earendil-works/chord/json";
import { defineDocFamily, type JsonObject } from "@earendil-works/pi-durable";
import { createHash } from "node:crypto";
import type { Control, OwnerCandidate, OwnerCommand, OwnerScope, Ref, TrustedScope } from "../../contract";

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

export function fields(value: unknown, keys: readonly string[]): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  for (const key in value) {
    if (!keys.includes(key) || !Object.hasOwn(value, key) || !("value" in Object.getOwnPropertyDescriptor(value, key)!)) return false;
  }
  return true;
}

function reference(ref: Ref, valid: (value: unknown) => boolean) {
  return fields(ref, ["space", "kind", "id", "rev", "digest", "part"])
    && [ref.space, ref.kind, ref.id, ref.rev, ref.digest].every(valid) && (ref.part === undefined || valid(ref.part));
}

export function validScope(scope: TrustedScope, bytes = Number.MAX_SAFE_INTEGER): boolean {
  const valid = (v: unknown) => typeof v === "string" && v.length <= bytes && named(v);
  const extra = scope as TrustedScope & { session?: string; turn?: string; intent?: Ref };
  return fields(scope, ["host", "user", "principal", "generation", "path", "grant", "chat", "session", "turn", "intent"])
    && Object.hasOwn(scope, "chat") && fields(scope.path, ["space", "branch", "epoch", "reality", "scene", "input", "turn", "attempt", "take"])
    && [scope.host, scope.user, scope.principal, scope.generation, scope.path.space, scope.path.epoch, scope.path.branch].every(valid)
    && [scope.path.reality, scope.path.scene, scope.path.input, scope.path.turn, scope.path.attempt, scope.path.take, extra.session]
      .every((v) => v === undefined || valid(v))
    && (extra.turn === undefined || extra.turn === scope.path.turn)
    && reference(scope.grant, valid) && (extra.intent === undefined || reference(extra.intent, valid))
    && (scope.chat === undefined ? scope.path.turn === undefined : valid(scope.chat));
}

const argumentsOf: Record<OwnerCommand["kind"], string[]> = {
  pauseLane: ["lane"], letGoLane: ["lane"], stopLane: ["lane"],
  pauseSession: ["key", "incarnation"], letGoSession: ["key", "incarnation"], stopSession: ["key", "incarnation"],
  forgetStanding: ["key", "incarnation"], pauseTurn: ["turn"], letGoTurn: ["turn"], stopTurn: ["turn"],
  pause: ["run"], letGo: ["run"], retry: ["run", "agent"], runOn: ["run", "agent", "on"],
  answer: ["run", "agent", "question", "call", "text"], say: ["run", "text"],
  tell: ["to", "text", "urgent", "wake", "session", "turn", "purpose", "leave"],
  stopTalk: ["session", "run", "generation", "rev"], closeTalk: ["target"], approval: ["target", "answer"],
  letGoItems: ["target", "items", "why"], handoff: ["target", "keep", "why", "note"],
  pauseJob: ["target"], letGoJob: ["target"], cancelJob: ["target"], answerJob: ["target", "answer"],
};

export function validCommand({ scope, control, variant: v }: OwnerCandidate): boolean {
  if (!v || !Object.hasOwn(argumentsOf, v.kind) || !fields(v, ["kind", ...argumentsOf[v.kind]])
    || !fields(control, ["op", "expectedRev", "epoch", "run", "turn", "attempt", "sessionIncarnation"])
    || ![control.run, control.turn, control.attempt, control.sessionIncarnation].every((id) => id === undefined || named(id))
    || !validScope(scope) || ![scope.intent?.id, scope.intent?.rev, scope.intent?.digest, control.op, control.expectedRev].every(named)
    || scope.path.epoch !== control.epoch
    // The producer's assignment attempt is part of the signed scope. A Pi
    // attempt is a separate observation of the actual placed submission.
    || (scope.path.attempt !== undefined && control.attempt !== scope.path.attempt &&
      !((v.kind === "retry" || v.kind === "runOn") && named(control.attempt) && /^[0-9a-f]{64}$/.test(control.attempt)))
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
      return named(v.agent) && fields(v.on, ["connection", "model", "effort"]) && (named(v.on.connection) || named(v.on.model) || named(v.on.effort))
        && Object.values(v.on).every(named)
        && (v.on.effort === undefined || ["off", "minimal", "low", "medium", "high", "xhigh", "max"].includes(v.on.effort));
    case "say": return named(v.text);
    case "tell": return named(v.to) && named(v.text) && scope.chat !== undefined
      && [v.urgent, v.wake].every((value) => value === undefined || typeof value === "boolean")
      && [v.session, v.turn, v.purpose].every((value) => value === undefined || named(value))
      && (v.leave === undefined || (Array.isArray(v.leave) && v.leave.every(named)));
    case "stopTalk": return named(v.session) && v.generation === scope.generation && v.rev === control.expectedRev;
    case "closeTalk":
      return fields(v.target, ["id", "run", "generation", "rev"]) && named(v.target.id) && v.target.run === null
        && v.target.generation === scope.generation && v.target.rev === control.expectedRev
        && control.run === undefined && control.turn === undefined && control.sessionIncarnation === undefined
        && control.attempt === scope.path.attempt;
    case "approval":
      return fields(v.target, ["id", "run", "agent", "callId", "tool", "lane", "argsDigest", "rev", "generation"])
        && fields(v.answer, ["go", "reason"]) && (v.answer.go === true ? !("reason" in v.answer)
          : v.answer.go === false && (v.answer.reason === undefined || typeof v.answer.reason === "string"))
        && [v.target.id, v.target.run, v.target.agent, v.target.callId, v.target.tool, v.target.lane, v.target.argsDigest].every(named)
        && v.target.run === control.run && v.target.rev === control.expectedRev && v.target.generation === scope.generation;
    case "handoff": case "letGoItems": {
      const items = v.kind === "handoff" ? v.keep : v.items;
      return fields(v.target, ["key", "incarnation", "rev"]) && Array.isArray(items)
        && (v.why === undefined || typeof v.why === "string") && (v.kind !== "handoff" || typeof v.note === "string")
        && scope.chat !== undefined && named(v.target.key) && named(v.target.incarnation)
        && control.sessionIncarnation === v.target.incarnation && control.expectedRev === v.target.rev
        && items.every((item) => fields(item, v.kind === "handoff" ? ["name", "rev"] : ["name", "rev", "note"])
          && (!("note" in item) || typeof item.note === "string") && named(item.name) && named(item.rev)) && new Set(items.map((item) => item.name)).size === items.length;
    }
    case "answerJob": case "cancelJob": case "pauseJob": case "letGoJob":
      return fields(v.target, ["job", "generation", "rev", "run", ...(v.kind === "answerJob" ? ["question", "questionRev"] : [])])
        && (v.kind !== "answerJob" || (fields(v.answer, ["go", "askAt"]) && (v.answer.go === "end" ? !("askAt" in v.answer)
          : v.answer.go === "on" && (v.answer.askAt === undefined || (Number.isSafeInteger(v.answer.askAt) && v.answer.askAt > 0)))))
        && named(v.target.job) && v.target.generation === scope.generation && (control.run ?? null) === v.target.run
        && v.target.rev === control.expectedRev && (v.kind !== "answerJob" || [v.target.question, v.target.questionRev, v.target.run].every(named));
    default: return false;
  }
}
