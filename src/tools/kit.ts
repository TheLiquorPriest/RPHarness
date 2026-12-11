// What every one of RPH's own tools is made from: its description and its arguments' descriptions,
// read from its file in `.tools/` (§5.4, §6.8: a tool's description is an editable file and says
// only what the tool does and what it takes), and its answers, each a line of a file. A tool never
// says anything in words of its own: an answer whose line the file does not have is given empty.
import type { JsonObject, JsonSchema, JsonValue, Switchable, ToolTier } from "../contract";
import type { Fields, Guidance, PromptPart } from "../files/api";
import type { Misfit } from "../loop/check";
import type { LoopTool, LoopToolResult } from "../loop/types";

/** One of RPH's own tools as an agent holds it: a tool for the runner, with what the user's permissions are judged by. */
export interface OwnTool extends LoopTool {
  family: string;
  tier: ToolTier;
  lane?: string;
  /** The `permissions.yml` right key gating this tool (`HostTool.right`). */
  right?: string;
  /** For one of RPH's own that runs code (code mode): what the host's switches must have on for its call to run. */
  switchable?: Switchable;
  /** Code mode's: the most tokens of the declarations of its holder's tools that give data its opening lists (none: all of them), counted at the holder's own ratio. */
  listing?: { readonly tokens?: number };
  /** The fields its file's text is rendered with for the agent that reads it (`guidance`, as that agent reads it): code mode's `draws` and `classifies`. */
  fieldsFor?(guidance: Guidance): Promise<Fields>;
}

/**
 * A tool's file: its description for the model, and each argument's, by name; from its header's `doing`, what a person is told
 * the tool is doing while it runs, in a few words ("reading a file"), where the file gives it; and from its header's `leaves_out`,
 * the arguments an agent that reads the file is not handed, where it names any.
 */
export interface ToolText {
  description: string;
  /** Its body rendered for an agent whose model loads the tools `tool_search` finds (`loads`), where the file says something else then; `description` is its body for any other. */
  describedWith?(fields: ToolFields): string;
  arguments: Readonly<Record<string, string>>;
  doing?: string;
  leavesOut?: readonly string[];
}

/** The fields a tool's file is rendered with for one agent: whether its model loads the tools `tool_search` finds. */
export interface ToolFields {
  loads: boolean;
}

/** A tool's file as the tool takes it: its body for the model, rendered with `fields` (those of the agent that reads it, `OwnTool.fieldsFor`), its header's `arguments`, and its header's `doing` for a person. None for a part of lines. */
export function toolTextOf(part: PromptPart | undefined, fields: Fields = {}): ToolText | undefined {
  if (part?.format !== "template") return undefined;
  const given = part.header["arguments"];
  const args: Record<string, string> = {};
  if (typeof given === "object" && given !== null && !Array.isArray(given)) {
    for (const [name, text] of Object.entries(given)) if (typeof text === "string") args[name] = text;
  }
  const doing = part.header["doing"];
  const body = part.render(fields).text;
  const said = (text: string): string => (text.trim() === "" ? "" : text.trimEnd());
  return { description: said(body), describedWith: (more) => said(part.render({ ...fields, ...more }).text), arguments: args, ...(typeof doing === "string" && doing.trim() !== "" ? { doing: doing.trim() } : {}), ...(part.leavesOut !== undefined ? { leavesOut: part.leavesOut.names } : {}) };
}

/** Of the arguments a tool's file leaves out (`leaves_out`), those it can: each an argument the tool's schema has and does not require. */
export function leftOutOf(parameters: JsonSchema, named: readonly string[] | undefined): string[] {
  const properties = parameters["properties"];
  if (named === undefined || named.length === 0 || typeof properties !== "object" || properties === null || Array.isArray(properties)) return [];
  const required = parameters["required"];
  return named.filter((name) => Object.hasOwn(properties, name) && !(Array.isArray(required) && required.includes(name)));
}

/**
 * A tool as an agent that reads a file of it naming `named` in `leaves_out` is handed it: without
 * those of them it can leave out (`leftOutOf`) in its schema, so neither they nor their words reach
 * the agent, and with them as its `leftOut`, dropped from a call that sends them anyway. The tool
 * itself where it leaves nothing out.
 */
export function withoutLeftOut<T extends LoopTool>(tool: T, named: readonly string[] | undefined): T {
  const out = leftOutOf(tool.parameters, named);
  if (out.length === 0) return tool;
  const properties = tool.parameters["properties"] as JsonObject;
  const kept: JsonObject = {};
  for (const [name, schema] of Object.entries(properties)) if (!out.includes(name)) kept[name] = schema;
  return { ...tool, parameters: { ...tool.parameters, properties: kept }, leftOut: [...(tool.leftOut ?? []), ...out] };
}

/**
 * The arguments the harness adds to a reading tool's schema (`HostTool.reading`; release 3.2.2's
 * means, sections 2.1 and 2.4), each described by its line of `.prompts/tool-notices.md`
 * (`whole_argument`, `into_argument`): `whole`, for the whole answer past the door; `into`, a window of
 * the caller's own, or a part of one, to put the answer in, in place of its context.
 */
export const DOOR_ARGUMENTS: Readonly<Record<"whole" | "into", JsonObject>> = {
  whole: { type: "boolean" },
  into: { type: "object", properties: { name: { type: "string" }, part: { type: "string" }, life: { type: "string", enum: ["turn", "scene", "chat"] } }, required: ["name"] },
};

/** A reading tool with the arguments the harness adds (`DOOR_ARGUMENTS`) in its schema, each it does not take already, named in its `added`; `into` only where its run has shared windows (`windows`); any other tool as it is. */
export function withDoorArguments<T extends LoopTool>(tool: T, windows = true): T {
  if (tool.reading !== true) return tool;
  const given = tool.parameters["properties"];
  const properties: JsonObject = typeof given === "object" && given !== null && !Array.isArray(given) ? given : {};
  const added = Object.keys(DOOR_ARGUMENTS).filter((name) => !Object.hasOwn(properties, name) && (windows || name !== "into")) as (keyof typeof DOOR_ARGUMENTS)[];
  if (added.length === 0) return tool;
  const more: JsonObject = {};
  for (const name of added) more[name] = DOOR_ARGUMENTS[name];
  return { ...tool, parameters: { ...tool.parameters, type: "object", properties: { ...properties, ...more } }, added };
}

/** A line of the tool answers' file, filled in; undefined when the file has no line of that name. */
export type Words = (name: string, fields?: Fields) => string | undefined;

/** An answer from a line of the file: its text, or nothing when the file has no such line. `error`: the call did not do what was asked. */
export function answer(text: string | undefined, error = false): LoopToolResult {
  return { content: text === undefined ? [] : [{ type: "text", text }], ...(error ? { error: true as const } : {}) };
}

/** The parts a tool's data schema is made of (`LoopTool.dataSchema`): JSON Schema, as Pi checks a tool's data by it. */
export const DATA = {
  string: { type: "string" },
  number: { type: "number" },
  count: { type: "integer", minimum: 0 },
  boolean: { type: "boolean" },
  strings: { type: "array", items: { type: "string" } },
  /** An object of these properties, the `required` ones always there. */
  object: (properties: Readonly<Record<string, JsonObject>>, required: readonly string[] = []): JsonObject => ({ type: "object", properties: { ...properties }, required: [...required] }),
  list: (items: JsonObject): JsonObject => ({ type: "array", items }),
};

/**
 * An object schema for a tool's arguments, each property carrying the description its file gives, where it gives one;
 * and of a list of objects (`edits`), each of its items' properties the one its file gives under the list's name and
 * the property's (`edits.old`).
 */
export function argumentsOf(properties: Readonly<Record<string, JsonObject>>, required: readonly string[], text: ToolText | undefined): JsonSchema {
  const described: Record<string, JsonValue> = {};
  for (const [name, schema] of Object.entries(properties)) {
    const description = text?.arguments[name];
    described[name] = { ...itemsDescribed(name, schema, text), ...(description !== undefined ? { description } : {}) };
  }
  return { type: "object", properties: described, ...(required.length > 0 ? { required: [...required] } : {}) };
}

/** A list's schema with its items' properties described as the tool's file gives them under `<list>.<property>`; any other schema as it is. */
function itemsDescribed(name: string, schema: JsonObject, text: ToolText | undefined): JsonObject {
  const items = schema["items"];
  if (typeof items !== "object" || items === null || Array.isArray(items)) return schema;
  const properties = items["properties"];
  if (typeof properties !== "object" || properties === null || Array.isArray(properties)) return schema;
  const described: Record<string, JsonValue> = {};
  for (const [property, inner] of Object.entries(properties)) {
    const description = text?.arguments[`${name}.${property}`];
    described[property] = description === undefined || typeof inner !== "object" || inner === null || Array.isArray(inner) ? inner : { ...inner, description };
  }
  return { ...schema, items: { ...items, properties: described } };
}

/** The arguments a model sent, as an object; anything else is no arguments. */
export function fieldsOf(args: JsonValue): Readonly<Record<string, JsonValue>> {
  return typeof args === "object" && args !== null && !Array.isArray(args) ? args : {};
}

/** What a call names by one of its text arguments, as a thing the calls of one answer are ordered by (`LoopTool.touches`): `<kind>:<the argument>`; nothing where it sends none. */
export function touchedBy(kind: string, args: JsonValue, field: string): string[] {
  const value = text(fieldsOf(args), field)?.trim();
  return value === undefined || value === "" ? [] : [`${kind}:${value}`];
}

/** A text argument, when the model sent one. */
export function text(args: Readonly<Record<string, JsonValue>>, name: string): string | undefined {
  const value = args[name];
  return typeof value === "string" ? value : undefined;
}

/** A whole-number argument, when the model sent one. */
export function whole(args: Readonly<Record<string, JsonValue>>, name: string): number | undefined {
  const value = args[name];
  return typeof value === "number" && Number.isInteger(value) ? value : undefined;
}

/** A call that does not fit its tool, as the tool answers' `invalid` line is given it. */
export interface InvalidCall {
  tool: string;
  /** What was sent, as JSON; for arguments that are not JSON, the text as sent. */
  arguments: string;
  /** The tool's whole schema, as JSON. */
  parameters: string;
  misfits: readonly Misfit[];
  /** The arguments were not JSON, so none could be read: the call names no misfit. */
  unparsed?: true;
}

/** The schema an argument's dotted path names in a tool's schema, through `properties` and a list's `items`; undefined where the schema names none there. */
function schemaAt(schema: unknown, path: string): JsonObject | undefined {
  let at: unknown = schema;
  for (const step of path.split(".")) {
    if (typeof at !== "object" || at === null || Array.isArray(at)) return undefined;
    const node = at as JsonObject;
    const properties = node["properties"];
    const items = node["items"];
    if (typeof properties === "object" && properties !== null && !Array.isArray(properties) && Object.hasOwn(properties, step)) at = properties[step];
    else if (/^\d+$/.test(step) && typeof items === "object" && items !== null) at = items;
    else return undefined;
  }
  return typeof at === "object" && at !== null && !Array.isArray(at) ? (at as JsonObject) : undefined;
}

/** The values an argument's schema takes, where it names them (`enum`, a `const` each of `anyOf`/`oneOf`, or its list's items' `enum`), each as written: text as it is, anything else as JSON. */
function choicesOf(schema: JsonObject | undefined): string | undefined {
  if (schema === undefined) return undefined;
  const items = schema["items"];
  const listed = Array.isArray(schema["enum"])
    ? schema["enum"]
    : [schema["anyOf"], schema["oneOf"]].flatMap((list) => (Array.isArray(list) ? list.flatMap((one) => (typeof one === "object" && one !== null && !Array.isArray(one) && "const" in one ? [one["const"] as JsonValue] : [])) : []));
  const values = listed.length > 0 ? listed : typeof items === "object" && items !== null && !Array.isArray(items) && Array.isArray(items["enum"]) ? items["enum"] : [];
  return values.length === 0 ? undefined : values.map((value) => (typeof value === "string" ? value : JSON.stringify(value))).join(", ");
}

/**
 * The fields of the tool answers' `invalid` line: the tool, what was sent, each argument that did
 * not fit, whether the call left it out and the choices its schema gives where it names them
 * (`misfits`, each an `argument`, `missing` and `choices`, shown whatever `tools.schemaShownChars` allows
 * for the whole), the tool's whole schema (`parameters`) only where it is no longer than the user's
 * `tools.schemaShownChars`, and `unparsed` where the arguments were not JSON.
 */
export function invalidFields(call: InvalidCall, schemaShown: number): Fields {
  let schema: unknown;
  try {
    schema = JSON.parse(call.parameters);
  } catch {
    schema = undefined;
  }
  return {
    tool: call.tool,
    arguments: call.arguments,
    ...(call.misfits.length > 0
      ? {
          misfits: call.misfits.map(({ argument, missing }) => {
            const choices = choicesOf(schemaAt(schema, argument));
            return { argument, missing, ...(choices !== undefined ? { choices } : {}) };
          }),
        }
      : {}),
    ...(call.parameters.length <= schemaShown ? { parameters: call.parameters } : {}),
    ...(call.unparsed === true ? { unparsed: true } : {}),
  };
}
