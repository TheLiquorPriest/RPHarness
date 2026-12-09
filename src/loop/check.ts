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
import { compile, type CoercingValidator, type JsonSchema, type Validator } from "@earendil-works/pi-schema";
import { formats } from "@earendil-works/pi-schema/formats";
import type { JsonObject, JsonValue } from "../contract";
import type { LoopHeldTool } from "./types";

/** One argument that did not fit its tool: where (a dotted path), and whether the call left it out. A plain shape, so it goes into a file's fields as it is. */
export type Misfit = { argument: string; missing: boolean };

/** The arguments as the tool takes them (coerced as pi coerces them), or each argument that did not fit. */
export type Checked = { args: JsonValue } | { misfits: Misfit[] };

/** The check compiled for each schema: a tool's schema lives as long as the tool, and its check goes with it. */
const compiled = new WeakMap<object, CoercingValidator>();

/**
 * pi's check of `args` against `schema`. Each argument that did not fit is named once, by its
 * dotted path, in the order pi-schema found them; one the call as sent holds nothing at (or null) is
 * `missing`. What fails the arguments as a whole (not an object, say) names
 * no argument: the line says that much in its own words.
 */
export function check(schema: JsonSchema, args: JsonValue): Checked {
  let validator = typeof schema === "object" ? compiled.get(schema) : undefined;
  if (validator === undefined) {
    validator = compile(schema, { formats, coerce: true, unresolvedRefs: "reject" });
    if (typeof schema === "object") compiled.set(schema, validator);
  }
  // A copy, as pi checks one: coercion never changes the call as the model wrote it.
  const result = validator.parse(structuredClone(args));
  if (result.ok) return { args: result.value as JsonValue };
  const seen = new Set<string>();
  const misfits: Misfit[] = [];
  for (const error of result.errors) {
    if (error.path === "") continue;
    const steps = error.path
      .slice(1)
      .split("/")
      .map((step) => step.replaceAll("~1", "/").replaceAll("~0", "~"));
    const argument = steps.join(".");
    if (seen.has(argument)) continue;
    seen.add(argument);
    // Left out where the call as the model sent it holds nothing there (or null), whatever the keyword: an item of a list sent as text is missing, as the line has always said.
    let value: JsonValue | undefined = args;
    for (const step of steps) value = typeof value === "object" && value !== null && Object.hasOwn(value, step) ? (value as Record<string, JsonValue>)[step] : undefined;
    misfits.push({ argument, missing: value === undefined || value === null });
  }
  return { misfits };
}

/** Where a tool's data did not fit its schema (a JSON Pointer, "" for the whole), and by which of the schema's keywords (`required` where an answer gave none). */
export type DataMisfit = { at: string; kind: string };

/** The check of data compiled for each schema, as Pi compiles it: no coercion. */
const dataChecks = new WeakMap<object, Validator>();

/** Pi's check of a tool's data against its schema (`structuredOutputSchema`), as it makes it before it commits an answer: where it did not fit, or none. */
export function dataMisfit(schema: JsonObject, data: JsonValue): DataMisfit | undefined {
  let validator = dataChecks.get(schema);
  if (validator === undefined) {
    validator = compile(schema, { formats, unresolvedRefs: "reject" });
    dataChecks.set(schema, validator);
  }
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
