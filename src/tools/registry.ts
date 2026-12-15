// The tool registry (§6.8, §13.1): RPH's own tools and the host's, by name. An agent holds exactly
// the tools its definition lists; a name nobody registered is left out and reported, never an error.
// A lead's session holds the list it opened with (`opened`): RPH, not the host, holds what its
// requests carry, so a tool the host withdraws mid-session stays declared and answers that it is gone.
// An agent whose definition has its own wording of a tool (`<tools>/<definition>/<name>.md`) holds
// that tool as its own file describes it (`worded`); an agent holds a tool without the arguments the
// file of it that it reads leaves out (`leaves_out:`), and what such a file names that cannot be left
// out is a problem of the file (`leavingOutProblems`).
import type { HostTool, JsonObject, JsonSchema, LayerLevel, Switchable, ToolTier } from "../contract";
import type { Guidance, Problem, PromptPart } from "../files/api";
import { namesNothing } from "../files/folder";
import { problemAt } from "../files/header";
import type { LoopTool, LoopToolResult } from "../loop/types";
import { leftOutOf, type OwnTool, type ToolText, toolTextOf, withDoorArguments, withoutLeftOut } from "./kit";

/** A tool as an agent holds it, with what the user's permissions are judged by. */
export interface HeldTool extends LoopTool {
  family: string;
  tier: ToolTier;
  lane?: string;
  /** The `permissions.yml` right key gating this tool (`HostTool.right`). */
  right?: string;
  /** Only a registered host implementation can opt into a restricted record right. */
  rightStates?: HostTool["rightStates"];
  /** RPH's own, the host's, or his own from a manifest (`.tools/<name>.json`). */
  from: "rph" | "host" | "owner";
  /** For a tool that runs a command or calls out (an MCP server's tool, a command tool, an HTTP tool): what it runs or calls, which the host's switches must have on. */
  switchable?: Switchable;
  /**
   * The names it bore before that no tool of the run bears now (an MCP server's tool named in the
   * former form): an agent's entry, a tool's file, a rule's glob or a file's `leaves_out:` under one of
   * them is its. A name that is a tool's own stands for that tool alone.
   */
  formerly?: readonly string[];
  /** For a host's tool of the write tier that gives them: the lanes a call writes to (`HostTool.lanes`). */
  lanes?: HostTool["lanes"];
  /** Code mode's (`OwnTool.listing`): how much of the declarations scripts can call its holder's opening lists. */
  listing?: OwnTool["listing"];
  /** One of RPH's own whose text is rendered with fields for the agent that reads it (`OwnTool.fieldsFor`). */
  fieldsFor?: OwnTool["fieldsFor"];
}

/**
 * One of his own tools as the harness gives it to a registry: the host's contract's tool, with the
 * names it bore before (an MCP server's tool, by the former naming of its own name; a waiting server's
 * stand-in, by the server's name). The harness's own; never the host's.
 */
export interface OwnerTool extends HostTool {
  formerly?: readonly string[];
}

export interface Held {
  /** The tools, in the order the definition lists them. */
  tools: HeldTool[];
  /** Names the definition lists that no tool answers to. */
  missing: string[];
}

/** What a call of a host's or an owner's tool that says nothing of running beside others names: the one thing all such calls share. */
const hostsOwn = (): readonly string[] => ["host"];

// A plain registration must never shadow a protected one (or take its place
// through an owner alias). Keep ordinary collisions on the existing precedence.
function blockedRegistrations(host: readonly HostTool[]): Set<string> {
  const seen = new Map<string, boolean>();
  const blocked = new Set<string>();
  for (const { name, admission } of host) {
    if (seen.has(name) && (seen.get(name) || admission !== undefined)) blocked.add(name);
    seen.set(name, admission !== undefined);
    if (admission === undefined) continue;
    const actions = admission?.actions;
    if (!Array.isArray(actions) || !actions.length || new Set(actions).size !== actions.length ||
      [...actions].some((action) => typeof action !== "string" || !action.trim()) ||
      (admission.recovery !== "receipt" && admission.recovery !== "reconcile")) blocked.add(name);
  }
  return blocked;
}

// The gate also compares the live port. Guard the original object against
// in-place replacement between registration and dispatch, including nested calls.
function registeredRun(tool: HostTool, policy: HostTool["admission"]): HostTool["run"] {
  const { run, lanes } = tool;
  return (args, ctx) => {
    const current = tool.admission;
    if (policy === undefined && current === undefined) return tool.run(args, ctx);
    if (!policy || !ctx.admission || tool.run !== run || tool.lanes !== lanes || current?.recovery !== policy.recovery ||
      !Array.isArray(current.actions) || current.actions.length !== policy.actions.length ||
      policy.actions.some((action, i) => action !== current.actions[i])) {
      return Promise.reject(new Error("forbidden"));
    }
    return run.call(tool, args, ctx);
  };
}

export class Registry {
  readonly #tools = new Map<string, HeldTool>();
  /** Each name a tool bore before that no tool bears now, and the tool. */
  readonly #former = new Map<string, HeldTool>();
  /** Names left out by precedence or an invalid or ambiguous host policy. */
  readonly shadowed: string[] = [];

  /**
   * RPH's own tools, the host's, and his own from manifests (C3), in that order; a later one of a name
   * already taken is left out. A reading tool holds the arguments the harness adds
   * (`withDoorArguments`): `into` only where the run has shared windows to put an answer in (`windows`).
   * A name that is no tool's own, and is one a tool of his bore before (`OwnerTool.formerly`), finds
   * that tool; a name that is a tool's own stands for that tool alone.
   */
  constructor(own: readonly OwnTool[], host: readonly HostTool[], owner: readonly OwnerTool[] = [], windows = true) {
    const blocked = blockedRegistrations(host);
    // A host's or an owner's tool that does not say it may run beside anything (`HostTool.parallel`) names one thing every such tool names, since the harness cannot know what they share: their calls take effect in their answer's order among themselves, and hold up none of the harness's own.
    // Each as it is declared to every agent of the run, before any agent's wording and what the harness adds (`LoopTool.general`).
    for (const tool of own) this.#tools.set(tool.name, withDoorArguments({ ...tool, from: "rph" as const, general: { description: tool.description, parameters: tool.parameters } }, windows));
    for (const [tools, from] of [
      [host, "host"],
      [owner, "owner"],
    ] as const) {
      for (const tool of tools) {
        // A host's tool never takes the name of one of RPH's own (Appendix A); one that does is left out, and so is one of his that takes a name already held.
        if (this.#tools.has(tool.name) || blocked.has(tool.name)) {
          this.shadowed.push(tool.name);
          continue;
        }
        const rightStates = from === "host" && Array.isArray(tool.rightStates) ? Object.freeze([...tool.rightStates]) : undefined;
        // The policy travels on the executable tool, never its declaration.
        // Capture the actor with it so a later replacement cannot use its grant.
        const policy = from === "host" ? tool.admission : undefined;
        const admission = policy === undefined ? undefined : Object.freeze({
          actions: Object.freeze([...policy.actions]),
          recovery: policy.recovery,
        });
        this.#tools.set(tool.name, withDoorArguments({
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters,
          general: { description: tool.description, parameters: tool.parameters },
          ...(admission !== undefined ? { admission } : {}),
          run: from === "host" ? registeredRun(tool, admission) : (args, { admission: _private, ...ctx }) => tool.run(args, ctx),
          family: tool.family,
          tier: tool.tier,
          ...(tool.lane !== undefined ? { lane: tool.lane } : {}),
          ...(tool.right !== undefined ? { right: tool.right } : {}),
          ...(rightStates !== undefined ? { rightStates } : {}),
          ...(tool.switchable !== undefined ? { switchable: tool.switchable } : {}),
          ...(tool.reading === true ? { reading: true as const } : {}),
          ...(tool.parallel === true ? {} : { touches: hostsOwn }),
          ...(tool.lanes !== undefined ? { lanes: tool.lanes.bind(tool) } : {}),
          ...(tool.dataSchema !== undefined ? { dataSchema: tool.dataSchema } : {}),
          ...(tool.replay === "safe" ? { replay: "safe" as const } : {}),
          from,
        }, windows));
      }
    }
    for (const given of owner) {
      const tool = this.#tools.get(given.name);
      if (tool === undefined || tool.from !== "owner" || given.formerly === undefined) continue;
      const formerly = given.formerly.filter((was) => !blocked.has(was) && !this.#tools.has(was) && !this.#former.has(was));
      if (formerly.length === 0) continue;
      tool.formerly = formerly;
      for (const was of formerly) this.#former.set(was, tool);
    }
  }

  /** The tool a name finds: the tool whose own name it is, else the one that bore it before. */
  #named(name: string): HeldTool | undefined {
    return this.#tools.get(name) ?? this.#former.get(name);
  }

  /** The names a tool bore before that no tool bears now. */
  formerly(name: string): readonly string[] {
    return this.#tools.get(name)?.formerly ?? [];
  }

  /** Whether a tool answers to the name, or to the name it moved to. */
  has(name: string): boolean {
    return this.#named(name) !== undefined;
  }

  /** Every tool registered, RPH's own first: everything an agent may reach by searching (§6.8). */
  all(): HeldTool[] {
    return [...this.#tools.values()];
  }

  /** The tools an agent whose definition lists `names` holds, each once, a name that moved finding the tool by its name now. */
  hold(names: readonly string[]): Held {
    const tools: HeldTool[] = [];
    const missing: string[] = [];
    const held = new Set<string>();
    for (const name of new Set(names)) {
      const tool = this.#named(name);
      if (tool === undefined) missing.push(name);
      else if (!held.has(tool.name)) {
        held.add(tool.name);
        tools.push(tool);
      }
    }
    return { tools, missing };
  }

  /**
   * The tools a session declared as it opened (§6.8), in that order, each as declared then whatever
   * the registry holds now, with the arguments it was declared without (`leftOut`) dropped from a
   * call that sends them. One the host no longer offers (withdrawn, or its file switched off)
   * answers with `withdrawn` and runs nothing; `withdrawn` names them. A name the session never
   * declared stays out, as it was at the opening.
   */
  opened(names: readonly string[], declared: Readonly<Record<string, { description: string; parameters: JsonSchema; leftOut?: readonly string[] }>>, withdrawn: (name: string) => Promise<LoopToolResult>): { tools: HeldTool[]; withdrawn: string[] } {
    const tools: HeldTool[] = [];
    const gone: string[] = [];
    for (const name of new Set(names)) {
      const as = Object.hasOwn(declared, name) ? declared[name] : undefined;
      if (as === undefined) continue;
      // One declared under a name that moved since is the tool it moved to, still under the name the session declared.
      const now = this.#named(name);
      if (now !== undefined) {
        tools.push({ ...now, name, description: as.description, parameters: as.parameters, ...(as.leftOut !== undefined && as.leftOut.length > 0 ? { leftOut: [...as.leftOut] } : {}) });
        continue;
      }
      gone.push(name);
      tools.push({ name, description: as.description, parameters: as.parameters, run: () => withdrawn(name), family: "withdrawn", tier: "read", from: "host" });
    }
    return { tools, withdrawn: gone };
  }
}

/**
 * The tools an agent holds, as its definition words them: `guidance` read as that definition
 * (`Guidance.as`). A tool its definition has its own file of (`<tools>/<definition>/<name>.md`) is
 * declared with that file's description, and each argument the file's `arguments:` describes with
 * that description; RPH's tools and the host's alike. An argument the harness added to a reading
 * tool (`whole`, `into`) the file does not describe is described by its line of the tool notices it
 * reads (`whole_argument`, `into_argument`). The file in force for it, its own or the general one,
 * leaves out of its schema the arguments its `leaves_out:` names (`withoutLeftOut`). Its name, the
 * rest of its schema and how it runs stay as they are; every other tool is as the registry holds it.
 */
/** A tool's file: under its own name, else under a name it bore before that no tool bears now, the last it bore first. */
async function toolFile(tool: Pick<HeldTool, "name" | "formerly">, guidance: Guidance): Promise<PromptPart | undefined> {
  for (const name of [tool.name, ...(tool.formerly ?? [])]) {
    const file = await guidance.tool(name);
    if (file !== undefined) return file;
  }
  return undefined;
}

/** `tool` described as `text` says, for an agent whose model loads found tools as for any other (its own words for that are given up). */
function rewritten(tool: HeldTool, text: ToolText): HeldTool {
  const { describedWith: _given, ...rest } = tool;
  return { ...rest, description: text.description, ...(text.describedWith !== undefined ? { describedWith: text.describedWith } : {}) };
}

export async function worded(tools: readonly HeldTool[], guidance: Guidance): Promise<HeldTool[]> {
  const notices = tools.some((tool) => (tool.added ?? []).length > 0) ? await guidance.part("tool-notices") : undefined;
  const argumentWords = (name: string): string | undefined => (notices?.format === "lines" ? notices.line(`${name}_argument`) : undefined);
  return Promise.all(
    tools.map(async (tool) => {
      const file = await toolFile(tool, guidance);
      const leaves = file?.format === "template" ? file.leavesOut?.names : undefined;
      const text = file?.of === undefined ? undefined : toolTextOf(file, (await tool.fieldsFor?.(guidance)) ?? {});
      const added = tool.added ?? [];
      if (text === undefined && added.length === 0) return withoutLeftOut(tool, leaves);
      const properties = tool.parameters["properties"];
      if (typeof properties !== "object" || properties === null || Array.isArray(properties)) return text === undefined ? withoutLeftOut(tool, leaves) : rewritten(tool, text);
      const described: JsonObject = {};
      for (const [name, schema] of Object.entries(properties)) {
        const said = text?.arguments[name] ?? (added.includes(name) ? argumentWords(name) : undefined);
        described[name] = said !== undefined && typeof schema === "object" && schema !== null && !Array.isArray(schema) ? { ...schema, description: said } : schema;
      }
      const parameters: JsonSchema = { ...tool.parameters, properties: described };
      return withoutLeftOut({ ...(text !== undefined ? rewritten(tool, text) : tool), parameters }, leaves);
    }),
  );
}

/**
 * What is wrong with the tool files that leave arguments out (`Guidance.leavingOut`), against the
 * tools they are of: each name in `leaves_out:` that is no argument of its tool, and each its tool
 * requires, which is handed all the same. A file of a tool not among `tools` is not judged.
 */
export function leavingOutProblems(files: readonly { tool: string; part: PromptPart }[], tools: readonly (Pick<LoopTool, "name" | "parameters"> & Pick<HeldTool, "formerly">)[]): Problem[] {
  // A file under a name a tool bore before that no tool bears now is that tool's; a tool's own name stands for it alone.
  const byName = new Map(tools.flatMap((tool) => (tool.formerly ?? []).map((was): [string, typeof tool] => [was, tool])));
  for (const tool of tools) byName.set(tool.name, tool);
  return files.flatMap(({ tool: name, part }) => {
    const tool = byName.get(name);
    const named = part.leavesOut?.names ?? [];
    if (tool === undefined) return [];
    const can = new Set(leftOutOf(tool.parameters, named));
    const properties = tool.parameters["properties"];
    const at = { path: part.source.path, level: part.source.level };
    return named.flatMap((argument) => {
      if (can.has(argument)) return [];
      const has = typeof properties === "object" && properties !== null && !Array.isArray(properties) && Object.hasOwn(properties, argument);
      return [problemAt(at, part.leavesOut?.line, has ? `\`leaves_out:\` names ${argument}, which ${name} must be given, so an agent that reads this file is handed it all the same.` : `\`leaves_out:\` names ${argument}, and ${name} takes no argument of that name, so it leaves nothing out there.`)];
    });
  });
}

/**
 * Each tool and family of tools an agent's `tools.yml` names that no tool a run is given is, or
 * belongs to (`Guidance.toolsNamed`): the key names nothing, and is left out (`4.01-definitions.md`,
 * section 7), as a tool nobody registered is.
 */
export function namedToolsProblems(named: readonly { name: string; what: "tool" | "family"; mapping: string; path: string; level: LayerLevel; line?: number }[], tools: readonly Pick<HeldTool, "name" | "family" | "formerly">[]): Problem[] {
  // A name a tool bore before that no tool bears now names that tool.
  const names = new Set(tools.flatMap((tool) => [tool.name, ...(tool.formerly ?? [])]));
  const families = new Set(tools.map((tool) => tool.family));
  return named.flatMap((one) => ((one.what === "tool" ? names : families).has(one.name) ? [] : [problemAt({ path: one.path, level: one.level }, one.line, namesNothing(one.mapping, one.name, one.what === "tool" ? "tool" : "family of tools"))]));
}
