const size = 2 ** 30;
export class HeightCache {
    tree = new Map();
    origin = size / 2;
    estimate;
    constructor(estimate = 112) {
        this.estimate = estimate;
    }
    // Prefix sum through (end - 1). Leave room on the left for prepended pages.
    sum(end) {
        let total = 0;
        for (let i = this.origin + end; i > 0; i -= i & -i)
            total += this.tree.get(i) ?? 0;
        return total;
    }
    offset(index) {
        return index * this.estimate + this.sum(index) - this.sum(0);
    }
    measure(index, height) {
        if (!Number.isFinite(height) || height <= 0)
            return 0;
        const delta = height - this.estimate - this.sum(index + 1) + this.sum(index);
        if (Math.abs(delta) < 0.25)
            return 0;
        for (let i = this.origin + index + 1; i <= size; i += i & -i)
            this.tree.set(i, (this.tree.get(i) ?? 0) + delta);
        return delta;
    }
    prepend(count) {
        this.origin -= count;
    }
    indexAt(top, count) {
        let low = 0, high = count;
        while (low < high) {
            const mid = Math.floor((low + high) / 2);
            if (this.offset(mid + 1) <= top)
                low = mid + 1;
            else
                high = mid;
        }
        return low;
    }
}
export function computeVisibleRange(count, scrollTop, viewport, cache, overscan = 4) {
    const first = cache.indexAt(Math.max(0, scrollTop), count);
    const last = cache.indexAt(scrollTop + viewport, count);
    const start = Math.max(0, first - overscan);
    const end = Math.min(count, last + 1 + overscan, start + 45);
    return { start, end, before: cache.offset(start), after: cache.offset(count) - cache.offset(end) };
}
export function isPinned(scrollTop, height, viewport) {
    return height - viewport - scrollTop <= 48;
}
export function itemKey(item) {
    return item.kind === "entry" ? item.entry.id : item.kind === "gap" ? "gap-" + item.after : "earlier";
}
// Entry IDs have holes and a gap can shrink. Seek the actual first visible entry.
export function findEntry(items, id) {
    let lo = 0, hi = items.length;
    while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        const item = items[mid];
        const position = item.kind === "entry" ? item.entry.id : item.kind === "gap" ? item.after : -1;
        if (position < id)
            lo = mid + 1;
        else
            hi = mid;
    }
    return lo;
}
export function classifyEntry(entry) {
    switch (entry.kind) {
        case "rph.room.speech": return "speech";
        case "pi.compaction": return "compaction";
        case "pi.reset": return "reset";
        case "pi.tool-call":
        case "pi.tool-result": return "tool";
        case "pi.user": return "user";
        case "pi.assistant": return "assistant";
        default: return "event";
    }
}
//# sourceMappingURL=virtualizer.js.map