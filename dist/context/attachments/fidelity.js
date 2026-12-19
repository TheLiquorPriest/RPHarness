// PLAN §3. Pi documents retain a receipt for each placement, never another
// copy of the attachment. A blocked item is indistinguishable from an absent one.
import { defineDocFamily } from "@earendil-works/pi-durable";
import { tokens } from "../../models/estimate/calibration.js";
export const Evidence = defineDocFamily({
    // Keyed by the immutable delivery, outside Pi's forked conversation docs.
    kind: "rph.evidence", family: true, version: 1, scope: "session",
    initial: receipt => receipt, checkpointWhen: () => true,
});
export async function resolveAttachments(guidance, attachments, { doorTokens, ceilingTokens, estimate } = {}) {
    let room = ceilingTokens ?? Infinity;
    const items = attachments.map(({ name, text, required, unreached, outline }) => {
        if (unreached || text === undefined)
            return { name, required, tokens: 0 };
        return { name, required, text, tokens: tokens(text.length, estimate), outline };
    });
    // Required prose has first claim on a shared request budget.
    const whole = new Set();
    for (const priority of [true, false])
        items.forEach((item, i) => {
            if (!!item.required !== priority || item.text === undefined || item.tokens > room)
                return;
            if (!priority && doorTokens !== undefined && item.tokens > doorTokens)
                return;
            room -= item.tokens;
            whole.add(i);
        });
    return Promise.all(items.map(async (item, i) => {
        const { name, text, required, tokens } = item;
        const state = text === undefined ? "missing" : !required ? "reference"
            : whole.has(i) ? "required_read" : "required_outlined";
        const evidence = { name, state, tokens };
        if (text !== undefined && whole.has(i))
            return { evidence, name, text };
        const door = required ? ceilingTokens : Math.min(doorTokens ?? Infinity, ceilingTokens ?? Infinity);
        const label = text === undefined ? await guidance.prompt("tool-notices", { path: name }, "missing")
            : await guidance.prompt("tool-notices", { name, tokens, door }, "door_attached");
        const outline = item.outline?.replace(/\s+/g, " ").trim() ||
            (text === undefined ? undefined : JSON.stringify({ chars: text.length, lines: text.split("\n").length }));
        const notice = [state, label, outline].filter(Boolean).join(" ");
        return { evidence, name, text: notice };
    }));
}
export async function recordEvidence(tx, conversationId, key, items) {
    if (items.length)
        await tx.doc(Evidence, conversationId + ":" + key, { conversationId, items });
}
//# sourceMappingURL=fidelity.js.map