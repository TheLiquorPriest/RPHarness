// §5.contracts. Allowlist authorized service results for both Pi tool content
// and Code Mode. Scope, work, grant, checkpoint and receipt stay host-side.
import { copyJson } from "@earendil-works/chord/json";
import type { ArtifactReply, ArtifactRevision, Attestation, Binding, Check, CheckStatus, ContractWrite,
  JsonObject, JsonValue, Page, Receipt, ReadRange, Ref } from "../contract";
import { DATA } from "./kit";

const { object, string, number, count, boolean, list } = DATA;
const ref = object({ space: string, kind: string, id: string, rev: string, part: string, digest: string },
  ["space", "kind", "id", "rev", "digest"]);
const head = object({ artifact: string, rev: string, parent: string, definition: ref, author: string, at: number, aclRev: string,
  parts: list(ref), digest: string, reasonRef: ref, state: string });
const mark = object({ ref, artifact: ref, definition: ref, by: string, role: string, kind: string, at: number, digest: string });
const row = object({ id: string, workflow: ref, contractDigest: string, rev: string, state: string, proof: ref,
  use: { type: "object" }, artifact: ref });
const issue = object({ field: string, code: string, remedy: string, ref, origin: ref });
const check = { action: string, bindingRev: string, expected: list(ref), actual: list(ref), owner: { type: ["string", "null"] },
  fixers: DATA.strings, source: { anyOf: [ref, { type: "null" }] }, checkedAt: number, missing: list(issue), status: string };
const paged = { asOf: string, through: { type: ["string", "null"] }, more: boolean, next: string, gaps: list(object({ from: string, to: string, reason: string })) };
const mutation = { reason: string, checks: list(object(check)), state: string };

export function resultSchema(name: string): JsonObject {
  const shape = (fields: JsonObject) => object({ status: string, unavailable: string, ...fields }, ["status"]);
  switch (name) {
    case "artifact_list":
    case "artifact_history": return shape({ ...paged, items: list(head) });
    case "artifact_diff": return shape({ ...paged, items: list(object({ key: string, from: ref, to: ref })) });
    case "artifact_read": return shape({ ...paged, items: list(mark), artifact: string, rev: string, definition: { type: "object" },
      revision: string, field: string, from: count, to: count, total: count, text: string, next: { anyOf: [count, string] },
      cursor: string, missing: list(object({ from: count, to: count })) });
    case "contract_check": return shape({ ...paged, items: list(row), ...check, bindingRev: { type: ["string", "null"] },
      workflow: ref, contractDigest: string, definitions: list(object({ name: string, origin: ref, definition: ref,
        schema: { type: "object" } })), uses: list({ type: "object" }), errors: list(issue) });
    case "contract_rebind": return shape({ ...mutation, bindingRev: string });
    default: return shape({ ...mutation, revision: head, affected: list(row), attestation: mark });
  }
}

export interface Output {
  status: CheckStatus | "unavailable" | "committed" | "refused" | "conflict" | "uncertain" |
    "list" | "history" | "diff" | "part" | "attestations" | "definition" | "bindings" | "resolved";
  fields?: object;
  error?: boolean;
  receipt?: Receipt;
}

export function failed(status: Output["status"], fields?: object): Output {
  return { status, fields, error: true };
}

export function data(result: Output): JsonValue {
  return copyJson({ ...result.fields, status: result.status }, { omitUndefinedProperties: true });
}

export function reference({ space, kind, id, rev, part, digest }: Ref) {
  return { space, kind, id, rev, part, digest };
}

export function revision(r: ArtifactRevision) {
  return { artifact: r.artifact, rev: r.rev, parent: r.parent, definition: reference(r.definition), author: r.author,
    at: r.at, aclRev: r.aclRev, parts: r.parts.map(reference), digest: r.contentDigest,
    reasonRef: r.reasonRef && reference(r.reasonRef), state: r.state };
}

export function binding(b: Binding) {
  return { id: b.id, workflow: reference(b.workflow), contractDigest: b.contractDigest, rev: b.rev, state: b.state,
    ...(b.state === "empty" ? { proof: reference(b.proof) } : { use: b.use, artifact: b.artifact && reference(b.artifact) }) };
}

export function attestation(a: Attestation) {
  return { ref: reference(a.ref), artifact: reference(a.artifact), definition: reference(a.definition),
    by: a.by, role: a.role, kind: a.kind, at: a.at, digest: a.digest };
}

export function diagnostic(c: Check) {
  if (c.status === "forbidden") return { status: c.status };
  return { action: c.action, bindingRev: c.bindingRev, expected: c.expected.map(reference), actual: c.actual?.map(reference),
    owner: c.owner, fixers: c.fixers, source: c.source && reference(c.source), status: c.status, checkedAt: c.checkedAt,
    missing: c.missing.map(({ field, code, remedy, ref }) => ({ field, code, remedy, ref: ref && reference(ref) })) };
}

export function page<T>(status: "list" | "history" | "diff" | "attestations" | "bindings", p: Page<T>, item: (row: T) => object, extra?: object): Output {
  if (p.unavailable) return failed("unavailable", { unavailable: p.unavailable });
  return { status, fields: { ...extra, asOf: p.asOf, through: p.through, items: p.items.map(item), more: p.more, next: p.next,
    gaps: p.gaps.map(({ from, to, reason }) => ({ from, to, reason })) } };
}

export function range(r: ReadRange): Output {
  if (r.unavailable) return failed("unavailable", { unavailable: r.unavailable });
  const { revision, field, from, to, total, text, next, cursor } = r;
  return { status: "part", fields: { revision, field, from, to, total, text, next, cursor,
    missing: r.missing.map(({ from, to }) => ({ from, to })) } };
}

export function outcome(r: ArtifactReply | ContractWrite<{ bindingRev: string }>): Output {
  const { receipt } = r;
  if (!r.ok) return { ...failed(r.status === "conflict" ? "conflict" : "refused",
    { reason: r.status, checks: r.status === "forbidden" ? [] : r.checks.map(diagnostic) }), receipt };
  if (receipt.state !== "committed") return { ...failed("uncertain", { state: receipt.state }), receipt };
  const fields = "revision" in r
    ? { revision: revision(r.revision), affected: r.affected.map(binding), attestation: r.attestation && attestation(r.attestation) }
    : { bindingRev: r.bindingRev };
  return { status: "committed", fields, receipt };
}
