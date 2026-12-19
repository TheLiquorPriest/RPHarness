import { AgentDoc, CompactionTask, defineExtension, hook, recordUsage } from "@earendil-works/pi-durable";
import { renderTemplate } from "../../guidance/index.js";
import { PI_CHARS_PER_TOKEN } from "../../models/estimate/calibration.js";
import { promptMapSection } from "../window/zoom.js";
// Preserve role boundaries as data. No reasoning, provider signatures or
// encoded image bodies belong in the text summarizer's source.
function transcript(messages) {
    return messages.flatMap(message => {
        if (message.role === "system")
            return [];
        const content = typeof message.content === "string" ? message.content : message.content.map(block => {
            switch (block.type) {
                case "text": return block.text;
                case "image": return { mimeType: block.mimeType };
                case "toolCall": return { name: block.name, arguments: block.arguments };
            }
        }).filter(block => block !== undefined);
        return [JSON.stringify({ role: message.role, content })];
    }).join("\n");
}
export function createContextExtension({ guidance, compactionModel, getHarness, promptMap = {} }) {
    return defineExtension({
        name: "rph.context",
        sections: [promptMapSection(guidance, promptMap)],
        hooks: [hook(CompactionTask, {
                async beforeCompact(request, api, ctx) {
                    // An exception escaping a Pi hook may leave the next hook (or Pi's
                    // English default) in charge. Every path here returns an explicit decision.
                    const decline = { kind: "decline" };
                    try {
                        const ref = compactionModel ?? (await api.snapshot(AgentDoc, api.conversationId, ctx))?.model;
                        const model = ref && api.models.getModel(ref.provider, ref.modelId);
                        if (!model)
                            return decline;
                        const [instructions, carried] = await Promise.all([
                            guidance.prompt("compaction", { instructions: request.instructions }),
                            guidance.resolve(".prompts/carried.md"),
                        ]);
                        if (!instructions || !carried?.body || carried.disabled)
                            return decline;
                        const systemPrompt = [instructions, request.instructions].filter(Boolean).join("\n\n");
                        const source = transcript(request.messages);
                        let offset = 0, summary = "";
                        while (offset < source.length) {
                            const frame = (text) => renderTemplate(carried.body, {
                                compacting: true, run: true, summary, turns: [{ text }],
                            }).trim();
                            const capacity = model.contextWindow > 0
                                ? Math.floor(model.contextWindow * (model.estimate?.charsPerToken ?? PI_CHARS_PER_TOKEN))
                                : Infinity;
                            let end = Math.min(source.length, offset + capacity - systemPrompt.length - frame(" ").length);
                            if (end < source.length && /[\uD800-\uDBFF]/.test(source[end - 1]))
                                end--;
                            if (end <= offset)
                                return decline;
                            const content = frame(source.slice(offset, end));
                            if (!content)
                                return decline;
                            const message = await api.models.completeSimple(model, { systemPrompt,
                                messages: [{ role: "user", content, timestamp: api.now() }],
                            }, { signal: ctx.abortSignal });
                            if (getHarness)
                                await getHarness().commit(tx => recordUsage(tx, api.conversationId, "models", model.provider + "/" + model.id, message.usage), ctx);
                            if (message.stopReason !== "stop" || message.content.some(block => block.type === "toolCall"))
                                return decline;
                            summary = message.content.flatMap(block => block.type === "text" ? [block.text] : []).join("\n").trim();
                            if (!summary)
                                return decline;
                            offset = end;
                        }
                        const content = renderTemplate(carried.body, { run: true, summary }).trim();
                        if (!summary || !content)
                            return decline;
                        return { kind: "summary", summary, model: [{ role: "user", content, timestamp: api.now() }],
                            data: { model: model.id, provider: model.provider, firstKept: request.firstKept } };
                    }
                    catch {
                        return decline;
                    }
                },
            })],
    });
}
//# sourceMappingURL=extension.js.map