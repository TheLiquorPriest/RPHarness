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
import type { AssistantImages, ClassifierApi, ClassifierContext, ClassifierModel, ClassifierResult, ImageApi, ImageContent, ImageModel, ImagesContext, TextContent } from "@earendil-works/pi-ai";
import { CodemodeSourceError, type CodemodeHostWords, type CodemodeScriptWord, type CodemodeSourceWords, type CodemodeWords } from "@earendil-works/pi-codemode";
import { CLASSIFY_TOOL, type CodemodeModels, createCodemodeTool, createModelTools, CODEMODE_TOOL_NAME, type CodemodeToolOptions, GENERATE_IMAGES_TOOL, namespacesOf } from "@earendil-works/pi-durable/codemode";
import { CODEMODE_SOURCE_GRAMMAR } from "@earendil-works/pi-codemode/source";
import type { AgentRef, JsonObject, JsonSchema, Switchable, SwitchesPort, SwitchState, ToolContent } from "../contract";
import { renderToolSignature, toCodemodeIdentifier } from "@earendil-works/pi-codemode/declarations";
import type { Fields, Guidance, LinesPart, TemplatePart } from "../files/api";
import type { Scripts } from "../harness/scripts";
import type { Settings } from "../harness/settings";
import { lines } from "../harness/means";
import { emptyUsage } from "../loop/budget";
import type { LoopTool, LoopToolCtx, LoopToolResult } from "../loop/types";
import type { ModelSource } from "../model/source";
import { answer, argumentsOf, fieldsOf, type OwnTool, type ToolText } from "./kit";
import { cleanName, drawKept, PICTURE_ANSWERS, type PictureToolDeps } from "./picture";

/** The tool's name: Pi's. */
export const CODEMODE = CODEMODE_TOOL_NAME;
/** The part every word of its answers is a line of. */
export const CODEMODE_ANSWERS = "codemode-answers";

/** What the owner switches on, once for each user: code mode itself, its target what it runs as a page names it to him, which an update leaves as it is. */
export const CODEMODE_SWITCH: Switchable = { kind: "code-mode", name: CODEMODE, target: "scripts" };

/** Where code mode stands for `user`, as the host's switches say: without them, nothing that runs code is on. */
export async function codemodeState(switches: SwitchesPort | undefined, user: string): Promise<SwitchState> {
  return switches === undefined ? "off" : await switches.state(user, CODEMODE_SWITCH);
}

/** Whether the owner has switched code mode on for `user`. */
export async function codemodeAllowed(switches: SwitchesPort | undefined, user: string): Promise<boolean> {
  return (await codemodeState(switches, user)) === "on";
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
  /** What a script's `models.*` reaches (`scriptModels`). */
  models: ScriptModels;
}

/**
 * What a script's `models.*` may reach, as the run has it: drawing on the connection and model the user named for
 * pictures, for an agent whose definition gives it the right to draw (`draws`); and the classifier he named for rules'
 * questions (`classifies`). The catalog lists only these; a script calls no chat model.
 */
export interface ScriptModels {
  drawing?: { deps: PictureToolDeps; connection: string; model: string };
  classifier?: { connection: string; model: string; api?: string; classify: NonNullable<ModelSource["classifyWhole"]> };
}

/** A run's `ScriptModels`: drawing where pictures are named (`drawing`, `picture_draw`'s own means), the classifier where one is named for rules' questions and the model layer asks it. */
export function scriptModels(settings: Pick<Settings, "model" | "classifier">, drawing: PictureToolDeps | undefined, classify: ModelSource["classifyWhole"]): ScriptModels {
  const pictures = settings.model.pictures;
  const named = settings.classifier;
  return {
    ...(drawing !== undefined && pictures.connection !== undefined && pictures.model !== undefined ? { drawing: { deps: drawing, connection: pictures.connection, model: pictures.model } } : {}),
    ...(named.connection !== undefined && named.model !== undefined && classify !== undefined ? { classifier: { connection: named.connection, model: named.model, ...(named.api !== undefined ? { api: named.api } : {}), classify } } : {}),
  };
}

/** Whether `definition`'s scripts may draw (the tool text's `draws`), and ask the classifier (`classifies`). */
async function reachOf(deps: CodemodeDeps, guidance: Guidance, definition: string | undefined): Promise<{ draws: boolean; classifies: boolean }> {
  const draws = deps.models.drawing !== undefined && definition !== undefined && (await guidance.definition(definition))?.draw !== undefined;
  return { draws, classifies: deps.models.classifier !== undefined };
}

/**
 * The models a script of `reach` lists and calls (P5, `CodemodeToolOptions.models`): the model named for pictures,
 * where it may draw, and the classifier named for rules' questions, where one is; no chat model. Each listed as the
 * user named it, under its connection's name. A call is made as the agent's own (`ctx`, the call of the internal tool
 * it runs as): a drawing by `picture_draw`'s means, its pictures kept as files of the turn; a classification through
 * the model layer, as a rule's question is put. A failure comes back as the result's `stopReason` and `errorMessage`,
 * the failure's code.
 */
function catalogOf(deps: CodemodeDeps, reach: { draws: boolean; classifies: boolean }, ctx?: LoopToolCtx): CodemodeModels {
  const { drawing, classifier } = deps.models;
  const image = reach.draws && drawing !== undefined ? ({ type: "image", id: drawing.model, name: drawing.model, provider: drawing.connection, api: "images" } as unknown as ImageModel<ImageApi>) : undefined;
  const asked = reach.classifies && classifier !== undefined ? ({ type: "classifier", id: classifier.model, name: classifier.model, provider: classifier.connection, api: classifier.api ?? "classifier", contextWindow: 0 } as unknown as ClassifierModel<ClassifierApi>) : undefined;
  const of = (type: string): (ImageModel<ImageApi> | ClassifierModel<ClassifierApi>)[] => (type === "image" && image !== undefined ? [image] : type === "classifier" && asked !== undefined ? [asked] : []);
  const listed = (type: string, provider?: string) => of(type).filter((model) => provider === undefined || model.provider === provider);
  const now = (): number => Date.now();
  return {
    getModelsOfType: ((type: string, provider?: string) => listed(type, provider)) as CodemodeModels["getModelsOfType"],
    getAvailableOfType: (async (type: string, provider?: string) => listed(type, provider)) as CodemodeModels["getAvailableOfType"],
    getModelOfType: ((type: string, provider: string, id: string) => of(type).find((model) => model.provider === provider && model.id === id)) as CodemodeModels["getModelOfType"],
    generateImages: async (model: ImageModel<ImageApi>, context: ImagesContext): Promise<AssistantImages> => {
      const failed = (code: string): AssistantImages => ({ api: model.api, provider: model.provider, model: model.id, output: [], stopReason: "error", errorMessage: code, timestamp: now() });
      if (ctx === undefined || drawing === undefined) return failed("off");
      const prompt = context.input.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n\n");
      const from = context.input.flatMap((part) => (part.type === "image" ? [{ data: Buffer.from(part.data, "base64"), mimeType: part.mimeType }] : []));
      const words = lines(await drawing.deps.guidance.part(PICTURE_ANSWERS));
      const kept = await drawKept(drawing.deps, ctx, { prompt, from, stem: cleanName(ctx.callId), reply: false }, (name, fields) => words?.line(name, fields));
      if (kept.status === "none") return failed("off");
      if (kept.status === "failed") return failed(kept.failure.code);
      if (kept.status === "unkept") return failed("not_kept");
      return { api: model.api, provider: kept.drawn.connection, model: kept.drawn.model, output: kept.placed.map((picture) => ({ type: "image", data: Buffer.from(picture.data).toString("base64"), mimeType: picture.mimeType })), stopReason: "stop", timestamp: now() };
    },
    classify: async (model: ClassifierModel<ClassifierApi>, context: ClassifierContext): Promise<ClassifierResult> => {
      const failed = (code: string): ClassifierResult => ({ api: model.api, provider: model.provider, model: model.id, answers: {}, stopReason: "error", errorMessage: code, timestamp: now() });
      if (ctx === undefined || classifier === undefined) return failed("classifies_none");
      const end = ctx.spend?.begin();
      let usage = emptyUsage();
      try {
        const whole = await classifier.classify(
          { connection: classifier.connection, model: classifier.model, ...(classifier.api !== undefined ? { api: classifier.api } : {}), context },
          {
            scope: ctx.scope,
            ...(ctx.telemetry !== undefined ? { telemetry: ctx.telemetry } : {}),
            told: (event) => {
              if (event.kind === "wait") ctx.record?.({ kind: "connection_wait", connection: event.connection, for: event.for, ...(event.ms !== undefined ? { ms: event.ms } : {}) });
            },
            // Kept with the agent's conversation's spend under the connection and model that classified, as a rule's question is.
            spent: (spent, named) => ctx.classified?.(spent, named),
          },
          ctx.signal,
        );
        usage = whole.usage ?? emptyUsage();
        return whole.status === "answered" ? whole.result : failed(whole.failure.code);
      } finally {
        // Counted as the agent's calls are, one for each try made.
        end?.(usage);
      }
    },
  };
}

/**
 * The tools behind a script's `models.generateImages()` and `models.classify()`: Pi's own (`createModelTools`), each a
 * program's alone (`callers: ["tools"]`), run as a call of the script's agent through the runner's steps, held wherever
 * code mode is. One its agent may not call answers so, in the file's words (`draw_not_given`, `classifier_not_named`),
 * which the script's call rejects with.
 */
function modelTools(deps: CodemodeDeps): LoopTool[] {
  const made = (name: string, refused: string, may: (reach: { draws: boolean; classifies: boolean }) => boolean): LoopTool => ({
    name,
    description: "",
    parameters: { type: "object", properties: { model: {}, context: {} } },
    dataSchema: {},
    callers: ["tools"],
    async run(args, ctx): Promise<LoopToolResult> {
      const pi = ctx.pi;
      if (pi === undefined) throw new Error("Code mode runs only as a seat's call.");
      const guidance = deps.guidance.as(ctx.agent.definition);
      const part = lines(await guidance.part(CODEMODE_ANSWERS));
      const reach = await reachOf(deps, guidance, ctx.agent.definition);
      if (!may(reach)) return answer(part?.line(refused, { nl: "\n" }) ?? "", true);
      const tool = createModelTools({ models: catalogOf(deps, reach, ctx), words: wordsOf(part).words }).find((one) => one.name === name);
      if (tool === undefined) throw new Error(`Pi gives no tool ${name}.`);
      try {
        const result = await tool.execute(fieldsOf(args), pi.api, pi.context);
        if ("kind" in result) throw new Error(`Pi's ${name} parked, which it never does.`);
        // What the call spent is counted as the agent's own already (`LoopToolCtx.spend`): its result carries none for Pi to count again.
        return { content: contentOf(result.output), ...(result.isError === true ? { error: true as const } : {}), ...(result.structuredOutput !== undefined ? { data: result.structuredOutput } : {}) };
      } catch (error) {
        // A script's model or context that does not fit is the script's to mend: it rejects with the file's words for it.
        return answer(error instanceof Error ? error.message : String(error), true);
      }
    },
  });
  return [made(GENERATE_IMAGES_TOOL, "draw_not_given", (reach) => reach.draws), made(CLASSIFY_TOOL, "classifier_not_named", (reach) => reach.classifies)];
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
  tools_hint: ["name"],
  namespace_called: ["label", "member"],
  store_key: ["name"],
  store_not_json: ["key"],
  store_not_json_error: ["key", "error"],
  store_value_too_large: ["key", "chars", "most", "hint"],
  store_full: ["most", "hint"],
  store_hint: [],
  output_limit: ["chars", "items"],
  value_too_deep: ["most"],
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
    // Its script's model calls, each a call of Pi's own tool for it, held with it.
    alongside: modelTools(deps),
    // Its text says what a script may draw and ask, for the agent that reads it.
    fieldsFor: async (guidance) => {
      const reach = await reachOf(deps, guidance, guidance.asDefinition);
      return { ...(reach.draws ? { draws: true } : {}), ...(reach.classifies ? { classifies: true } : {}) };
    },
    async run(args, ctx): Promise<LoopToolResult> {
      const pi = ctx.pi;
      const sandbox = deps.scripts.sandbox();
      // Every agent runs on a seat, and the harness's sandbox stands until it closes: either missing is a fault of the harness, which fails the call.
      if (pi === undefined) throw new Error("Code mode runs only as a seat's call.");
      if (sandbox === undefined) throw new Error("The harness's sandbox for scripts is closed.");
      const guidance = deps.guidance.as(ctx.agent.definition);
      const part = lines(await guidance.part(CODEMODE_ANSWERS));
      // What its script lists and calls: the agent's own tools a program may call; none the model alone calls, and none the seat holds for another agent.
      const may = ctx.scriptMay;
      // Pi resolves loose spellings inside the VM and runs beforeTool under the resolved name.
      // Keep its discovery view to this caller, including extension metadata. No pending calls.
      const scoped: typeof pi.api.agent = async (...given) => {
        const agent = await pi.api.agent(...given);
        const callable = agent.callable.filter((tool) => may === undefined || may(tool.name));
        const namespaces = namespacesOf(agent.extensions);
        const tools = callable.map((tool) => {
          const namespace = namespaces.get(tool.name);
          return namespace === undefined ? tool : { ...tool, namespace: { ...namespace, pending: false } };
        });
        return { ...agent, callable, extensions: [{ name: CODEMODE, tools }] };
      };
      const api = Object.create(pi.api, { agent: { value: scoped } }) as typeof pi.api;
      const { terms } = deps;
      const options: CodemodeToolOptions = {
        sandbox,
        // The models its agent may call, and no other (P5).
        models: catalogOf(deps, await reachOf(deps, guidance, ctx.agent.definition)),
        ...(terms.scriptMs !== undefined ? { timeoutMs: terms.scriptMs } : {}),
        maxOutputTokens: terms.outputTokens ?? null,
        // What ended a failed script, and the calls it made, before its output: the agent reads them first, and a long output's cut keeps them.
        failureFirst: true,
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
        // Its script calls the agent's tools that a program may call (Pi's `callable`), each a call nested under this one, put through the runner's steps as a call of the agent's own (`LoopCalls.script`).
        const result = await createCodemodeTool(options).execute({ code: typeof code === "string" ? code : "" }, api, pi.context);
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
