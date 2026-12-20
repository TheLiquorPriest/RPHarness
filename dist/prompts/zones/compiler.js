// CONTRACT-SPEC §3.1. Pi AI supplies provider cache controls and model estimates.
// The host's slot volatility, ordering and prefix diagnostics are absent from Pi.
import { createHash } from "node:crypto";
import { tokens } from "../../models/estimate/calibration.js";
export class PromptZoneViolationError extends Error {
    code = "prompt_zone_violation";
    blockId;
    zone;
    volatility;
    constructor(block) {
        super("prompt_zone_violation");
        this.name = "PromptZoneViolationError";
        this.blockId = block.id;
        this.zone = block.zone;
        this.volatility = block.volatility;
    }
}
const zones = [0, 1, 2, 3];
const volatility = ["static", "session_stable", "working_set", "volatile"];
// JSON tuples have unambiguous field and block boundaries, even for embedded
// newlines, quotes and lone surrogates. Never hash object insertion order.
function frame(block) {
    return JSON.stringify([block.zone, block.id, block.slot, block.role, block.content, block.volatility, block.orderIndex]);
}
// Keep local per-block digests without retaining the prompt or extending the
// public breakdown shape. A serialized prompt can be compared from its blocks.
const fingerprints = new WeakMap();
export function compileZonedPrompt(blocks, options = {}) {
    const sorted = blocks.map((block, index) => {
        const rank = volatility.indexOf(block.volatility);
        const order = block.orderIndex ?? index;
        if (!zones.includes(block.zone) || rank < 0 || rank > block.zone || !Number.isFinite(order))
            throw new PromptZoneViolationError(block);
        return { block, order };
    }).sort((a, b) => a.block.zone - b.block.zone || a.order - b.order ||
        (a.block.id < b.block.id ? -1 : a.block.id > b.block.id ? 1 : 0)).map(item => item.block);
    const ephemeral = options.supportsEphemeralBreakpoints ??
        (options.provider === "anthropic" || options.api === "anthropic-messages" || options.cacheControlFormat === "anthropic");
    const prefix = createHash("sha256");
    const systemBlocks = [];
    const workingSetBlocks = [];
    const volatileBlocks = [];
    const stateless = options.statelessWindow === true;
    let index = 0;
    let totalEstimatedTokens = 0;
    const breakdown = zones.map(zone => {
        const segments = stateless || zone < 2 ? systemBlocks : zone === 2 ? workingSetBlocks : volatileBlocks;
        const blockIds = [];
        const hashes = [];
        let checkpoint = -1;
        let estimatedTokens = 0;
        while (sorted[index]?.zone === zone) {
            const block = sorted[index++];
            const { id, slot, role, content } = block;
            blockIds.push(id);
            prefix.update(frame(block));
            hashes.push(prefix.copy().digest("hex"));
            estimatedTokens += tokens(content.length, options.estimate);
            if (ephemeral && zone < 3 && segments === systemBlocks && content.length)
                checkpoint = segments.length;
            segments.push({ id, zone, slot, role, type: "text", text: content });
        }
        if (checkpoint >= 0)
            segments[checkpoint] = { ...segments[checkpoint], cacheControl: { type: "ephemeral" } };
        totalEstimatedTokens += estimatedTokens;
        const row = { zone, blockIds, estimatedTokens, prefixHash: hashes.at(-1) ?? prefix.copy().digest("hex"),
            cacheBreakpointApplied: checkpoint >= 0 };
        fingerprints.set(row, hashes);
        return row;
    });
    return { blocks: sorted, systemBlocks, workingSetBlocks, volatileBlocks, breakdown, totalEstimatedTokens };
}
/** Compare the first differing position only. For a serialized comparison
 * pass both compiled prompts to distinguish edits with unchanged block IDs. */
export function diffPromptZoneBreakdowns(previous, next) {
    const before = "breakdown" in previous ? previous.breakdown : previous;
    const after = "breakdown" in next ? next.breakdown : next;
    let offset = 0;
    for (const zone of zones) {
        const left = before.find(row => row.zone === zone);
        const right = after.find(row => row.zone === zone);
        if (left?.prefixHash === right?.prefixHash) {
            offset += left?.blockIds.length ?? 0;
            continue;
        }
        const a = left?.blockIds ?? [], b = right?.blockIds ?? [];
        const oldHashes = left && fingerprints.get(left), newHashes = right && fingerprints.get(right);
        let index = 0;
        while (index < a.length && index < b.length && a[index] === b[index]) {
            if (oldHashes && newHashes) {
                if (oldHashes[index] !== newHashes[index])
                    break;
            }
            else if ("blocks" in previous && "blocks" in next) {
                if (frame(previous.blocks[offset + index]) !== frame(next.blocks[offset + index]))
                    break;
            }
            index++;
        }
        const previousBlockId = a[index], nextBlockId = b[index];
        const ids = [previousBlockId, nextBlockId].filter(id => id !== undefined);
        return { zone, previousBlockId, nextBlockId, blockIds: ids.length ? [...new Set(ids)] : [...a] };
    }
    return undefined;
}
//# sourceMappingURL=compiler.js.map