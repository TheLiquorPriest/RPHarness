// §5.contracts. Pi Schema checks the closed data vocabulary without coercion.
// Effective file precedence, registered operations and revision identity belong to the host.
import { createHash } from "node:crypto";
import { arr, bool, compile, int, lit, map, num, obj, oneOf, opt, str, union, unknown } from "@earendil-works/pi-schema";
import type { Condition, ContractHeader, ContractIssue, ContractsPort, Definition, Field, FieldSpec, PartDefinition, Primitive, Ref, Resolution } from "../contract";

export type Registry = Awaited<ReturnType<ContractsPort["registry"]>>;
export type Scalar = Condition["value"];
export type Limits = { nodes: number; depth: number; documentBytes: number; chunk: number; bytes: number; scan: number; rows: number };
export interface Library {
  // Exact authorized name@version, independent of any selected workflow.
  lookup(name: string, version: number): { origin: Ref; definition: Definition } | undefined;
  predicate(field: string): "number" | "string" | "boolean" | undefined;
  scope(name: string): boolean;
}

export function encode(value: unknown): string {
  return JSON.stringify(value, (_, v) => {
    if (typeof v === "number" && !Number.isFinite(v)) throw new TypeError("invalid");
    return v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v;
  });
}

export function hash(value: unknown): string {
  return createHash("sha256").update(encode(value)).digest("hex");
}

export function fits(value: unknown, limits: Limits): boolean {
  let left = limits.nodes;
  const seen = new Set<object>();
  function visit(v: unknown, depth: number): boolean {
    if (--left < 0 || depth > limits.depth) return false;
    if (typeof v === "string") return v.length <= limits.documentBytes && v.isWellFormed();
    if (typeof v === "number") return Number.isFinite(v);
    if (v === null || typeof v === "boolean") return true;
    if (typeof v !== "object" || seen.has(v)) return false;
    seen.add(v);
    const ok = Array.isArray(v) ? v.length <= left && v.every(item => visit(item, depth + 1))
      : (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null)
        && Object.entries(v).every(([k, item]) => safe(k) && (item === undefined || visit(item, depth + 1)));
    seen.delete(v);
    return ok;
  }
  return visit(value, 0) && Buffer.byteLength(JSON.stringify(value)) <= limits.documentBytes;
}

const safe = (v: string) => !["constructor", "__proto__", "prototype"].includes(v);
const key = (v: string) => safe(v) && /^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/.test(v);
const id = str({ pattern: "\\S" });
const names = arr(id, { minItems: 1, uniqueItems: true });
const condition = obj({ field: id, op: oneOf(["eq", "ne", "lt", "lte", "gt", "gte"]), value: union([str(), bool(), num()]) });
const use = obj({ id, definition: id, role: id, scope: id, window: opt(id), fresh: oneOf(["current", "pinned"]),
  before: names, when: opt(condition), signer: opt(id), require: oneOf(["present", "locked", "approved"]) });
const header = compile(obj({ version: lit(1), definitions: map(unknown()), uses: arr(use) }));
const base = { version: int({ minimum: 1 }), storage: oneOf(["window", "document"]), label: opt(id), display: opt(id) };
const definition = compile(union([obj({ ...base, fields: map(unknown()) }), obj({ ...base, parts: arr(unknown(), { minItems: 1 }) })]));
const primitive = ["text", "number", "boolean", "time", "ref", "part"] as const;
const bounds = { min: opt(int({ minimum: 0 })), max: opt(int({ minimum: 1 })) };
function specification(part: boolean) {
  const props = { required: opt(bool()), label: opt(id), hint: opt(id), ...(part ? { key: id, repeat: opt(id), ...bounds } : {}) };
  return compile(union([obj({ ...props, type: oneOf(primitive) }), obj({ ...props, enum: names }),
    obj({ ...props, type: lit("record"), fields: map(unknown()) }), obj({ ...props, type: lit("list"), items: unknown(), ...bounds })]));
}
const fieldSpec = specification(false);
const partSpec = specification(true);

export function expand(f: Field): FieldSpec {
  if (typeof f !== "string") return f;
  if (f.startsWith("enum(")) return { enum: f.slice(5, -1).split(",").map(s => s.trim()) };
  if (f.endsWith("[]")) return { type: "list", items: f.slice(0, -2) as Primitive };
  return { type: f.replace(/\?$/, "") as Primitive, required: !f.endsWith("?") };
}

function validField(f: Field, part = false): boolean {
  if (typeof f === "string") {
    if (part || !/^(?:(?:text|number|boolean|time|ref|part)(?:\?|\[\])?|enum\([^()]+\))$/.test(f)) return false;
    return validField(expand(f));
  }
  if (!(part ? partSpec : fieldSpec).validate(f).ok) return false;
  if ("enum" in f) return true;
  if (f.type === "record") return validFields(f.fields);
  if (f.type === "list") return (f.min !== 0 || f.required === false) && (f.min ?? 0) <= (f.max ?? Infinity) && validField(f.items);
  return true;
}
function validFields(fields: Record<string, Field>): boolean {
  return Object.keys(fields).length > 0 && Object.entries(fields).every(([k, f]) => key(k) && validField(f));
}

// N is one decimal digit. Patterns are data, never interpolated into a regular expression.
export function matches(p: PartDefinition, name: string): boolean {
  if (!p.repeat) return p.key === name;
  const prefix = p.repeat.replace(/N+$/, "");
  return name.length === p.repeat.length && name.startsWith(prefix) && /^\d+$/.test(name.slice(prefix.length));
}

export function definitionIssue(d: Definition): ContractIssue["code"] | undefined {
  if (!definition.check(d)) return "type";
  if (!Number.isSafeInteger(d.version)) return "version";
  if (d.fields) return validFields(d.fields) ? undefined : "type";
  const seen = new Set<string>();
  const shapes = new Set<string>();
  for (const p of d.parts) {
    if (!validField(p, true) || !key(p.key)) return "type";
    if (p.repeat && (!/^[a-zA-Z_-]*N+$/.test(p.repeat) || ("type" in p && p.type === "list"))) return "type";
    if (!p.repeat && !("type" in p && p.type === "list") && (p.min !== undefined || p.max !== undefined)) return "type";
    if ((p.min ?? 0) > (p.max ?? Infinity) || (p.required !== false && p.min === 0)) return "type";
    if (seen.has(p.key) || shapes.has(p.repeat ?? p.key)) return "duplicate";
    seen.add(p.key);
    shapes.add(p.repeat ?? p.key);
  }
  for (const p of d.parts) if (p.repeat && [...seen].some(k => matches(p, k))) return "duplicate";
  return undefined;
}

export function definitionRef(origin: Ref, name: string, d: Definition): Ref {
  return { space: origin.space, kind: "definition", id: name, rev: String(d.version), digest: hash([origin, d]) };
}

export function resolveHeader(source: Ref, value: unknown, registry: Registry, library: Library, limits: Limits): Resolution {
  const invalid = (code: ContractIssue["code"], field: string, origin = source): Resolution =>
    ({ status: "invalid", source, errors: [{ code, field, origin, remedy: code }] });
  const raw = value === undefined ? { version: 1, definitions: {}, uses: [] } : value;
  if (!fits(raw, limits)) return invalid("cycle", "contracts");
  const error = header.validate(raw);
  if (!error.ok) {
    const path = error.errors[0]!.path;
    return invalid(path === "/version" ? "version" : path.includes("/when") ? "predicate" : "type", "contracts" + path);
  }
  const effective = structuredClone(raw) as ContractHeader;
  const origins: Record<string, Ref> = {};
  for (const [name, d] of Object.entries(effective.definitions)) {
    const issue = definitionIssue(d);
    if (!key(name) || issue) return invalid(issue ?? "reference", "definitions." + name);
    const prior = library.lookup(name, d.version);
    if (prior && (prior.origin.space !== source.space || !fits(prior.definition, limits) ||
        hash(prior.definition) !== hash(d))) return invalid("type", "definitions." + name);
    origins[name] = prior?.origin ?? source;
  }
  const seen = new Set<string>();
  for (const [index, u] of effective.uses.entries()) {
    const at = "uses." + index;
    if (!key(u.id) || seen.has(u.id)) return invalid("duplicate", at);
    seen.add(u.id);
    const [name, version] = u.definition.split("@");
    if (!key(name!) || !Number.isSafeInteger(Number(version)) || Number(version) < 1 || u.definition !== name + "@" + Number(version))
      return invalid("reference", at + ".definition");
    if (!Object.hasOwn(effective.definitions, name!)) {
      const found = library.lookup(name!, Number(version));
      if (!found || found.origin.space !== source.space) return invalid("reference", at + ".definition");
      if (!fits(found.definition, limits) || definitionIssue(found.definition)) return invalid("type", at + ".definition", found.origin);
      effective.definitions[name!] = found.definition;
      origins[name!] = found.origin;
    }
    const d = effective.definitions[name!]!;
    if (d.version !== Number(version)) return invalid("version", at + ".definition");
    if (!library.scope(u.scope) || (d.storage === "window") !== !!u.window || (u.window && !key(u.window))) return invalid("reference", at);
    if (!registry.roles.includes(u.role) || (u.signer && !registry.roles.includes(u.signer)) || (u.require === "approved") !== !!u.signer)
      return invalid("role", at);
    if (u.before.some(a => !registry.actions.includes(a))) return invalid("action", at + ".before");
    const w = u.when;
    if (w && (!key(w.field) || !registry.predicates.includes(w.field) || library.predicate(w.field) !== typeof w.value ||
      (typeof w.value !== "number" && !["eq", "ne"].includes(w.op)))) return invalid("predicate", at + ".when");
  }
  if (!fits(effective, limits)) return invalid("type", "contracts");
  return { status: "resolved", source, digest: hash([source, registry.rev, origins, effective]), origins, effective };
}

export function applies(w: Condition, actual: Scalar | undefined): boolean | undefined {
  if (actual === undefined || typeof w.value !== typeof actual || (typeof actual === "number" && !Number.isFinite(actual))) return undefined;
  switch (w.op) {
    case "eq": return actual === w.value;
    case "ne": return actual !== w.value;
    case "lt": return actual < w.value;
    case "lte": return actual <= w.value;
    case "gt": return actual > w.value;
    case "gte": return actual >= w.value;
  }
}
