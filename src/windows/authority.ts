// §5.contracts. A directory is held by the authenticated producer for one
// operation. Names and old names are selectors in that directory only.
import type { Tx } from "@earendil-works/pi-durable";
import { expand, matches } from "../artifacts/declarations";
import { fenceId } from "../artifacts/fences";
import type { Field, JsonValue, Ref, WindowDirectoryEntry as Entry, WindowFacts as ProducerFacts } from "../contract";
import { originalBinding, reference, sameScope, type Binding } from "../harness/authority";
import { isWindowName, memberOf } from "./kept";
import { bytes, check, hash, same, type Right, type Seat, type Target, type WindowAuthority } from "./storage";

export type { Entry };
export interface WindowFacts extends ProducerFacts {
  seat(tx: Tx): Seat | undefined;
}

// Only the original stock facts and their exact comparison include the
// binding. A spread or a second binding must run its own outer check.
const paired = new WeakMap<WindowFacts, { binding: Binding; current: WindowFacts["current"]; held: Binding["current"] }>();
export function boundFacts(binding: Binding, facts: WindowFacts) {
  if (originalBinding(binding)) paired.set(facts, { binding, current: facts.current, held: binding.current });
  return facts;
}

export function owns(seat: Seat | undefined, tx: Tx) {
  if (!seat || seat.closing) return false;
  const session = seat.harness;
  return "ownsTransaction" in session && typeof session.ownsTransaction === "function" && session.ownsTransaction(tx) === true;
}

export function windowAuthority(binding: Binding, facts: WindowFacts, open: () => boolean,
  seat: WindowFacts["seat"]): WindowAuthority {
  const { lease } = binding;
  const { scope, limits, use, agent } = lease;
  const pair = paired.get(facts);
  const aligned = () => lease.store === facts.store && sameScope(scope, facts.scope);
  const exact = () => open() && !!pair && binding.lease === lease && binding.current === pair.held && facts.current === pair.current;
  const current = pair?.binding === binding
    ? () => exact() && facts.current() && exact() && aligned()
    : () => open() && binding.current() && facts.current() && aligned();
  check(current(), "forbidden");
  check(facts.entries.length <= limits.scan, "overloaded");
  const names = new Map<string, Entry>();
  const ids = new Map<string, Entry>();
  const artifacts = new Map<string, Entry>();
  const membership = new Map<string, string>();
  let remaining = limits.nodes;
  for (const source of facts.entries) {
    remaining -= source.members.length + source.aliases.length + source.children.length + source.rights.length + 1;
    check(remaining >= 0 && bytes(source) <= limits.documentBytes, "overloaded");
    const entry = structuredClone(source);
    const { target: t, members } = entry;
    const releaseOnly = !members.length && entry.rights.length === 1 && entry.rights[0] === "release";
    check(t.id && t.membership && t.access && !ids.has(t.id) && (releaseOnly || members.filter(m => m.as === "owner").length === 1) &&
      new Set(members.map(m => m.who)).size === members.length, "forbidden");
    for (const name of [t.name, ...entry.aliases]) {
      check(isWindowName(name) && !names.has(name), "forbidden");
      names.set(name, entry);
    }
    ids.set(t.id, entry);
    if (t.artifact) {
      check(!artifacts.has(t.artifact), "forbidden");
      artifacts.set(t.artifact, entry);
    }
    membership.set(t.id, members.reduce((d, { who, as }) => hash([d, { section: "members", who, as }]), hash([])));
  }

  const directory = (t: Target) => {
    const entry = ids.get(t.id);
    check(current() && entry && same(entry.target, t), "forbidden");
    return entry;
  };
  function allowed(t: Target, right: Right) {
    const entry = directory(t);
    if (!entry.rights.includes(right)) return false;
    const role = agent && entry.members.find(m => m.who === memberOf(agent))?.as;
    if (use.kind === "recover") return right === "release";
    if (right === "read") return !agent || !!role || entry.members.some(m => m.as === "reader" && m.who === "*");
    if (t.state !== "active" || t.life === "turn" && !scope.turn) return false;
    if (right === "project") return use.kind === "evidence" && use.action === "publish";
    if (right === "release") return use.kind === "effect";
    if (right === "pin") return use.kind === "effect";
    if (!facts.writable(t, right)) return false;
    if (use.kind === "command") return use.action === "tell" && right === "say" && !agent;
    if (use.kind === "artifact") return !!t.artifact && (use.action === right ||
      (use.action === "amend" && right === "lock")) && (!agent || role === "owner" || (right === "revise" && role === "writer"));
    if (!(use.kind === "effect" && use.local || use.kind === "evidence" && use.action === "record")) return false;
    return role === "owner" || !!role && (right === "say" || right === "reopen" || right === "revise" && role === "writer");
  }
  return {
    current,
    owns: tx => current() && owns(seat(tx), tx),
    resolve(a) {
      if (!current()) return;
      return ("name" in a ? names.get(a.name) : "id" in a ? ids.get(a.id) : artifacts.get(a.artifact))?.target;
    },
    read(t, field, section) {
      // allowed checks the live grant and exact target. Membership is
      // local to that directory. Only the field callback can change it.
      return allowed(t, "read") && (!section || section.count === ids.get(t.id)!.members.length &&
        membership.get(t.id) === section.digest) && (!field || facts.field(t, field) && current());
    },
    initial(t) {
      const { members, children } = directory(t);
      return structuredClone({ members, children });
    },
    allows: (t, right, field) => allowed(t, right) && (!field || facts.field(t, field)) && current(),
    pin: (t, ref, fence, held) => current() && !!facts.pin?.(t, ref, fence, held),
    pinOwner(fence) {
      check(current() && (use.kind === "recover" || use.kind === "effect" &&
        fence === fenceId(scope, use.intent, use.action, use.bindingRev)), "forbidden");
      const { op, index } = use.kind === "recover" ? use : use.intent;
      return hash([scope, lease.store, lease.root, op, index]);
    },
    visible: ref => current() && reference(ref, scope.path.space) && facts.visible(ref),
    references(t, key, value) {
      const d = directory(t).definition?.schema;
      check(d?.storage === "window", "forbidden");
      const f = d.fields ? Object.hasOwn(d.fields, key) && d.fields[key] : d.parts.find(p => matches(p, key));
      check(f, "forbidden");
      const out: Ref[] = [];
      let nodes = limits.nodes;
      function visit(field: Field, item: JsonValue | undefined, depth: number) {
        check(--nodes >= 0 && depth <= limits.depth, "overloaded");
        const spec = expand(field);
        if (item === undefined && spec.required === false || "enum" in spec) return;
        if (spec.type === "ref") {
          const r = item as unknown as Ref;
          check(reference(r, scope.path.space) && facts.visible(r), "forbidden");
          out.push(r);
        } else if (spec.type === "record") {
          check(item && typeof item === "object" && !Array.isArray(item));
          for (const [name, child] of Object.entries(spec.fields)) visit(child, item[name], depth + 1);
        } else if (spec.type === "list") {
          check(Array.isArray(item));
          for (const child of item) visit(spec.items, child, depth + 1);
        }
      }
      visit(f, value, 1);
      return out;
    },
    proof(t, content, proof, parts) {
      const { ref, digest, ...data } = proof;
      const grant = facts.witness?.(t, proof);
      if (!grant || !grant.membership || grant.sources.length !== parts.length) return false;
      const { role, membership, sources } = grant;
      return same(directory(t).definition?.ref, proof.definition) && same(scope.path, proof.scope) &&
        proof.kind === "lock" && role.kind === "role" && role.id === t.artifact && role.part === proof.role &&
        reference(role, scope.path.space) && role.digest === hash([scope.path, t.artifact, proof.by, proof.role, role.rev]) &&
        proof.artifact.id === t.artifact && proof.artifact.digest === hash([proof.definition, parts.map((r, i) => [r, sources[i]]), content]) &&
        digest === ref.digest && digest === hash([data, role, membership]) && current();
    },
  };
}
