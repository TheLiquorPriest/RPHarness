// A call's arguments against what its tool takes, by the check pi-ai runs before Pi runs any call
// (`validateToolArguments`: pi-schema's `compile` with pi-schema's formats, coercion, and a reference
// that names nothing rejecting only what stands at it), so that what did not fit comes as pi-schema's
// own errors: where (a JSON Pointer), and by which keyword.
//
// The case for code of RPH's own (RULES, "Built on Pi"): pi-ai's check gives its findings only as an
// English message it throws, and keeps its compiled validators to itself; the answer to a call that
// does not fit is the harness's own line, laid out from data (each argument, whether it was left out,
// the choices its schema names). So the check is compiled here with pi-ai's very options, and its
// errors are read as pi-schema gives them; no text of pi's is read back.
//
// And what of a call's arguments reaches its tool: none its agent was handed the tool without
// (`handedOnly`), whichever engine runs the call.
//
// And a list given as text (`4.01-means.md` §5.7, "Every tool that takes a list reads one given as
// text, by one reading in one place"): `listsRead`, which the seat gives Pi as each tool's
// `prepareArguments` (Pi's own means for "a JSON string where an array belongs", run before its check)
// and which `check` runs before its own, so the tool and the line read a call alike. Where a string
// stands is judged by pi-schema itself: a string is read only where the schema refuses a string and
// takes the list it holds, so text meant as text is never a list; `readList` is the reading of one
// value, also a host's (`rp-harness/helpers`) for an argument its tool leaves unchecked. The text is
// parsed by pi-ai's own reader of a model's JSON (`parseJsonWithRepair`).
import { parseJsonWithRepair } from "@earendil-works/pi-ai/utils/json-parse";
import { compile, type CoercingValidator, type JsonSchema, Validator } from "@earendil-works/pi-schema";
import { formats } from "@earendil-works/pi-schema/formats";
import type { JsonObject, JsonValue } from "../contract";
import type { LoopHeldTool } from "./types";

/** One argument that did not fit its tool: where (a dotted path), and whether the call left it out. A plain shape, so it goes into a file's fields as it is. */
export type Misfit = { argument: string; missing: boolean };

/** The arguments as the tool takes them (coerced as pi coerces them), or each argument that did not fit. */
export type Checked = { args: JsonValue } | { misfits: Misfit[] };

/** The check compiled for each schema: a tool's schema lives as long as the tool, and its check goes with it. */
const compiled = new WeakMap<object, CoercingValidator>();

/** pi's check of `schema`, compiled once for each schema object, as pi-ai compiles it. */
function validatorOf(schema: JsonSchema): CoercingValidator {
  let validator = typeof schema === "object" ? compiled.get(schema) : undefined;
  if (validator === undefined) {
    validator = compile(schema, { formats, coerce: true, unresolvedRefs: "reject" });
    if (typeof schema === "object") compiled.set(schema, validator);
  }
  return validator;
}

/**
 * The one reading of a list given as text: a list as it is; a text that is, trimmed, the JSON text of
 * a list and nothing else, as that list; any other value none.
 */
export function readList(value: unknown): JsonValue[] | undefined {
  if (Array.isArray(value)) return value as JsonValue[];
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  if (!text.startsWith("[") || !text.endsWith("]")) return undefined;
  try {
    const parsed: unknown = parseJsonWithRepair(text);
    return Array.isArray(parsed) ? (parsed as JsonValue[]) : undefined;
  } catch {
    return undefined;
  }
}

/** A JSON Pointer's steps, unescaped. */
function stepsOf(pointer: string): string[] {
  return pointer
    .slice(1)
    .split("/")
    .map((step) => step.replaceAll("~1", "/").replaceAll("~0", "~"));
}

/** What `value` holds at `steps`, or none. */
function valueAt(value: unknown, steps: readonly string[]): unknown {
  let at = value;
  for (const step of steps) at = typeof at === "object" && at !== null && Object.hasOwn(at, step) ? (at as Record<string, unknown>)[step] : undefined;
  return at;
}

/** `value` with `next` at `steps`, copied along that path alone. */
function withValueAt(value: unknown, steps: readonly string[], next: unknown): unknown {
  const [step, ...rest] = steps;
  if (step === undefined) return next;
  if (Array.isArray(value)) {
    const copy = [...value];
    copy[Number(step)] = withValueAt(value[Number(step)], rest, next);
    return copy;
  }
  const object = value as Record<string, unknown>;
  return { ...object, [step]: withValueAt(object[step], rest, next) };
}

/**
 * `args` with each list given as text read as the list (`readList`), where pi-schema's own check
 * refuses a string at that place and, read, the list fits there as pi coerces and checks it. Anything
 * else stays as it was sent: a string the schema takes, an argument it leaves unchecked, a text that
 * is not a list's, and a list that would not fit. A call that fits as it was sent comes back itself;
 * else only the paths it reads are copied, and `args` is never changed. A pure function, as Pi asks of
 * `prepareArguments`.
 */
export function listsRead(schema: JsonSchema, args: unknown): unknown {
  const validator = validatorOf(schema);
  if (validator.check(args)) return args;
  let read: unknown = args;
  for (let taken = true; taken; ) {
    taken = false;
    for (const error of validator.errors(read)) {
      if (error.path === "") continue;
      const steps = stepsOf(error.path);
      const value = valueAt(read, steps);
      if (typeof value !== "string") continue;
      const list = readList(value);
      if (list === undefined) continue;
      const candidate = withValueAt(read, steps, list);
      const result = validator.parse(candidate);
      if (!result.ok && result.errors.some((one) => one.path === error.path || one.path.startsWith(`${error.path}/`))) continue;
      read = candidate;
      taken = true;
      break;
    }
  }
  return read;
}

/**
 * pi's check of `args` against `schema`. Each argument that did not fit is named once, by its
 * dotted path, in the order pi-schema found them; one the call as sent holds nothing at (or null) is
 * `missing`. What fails the arguments as a whole (not an object, say) names
 * no argument: the line says that much in its own words.
 */
export function check(schema: JsonSchema, args: JsonValue): Checked {
  const validator = validatorOf(schema);
  // Lists given as text read as Pi's `prepareArguments` reads them for the tool, before the check.
  const read = listsRead(schema, args) as JsonValue;
  // A copy, as pi checks one: coercion never changes the call as the model wrote it.
  const result = validator.parse(structuredClone(read));
  if (result.ok) return { args: result.value as JsonValue };
  const seen = new Set<string>();
  const misfits: Misfit[] = [];
  for (const error of result.errors) {
    if (error.path === "") continue;
    const steps = stepsOf(error.path);
    const argument = steps.join(".");
    if (seen.has(argument)) continue;
    seen.add(argument);
    // Left out where the call as the model sent it (its lists given as text read) holds nothing there (or null), whatever the keyword: an item of a list sent as text that is not read as one is missing, as the line has always said.
    const value = valueAt(read, steps);
    misfits.push({ argument, missing: value === undefined || value === null });
  }
  return { misfits };
}

/**
 * Where a tool's data did not fit its schema (a JSON Pointer, "" for the whole), and by which of the
 * schema's keywords (`required` where an answer gave none); or, kind `schema`, where in the schema
 * itself what it holds is no schema, or the check could not be made of it, so that no data can fit it.
 */
export type DataMisfit = { at: string; kind: string };

/** The keywords whose value is one schema, those whose value is a list of them, and those whose value is an object of them, by name. */
const ONE = new Set(["items", "additionalItems", "additionalProperties", "not", "contains", "if", "then", "else", "propertyNames", "unevaluatedItems", "unevaluatedProperties"]);
const LIST = new Set(["allOf", "anyOf", "oneOf", "prefixItems"]);
const NAMED = new Set(["properties", "patternProperties", "$defs", "definitions", "dependentSchemas"]);
/** The keywords whose value is a number, and those whose value is a whole number not below 0. */
const NUMBER = new Set(["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf"]);
const COUNT = new Set(["minLength", "maxLength", "minItems", "maxItems", "minProperties", "maxProperties", "minContains", "maxContains"]);
const TYPES = new Set(["null", "boolean", "object", "array", "number", "integer", "string"]);

/** Where `schema` holds what JSON Schema does not let its keywords hold (a JSON Pointer into it), or none: a keyword Pi's check reads past without a word, as `properties: 5`. */
function noSchema(schema: unknown, at: string): string | undefined {
  if (typeof schema === "boolean") return undefined;
  if (typeof schema !== "object" || schema === null || Array.isArray(schema)) return at;
  const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
  for (const [key, value] of Object.entries(schema)) {
    const here = `${at}/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`;
    let fault: string | undefined;
    if (ONE.has(key)) fault = key === "items" && Array.isArray(value) ? value.map((one, n) => noSchema(one, `${here}/${n}`)).find((one) => one !== undefined) : noSchema(value, here);
    else if (LIST.has(key)) fault = !Array.isArray(value) || value.length === 0 ? here : value.map((one, n) => noSchema(one, `${here}/${n}`)).find((one) => one !== undefined);
    else if (NAMED.has(key)) fault = !isObject(value) ? here : Object.entries(value).map(([name, one]) => noSchema(one, `${here}/${name.replaceAll("~", "~0").replaceAll("/", "~1")}`)).find((one) => one !== undefined);
    else if (key === "type") fault = (Array.isArray(value) ? value.length > 0 && value.every((one) => typeof one === "string" && TYPES.has(one)) : typeof value === "string" && TYPES.has(value)) ? undefined : here;
    else if (key === "required") fault = Array.isArray(value) && value.every((one) => typeof one === "string") ? undefined : here;
    else if (key === "enum") fault = Array.isArray(value) ? undefined : here;
    else if (key === "dependentRequired") fault = isObject(value) && Object.values(value).every((one) => Array.isArray(one) && one.every((name) => typeof name === "string")) ? undefined : here;
    else if (NUMBER.has(key)) fault = typeof value === "number" && (key !== "multipleOf" || value > 0) ? undefined : here;
    else if (COUNT.has(key)) fault = Number.isInteger(value) && (value as number) >= 0 ? undefined : here;
    else if (key === "pattern" || key === "format" || key === "$ref" || key === "$id" || key === "$schema") fault = typeof value === "string" ? undefined : here;
    else if (key === "uniqueItems") fault = typeof value === "boolean" ? undefined : here;
    if (fault !== undefined) return fault;
  }
  return undefined;
}

/** The check of data compiled for each schema, as Pi compiles it (no coercion); or why none can be made of it. */
const dataChecks = new WeakMap<object, Validator | DataMisfit>();

/** Why a tool's data schema is none that data can be checked by (`kind` `schema`, and where in it), or none: a schema Pi can be given. */
export function unreadSchema(schema: JsonObject): DataMisfit | undefined {
  const check = checkOf(schema);
  return check instanceof Validator ? undefined : check;
}

function checkOf(schema: JsonObject): Validator | DataMisfit {
  let check = dataChecks.get(schema);
  if (check === undefined) {
    const fault = noSchema(schema, "");
    if (fault !== undefined) check = { at: fault, kind: "schema" };
    else {
      try {
        check = compile(schema, { formats, unresolvedRefs: "reject" });
      } catch {
        // Pi's check cannot be made of it (a pattern that is no expression, say): no data can fit it.
        check = { at: "", kind: "schema" };
      }
    }
    dataChecks.set(schema, check);
  }
  return check;
}

/** Pi's check of a tool's data against its schema (`structuredOutputSchema`), as it makes it before it commits an answer: where it did not fit, or none; a schema no data can be checked by fits none. */
export function dataMisfit(schema: JsonObject, data: JsonValue): DataMisfit | undefined {
  const validator = checkOf(schema);
  if (!(validator instanceof Validator)) return validator;
  if (validator.check(data)) return undefined;
  const [first] = validator.errors(data);
  return { at: first?.path ?? "", kind: first?.keyword ?? "type" };
}

/**
 * A call's arguments without those its agent was handed its tool without: the ones its file leaves
 * out (`leftOut`), which the call sent anyway and which its answer then says were dropped, and the
 * ones the harness added (`added`: \`whole\`, \`into\`), which are the gate's and reach no tool.
 */
export function handedOnly(tool: Pick<LoopHeldTool, "leftOut" | "added">, args: JsonObject): { args: JsonObject; leftOut: string[] } {
  const leftOut = (tool.leftOut ?? []).filter((name) => Object.hasOwn(args, name));
  const added = (tool.added ?? []).filter((name) => Object.hasOwn(args, name));
  if (leftOut.length === 0 && added.length === 0) return { args, leftOut };
  const kept: JsonObject = {};
  for (const [name, value] of Object.entries(args)) if (!leftOut.includes(name) && !added.includes(name)) kept[name] = value;
  return { args: kept, leftOut };
}
