// The host's own tools (for RPE: state, story and cast, and the engine's searchable tools, §6.8).
// An agent's definition lists the ones it holds fixed; the rest are reached through RPH's
// `tool_search` and `tool_use`. Each does one neutral thing when asked and reports what it did.

import type { AgentRef, RunScope } from "./common";
import type { ActionId, Fence } from "./contracts";
import type { Basis, EffectIntent, Id, Receipt, Ref, SourceMaterial, TrustedRunScope } from "./evidence";
import type { WorkRef } from "./work";
import type { JsonSchema, JsonValue } from "./json";
import type { Switchable } from "./switches";
import type { CallPermission } from "./trace";

/**
 * What a tool may touch, which is what the user's permissions are decided by (§16): `read` changes
 * nothing; `write` changes what the host keeps; `external` acts outside the host (web, HTTP and MCP
 * tools).
 */
export type ToolTier = "read" | "write" | "external";

/** A piece of what a tool gives the model: text, or a picture (base64, with its type). */
export type ToolContent = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

/** A tool's answer. It is clean when it has no `error` and no `reports`, as the trace records it. */
export interface ToolResult {
  /** Host-only evidence, never forwarded as content, details or arguments. */
  sources?: SourceMaterial[];
  receipts?: Receipt[];
  /** What the model is shown, in order. Every write's answer says what changed and how it now stands (§6.8). */
  content: ToolContent[];
  /** The call failed; `content` says how, in words that tell the model what it can do next. */
  error?: true;
  /**
   * What the call reports beyond doing what it was asked (a sum that does not balance, an operation
   * that no longer applies, §6.7): one line each, which RPH shows the model after `content`.
   */
  reports?: string[];
  /** Neutral marks a rule's condition can name (§10.5: a write with no source comes back marked `unsourced`). */
  marks?: string[];
  /** Data for the live view and the Turn page, never sent to the model. */
  details?: JsonValue;
  /**
   * For a tool that gives a `dataSchema`: what its words say, as a value, for a program that calls the
   * tool (a script of code mode), which reads it in place of the words. Never sent to the model, and
   * nothing the harness does to the words (the door, a cut, a rule's note, `into`) touches it. One that
   * does not fit the schema is dropped: a model's call loses only the value (the log says so once for the
   * tool), a program's call fails. An answer marked `error` may leave it out.
   */
  data?: JsonValue;
  /**
   * The path, as agents see the files, of the file that holds this answer whole (plan 3.2 §5.3). RPH
   * sets it for the answers it keeps itself: a read's, saved in the turn's `queries/`, and one cut to
   * fit, kept in `cache/results/`. A host's tool may set it for an answer it kept in a file of its
   * own: RPH then keeps no second copy, and names that file wherever it says where the whole is.
   * What a session carries of the answer into later turns names it too. Never sent to the model.
   */
  kept?: string;
  /**
   * RPH cut this answer to fit and could not keep its whole anywhere (it says so beside it): what is
   * carried of it is the cut, and no file holds it whole. RPH's alone to set: a tool's own answer
   * that carries it is taken without it. Never sent to the model.
   */
  notKept?: true;
}

/** A text a reader is handed, by the name it is told it under (an entry's id, a stretch of the chat, a file's path, a record's name). */
export interface ReaderSource {
  material?: SourceMaterial;
  name: string;
  text: string;
}

/** §5.recovery. Persisted with the Pi tool checkpoint and propagated through nested calls. */
export interface ToolAdmission {
  readonly scope: TrustedRunScope;
  readonly invocation: Id;
  readonly parent?: Id;
  readonly work: WorkRef;
  readonly basis: Basis;
  readonly op: Id;
  readonly intents: readonly EffectIntent[];
  readonly approvals: readonly Ref[];
  readonly fences: readonly Fence[];
}

/** What a tool's call runs with. */
export interface ToolCtx {
  /** Supplied by the harness only, never by the call's JSON. Required for protected effects. */
  readonly admission?: ToolAdmission;
  /** Where the call happens: a chat's, or a job's of no chat (C-23), where a tool that needs a chat says it has none. */
  scope: RunScope;
  /** The agent that called it. */
  agent: AgentRef;
  /** The run the call is part of: the turn's, a job's or a talk's. */
  run: string;
  /** The model's id for the call. */
  callId: string;
  /** Ends the call: the turn was stopped or a limit was reached. A tool stops its work when it fires. */
  signal: AbortSignal;
  /** Shows part of the answer while the call runs, in the live view. Calls after the tool has answered are ignored. */
  onUpdate(partial: ToolResult): void;
  /**
   * Hands a reader the caller's question with what the tool read (plan 3.2 §7.4). The sources, each
   * whole under its name, are read by an agent of the definition the user's `tools.reader` names,
   * which answers once, leaves no handle, and reads as the caller reads (the character it plays, it
   * plays). A tool that takes a question reads what it would have answered with, hands that here,
   * and returns what comes back: the reader's answer under a line that says who answered, or the
   * line that says why nobody did (no such definition in force, more than its model has room for,
   * a limit, a stop), marked `error`. Nothing of the sources reaches the caller's window. Absent
   * where the caller can ask no reader: it is one itself, or the run makes no agents.
   */
  reader?(question: string, sources: readonly ReaderSource[]): Promise<ToolResult>;
  /** For a tool that gives `lanes`: each lane's permission, by lane, the user's word among them where he was asked. */
  permissions?: Readonly<Record<string, CallPermission>>;
  /** The name of the shared window whose line woke this piece of work, where one did; absent otherwise. */
  wakingWindow?: string;
  /** For a tool that declares `right`: the caller's resolved state of that right in `permissions.yml` (e.g. `"yes"`, `"merge"`, `"own"`, `"perceive"`, `"write"`, `"lent"`, `"own-table"`). */
  right?: string;
}

/** One lane a call of a tool writes to, and what of the call the user is shown for it. */
export interface CallLane {
  lane: string;
  args: JsonValue;
}

/**
 * One of the host's tools, called with its own arguments alone. A tool reached through `tool_use` is
 * checked, permitted, ruled on, hooked and traced under its own name (§6.8).
 */
export interface HostTool {
  /** Trusted registration metadata. A missing policy never exempts a protected operation. */
  admission?: { actions: readonly ActionId[]; recovery: "receipt" | "reconcile" };
  /**
   * Unique among the host's tools, and not the name of one of RPH's base tools (Y18). Letters,
   * digits, `_` and `-`, at most 64 long: a name every provider takes.
   */
  name: string;
  /** The family it belongs to, as the `.tools/` guides group them (§5.4). */
  family: string;
  tier: ToolTier;
  /**
   * For a tool that writes: the lane it writes to, so the user's Auto / Confirm / Never for that
   * lane applies (§6.8). Never `external`: that name is the setting of every tool of the external
   * tier, which is under it whatever lane it names.
   */
  lane?: string;
  /**
   * The right in `permissions.yml` that gates this tool (`4.01-definitions.md`, section 5): e.g.
   * `"records.world"`, `"records.story"`, `"records.cast"`, `"speak"`, `"start"`, `"windows.reply"`,
   * `"reply.mend"`, `"reply.release"`, `"sessions"`, `"sessions.read"`, `"draw"`. When closed to an
   * agent's scenario, the tool is omitted from its fixed declaration, hidden from `tool_search`, and
   * refused by `tool_use`; when open, its resolved state is handed to `run` on `ToolCtx.right`.
   */
  right?: string;
  /**
   * Restricted states this host implementation enforces. Only `"merge"` on `"records.world"`
   * needs this opt-in. Under that state, `run` must reject any call containing a non-merge
   * operation before making changes. Existing grants, including `"yes"`, are unaffected.
   */
  rightStates?: readonly string[];
  /**
   * Its answer is something it read (a record, an entry, a search's hits), not the report of what it
   * did. RPH adds two arguments to its schema and takes them out before it runs: `whole`, for the
   * whole answer past the door (`results.doorTokens`), and `into`, a window of the caller's own to put
   * the answer in, in place of the caller's context. A tool that takes either already keeps its own.
   */
  reading?: true;
  /**
   * It may run beside the other calls of its answer: what it does touches nothing another call of
   * the answer reads or changes (it only reads, or each call changes a thing of its own). None: the
   * host's tools without it keep the answer's order among themselves (each waits for the earlier ones
   * of its answer to end), so that what two of them do to the same thing happens in that order; RPH's
   * own tools run beside them.
   */
  parallel?: true;
  /**
   * For a tool of the write tier whose one call may write to several lanes: the lanes a call writes to, each with what
   * of its arguments writes there, read before the call runs (it may read what the host keeps; it changes nothing).
   * Asked once per call; each lane at most once (one named twice is the tool's fault: the call is answered as failed and
   * never runs). Each lane's setting, and the user's word on a lane set to Confirm, reach the tool on
   * `ToolCtx.permissions`; nothing refuses the call, and a lane set to Never or declined is the tool's to hold back,
   * saying which and why. Empty: the call writes to no lane and runs. Absent: the tool's own `lane` is asked, and Never
   * or a decline refuses the call, as ever. A tool of the external tier is asked under `external`, whatever it gives here.
   */
  lanes?(args: JsonValue, ctx: ToolCtx): Promise<readonly CallLane[]>;
  /**
   * What it does and what it takes (§6.8): the body of the host's editable file for it (§5.4
   * "Tools") and nothing else. When an agent uses a tool is said by its definition and the guides,
   * never by a description.
   */
  description: string;
  /** Its arguments, as an object schema. */
  parameters: JsonSchema;
  /** The schema of the `data` every answer of it not marked `error` gives (`ToolResult.data`). None: it gives none, and a program that calls it reads its words. */
  dataSchema?: JsonSchema;
  /**
   * It only reads: a call of it a restart cut off may simply run again, and a second run changes
   * nothing anyone keeps. None: such a call is answered as cut off, and never runs again.
   */
  replay?: "safe";
  /**
   * For a tool that runs a command or calls out (an MCP server's tool, a command tool, an HTTP
   * tool): what it runs or calls. It is found, and run, only while the host's switches say that
   * thing is on (§16); RPH asks before every call, so a tool pinned in a definition's list waits too.
   */
  switchable?: Switchable;
  /**
   * Runs it. A thrown error is answered to the model as a failed call, in the words of the `failed`
   * line of `.prompts/tool-notices.md`; the error's own message goes to the trace (the call's
   * details), never to a model. A tool whose failure the model should be told why returns a result
   * marked `error` in words from its own files.
   */
  run(args: JsonValue, ctx: ToolCtx): Promise<ToolResult>;
}

export interface ToolsPort {
  /**
   * The host's tools for this scope, as it offers them now. RPH holds what a session's requests
   * carry (§6.8: "the list itself never changes in a session"): a lead's tools stay declared as its
   * session opened them, so the cached front of every prompt holds, and a tool the host no longer
   * offers is answered as withdrawn when it is called. The next session's list leaves it out.
   */
  all(scope: RunScope): Promise<HostTool[]>;
  /**
   * The name of every tool the host gives some run, whatever the run: those it gives only a run of
   * a chat as well as those it gives every run. A name an agent's definition lists that this run's
   * `all` leaves out, but that is here (or is one of RPH's own tools), is a tool this kind of run is
   * not given: the agent holds the rest, as always, and nothing is warned (the log has it at debug).
   * A name neither here nor RPH's is registered by nobody, a misspelt name in a definition, and is
   * warned. Absent: every name `all` leaves out that is not RPH's own is warned so.
   */
  known?(): Promise<string[]>;
}
