import { StorageRequestError } from "@earendil-works/pi-durable";
export const parseJson = (value) => JSON.parse(value);
export const encodeJson = (value) => JSON.stringify(value);
export function scopeColumns(scope) {
    switch (scope.kind) {
        case "session":
            return { scopeKind: "session", ownerId: 0 };
        case "conversation":
            return { scopeKind: "conversation", ownerId: scope.conversationId };
        case "task":
            return { scopeKind: "task", ownerId: scope.taskId };
    }
}
export function addressParts(address) {
    const scope = scopeColumns(address.scope);
    return {
        kind: address.kind,
        ...scope,
        family: address.key === undefined ? 0 : 1,
        keyValue: address.key ?? "",
    };
}
export function addressColumnsKey(kind, scopeKind, ownerId, family, keyValue) {
    return JSON.stringify([kind, scopeKind, ownerId, family, keyValue]);
}
export function addressKey(address) {
    const parts = addressParts(address);
    return addressColumnsKey(parts.kind, parts.scopeKind, parts.ownerId, parts.family, parts.keyValue);
}
export function isCurrentOnly(record) {
    return record.scope.kind !== "conversation" || record.history === "latest";
}
export function scanStart(requested, cursor, fallback) {
    if (requested !== undefined && requested !== "ascending" && requested !== "descending") {
        throw new StorageRequestError(`Invalid scan order: ${String(requested)}`);
    }
    if (cursor === undefined)
        return { order: requested ?? fallback, after: undefined };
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
export function cursorAfterId(cursor) {
    const after = cursor?.after;
    if (after === undefined)
        return undefined;
    if (typeof after !== "number" || !Number.isSafeInteger(after)) {
        throw new StorageRequestError("Invalid storage cursor");
    }
    return after;
}
export function buildPage(values, limit, order = "ascending") {
    const items = values.slice(0, limit);
    if (values.length <= limit)
        return { items };
    return { items, next: { after: items.at(-1).id, order } };
}
//# sourceMappingURL=rows.js.map