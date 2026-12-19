// PLAN §§3,6. Pi's session scope addresses the whole SQLite file. Route its
// RPH families once, using explicit ownership, never text or substring matches.
import type { JsonObject } from "@earendil-works/pi-durable";
import type { JsonValue } from "rp-harness/contracts";
import type { Document, Seat } from "./pg-seat.ts";
import { readLegacyDoc } from "./sqlite-migrator.ts";

export const legacyKinds = new Set([
  "rph.said", "rph.helper-outcome", "rph.inbox", "rph.standing", "rph.stretch", "rph.shared.head",
]);
type Owner = number | string;
type Part = { doc: Document; version: number; field: string; key: string; value: JsonValue };
export type Replacement = { version: number; value: JsonObject };
export type DocumentIndex = Awaited<ReturnType<typeof indexDocuments>>;

function object(value: unknown): value is JsonObject {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

// A withdrawn turn is keyed by conversationId:turn. Its items can name the
// *sending* session. A concrete owner or recipient wins over such nested hints.
function address(key: unknown): Owner | undefined {
  if (typeof key !== "string" || !key) return undefined;
  const id = /^(?:(?:conversation|conv|owner|actor|lead)[:/])?(\d+)(?:[:/]|$)/.exec(key);
  if (id) return Number(id[1]);
  return key.replace(/^session[:/]/, "");
}

function references(value: unknown): Owner[] {
  if (Array.isArray(value)) return value.flatMap(references);
  if (!object(value)) return [];
  for (const key of ["conversationId", "conversation", "conversation_id", "ownerConversationId", "targetConversationId",
    "ownerId", "owner_id", "owner", "recipient"]) {
    const id = value[key];
    if (typeof id === "number" && id > 0) return [id];
    if (typeof id === "string" && id && id !== "0") return [address(id)!];
    if (object(id)) {
      if (typeof id.id === "number" || typeof id.id === "string") return [id.id];
      const refs = references(id);
      if (refs.length) return refs;
    }
  }
  for (const key of ["sessionId", "session", "session_id", "sessionKey"]) {
    const id = value[key];
    if (typeof id === "string" && id) return [id];
  }
  if (Array.isArray(value.conversations) && value.conversations.length) {
    return value.conversations.filter((id): id is number => typeof id === "number");
  }
  return ["scope", "beginAt", "items", "data", "input", "outcome", "value", "cut", "pin"].flatMap(key => references(value[key]));
}

export async function indexDocuments(seat: Seat) {
  const docs = new Map<Owner, Document[]>();
  const parts = new Map<Owner, Part[]>();
  const aliases = new Map<number, string[]>();
  const actors = new Map<string, number>();
  const rooms = new Map<string, Owner[]>();
  const standing = new Map<string, Owner[]>();
  function add<K, T>(map: Map<K, T[]>, owner: K, item: T) {
    const list = map.get(owner);
    if (list) list.push(item);
    else map.set(owner, [item]);
  }

  // Legacy talk/job/standing keys can predate the catalog's generated session ID.
  const names = new Map<string, number | null>();
  for (const [key, id] of Object.entries(seat.keys)) {
    add(aliases, id, key);
    const name = /^(?:talk|agent|job):([^:]+)/.exec(key)?.[1] ?? /^standing:(.+)$/.exec(key)?.[1];
    if (name) names.set(name, names.has(name) && names.get(name) !== id ? null : id);
  }
  for (const [name, id] of names) if (id !== null) add(aliases, id, name);

  function knownAddress(key: unknown): Owner | undefined {
    if (typeof key === "number" && seat.conversations.has(key)) return key;
    if (typeof key !== "string" || !key) return undefined;
    if (seat.sessions.has(key) || seat.keys[key] !== undefined || names.get(key)) return key;
    const owner = address(key);
    if (typeof owner === "number") return seat.conversations.has(owner) ? owner : undefined;
    const name = owner?.split(/[:/]/, 1)[0];
    return name && (seat.sessions.has(name) || names.get(name)) ? name : undefined;
  }

  function metadata(doc: Document): Owner[] {
    if (doc.owner_id) return [doc.owner_id];
    const record = JSON.parse(doc.record) as JsonObject;
    const explicit = references(record);
    if (explicit.length) return explicit;
    for (const key of [record.scope_key, record.document_key, doc.key_value, record.key]) {
      const owner = knownAddress(key);
      if (owner !== undefined) return [owner];
    }
    return [];
  }

  const session: Document[] = [];
  for (const doc of seat.documents) {
    if (doc.scope_kind === "conversation") add(docs, doc.owner_id, doc);
    else if (doc.scope_kind === "task") {
      const owner = seat.taskOwners.get(doc.owner_id);
      if (owner !== undefined) add(docs, owner, doc);
    } else if (doc.scope_kind === "session" && doc.kind !== "rph.key") session.push(doc);
  }

  function roomOwners(value: JsonObject): Owner[] {
    const refs = references(value);
    if (refs.length || !Array.isArray(value.members)) return refs;
    return value.members.flatMap(member => {
      if (typeof member !== "string") return references(member);
      return actors.get(member) ?? address(member) ?? [];
    });
  }

  // Split indexes by row. Never copy their unfiltered historical revisions.
  const indexes = ["rph.actors", "rph.rooms", "rph.pending-approvals", "rph.pending-questions", "rph.session.bindings"];
  for (const kind of indexes) {
    for (const doc of session) {
      if (doc.kind !== kind || doc.retired_at !== null) continue;
      const { value, version } = await readLegacyDoc(seat.db, doc.id);
      if (kind === "rph.session.bindings") {
        for (const [key, id] of Object.entries(value.bySession ?? {})) {
          if (typeof id !== "number") continue;
          seat.bindings.set(key, id);
          add(parts, key, { doc, version, field: "bySession", key, value: id });
        }
        for (const [key, id] of Object.entries(value.byConversation ?? {})) {
          if (typeof id === "string") add(parts, id, { doc, version, field: "byConversation", key, value: id });
        }
        continue;
      }
      const field = kind.startsWith("rph.pending-") ? "byTask" : "byId";
      if (kind === "rph.rooms" && !object(value.byId)) {
        for (const owner of [...metadata(doc), ...references(value)]) add(docs, owner, doc);
        continue;
      }
      for (const [key, item] of Object.entries(value[field] ?? {})) {
        if (!object(item)) continue;
        let owners: Owner[];
        if (kind === "rph.actors") {
          if (typeof item.conversationId !== "number") continue;
          if (typeof item.id === "string") actors.set(item.id, item.conversationId);
          owners = [item.conversationId];
        } else if (kind === "rph.rooms") {
          owners = roomOwners(item);
          rooms.set(key, owners);
        } else {
          const owner = seat.taskOwners.get(Number(key));
          owners = owner === undefined ? references(item) : [owner];
        }
        for (const owner of new Set(owners)) add(parts, owner, { doc, version, field, key, value: item });
      }
    }
  }

  // Standing indexes identify inbox and stretch documents whose keys are opaque.
  // Likewise room message/part keys refer back to their owning room.
  async function route(doc: Document) {
    let owners = metadata(doc);
    if (!owners.length && doc.kind === "rph.room.message") owners = rooms.get(doc.key_value.replace(/:\d+$/, "")) ?? [];
    if (!owners.length && doc.kind === "rph.room.part" && doc.key_value.startsWith("[")) {
      owners = rooms.get("room:" + JSON.parse(doc.key_value)[0]) ?? [];
    }
    if (!owners.length) owners = standing.get(doc.kind + ":" + doc.key_value) ?? [];
    if (doc.retired_at === null && (doc.kind === "rph.standing" ||
      (!owners.length && (legacyKinds.has(doc.kind) ||
        ["rph.room", "rph.room.inbox", "rph.delegate", "rph.evidence", "rph.actor.state"].includes(doc.kind))))) {
      const { value } = await readLegacyDoc(seat.db, doc.id);
      // Older migrations projected withdrawn turns into session inboxes. Their
      // saved address has the same precedence as the original document key.
      if (!owners.length && object(value.legacySource)) {
        const source = knownAddress(value.legacySource.owner) ?? knownAddress(value.legacySource.key);
        if (source !== undefined) owners = [source];
      }
      if (!owners.length) owners = doc.kind === "rph.room" ? roomOwners(value) : references(value);
      if (!owners.length && doc.kind === "rph.room.inbox" && object(value.waiters)) {
        owners = Object.keys(value.waiters).flatMap(key => seat.taskOwners.get(Number(key)) ?? []);
      }
      if (doc.kind === "rph.standing") {
        for (const [field, family] of [["stretches", "rph.stretch"], ["inbox", "rph.inbox"]]) {
          const items = value[field];
          if (Array.isArray(items)) for (const id of items) standing.set(family + ":" + id, owners);
        }
      }
    }
    if (!owners.length && doc.kind === "rph.room") owners = rooms.get(doc.key_value) ?? [];
    if (doc.kind === "rph.room") rooms.set(doc.key_value, owners);
    for (const owner of new Set(owners)) add(docs, owner, doc);
  }
  for (const doc of session) if (doc.kind === "rph.standing" || doc.kind === "rph.room") await route(doc);
  for (const doc of session) if (!indexes.includes(doc.kind) && doc.kind !== "rph.standing" && doc.kind !== "rph.room") await route(doc);

  function select(sessionId: string, target: number, convSet: Set<number>) {
    const owners = new Set<Owner>([sessionId, ...convSet]);
    for (const id of convSet) for (const key of aliases.get(id) ?? []) owners.add(key);
    const selected = new Set<Document>();
    const replacements = new Map<number, Replacement>();
    for (const owner of owners) {
      for (const doc of docs.get(owner) ?? []) selected.add(doc);
      for (const { doc, version, field, key, value } of parts.get(owner) ?? []) {
        selected.add(doc);
        let replacement = replacements.get(doc.id);
        if (!replacement) {
          replacement = { version, value: {} };
          replacements.set(doc.id, replacement);
        }
        const group = (replacement.value[field] ??= Object.create(null)) as JsonObject;
        if (doc.kind === "rph.actors" && object(value) && value.conversationId === target &&
          typeof value.id === "string" && value.id.startsWith("lead:")) {
          group["actor:lead"] = { ...value, id: "lead", name: value.name === value.id ? "lead" : value.name };
        } else group[key] = value;
      }
    }
    return { documents: [...selected].sort((a, b) => a.id - b.id), replacements };
  }
  return { select };
}
