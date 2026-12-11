// `session` (RPH 4.48 (d)): seeing what another standing session holds in its Pi conversation window
// and steering it by right — asking it to tidy itself (`tidy`), letting named items go or handing it
// off directly on Pi Durable (`let_go`, `handoff`) without calling any model, and holding/resuming/
// stopping its active run (`pause`, `stop`).
//
// Built directly on Pi 1.8.0 `Seat` and Pi Durable:
// - `read` inspects the target session's Pi conversation (`standing:<key>`) via `Conversation.context`
//   and its latest `rph.window` entry (`StandingRecords.holding`), sorted largest item first.
// - `let_go` writes durable Pi stored `ContextEdit`s (`rph.window`) replacing each named item with
//   `let_go_by` and records a durable `{{#hand}}` notice on `rph.standing`; no model is called, and
//   every item keeps its full original text so `window {"bring_back": ["<name>"]}` restores it whole.
// - `handoff` commits Pi's own `pi.reset` (`ResetEntry`, `head: "self"`), a fresh handoff `rph.input`
//   from the note + `keep` items, and an `rph.window` keeping all pre-handoff items recoverable by
//   name — no model is called — plus a durable `{{#hand}}` notice.
// - `pause` / `pause: false` hold and release the session's run before its next request via
//   `LiveHub.pauseSession` / `LiveHub.letGoSession` (`Holds.holdSession` / `Holds.letGoSession`).
// - `stop` aborts the session's active piece of work (and any async helpers / parked Pi generation
//   on its `Seat`) via `LiveHub.stopSession` -> `Standing.stop`, preserving recorded work and telling
//   any waiters in words that it was stopped.
//
// Its answers are the lines of `.prompts/session.md`; its description and arguments are
// `.tools/session.md`.
import type { AgentRef, RunScope, StandingHandoffResult, StandingLetGoResult, StandingWindowView, ToolCtx } from "../contract";
import type { AgentDefinition, SessionRightState } from "../files/api";
import { listOnce } from "../files/template";
import type { Resolved, SessionKey, WindowActor } from "../standing/api";
import { answer, argumentsOf, fieldsOf, type OwnTool, text, type ToolText, type Words } from "./kit";

/** The tool's name. */
export const SESSION = "session";

/** What `session` works through, for one turn or stretch run. */
export interface SessionToolDeps {
  /** The lines of its answers (`.prompts/session.md`). */
  words(): Promise<Words>;
  text: ToolText | undefined;
  /** The calling agent's definition, for checking `permissions.sessions.{read, pause, stop, tidy}`. */
  definition(name: string, agent?: AgentRef): Promise<AgentDefinition | undefined>;
  /** Resolves a standing session target (`definition`, optional `plays`) via `Standing.resolve`. */
  resolve(scope: RunScope, definition: string, plays: string | undefined): Promise<Resolved>;
  /** Whether `targetKey` is currently a member of any shared window whose `members.owner` is `caller` (`own-table`). */
  ownsMember?(caller: AgentRef, targetKey: SessionKey): Promise<boolean>;
  /** Reads what `targetKey` currently holds in its Pi conversation window, largest first. */
  holding(scope: RunScope, targetKey: SessionKey): Promise<StandingWindowView>;
  /** The `window.tellTokens` threshold for `holds`, if set. */
  tellTokens?(): number | undefined;
  /** Whether `targetKey` is currently at work and what piece/purpose it is working on. */
  doing(scope: RunScope, targetKey: SessionKey): { atWork: boolean; on?: string };
  /** Delivers `words` to `targetKey` as a waking piece of its own work with `purpose: "tidy"`. */
  tidy(ctx: ToolCtx, targetKey: SessionKey, words: string): Promise<void>;
  /** Lets named items go in `targetKey`'s Pi conversation by another's hand — calling no model. */
  letGoWindow(ctx: ToolCtx, targetKey: SessionKey, items: readonly { name: string; note?: string }[], actor: WindowActor, why?: string): Promise<StandingLetGoResult>;
  /** Hands off `targetKey`'s Pi conversation via `pi.reset` by another's hand — calling no model. */
  handoffWindow(ctx: ToolCtx, targetKey: SessionKey, handoff: { note: string; keep?: readonly string[] }, actor: WindowActor, why?: string): Promise<StandingHandoffResult>;
  /** Holds `targetKey` before its next request (`LiveHub.pauseSession`). */
  pause(scope: RunScope, targetKey: SessionKey): Promise<boolean>;
  /** Releases a hold on `targetKey` (`LiveHub.letGoSession`). */
  resume(scope: RunScope, targetKey: SessionKey): Promise<boolean>;
  /** Stops the piece of work `targetKey` is currently doing (`LiveHub.stopSession`). */
  stop(scope: RunScope, targetKey: SessionKey): Promise<boolean>;
}

type SessionAction = "read" | "tidy" | "let_go" | "handoff" | "pause" | "stop";

function splitTarget(raw: string): { definition: string; plays?: string } {
  const clean = raw.startsWith("@") ? raw.slice(1).trim() : raw.trim();
  const colon = clean.indexOf(":");
  return colon < 0 ? { definition: clean } : { definition: clean.slice(0, colon).trim(), plays: clean.slice(colon + 1).trim() };
}

function rightFor(def: AgentDefinition | undefined, action: SessionAction): SessionRightState {
  // Whole-file definitions have no `permissions.yml` (`def.sessions === undefined`): listing `session` in `tools` grants full access.
  if (def?.sessions === undefined) return "yes";
  switch (action) {
    case "read":
      return def.sessions.read;
    case "pause":
      return def.sessions.pause;
    case "stop":
      return def.sessions.stop;
    case "tidy":
    case "let_go":
    case "handoff":
      return def.sessions.tidy;
  }
}

export function sessionTool(deps: SessionToolDeps): OwnTool {
  const { text: own } = deps;
  return {
    name: SESSION,
    family: "agents",
    tier: "write",
    right: "sessions",
    description: own?.description ?? "",
    parameters: argumentsOf(
      {
        session: { type: "string" },
        read: { type: "boolean" },
        tidy: { type: "string" },
        let_go: {
          type: "array",
          items: {
            anyOf: [
              { type: "string" },
              {
                type: "object",
                properties: {
                  name: { type: "string" },
                  note: { type: "string" },
                },
                required: ["name"],
              },
            ],
          },
        },
        handoff: {
          type: "object",
          properties: {
            note: { type: "string" },
            keep: { type: "array", items: { type: "string" } },
          },
          required: ["note"],
        },
        why: { type: "string" },
        pause: { type: "boolean" },
        stop: { type: "boolean" },
      },
      ["session"],
      own,
    ),
    async run(args, ctx) {
      const words = await deps.words();
      const fields = fieldsOf(args);
      const target = text(fields, "session")?.trim();
      const read = fields["read"] === true;
      const tidy = text(fields, "tidy")?.trim();
      const letGoRaw = Array.isArray(fields["let_go"]) ? fields["let_go"] : undefined;
      const handoffObj = fields["handoff"] !== undefined ? fieldsOf(fields["handoff"]) : undefined;
      const pause = typeof fields["pause"] === "boolean" ? fields["pause"] : undefined;
      const stop = fields["stop"] === true;
      const why = text(fields, "why")?.trim();

      const action: SessionAction | undefined = read
        ? "read"
        : tidy !== undefined && tidy !== ""
          ? "tidy"
          : letGoRaw !== undefined
            ? "let_go"
            : handoffObj !== undefined
              ? "handoff"
              : pause !== undefined
                ? "pause"
                : stop
                  ? "stop"
                  : undefined;

      if (target === undefined || target === "" || action === undefined) {
        return answer(words("needs"), true);
      }

      const { definition, plays } = splitTarget(target);
      if (definition === "") return answer(words("needs"), true);

      const resolved = await deps.resolve(ctx.scope, definition, plays);
      if (resolved === undefined) return answer(words("none", { session: target }), true);
      if ("nobody" in resolved) {
        return answer(words("none", { session: target, ...(resolved.near !== undefined && resolved.near.length > 0 ? { near: listOnce(resolved.near) } : {}) }), true);
      }
      const targetKey = resolved.key;
      const callerKey = ctx.agent.key ?? ctx.agent.definition;
      if (targetKey === callerKey) {
        return answer(words("self", { session: target }), true);
      }

      // Played-person invariant (`4.01-definitions.md`, section 5): a session playing a character can never read, pause, stop, or tidy another session.
      if (ctx.agent.plays !== undefined) {
        return answer(words("not_yours", { what: action, session: target }), true);
      }

      // Permission check: folder definitions enforce `permissions.sessions.{read, pause, stop, tidy}`; `own-table` requires membership in a shared window owned by the caller.
      const def = await deps.definition(ctx.agent.definition, ctx.agent);
      const right = rightFor(def, action);
      if (right === "no") {
        return answer(words("not_yours", { what: action, session: target }), true);
      }
      if (right === "own-table") {
        const owned = (await deps.ownsMember?.(ctx.agent, targetKey)) === true;
        if (!owned) {
          return answer(words("not_yours", { what: action, session: target, members: true }), true);
        }
      }

      const actor: WindowActor = { by: `@${callerKey}` };

      switch (action) {
        case "read": {
          const view = await deps.holding(ctx.scope, targetKey);
          const tell = deps.tellTokens?.();
          const doing = deps.doing(ctx.scope, targetKey);
          const out: string[] = [];
          const head = words("holds", {
            session: target,
            tokens: view.tokens,
            count: view.count,
            ...(view.count === 1 ? { one: true } : {}),
            ...(tell !== undefined ? { tell } : {}),
          });
          if (head !== undefined) out.push(head);
          for (const item of view.items) {
            const row = words("holds_item", {
              name: item.name,
              what: item.what,
              tokens: item.tokens,
              ...(item.state === "let_go" ? { let_go: true, line: item.line ?? 0 } : {}),
            });
            if (row !== undefined) out.push(row);
          }
          const status = words("holds_doing", {
            ...(doing.atWork ? { at_work: true, ...(doing.on !== undefined ? { on: doing.on } : {}) } : {}),
            ...(view.lastTidyAt !== undefined ? { ordered: new Date(view.lastTidyAt).toISOString() } : {}),
          });
          if (status !== undefined) out.push(status);
          return answer(out.join("\n"));
        }

        case "tidy": {
          await deps.tidy(ctx, targetKey, tidy!);
          return answer(words("tidy_said", { session: target }));
        }

        case "let_go": {
          const items: { name: string; note?: string }[] = [];
          for (const entry of letGoRaw!) {
            if (typeof entry === "string" && entry.trim() !== "") {
              items.push({ name: entry.trim() });
            } else {
              const obj = fieldsOf(entry);
              const name = text(obj, "name")?.trim();
              const note = text(obj, "note")?.trim();
              if (name !== undefined && name !== "") {
                items.push({ name, ...(note !== undefined && note !== "" ? { note } : {}) });
              }
            }
          }
          if (items.length === 0) return answer(words("needs"), true);
          const res = await deps.letGoWindow(ctx, targetKey, items, actor, why);
          if (!res.ok) return answer(words("not_held", { name: res.name, session: target }), true);
          return answer(
            words("let_go_done", {
              session: target,
              names: res.names,
              tokens: res.tokens,
              ...(why !== undefined && why !== "" ? { why: true } : {}),
            }),
          );
        }

        case "handoff": {
          const note = text(handoffObj!, "note")?.trim();
          if (note === undefined || note === "") return answer(words("needs"), true);
          const keep = Array.isArray(handoffObj!["keep"])
            ? handoffObj!["keep"].filter((one): one is string => typeof one === "string" && one.trim() !== "").map((one) => one.trim())
            : undefined;
          const res = await deps.handoffWindow(ctx, targetKey, { note, ...(keep !== undefined && keep.length > 0 ? { keep } : {}) }, actor, why);
          if (!res.ok) return answer(words("not_held", { name: res.name, session: target }), true);
          return answer(
            words("handed_off", {
              session: target,
              ...(res.kept.length > 0 ? { keeps: true, kept: res.kept } : {}),
              ...(why !== undefined && why !== "" ? { why: true } : {}),
            }),
          );
        }

        case "pause": {
          if (pause === true) {
            if (!deps.doing(ctx.scope, targetKey).atWork) {
              return answer(words("idle", { session: target, pause: true }), true);
            }
            const ok = await deps.pause(ctx.scope, targetKey);
            if (!ok) return answer(words("idle", { session: target, pause: true }), true);
            return answer(words("paused", { session: target }));
          }
          await deps.resume(ctx.scope, targetKey);
          return answer(words("resumed", { session: target }));
        }

        case "stop": {
          const stopped = await deps.stop(ctx.scope, targetKey);
          if (!stopped) return answer(words("idle", { session: target, stop: true }), true);
          return answer(words("stopped", { session: target }));
        }
      }
    },
  };
}
