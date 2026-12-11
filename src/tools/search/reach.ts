// What tool search works over (§6.8): every tool an agent may reach as the registry holds them,
// what the agent's definition says of them (its fixed list, and the families it keeps out of its
// reach), the host's switches (§16), and a call of a found tool run as itself through the gate.
// The harness gives these (`ToolReach`); tool search only works out where each tool stands for the
// agent that asks.
import { CODEMODE_TOOL_NAME } from "@earendil-works/pi-durable/codemode";
import type { AgentRef, JsonValue, Switchable, SwitchesPort, SwitchState, ToolCtx } from "../../contract";
import type { ToolStates } from "../../files/api";
import type { LoopTool, LoopToolResult } from "../../loop/types";

/** The two tools tool search is made of. Neither is ever found by a search or carried by `tool_use`. */
export const TOOL_SEARCH = "tool_search";
export const TOOL_USE = "tool_use";

/** Tools no search reaches: the carriers themselves, and code mode, whose script runs only as its model's own call (a script's calls are nested under that call). */
const UNFOUND: ReadonlySet<string> = new Set([TOOL_SEARCH, TOOL_USE, CODEMODE_TOOL_NAME]);

/** A tool as tool search reads it: the registry's, with its family. */
export interface ReachableTool extends LoopTool {
  family: string;
  /** Optional `permissions.yml` right key gating this tool. */
  right?: string;
  /**
   * For a tool that runs a command or calls out (an MCP server's tool, a command tool, an HTTP
   * tool): what it runs or calls. It is found and called only while the host's switches say it
   * is on.
   */
  switchable?: Switchable;
}

/** What one agent may reach, as the registry and its definition give it. */
export interface AgentReach {
  /** Every tool the registry holds: RPH's own and the host's. */
  tools: readonly ReachableTool[];
  /** The tools its requests carry, by name: its definition's list, with any searchable tool it pins. */
  fixed: readonly string[];
  /** Families its definition keeps out of its reach. A tool of one that its fixed list names is still held. */
  outOfReach: readonly string[];
  /** Where each tool stands where its definition says more than `outOfReach` can (`tools.yml`: a tool of its own off or within reach, a family within reach, `tools."*"`); in its place where given. */
  states?: ToolStates;
  /** Optional right-gate predicate (`4.01-definitions.md`, section 5): returns false when the tool's declared `right` is closed to the caller, hiding it from `tool_search` and refusing `tool_use`. */
  canUse?: (tool: ReachableTool) => boolean;
}

/**
 * Where a tool stands by a definition's states (`4.01-definitions.md`, section 2.1): section by
 * section, the more particular first, its own entry, else its family's, else `tools."*"`; nothing
 * set, within reach.
 */
export function toolState(states: ToolStates, tool: { name: string; family: string; formerly?: readonly string[] }): "held" | "reach" | "off" {
  // Its own entry is under its name, else under a name it bore before that no tool bears now (`HeldTool.formerly`).
  const entry = (tools: ToolStates["sections"][number]["tools"]): "held" | "reach" | "off" | undefined => {
    for (const name of [tool.name, ...(tool.formerly ?? [])]) if (Object.hasOwn(tools, name)) return tools[name];
    return undefined;
  };
  for (const section of states.sections) {
    const own = entry(section.tools);
    if (own !== undefined) return own;
    const family = Object.hasOwn(section.families, tool.family) ? section.families[tool.family] : undefined;
    if (family !== undefined) return family === "out" ? "off" : "reach";
    if (section.every !== undefined) return section.every;
  }
  return "reach";
}

/** Whether a tool not in an agent's list is out of its reach: by its definition's states where it has them, else by the families it keeps out. */
function unreached(tool: { name: string; family: string; formerly?: readonly string[] }, outOfReach: ReadonlySet<string>, states: ToolStates | undefined): boolean {
  return states !== undefined ? toolState(states, tool) === "off" : outOfReach.has(tool.family);
}

/** What tool search needs of the harness: the registry's view for an agent, and the gate. */
export interface ToolReach {
  /** What the calling agent may reach. It does not change within a session (§6.8). */
  of(agent: AgentRef): Promise<AgentReach>;
  /**
   * Runs a tool an agent named in `tool_use`, its arguments already checked against its own
   * schema, as itself: permitted, ruled on, hooked, clipped and traced under its own name, as a
   * call of the fixed list is (§6.8, Appendix A). What it gives is the call's answer.
   */
  run(tool: ReachableTool, args: JsonValue, ctx: ToolCtx): Promise<LoopToolResult>;
}

/**
 * Whether a name an agent called, which is not in its own list, is within its reach through
 * `tool_use`: it holds both `tool_search` and `tool_use`, a tool answers to the name (`find`, the
 * registry), and that tool is not out of its reach (its family kept out, or by its definition's
 * states set off). A tool that runs a command or calls out is not counted (whether the host's
 * switches have it on is asked at its call, and its call by name is answered as before).
 */
export function reachableName(held: readonly { name: string }[], outOfReach: readonly string[], find: (name: string) => { name: string; family: string; right?: string; switchable?: Switchable } | undefined, states?: ToolStates, canUse?: (tool: { name: string; family: string; right?: string; switchable?: Switchable }) => boolean): (name: string) => boolean {
  const names = new Set(held.map((tool) => tool.name));
  if (!names.has(TOOL_SEARCH) || !names.has(TOOL_USE)) return () => false;
  const out = new Set(outOfReach);
  return (name) => {
    if (UNFOUND.has(name) || names.has(name)) return false;
    const tool = find(name);
    return tool !== undefined && tool.switchable === undefined && !unreached(tool, out, states) && (canUse === undefined || canUse(tool));
  };
}

/** Where a tool stands for one agent: in its fixed list, found by search, waiting to be switched on, or out of its reach. */
export type Standing = { at: "fixed" | "found"; tool: ReachableTool } | { at: "waiting"; tool: ReachableTool; thing: Switchable } | { at: "unreached" };

/** One agent's reach for one call, laid out for looking tools up; the host's switches are asked about each thing once. */
export class Reach {
  readonly #byName: ReadonlyMap<string, ReachableTool>;
  readonly #fixed: ReadonlySet<string>;
  readonly #outOfReach: ReadonlySet<string>;
  readonly #states: ToolStates | undefined;
  readonly #canUse: ((tool: ReachableTool) => boolean) | undefined;
  readonly #switches: SwitchesPort | undefined;
  /** The user whose agent's reach this is: the switches are his. */
  readonly #user: string;
  readonly #asked = new Map<string, Promise<SwitchState>>();

  constructor(reach: AgentReach, switches: SwitchesPort | undefined, user: string) {
    this.#byName = new Map(reach.tools.map((tool) => [tool.name, tool]));
    this.#fixed = new Set(reach.fixed);
    this.#outOfReach = new Set(reach.outOfReach);
    this.#states = reach.states;
    this.#canUse = reach.canUse;
    this.#switches = switches;
    this.#user = user;
  }

  /** Where the tool of that name stands; a name no tool answers to is out of reach. */
  named(name: string): Promise<Standing> {
    return this.standing(this.#byName.get(name));
  }

  async standing(tool: ReachableTool | undefined): Promise<Standing> {
    if (tool === undefined || UNFOUND.has(tool.name)) return { at: "unreached" };
    if (this.#canUse !== undefined && !this.#canUse(tool)) return { at: "unreached" };
    const fixed = this.#fixed.has(tool.name);
    if (!fixed && unreached(tool, this.#outOfReach, this.#states)) return { at: "unreached" };
    if (tool.switchable !== undefined) {
      const state = await this.#state(tool.switchable);
      if (state === "waiting") return { at: "waiting", tool, thing: tool.switchable };
      if (state !== "on") return { at: "unreached" };
    }
    return { at: fixed ? "fixed" : "found", tool };
  }

  #state(thing: Switchable): Promise<SwitchState> {
    // Without the host's registry, everything that runs a command or calls out is off (`Environment.switches`).
    if (this.#switches === undefined) return Promise.resolve("off");
    const key = JSON.stringify([thing.kind, thing.name, thing.target]);
    let state = this.#asked.get(key);
    if (state === undefined) {
      state = this.#switches.state(this.#user, thing);
      this.#asked.set(key, state);
    }
    return state;
  }
}
