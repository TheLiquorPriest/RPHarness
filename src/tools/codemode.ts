// `codemode` (4.96): an agent writes one script that makes its many tool calls, and only what the
// script prints enters its context. The tool is Pi's own (`createCodemodeTool`,
// `@earendil-works/pi-durable/codemode`): its script runs in Pi's worker sandbox (`CodemodeSandbox`,
// the harness's one, `src/harness/scripts.ts`), and survives a restart by Pi's replay. What the
// harness gives it, at each call:
//
// - its words: every word a model reads of the tool's answer, of a failure, of what the script's own
//   code is told and of what is wrong with its options line, from `.prompts/codemode-answers.md`
//   (`CodemodeToolOptions.words`, `sandboxWords`, `sourceWords`), never Pi's English; its description
//   and its argument's from `.tools/codemode.md`, as every tool's;
// - its numbers: the user's `codemode.*` settings, which Pi keeps with the script's start, so that a
//   script taken up after a restart runs under the values it began with;
// - its call: the Pi call it runs as on its agent's seat (`LoopToolCtx.pi`), so that its script's
//   calls are calls nested under it, and its record is the call's own.
//
// It runs code, so it is given only where the owner has switched code mode on (`codemodeAllowed`), and
// each call asks the switch again (`switchable`, the gate's check), so a switch turned off under a
// session refuses the next call. A script starts no script (`callers: ["model"]`).
//
// Every word is a file's: a line the file does not have is given empty.
import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import { CodemodeSourceError, type CodemodeHostWords, type CodemodeScriptWord, type CodemodeSourceWords, type CodemodeWords } from "@earendil-works/pi-codemode";
import { createCodemodeTool, CODEMODE_TOOL_NAME, type CodemodeToolOptions } from "@earendil-works/pi-durable/codemode";
import { CODEMODE_SOURCE_GRAMMAR } from "@earendil-works/pi-codemode/source";
import type { AgentRef, JsonObject, JsonSchema, Switchable, SwitchesPort, ToolContent } from "../contract";
import { renderToolSignature, toCodemodeIdentifier } from "@earendil-works/pi-codemode/declarations";
import type { Fields, Guidance, LinesPart, TemplatePart } from "../files/api";
import type { Scripts } from "../harness/scripts";
import { lines } from "../harness/means";
import type { LoopToolResult } from "../loop/types";
import { answer, argumentsOf, fieldsOf, type OwnTool, type ToolText } from "./kit";

/** The tool's name: Pi's. */
export const CODEMODE = CODEMODE_TOOL_NAME;
/** The part every word of its answers is a line of. */
export const CODEMODE_ANSWERS = "codemode-answers";

/** What the owner switches on, once for each user: code mode itself, its target what it runs as a page names it to him, which an update leaves as it is. */
export const CODEMODE_SWITCH: Switchable = { kind: "code-mode", name: CODEMODE, target: "scripts" };

/** Whether the owner has switched code mode on for `user`: without the host's switches, nothing that runs code is on. */
export async function codemodeAllowed(switches: SwitchesPort | undefined, user: string): Promise<boolean> {
  return switches !== undefined && (await switches.state(user, CODEMODE_SWITCH)) === "on";
}

/** The values a script runs under, as the user's `codemode.*` settings read (`Settings["codemode"]`). */
export interface CodemodeTerms {
  modelCallsAtOnce: number;
  scriptMs?: number;
  heapBytes?: number;
  outputChars: number;
  outputItems: number;
  outputTokens?: number;
  storeValueChars: number;
  storeChars: number;
  /** The most tokens of declarations a holder's opening lists; none: every one. */
  listedTokens?: number;
}

export interface CodemodeDeps {
  /** The harness's sandbox: none once it is closed. */
  scripts: Scripts;
  guidance: Guidance;
  text: ToolText | undefined;
  terms: CodemodeTerms;
  /** The hits `searchTools()` gives where a script names no limit: `tools.search`, as the agent's own search. */
  searchHits: number;
  /** The characters to a token of the calling agent, for what the answer says of a budget. */
  ratioOf(agent: AgentRef): number;
}

/**
 * The fills of each word a script's own code reads, which the VM fills itself (Pi's prelude, `{name}`): its line is
 * rendered with each fill standing as `{name}`, so a line that does not make one of them conditional keeps them.
 */
const SCRIPT_FILLS: Readonly<Record<CodemodeScriptWord, readonly string[]>> = {
  member_missing: ["label", "property"],
  member_close: ["names"],
  member_available: ["names"],
  member_check: ["label", "property"],
  tools_hint: [],
  store_key: ["name"],
  store_not_json: ["key"],
  store_not_json_error: ["key", "error"],
  store_value_too_large: ["key", "chars", "most", "hint"],
  store_full: ["most", "hint"],
  store_hint: [],
  output_limit: ["chars", "items"],
  image_expects: [],
  image_not_block: ["type"],
  image_no_data: [],
  image_remote: [],
  image_not_data_uri: [],
  image_bad_base64: [],
  image_unknown_type: [],
  waits_on_nothing: [],
  undescribable_throw: [],
};

/** The host side's words and the options line's, each by the key its line is under. */
const HOST_LINES: Readonly<Record<keyof CodemodeHostWords, string>> = { timedOut: "host_timed_out", aborted: "host_aborted", closed: "host_closed", bridgeBroken: "host_bridge_broken", hostFailed: "host_failed", workerExited: "host_worker_exited", quickjsFailed: "host_quickjs_failed", workerFailed: "host_worker_failed", budgetExceeded: "host_budget_exceeded" };
const SOURCE_LINES: Readonly<Record<keyof CodemodeSourceWords, string>> = { empty: "source_empty", misplaced: "source_misplaced", withoutCode: "source_without_code", notObject: "source_not_object", badJson: "source_bad_json", unknownField: "source_unknown_field", badTokens: "source_bad_tokens", badTimeout: "source_bad_timeout" };

/** Every word of code mode, from the file's lines: a line it does not have is empty. A line is one line of its file, so a break in it is `{{nl}}`. */
function wordsOf(part: LinesPart | undefined): Pick<CodemodeToolOptions, "words" | "sandboxWords" | "sourceWords"> {
  const say = (key: string, fields: Fields = {}): string => part?.line(key, { ...fields, nl: "\n" }) ?? "";
  const script = Object.fromEntries(Object.entries(SCRIPT_FILLS).map(([key, fills]) => [key, say(`script_${key}`, Object.fromEntries(fills.map((fill) => [fill, `{${fill}}`])))])) as Record<CodemodeScriptWord, string>;
  const host = Object.fromEntries(Object.entries(HOST_LINES).map(([key, line]) => [key, (fills: Fields = {}) => say(line, fills)])) as CodemodeHostWords;
  const source = Object.fromEntries(Object.entries(SOURCE_LINES).map(([key, line]) => [key, (fills: Fields) => say(line, fills)])) as CodemodeSourceWords;
  const sandboxWords: CodemodeWords = { script, host };
  return { words: (key, fills) => say(key, fills), sandboxWords, sourceWords: source };
}

/** What the model reads of Pi's answer: its text and its pictures, in order. */
function contentOf(output: readonly (TextContent | ImageContent)[] | undefined): ToolContent[] {
  return (output ?? []).map((part): ToolContent => (part.type === "text" ? { type: "text", text: part.text } : { type: "image", data: part.data, mimeType: part.mimeType }));
}

export function codemodeTool(deps: CodemodeDeps): OwnTool {
  return {
    name: CODEMODE,
    family: "codemode",
    tier: "read",
    switchable: CODEMODE_SWITCH,
    description: deps.text?.description ?? "",
    parameters: argumentsOf({ code: { type: "string" } }, ["code"], deps.text),
    // Pi's: a script survives a restart, its finished calls never made again.
    replay: "safe",
    callers: ["model"],
    // Pi's: a model that takes a tool's input as raw text writes the script so, not as a JSON-escaped string.
    constrainedSampling: { type: "grammar", variants: { openai_lark: CODEMODE_SOURCE_GRAMMAR } },
    listing: deps.terms.listedTokens !== undefined ? { tokens: deps.terms.listedTokens } : {},
    // Its call waits on its script's calls, each of which takes a place among the agent's calls at once.
    takesNoPlace: true,
    async run(args, ctx): Promise<LoopToolResult> {
      const pi = ctx.pi;
      const sandbox = deps.scripts.sandbox();
      // Every agent runs on a seat, and the harness's sandbox stands until it closes: either missing is a fault of the harness, which fails the call.
      if (pi === undefined) throw new Error("Code mode runs only as a seat's call.");
      if (sandbox === undefined) throw new Error("The harness's sandbox for scripts is closed.");
      const part = lines(await deps.guidance.as(ctx.agent.definition).part(CODEMODE_ANSWERS));
      const { terms } = deps;
      const options: CodemodeToolOptions = {
        sandbox,
        // Models from a script are held to what its agent may do (4.96 (e)); until then it is given none.
        models: false,
        ...(terms.scriptMs !== undefined ? { timeoutMs: terms.scriptMs } : {}),
        maxOutputTokens: terms.outputTokens ?? null,
        maxConcurrentModelCalls: terms.modelCallsAtOnce,
        searchLimit: deps.searchHits,
        charsPerToken: deps.ratioOf(ctx.agent),
        memoryLimitBytes: terms.heapBytes ?? null,
        limits: { maxOutputChars: terms.outputChars, maxOutputItems: terms.outputItems, maxStoreValueChars: terms.storeValueChars, maxStoreTotalChars: terms.storeChars },
        // What the model reads of the answer is the gate's to bound (the door), as for every tool.
        outputLimits: { maxBytes: Number.POSITIVE_INFINITY, maxLines: Number.POSITIVE_INFINITY },
        ...wordsOf(part),
      };
      try {
        const code = fieldsOf(args)["code"];
        // Its script calls the agent's tools that a program may call (Pi's `callable`), each a call nested under this one, put through the runner's steps as a call of the agent's own (`scriptCallOf`).
        const result = await createCodemodeTool(options).execute({ code: typeof code === "string" ? code : "" }, pi.api, pi.context);
        if ("kind" in result) throw new Error("Code mode's call parked, which it never does.");
        return { content: contentOf(result.output), ...(result.isError === true ? { error: true as const } : {}), ...(result.details !== undefined ? { details: result.details } : {}) };
      } catch (error) {
        // What is wrong with the script's options line is the model's to mend: it is told so, in the file's words.
        if (error instanceof CodemodeSourceError) return answer(error.message, true);
        throw error;
      }
    },
  };
}

/** The part a holder's opening lists what its scripts can call by (`.prompts/codemode.md`). */
export const CODEMODE_INDEX = "codemode";

/** One tool a holder's opening lists for its scripts. */
interface Callable {
  name: string;
  parameters: JsonSchema;
  dataSchema?: JsonSchema;
  callers?: readonly ("model" | "tools")[];
}

/**
 * What a holder of code mode is told of the tools its scripts can call, in `.prompts/codemode.md`: each
 * tool that gives data by its declaration (Pi's, `renderToolSignature`), as many as `listing.tokens`
 * holds at the holder's own `ratio`, in the order held, and the rest by name (`unlisted`); each tool
 * that gives text whose name in a script is not its own, by both (`renamed`). The fields: `listed`
 * ({id, name, differs, declaration}), `unlisted` (the ids, joined), `renamed` ({id, name}).
 */
export function scriptsIndex(part: TemplatePart, tools: readonly Callable[], listing: OwnTool["listing"], ratio: number): string {
  const callable = tools.filter((tool) => tool.name !== CODEMODE && (tool.callers === undefined || tool.callers.includes("tools")));
  let left = listing?.tokens;
  const listed: JsonObject[] = [];
  const unlisted: string[] = [];
  for (const tool of callable) {
    if (tool.dataSchema === undefined) continue;
    const id = toCodemodeIdentifier(tool.name);
    const declaration = `declare const tools: { ${renderToolSignature({ name: id, inputSchema: tool.parameters, outputSchema: tool.dataSchema })} };`;
    const cost = Math.ceil(declaration.length / ratio);
    if (left !== undefined && cost > left) {
      unlisted.push(id);
      continue;
    }
    if (left !== undefined) left -= cost;
    listed.push({ id, name: tool.name, differs: id !== tool.name, declaration });
  }
  const renamed = callable.flatMap((tool) => (tool.dataSchema === undefined && toCodemodeIdentifier(tool.name) !== tool.name ? [{ id: toCodemodeIdentifier(tool.name), name: tool.name }] : []));
  return part.render({ listed, ...(unlisted.length > 0 ? { unlisted: unlisted.join(", ") } : {}), renamed }).text;
}
