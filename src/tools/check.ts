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
import { compile, type CoercingValidator, type JsonSchema } from "@earendil-works/pi-schema";
import { formats } from "@earendil-works/pi-schema/formats";
import type { JsonValue } from "../contract";

/** One argument that did not fit its tool: where (a dotted path), and whether the call left it out. A plain shape, so it goes into a file's fields as it is. */
export type Misfit = { argument: string; missing: boolean };

/** The arguments as the tool takes them (coerced as pi coerces them), or each argument that did not fit. */
export type Checked = { args: JsonValue } | { misfits: Misfit[] };

/** The check compiled for each schema: a tool's schema lives as long as the tool, and its check goes with it. */
const compiled = new WeakMap<object, CoercingValidator>();

/**
 * pi's check of `args` against `schema`. Each argument that did not fit is named once, by its
 * dotted path, in the order pi-schema found them; one left out is `missing` (pi-schema's `required`,
 * found at the argument's own place). What fails the arguments as a whole (not an object, say) names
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
    const argument = error.path
      .slice(1)
      .split("/")
      .map((step) => step.replaceAll("~1", "/").replaceAll("~0", "~"))
      .join(".");
    if (seen.has(argument)) continue;
    seen.add(argument);
    misfits.push({ argument, missing: error.keyword === "required" });
  }
  return { misfits };
}
