// §5.contracts. Pi documents keep immutable content once per digest. Window bodies
// stay with the window writer. Part references and dependencies are product semantics.
import type { ArtifactRevision, Definition, Field, JsonValue, PartChange, Ref } from "../contract";
import { encode, expand, fits, hash, matches } from "./declarations";
import { bodies, type Context, type Part, partCount, partIndex, positions, requireThat, type Stored, visible } from "./store";

function checkField(ctx: Context, field: Field, value: JsonValue | undefined, edges: string[], path: string, nested: Ref[]) {
  const spec = expand(field);
  if (value === undefined && spec.required === false) return;
  requireThat(value !== undefined, "missing", path);
  if ("enum" in spec) return requireThat(typeof value === "string" && spec.enum.includes(value), "invalid", path);
  switch (spec.type) {
    case "record":
      requireThat(value && typeof value === "object" && !Array.isArray(value) &&
        Object.keys(value).every(k => Object.hasOwn(spec.fields, k)), "invalid", path);
      for (const [k, f] of Object.entries(spec.fields)) checkField(ctx, f, value[k], edges, path + "." + k, nested);
      break;
    case "list":
      requireThat(Array.isArray(value) && value.length >= (spec.min ?? (spec.required === false ? 0 : 1)) &&
        value.length <= (spec.max ?? Infinity), "invalid", path);
      for (const item of value) checkField(ctx, spec.items, item, edges, path, nested);
      break;
    case "part":
      requireThat(typeof value === "string", "invalid", path);
      edges.push(value);
      break;
    case "ref":
      requireThat(value && typeof value === "object" && !Array.isArray(value) &&
        ["id", "rev", "digest", "kind", "space"].every(k => typeof value[k] === "string" && !!value[k]) &&
        visible(ctx, value as unknown as Ref), "forbidden", path);
      nested.push(value as unknown as Ref);
      break;
    case "time":
      requireThat(typeof value === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(value), "invalid", path);
      break;
    case "text": requireThat(typeof value === "string" && (spec.required === false || value.trim()), "invalid", path); break;
    case "boolean": case "number": requireThat(typeof value === spec.type, "invalid", path); break;
  }
}

function validate(ctx: Context, d: Definition, values: PartChange[], complete: boolean) {
  requireThat(fits(values, ctx.limits));
  const fields = new Map<string, Field>();
  if (d.fields) {
    for (const [key, field] of Object.entries(d.fields)) {
      if (complete && expand(field).required !== false) requireThat(values.some(v => v.key === key), "missing", key);
      fields.set(key, field);
    }
  } else {
    for (const p of d.parts) {
      const matched = values.filter(v => matches(p, v.key));
      const min = p.required === false ? 0 : 1;
      if (complete) requireThat(matched.length >= (p.repeat ? p.min ?? min : min), "missing", p.key);
      requireThat(matched.length <= (p.repeat ? p.max ?? Infinity : 1));
      for (const v of matched) fields.set(v.key, p);
    }
  }
  const nested = new Map<string, Ref[]>();
  const graph = new Map<string, string[]>();
  for (const { key, value, sources } of values) {
    requireThat(Array.isArray(sources) && sources.every(ref => visible(ctx, ref)), "forbidden");
    const field = fields.get(key);
    requireThat(field && !graph.has(key), "invalid", key);
    const edges: string[] = [];
    const refs: Ref[] = [];
    checkField(ctx, field, value, edges, key, refs);
    nested.set(key, refs);
    graph.set(key, edges);
  }
  const visiting = new Set<string>();
  const done = new Set<string>();
  function walk(key: string) {
    if (done.has(key)) return;
    const edges = graph.get(key);
    requireThat(edges && !visiting.has(key) && visiting.size < ctx.limits.depth, "invalid", key);
    visiting.add(key);
    for (const next of edges) walk(next);
    visiting.delete(key);
    done.add(key);
  }
  for (const key of graph.keys()) walk(key);
  return nested;
}

export function block(p: Part, from: number) {
  let lo = 0, hi = p.breaks.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (p.breaks[mid]! <= from) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export async function slice(ctx: Context, p: Part, from: number, to: number, window: boolean) {
  if (window) {
    requireThat(ctx.auth.windows, "unresolved");
    return ctx.auth.windows.slice(p.ref, from, to);
  }
  let text = "";
  for (let i = block(p, from); i < p.breaks.length; i++) {
    const start = p.breaks[i - 1] ?? 0;
    if (start >= to) break;
    const body = await ctx.get(bodies, p.ref.digest, p.chunk, i);
    requireThat(body, "unresolved");
    text += body.slice(Math.max(0, from - start), to - start);
  }
  return text;
}

async function contents(ctx: Context, stored: Stored): Promise<PartChange[]> {
  const values: PartChange[] = [];
  for (const p of stored.parts) {
    let value: JsonValue;
    if (stored.window) {
      requireThat(ctx.auth.windows, "unresolved");
      value = await ctx.auth.windows.value(p.ref, ctx.tx);
    } else {
      const raw = await slice(ctx, p, 0, p.length, false);
      value = p.text ? raw : JSON.parse(raw);
      requireThat(hash(value) === p.ref.digest, "unresolved");
    }
    values.push({ key: p.ref.part!, sources: p.sources, value });
  }
  return values;
}

export async function validateRevision(ctx: Context, stored: Stored, lock?: import("../contract").Attestation) {
  const status = ctx.auth.basis(stored.revision.basis);
  if (status !== "current") requireThat(false, status);
  if (stored.window) requireThat(await ctx.auth.windows?.valid(stored.window, stored.revision.parts, lock, ctx.tx), "stale");
  validate(ctx, stored.definition, await contents(ctx, stored), true);
}

export async function edit(ctx: Context, revision: ArtifactRevision, definition: Definition, previous: Stored | undefined,
  changes: PartChange[], complete: boolean): Promise<Stored> {
  requireThat(Array.isArray(changes) && (changes.length || !previous));
  const values = new Map((previous ? await contents(ctx, previous) : []).map(v => [v.key, v]));
  const touched = new Set<string>();
  let changed = false;
  for (const item of changes) {
    requireThat(!touched.has(item.key));
    touched.add(item.key);
    const old = values.get(item.key);
    if (!old || hash(old.value) !== hash(item.value)) changed = true;
    values.set(item.key, item);
  }
  requireThat(!previous || changed);
  const nested = validate(ctx, definition, [...values.values()], complete);
  const window = definition.storage === "window"
    ? await ctx.auth.windows?.write(ctx.tx!, revision.artifact, previous?.window, changes, revision.reasonRef) : undefined;
  requireThat(definition.storage === "document" || (window && window.parts.length === values.size), "unresolved");
  const parts: Part[] = [];
  const chunk = ctx.limits.chunk;
  for (const { key, value, sources } of values.values()) {
    const text = typeof value === "string";
    const raw = text ? value : encode(value);
    const breaks: number[] = [];
    for (let pos = 0; !window && pos < raw.length;) {
      pos = Math.min(pos + chunk, raw.length);
      if (/[\uD800-\uDBFF]/.test(raw[pos - 1]!)) pos += chunk === 1 ? 1 : -1;
      breaks.push(pos);
    }
    let ref: Ref;
    if (window) {
      const actual = window.parts.find(p => p.part === key);
      requireThat(actual && actual.space === revision.space &&
        hash(await ctx.auth.windows!.value(actual, ctx.tx)) === hash(value), "stale");
      ref = actual;
    } else {
      const digest = hash(value);
      ref = { space: revision.space, kind: "part", id: revision.artifact, rev: digest, part: key, digest };
      for (let i = 0; i < breaks.length; i++) {
        if (await ctx.get(bodies, digest, chunk, i) === undefined)
          await ctx.put(bodies, raw.slice(breaks[i - 1] ?? 0, breaks[i]), digest, chunk, i);
      }
    }
    const part = { ref, sources, nested: nested.get(key)!, length: raw.length, chunk, text, breaks };
    parts.push(part);
    await ctx.put(partIndex, { part, window: !!window }, revision.artifact, revision.rev, key);
    await ctx.put(positions, key, revision.artifact, revision.rev, parts.length);
  }
  await ctx.put(partCount, parts.length, revision.artifact, revision.rev);
  revision.parts = parts.map(p => p.ref);
  revision.contentDigest = hash([revision.definition, parts.map(p => [p.ref, p.sources]), window?.window]);
  return { revision, definition, parts, ...(window ? { window: window.window } : {}) };
}
