// The reply tools (§6.8, §10.6, §10.7; RPH 1.2.1.3.05, the reply written a part at a time):
// `write_reply` hands the prose, or one part of it, to the turn's one writer, as a part of the turn's
// reply draft or live; `reply_edit` mends a part of the draft in place; `reply_release` sends the
// draft's parts as the one reply, or a finished file, whole. One reply per generation: the turn's
// reply desk answers a second attempt.
import type { ToolCtx } from "../contract";
import type { LoopToolResult } from "../loop/types";
import { textsOf } from "./base/deps";
import { argumentsOf, fieldsOf, type OwnTool, text, type ToolText } from "./kit";

/**
 * The family of the reply tools, which `out_of_reach:` names. Only an agent whose own list names one
 * of them reaches it: who releases the turn's one reply is the definitions' to say (§10.6).
 */
export const REPLY_FAMILY = "reply";

/** What a `write_reply` call asks: the brief, the part it writes (none: the reply in one piece), the beats this part tells, what is attached by name, and whether it goes live. */
export interface WriteCall {
  brief: string;
  part?: string;
  beats?: string[];
  attach: string[];
  live: boolean;
}

/** What a `reply_edit` call asks: the part, and a passage and what replaces it (`all`: every place it stands), or the part's whole new text. */
export interface EditCall {
  part: string;
  old?: string;
  new?: string;
  all: boolean;
  text?: string;
}

/** What a `reply_release` call asks: a file to send whole (`path`), or the last part to release now (`through`). */
export interface ReleaseCall {
  path?: string;
  through?: string;
}

/** What the reply tools do, which is the turn's: its writer, its draft, its desk, its sink. */
export interface ReplyWork {
  /** The writer's call on the brief: a part of the draft that comes back, or the reply live. */
  write(call: WriteCall, ctx: ToolCtx): Promise<LoopToolResult>;
  /** Mends a part of the draft in place. */
  edit(call: EditCall, ctx: ToolCtx): Promise<LoopToolResult>;
  /** Sends the draft's parts as one reply (whole, or in order through `call.through` where `reply.releaseParts` is on), or a file's text (`call.path`), whole. */
  release(call: ReleaseCall, ctx: ToolCtx): Promise<LoopToolResult>;
  /** Whether the reply is still to go out. None: no reply is had here. */
  open?(): boolean;
  /** A picture drawn to go with the reply (`Release.pictures`), by its path and the agent that drew it: whether it goes, which it does while the reply is not out. None: no reply takes one. */
  picture?(path: string, agent: string): boolean;
  /** An agent's writes were dropped (by its handle): its pictures no longer go with the reply. */
  dropped?(agent: string): void;
}

export function writeReply(work: ReplyWork, own: ToolText | undefined, parallel = false): OwnTool {
  return {
    name: "write_reply",
    family: REPLY_FAMILY,
    tier: "read",
    right: "windows.reply",
    description: own?.description ?? "",
    parameters: argumentsOf({ brief: { type: "string" }, part: { type: "string" }, beats: { type: "array", items: { type: "string" } }, attach: { type: "array", items: { type: "string" } }, live: { type: "boolean" } }, ["brief"], own),
    // At `reply.partsAtOnce === 1`, one writer writes parts sequentially; above 1, distinct parts may run concurrently.
    ...(parallel ? {} : { sequential: true }),
    run: (args, ctx) => {
      const given = fieldsOf(args);
      const part = text(given, "part")?.trim();
      const rawBeats = given["beats"];
      const beats = rawBeats === undefined || rawBeats === null ? undefined : textsOf(rawBeats).map((name) => name.trim()).filter((name) => name !== "");
      return work.write(
        {
          brief: text(given, "brief") ?? "",
          ...(part !== undefined && part !== "" ? { part } : {}),
          ...(beats !== undefined ? { beats } : {}),
          attach: textsOf(given["attach"]).map((name) => name.trim()).filter((name) => name !== ""),
          live: given["live"] === true,
        },
        ctx,
      );
    },
  };
}

export function replyEdit(work: ReplyWork, own: ToolText | undefined): OwnTool {
  return {
    name: "reply_edit",
    family: REPLY_FAMILY,
    tier: "read",
    right: "reply.mend",
    description: own?.description ?? "",
    parameters: argumentsOf({ part: { type: "string" }, old: { type: "string" }, new: { type: "string" }, all: { type: "boolean" }, text: { type: "string" } }, ["part"], own),
    sequential: true,
    run: (args, ctx) => {
      const given = fieldsOf(args);
      const [old, now, whole] = [text(given, "old"), text(given, "new"), text(given, "text")];
      return work.edit({ part: (text(given, "part") ?? "").trim(), ...(old !== undefined ? { old } : {}), ...(now !== undefined ? { new: now } : {}), ...(whole !== undefined ? { text: whole } : {}), all: given["all"] === true }, ctx);
    },
  };
}

export function replyRelease(work: ReplyWork, own: ToolText | undefined): OwnTool {
  return {
    name: "reply_release",
    family: REPLY_FAMILY,
    tier: "read",
    right: "reply.release",
    description: own?.description ?? "",
    parameters: argumentsOf({ path: { type: "string" }, through: { type: "string" } }, [], own),
    sequential: true,
    run: (args, ctx) => {
      const given = fieldsOf(args);
      const path = text(given, "path");
      const through = text(given, "through")?.trim();
      return work.release({ ...(path !== undefined ? { path } : {}), ...(through !== undefined && through !== "" ? { through } : {}) }, ctx);
    },
  };
}
