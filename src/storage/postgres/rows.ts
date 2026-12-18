// PLAN 2.1.1.10 (W1). Explicit JSON serialization and document address mapping for
// PostgresStorage, preserving __proto__ and prototype-like JSON keys without mutation.
import type { Cursor, DocumentAddress, DocumentRecord, ScanOrder } from "@earendil-works/pi-durable";
import { StorageRequestError } from "@earendil-works/pi-durable";

export const parseJson = <T>(value: string): T => JSON.parse(value) as T;
export const encodeJson = (value: unknown): string => JSON.stringify(value);

export function scopeColumns(scope: DocumentAddress["scope"]): { scopeKind: string; ownerId: number } {
  switch (scope.kind) {
    case "session":
      return { scopeKind: "session", ownerId: 0 };
    case "conversation":
      return { scopeKind: "conversation", ownerId: scope.conversationId };
    case "task":
      return { scopeKind: "task", ownerId: scope.taskId };
  }
}

export function addressParts(address: DocumentAddress) {
  const scope = scopeColumns(address.scope);
  return {
    kind: address.kind,
    ...scope,
    family: address.key === undefined ? 0 : 1,
    keyValue: address.key ?? "",
  };
}

export function addressColumnsKey(
  kind: string,
  scopeKind: string,
  ownerId: number,
  family: number,
  keyValue: string,
): string {
  return JSON.stringify([kind, scopeKind, ownerId, family, keyValue]);
}

export function addressKey(address: DocumentAddress): string {
  const parts = addressParts(address);
  return addressColumnsKey(parts.kind, parts.scopeKind, parts.ownerId, parts.family, parts.keyValue);
}

export function isCurrentOnly(record: DocumentRecord): boolean {
  return record.scope.kind !== "conversation" || record.history === "latest";
}

export function scanStart(
  requested: ScanOrder | undefined,
  cursor: Cursor | undefined,
  fallback: ScanOrder,
): { order: ScanOrder; after: number | undefined } {
  if (requested !== undefined && requested !== "ascending" && requested !== "descending") {
    throw new StorageRequestError(`Invalid scan order: ${String(requested)}`);
  }
  if (cursor === undefined) return { order: requested ?? fallback, after: undefined };
  const after = cursor.after;
  const stored = cursor.order;
  if (typeof after !== "number" || !Number.isSafeInteger(after)) {
    throw new StorageRequestError("Invalid storage cursor");
  }
  if (stored !== undefined && stored !== "ascending" && stored !== "descending") {
    throw new StorageRequestError("Invalid storage cursor");
  }
  const order = stored ?? fallback;
  if (requested !== undefined && requested !== order) {
    throw new StorageRequestError(`The cursor continues a ${order} scan; the query asks for ${requested}`);
  }
  return { order, after };
}

export function cursorAfterId(cursor: Cursor | undefined): number | undefined {
  const after = cursor?.after;
  if (after === undefined) return undefined;
  if (typeof after !== "number" || !Number.isSafeInteger(after)) {
    throw new StorageRequestError("Invalid storage cursor");
  }
  return after;
}

export function buildPage<T extends { readonly id: number }>(
  values: T[],
  limit: number,
  order: ScanOrder = "ascending",
): { items: T[]; next?: Cursor } {
  const items = values.slice(0, limit);
  if (values.length <= limit) return { items };
  return { items, next: { after: items.at(-1)!.id, order } as Cursor };
}
