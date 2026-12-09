// What a host gives RPH: its environment (Appendix A). RPE is one host; the folder host is another.
//
// The contract carries means and facts. It has no call by which a host makes an agent do a step of
// a turn, and none by which RPH asks a host whether an agent may take one, but `approvals`: the
// user's own word on a write to a lane set to Confirm.

import type { ApprovalsPort } from "./approvals";
import type { ChatPort } from "./chat";
import type { AgentRef, Clock, Log, Scope } from "./common";
import type { TurnEvents } from "./events";
import type { FactsPort } from "./facts";
import type { FilesPort } from "./files";
import type { JsonObject } from "./json";
import type { LorePort } from "./lore";
import type { ModelsPort } from "./models";
import type { PromptPort } from "./prompt";
import type { StorePort } from "./store";
import type { Searcher, StoresPort, WebSearchPort } from "./stores";
import type { SwitchesPort } from "./switches";
import type { ToolsPort } from "./tools";
import type { TracePort } from "./trace";
import type { TelemetryContext } from "@earendil-works/pi-telemetry";

/** Pi's telemetry context (`@earendil-works/pi-telemetry`): the host's own, given at the opening (`Environment.telemetry`). */
export type { TelemetryContext, TelemetryStore } from "@earendil-works/pi-telemetry";

export interface Environment {
  /** The host's name (`rpe`, `folder`), in traces and logs. */
  readonly id: string;
  /** The host's version, in traces and logs. */
  readonly version: string;
  /** The jailed file tree, in its three kinds; where guidance is loaded from (§5). */
  files: FilesPort;
  /** History: read, search; hidden and summarized messages marked. */
  chat: ChatPort;
  /** Entries from every source the host has: read, search, what activated. */
  lore: LorePort;
  /** The raw layout of each assembled prompt; where prompt maps are kept. RPH finds the slices, inside `answer()`. */
  prompt: PromptPort;
  /** Databanks, the chat application's memory, summaries. */
  stores?: StoresPort;
  /** The host's own tools. */
  tools: ToolsPort;
  /** What `gap_check` searches besides chat and lore; none is a fine answer. */
  searchers: Searcher[];
  /** The web searcher `web_search` goes through; `web_search` is held without it too, and answers that it is off until one is on. */
  web?: WebSearchPort;
  /** Named facts of the moment that rules may test and the briefing may show. */
  facts: FactsPort;
  /** Where the model layer's connections and secrets are kept. */
  models: ModelsPort;
  /** Small durable state: jobs, approvals, token counts. */
  store: StorePort;
  /** Everything RPH does, as events. */
  trace: TracePort;
  /** RPH tells the host what happened. */
  events: TurnEvents;
  /** The user's Auto / Confirm / Never per lane, and the user's answer when it is Confirm. Without it, every lane is Auto. */
  approvals?: ApprovalsPort;
  /** Whether each thing that runs a command or calls out is switched on from the host's own command line (§16). Without it, every such thing is off. */
  switches?: SwitchesPort;
  /** What a person calls an agent, in the lines a person reads. Without it, an agent is named by its definition's name. */
  names?: NamesPort;
  /**
   * Where each root session's database is kept (build 2): with it, RPH runs its agents on pi durable,
   * each run stored as it goes and going on after RPH starts again. Without it, every agent runs on a
   * seat in memory, and each session is kept in its file alone.
   */
  durable?: DurablePort;
  /**
   * The host's own setting keys, as its `SettingDef.key` writes them (`turn.passConnection`), read from
   * the same config files as RPH's. A host's keys share groups with RPH's, so RPH, which logs each key
   * in a section of its own that names none of its settings, passes these over. Without it, every key
   * in RPH's sections that is not RPH's is logged.
   */
  readonly settingKeys?: readonly string[];
  /**
   * The host's own telemetry, Pi's context: every seat opens Pi with a context of the harness's own
   * over it, on which the harness's own spans (`rph.run` for each run, `rph.agent` for each run of an
   * agent's work, `rph.call` for a call of no run, ids alone) are made too,
   * Pi's traces of each agent's work linked to them and every model call a span of pi-ai's beneath,
   * with its tokens and cost and no text of anything: only what Pi's schemas and the harness's declare
   * reaches it, a failure as its code and its kind in the harness's terms, and no work waits on it (a
   * throw, a rejection or a silence of its loses that record alone). Without it, the harness keeps the same in a file
   * beside each database (`<database>.telemetry`, `telemetry.keepDays`), read by `Harness.telemetry`,
   * and for a seat in memory in memory while it is open.
   */
  telemetry?: TelemetryContext;
  clock: Clock;
  log: Log;
}

/**
 * The place of a root session's database (build 2's design, §3): a scene's session, a talk thread, or
 * a job started outside a turn. It holds that session's conversation and everything owned beneath it,
 * the sub-agents, instances, forks and jobs its turns start among them, so a prune of the session's
 * folder takes it whole.
 */
export interface DurablePort {
  /** The absolute path of the database of root session `session` of `user` (in `chat`, or of no chat), inside that session's own folder; its folder need not exist. */
  file(owner: { user: string; chat?: string; session: string }): Promise<string>;
  /** Every database is opened to read alone (a host that only looks, such as a command line beside a running app): nothing is made or written, and one another process has open is refused with `seat_held`. A database an earlier build wrote is read only after a writer has opened it once: until then it is refused with `seat_behind`. */
  readOnly?: true;
}

/**
 * What a person calls an agent (§10.7): the fields that name it in the lines a person reads, the progress lines among them, as the
 * host names it in its own (its thinking block's headings, its pages). `nth` is which of the turn's agents of its definition, playing
 * the same, it is, counted from 1 in the order they were first named; a line has it as its own field `nth` where it is above 1.
 */
export interface NamesPort {
  agent(scope: Scope, agent: AgentRef, nth: number): JsonObject;
  /**
   * What `plays`, as an agent wrote it (a name or an id), names: a character or a group the host
   * keeps, its id and its name; none where the host knows none. `definition`, where the call names
   * one, is the definition that would play it, so a group named as a person is named is not taken
   * for that person. A standing session of a definition that plays one is keyed by the id. Without
   * it, no call that names `plays` reaches a standing session: it starts a one-off agent.
   */
  played?(scope: Scope, plays: string, definition?: string): Promise<{ id: string; name: string } | undefined>;
  /**
   * The names the host holds for `definition` that are nearest to `name`, a name `played` found
   * nobody for, nearest first. Asked only then; its names go into the answer to whoever named
   * nobody. Without it, that answer carries no names.
   */
  near?(scope: Scope, definition: string, name: string): Promise<string[]>;
}
