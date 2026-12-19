export const RAW_TITLE_RE = /^(?:(?:talk|chat|session|thread|conv|assistant)[-_]?[0-9a-f-]{6,}|st-[a-z0-9_-]+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
export function isRawMachineTitle(title) {
    const trimmed = title?.trim() ?? "";
    return !trimmed || RAW_TITLE_RE.test(trimmed);
}
export function sessionKindLabel(kind) {
    switch (kind) {
        case "assistant": return "Assistant Thread";
        case "actor": return "Actor Session";
        case "standing": return "Standing Thread";
        default: return "Session";
    }
}
export function formatShortDate(timestamp) {
    const d = new Date(timestamp && Number.isFinite(timestamp) ? timestamp : Date.now());
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    return `${mm}/${dd}/${d.getFullYear()}`;
}
export const RPH_EXEC_EXIT = { DONE: 0, PARKED: 2, FAILED: 3 };
//# sourceMappingURL=types.js.map