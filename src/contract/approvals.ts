// The one question the contract carries, and it is the user's (Appendix A): whether a write to a
// lane the user set to Confirm goes ahead (§6.8: each lane is Auto, Confirm or Never per chat).
// A tool of the external tier (web, HTTP, MCP; §16) has a setting of its own beside the lanes,
// named `external`, with the same three values, whatever lane it names.

import type { AgentRef, RunScope } from "./common";
import type { JsonValue } from "./json";
import type { Id, Revision } from "./evidence";

/** Bind the host question to its original call. Approval is distinct from a player answer. */
export interface ApprovalTarget {
  id: Id;
  run: Id;
  generation: Id;
  agent: Id;
  callId: Id;
  argsDigest: string;
  tool: string;
  lane: string;
  rev: Revision;
}

/** The user's setting for a lane: writes go ahead; wait for the user's word; never go ahead. */
export type LanePermission = "auto" | "confirm" | "never";

/** A call held for the user's word. */
export interface ApprovalAsk {
  target?: ApprovalTarget;
  /**
   * RPH's id of the question: the host keeps the question by it and answers it with `ApprovalsApi.answer`.
   * The same question is told again with the same id (after a restart, say). URL-safe characters, opaque to the host.
   */
  id: string;
  agent: AgentRef;
  callId: string;
  tool: string;
  /** The lane it writes to, or `external` for a tool of the external tier. */
  lane: string;
  /** What he is shown: the call's arguments, or what of them writes to this lane (`HostTool.lanes`). */
  args: JsonValue;
  /** When it was first asked, in milliseconds since 1970. */
  at: number;
}

/** The user's word: go ahead, or not (with a reason the agent is given). */
export type ApprovalAnswer = { go: true } | { go: false; reason?: string };

/** How a question kept by the host stopped waiting: his word came, or it was taken down because its run stopped or ended first. */
export type ApprovalSettled = { answered: ApprovalAnswer } | { takenDown: "stopped" | "ended" };

/** Without it, every lane is Auto, and `external` too (Appendix D.1: "Write permission, each lane: Auto"). */
export interface ApprovalsPort {
  /** The user's setting in this chat for a lane, or, asked with `external`, for the tools of the external tier. Asked once per call, as the call first comes to the gate: the call keeps it while it waits. */
  permission(scope: RunScope, lane: string): Promise<LanePermission>;
  /**
   * A call on a lane set to Confirm waits for the user's word. Where the host puts no question to him (work of no chat,
   * a call that would only answer that it does nothing here), it answers itself: that answer stands, and the question is
   * neither kept, shown, told again nor settled. Otherwise it keeps the question by its id, shows it, and resolves
   * undefined once it is kept; his word then comes through `ApprovalsApi.answer`. A question is told once in a
   * process: after a restart it is told again with the same id, and the host keeps the one question and resolves
   * undefined.
   */
  asked(scope: RunScope, ask: ApprovalAsk): Promise<ApprovalAnswer | undefined>;
  /** A question the host kept no longer waits: answered with his word, or taken down where its call ended any other way. Told once; never of a question the host answered itself. */
  settled(scope: RunScope, id: string, how: ApprovalSettled): Promise<void>;
}
