// `tool_search` and `tool_use` (§6.8): an agent's way to every tool it may reach beyond its fixed
// list. `tool_search` finds them by words and says what each does and takes, and gives a tool's or
// a family's guide whole when asked for it by name (`guide`); `tool_use` calls one, which then runs
// as itself (`ToolReach.run`). On a model that takes tools added in the middle of a conversation
// (`toolChangesOf`), `tool_search` loads each tool it shows (`LoopToolResult.load`): from the
// agent's next call it is one of its own, declared where it was loaded, never in the opening. So
// the cached front of every prompt holds through a session either way. Their words are the lines of
// `.prompts/tool-search.md`.
import type { AgentRef, JsonValue, Switchable, SwitchesPort } from "../../contract";
import type { Guidance, PromptPart } from "../../files/api";
import { check } from "../../loop/check";
import { answer, argumentsOf, DATA, fieldsOf, invalidFields, type OwnTool, text, type ToolText, whole, withoutLeftOut, type Words } from "../kit";
import { piRank, type Rank } from "./rank";
import { type AgentReach, Reach, type ReachableTool, TOOL_SEARCH, TOOL_USE, type ToolReach } from "./reach";
import { takes } from "./takes";

/** The prompt part that holds every line these tools answer with (`.prompts/tool-search.md`). */
export const SEARCH_PART = "tool-search";

/** The family these two tools belong to, as the `.tools/` guides group tools. */
const FAMILY = "tools";

/** What tool search is made with. */
export interface ToolSearchDeps {
  /** What the registry and the gate give it. */
  reach: ToolReach;
  /** The host's switches; without them everything that runs a command or calls out is off. */
  switches?: SwitchesPort;
  /**
   * The guidance of the scope the tools serve: the lines they answer in, each family's guide
   * (`.tools/<family>.md`) and each tool's (`.tools/<tool>.guide.md`); and, read as the calling
   * agent's definition (`as`, the guidance itself where absent), the file of each tool that agent
   * reads, whose `leaves_out:` it is shown and called without.
   */
  guidance: Pick<Guidance, "part" | "tool"> & Partial<Pick<Guidance, "as">>;
  /**
   * The tool answers' lines (`.prompts/tool-notices.md`): a found tool's arguments that do not fit
   * are answered with the same line as a fixed tool's (`invalid`).
   */
  notices: Words;
  /** Characters of a tool's schema that the answer to a call that does not fit it shows whole (`tools.schemaShownChars`). */
  schemaShown: number;
  /** Each tool's file, by tool name. */
  texts: ReadonlyMap<string, ToolText>;
  /** The most tools one search gives when the agent names no limit (the user's `tools.search`). */
  hits: number;
  /** The most one call takes (the user's `tools.perCall`): a limit the agent names is held to it. */
  perCall: number;
  /** How the tools a search covers are ordered; `piRank` when absent. */
  rank?: Rank;
  /**
   * The families whose guide a search has given in the calling agent's session, kept where the
   * session is (its cache); absent: kept for as long as these tools are, which is the session of a
   * run that ends with them.
   */
  guidesGiven?: GuidesGiven;
}

/** The families whose guide a search gave in an agent's session: each guide is given once a session. */
export interface GuidesGiven {
  given(agent: AgentRef): Promise<ReadonlySet<string>>;
  add(agent: AgentRef, families: readonly string[]): Promise<void>;
}

/** Guides given, kept in memory by agent for as long as the tools are. */
function guidesInMemory(): GuidesGiven {
  const byAgent = new Map<string, Set<string>>();
  return {
    given: async (agent) => byAgent.get(agent.id) ?? new Set(),
    add: async (agent, families) => {
      const given = byAgent.get(agent.id) ?? new Set();
      for (const family of families) given.add(family);
      byAgent.set(agent.id, given);
    },
  };
}

/** The answers' lines as the guidance has them; a line the file does not have is no words. */
async function wordsOf(guidance: Pick<Guidance, "part">): Promise<Words> {
  const part = await guidance.part(SEARCH_PART);
  const lines = part?.format === "lines" ? part : undefined;
  return (name, fields) => lines?.line(name, fields);
}

/** What an agent may reach, each tool as that agent is handed it: without the arguments the file of it that the agent reads leaves out (`leaves_out:`). */
async function handedReach(deps: Pick<ToolSearchDeps, "reach" | "guidance">, agent: AgentRef): Promise<AgentReach> {
  const reach = await deps.reach.of(agent);
  const mine = deps.guidance.as?.(agent.definition) ?? deps.guidance;
  const tools = await Promise.all(
    reach.tools.map(async (tool) => {
      const file = await mine.tool(tool.name);
      return withoutLeftOut(tool, file?.format === "template" ? file.leavesOut?.names : undefined);
    }),
  );
  return { ...reach, tools };
}

/** What a tool's guide file is named after: `.tools/<tool>.guide.md`, no family's name and no tool's. */
const GUIDE = ".guide";

/** A guide's text: a template part's, when it says anything. */
function guideText(part: PromptPart | undefined): string | undefined {
  const text = part?.format === "template" ? part.render().text.trim() : "";
  return text === "" ? undefined : text;
}

/**
 * What `tool_search {guide}` gives for a name (§6.8), and from where: a tool the agent holds or
 * reaches gives its guide file whole where one is in force, else its whole description with each
 * argument's words, as its declaration carries them; a family one of whose tools it holds or reaches
 * gives the family's guide. Nothing for a name with none of these for that agent.
 */
async function guideOf(name: string, reach: AgentReach, view: Reach, guidance: Pick<Guidance, "tool">, words: Words): Promise<{ said: string | undefined; of: "guide" | "declaration" | "family" } | undefined> {
  // tool_search and tool_use are never found, but the agent that holds them may ask for their words.
  const holds = async (tool: ReachableTool) => (tool.name === TOOL_SEARCH || tool.name === TOOL_USE ? reach.fixed.includes(tool.name) : (await view.standing(tool)).at !== "unreached");
  const tool = reach.tools.find((one) => one.name === name);
  if (tool !== undefined) {
    if (!(await holds(tool))) return undefined;
    const file = guideText(await guidance.tool(`${name}${GUIDE}`));
    if (file !== undefined) return { said: words("guide_whole", { name, guide: file }), of: "guide" };
    return { said: words("guide_whole", { name, guide: declarationOf(tool, words) }), of: "declaration" };
  }
  const members = reach.tools.filter((one) => one.family === name);
  if (!(await Promise.all(members.map(holds))).some(Boolean)) return undefined;
  const family = guideText(await guidance.tool(name));
  return family === undefined ? undefined : { said: words("guide", { family: name, guide: family }), of: "family" };
}

/** A tool's declaration laid out for reading: its description, then each argument with what it takes and its words. */
function declarationOf(tool: ReachableTool, words: Words): string {
  const schema = tool.parameters;
  const object = typeof schema === "object" && schema !== null && !Array.isArray(schema) ? schema : {};
  const properties = typeof object.properties === "object" && object.properties !== null && !Array.isArray(object.properties) ? object.properties : {};
  const needed = new Set(Array.isArray(object.required) ? object.required : []);
  const untyped = words("untyped") ?? "";
  const argumentLines = Object.entries(properties)
    .map(([argument, inner]) => {
      const described = typeof inner === "object" && inner !== null && !Array.isArray(inner) && typeof inner.description === "string" ? inner.description : undefined;
      return words("guide_argument", { name: argument, optional: !needed.has(argument), takes: takes(inner, untyped), ...(described !== undefined ? { words: described } : {}) });
    })
    .filter((line): line is string => line !== undefined && line !== "");
  return [tool.description.trim(), argumentLines.join("\n")].filter((part) => part !== "").join("\n\n");
}

/** What a search's answer gives a program: the tools it found (each with the line and the arguments its answer names), how many more it held back, the tools that wait to be switched on, and those now loaded. */
const SEARCH_DATA = DATA.object(
  {
    found: DATA.list(DATA.object({ name: DATA.string, family: DATA.string, line: DATA.string, parameters: { type: "object" } }, ["name", "family", "line", "parameters"])),
    more: DATA.count,
    waiting: DATA.list(DATA.object({ name: DATA.string, tools: DATA.strings }, ["name", "tools"])),
    loaded: DATA.strings,
  },
  ["found", "more", "waiting", "loaded"],
);

export function toolSearch(deps: ToolSearchDeps): OwnTool {
  const own = deps.texts.get(TOOL_SEARCH);
  const guides = deps.guidesGiven ?? guidesInMemory();
  return {
    name: TOOL_SEARCH,
    // The model's alone: what it finds is loaded into its agent's own conversation, which a script's call cannot reach (Pi drops `control` from a nested call).
    callers: ["model"],
    family: FAMILY,
    tier: "read",
    // It searches the tools within the agent's reach: run again after a crash cut it off, it does so again and changes nothing anyone keeps.
    replay: "safe",
    description: own?.description ?? "",
    ...(own?.describedWith !== undefined ? { describedWith: own.describedWith } : {}),
    parameters: argumentsOf({ words: { type: "string" }, limit: { type: "integer", minimum: 1 }, guide: { type: "string" } }, [], own),
    dataSchema: SEARCH_DATA,
    // A tool it loaded, found again by its name as a search finds it, when its agent's work is taken up.
    finds: async (name, agent, scope) => {
      const at = await new Reach(await handedReach(deps, agent), deps.switches, scope.user).named(name);
      return at.at === "found" ? at.tool : undefined;
    },
    async run(args, ctx) {
      const given = fieldsOf(args);
      const asked = (text(given, "words") ?? "").trim();
      const named = (text(given, "guide") ?? "").trim();
      const [words, reach] = await Promise.all([wordsOf(deps.guidance), handedReach(deps, ctx.agent)]);
      if (asked === "" && named === "") return answer(words("no_words"), true);
      const view = new Reach(reach, deps.switches, ctx.scope.user);
      // A guide asked for is given whole each time it is asked; a name with none is said so.
      const guide = named === "" ? undefined : ((await guideOf(named, reach, view, deps.guidance, words)) ?? { said: words("guide_none", { name: named }), of: undefined });
      const guideDetails: Record<string, JsonValue> = guide === undefined ? {} : { guide: named, given: guide.of ?? null };
      if (asked === "") return { ...answer(guide?.said, guide?.of === undefined), details: guideDetails, data: { found: [], more: 0, waiting: [], loaded: [] } };
      const asideGuide = guide?.said === undefined || guide.said === "" ? [] : [guide.said];
      const standings = await Promise.all(reach.tools.map((tool) => view.standing(tool)));
      // A tool that waits to be switched on is found by the same words, and named as waiting rather than offered.
      const waitingOn = new Map<ReachableTool, Switchable>();
      const covered: ReachableTool[] = [];
      for (const at of standings) {
        if (at.at === "found") covered.push(at.tool);
        if (at.at === "waiting") {
          covered.push(at.tool);
          waitingOn.set(at.tool, at.thing);
        }
      }
      const ranked = (deps.rank ?? piRank)(covered, asked);
      const found = ranked.filter((tool) => !waitingOn.has(tool));
      const shown = found.slice(0, Math.min(whole(given, "limit") ?? deps.hits, deps.perCall));
      // Each thing that waits once, with its tools the words found, in the order they were ranked.
      const waiting = new Map<string, { name: string; tools: string[] }>();
      for (const tool of ranked) {
        const thing = waitingOn.get(tool);
        if (thing === undefined) continue;
        const key = `${thing.kind}\n${thing.name}`;
        const entry = waiting.get(key) ?? { name: thing.name, tools: [] };
        entry.tools.push(tool.name);
        waiting.set(key, entry);
      }
      // On a model that loads them, the tools it shows become the agent's own: those loaded earlier are named as still its own.
      // Those let go are loaded again; one another search of the same answer loads is loaded already.
      const claimed = ctx.loads?.claim(shown.map((tool) => tool.name));
      const loading = claimed === undefined ? [] : shown.filter((tool) => claimed.includes(tool.name));
      const again = claimed === undefined ? [] : shown.filter((tool) => !claimed.includes(tool.name));
      // A value whose schema gives no type is written in the file's word for it.
      const untyped = words("untyped") ?? "";
      const lines = [
        ...shown.map((tool) => words("found", { name: tool.name, family: tool.family, line: tool.description.split("\n").map((line) => line.trim()).find((line) => line !== "") ?? "", takes: takes(tool.parameters, untyped) })),
        ...(found.length > shown.length ? [words("more", { count: found.length - shown.length })] : []),
        ...[...waiting.values()].map((thing) => words("waiting", thing)),
        ...(loading.length + again.length > 0 ? [words("loaded", { ...(loading.length > 0 ? { names: loading.map((tool) => tool.name).join(", ") } : {}), ...(again.length > 0 ? { again: again.map((tool) => tool.name).join(", ") } : {}) })] : []),
      ].filter((line): line is string => line !== undefined && line !== "");
      // The guide of each family a find is of (R-66), once a session: a family of its fixed list has its guide in the opening; one an earlier search gave is named, not repeated.
      const fixedFamilies = new Set(reach.tools.filter((tool) => reach.fixed.includes(tool.name)).map((tool) => tool.family));
      const guided = await guides.given(ctx.agent);
      const families = [...new Set(shown.map((tool) => tool.family))].filter((family) => !fixedFamilies.has(family) && !reach.tools.some((tool) => tool.name === family) && !(guide?.of === "family" && family === named));
      const read = await Promise.all(families.filter((family) => !guided.has(family)).map(async (family) => ({ family, text: guideText(await deps.guidance.tool(family)) })));
      const fresh = read.flatMap(({ family, text }) => (text === undefined ? [] : [{ family, text }]));
      if (fresh.length > 0) await guides.add(ctx.agent, fresh.map(({ family }) => family));
      const guideLines = [...fresh.map(({ family, text }) => words("guide", { family, guide: text })), ...families.filter((family) => guided.has(family)).map((family) => words("guide_given", { family }))].filter((line): line is string => line !== undefined && line !== "");
      const data: JsonValue = {
        found: shown.map((tool) => ({ name: tool.name, family: tool.family, line: tool.description.split("\n").map((line) => line.trim()).find((line) => line !== "") ?? "", parameters: tool.parameters })),
        more: found.length - shown.length,
        waiting: [...waiting.values()],
        loaded: [...loading, ...again].map((tool) => tool.name),
      };
      const details: JsonValue = { found: shown.map((tool) => tool.name), waiting: [...waiting.values()].map((thing) => thing.name), guides: fresh.map(({ family }) => family), ...(loading.length > 0 ? { loaded: loading.map((tool) => tool.name) } : {}), ...guideDetails };
      if (shown.length === 0 && waiting.size === 0) {
        const none = [...asideGuide, ...[words("none_found", { words: asked })].filter((line): line is string => line !== undefined && line !== "")];
        return { ...answer(none.length === 0 ? undefined : none.join("\n\n")), details, data };
      }
      const said = [...asideGuide, ...(lines.length === 0 ? [] : [lines.join("\n")]), ...guideLines];
      return { ...answer(said.length === 0 ? undefined : said.join("\n\n")), details, data, ...(loading.length > 0 ? { load: loading } : {}) };
    },
  };
}

export function toolUse(deps: ToolSearchDeps): OwnTool {
  const own = deps.texts.get(TOOL_USE);
  return {
    name: TOOL_USE,
    // The model's alone: it carries a call of a tool the agent reaches, as a call of the agent's own; a script calls its tools by name.
    callers: ["model"],
    // Run again after a crash, it finds the call of its found tool that it made, by its key, rather than making another (which follows its own tool's rule for running again): a question that call waits on outlives a restart.
    replay: "safe",
    // What a call of it names is what its found tool's call names: so it is ordered with the calls of its answer as that tool's own would be.
    touches: async (args, agent, callId) => {
      const given = fieldsOf(args);
      const found = (await deps.reach.of(agent)).tools.find((one) => one.name === (text(given, "name") ?? "").trim());
      return (await found?.touches?.(given["args"] ?? {}, agent, callId)) ?? [];
    },
    // The tool a call of it carries, found again as its run finds it: a found call taken up after a restart is asked about as itself before this call runs again.
    found: async (args, agent, scope) => {
      const at = await new Reach(await handedReach(deps, agent), deps.switches, scope.user).named((text(fieldsOf(args), "name") ?? "").trim());
      return at.at === "fixed" || at.at === "found" ? at.tool : undefined;
    },
    family: FAMILY,
    carrier: true,
    tier: "read",
    description: own?.description ?? "",
    parameters: argumentsOf({ name: { type: "string" }, args: { type: "object" } }, ["name"], own),
    async run(args, ctx) {
      const given = fieldsOf(args);
      const name = (text(given, "name") ?? "").trim();
      const [words, reach] = await Promise.all([wordsOf(deps.guidance), handedReach(deps, ctx.agent)]);
      const at = await new Reach(reach, deps.switches, ctx.scope.user).named(name);
      if (at.at === "unreached") return answer(words("no_tool", { tool: name }), true);
      if (at.at === "waiting") return { ...answer(words("not_switched_on", { tool: name, name: at.thing.name }), true), refused: { by: "switch", thing: at.thing, state: "waiting" } };
      const sent = given["args"] ?? {};
      const checked = check(at.tool.parameters, sent);
      if ("misfits" in checked) return answer(deps.notices("invalid", invalidFields({ tool: name, arguments: JSON.stringify(sent), parameters: JSON.stringify(at.tool.parameters), misfits: checked.misfits }, deps.schemaShown)), true);
      return deps.reach.run(at.tool, checked.args, ctx);
    },
  };
}
