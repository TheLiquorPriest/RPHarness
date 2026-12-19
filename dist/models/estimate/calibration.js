import { getSystemMessageText } from "@earendil-works/pi-ai/utils/text";
import { DEFAULT_COMPACTION_POLICY } from "@earendil-works/pi-durable";
export const PI_CHARS_PER_TOKEN = 3.5;
export function estimateMessageChars(message, options = {}) {
    if (message.role === "system")
        return getSystemMessageText(message).length +
            (message.toolsAdded ? JSON.stringify(message.toolsAdded).length : 0) +
            (message.toolsRemoved ? JSON.stringify(message.toolsRemoved).length : 0);
    if (typeof message.content === "string")
        return message.content.length;
    let chars = 0;
    for (const block of message.content) {
        switch (block.type) {
            case "text":
                chars += block.text.length;
                break;
            case "thinking":
                chars += block.thinking.length;
                break;
            case "toolCall":
                chars += block.name.length + JSON.stringify(block.arguments).length;
                break;
            case "image":
                chars += options.imageTokens === undefined ? options.imageChars ?? 4800
                    : options.imageTokens * (options.charsPerToken ?? PI_CHARS_PER_TOKEN);
                break;
        }
    }
    return chars;
}
export function tokens(chars, estimate) {
    return Math.ceil(chars / (estimate?.charsPerToken ?? PI_CHARS_PER_TOKEN));
}
export function createCalibration(initial = {}, weight = 0.2) {
    if (!(weight > 0 && weight <= 1) || !(Number.isFinite(initial.charsPerToken ?? 1) && (initial.charsPerToken ?? 1) > 0))
        throw new Error("estimate_options");
    const learned = new Map();
    function estimate(key) {
        return { ...initial, charsPerToken: learned.get(key) ?? initial.charsPerToken ?? PI_CHARS_PER_TOKEN };
    }
    return { estimate,
        observe(key, messages, usage) {
            const options = estimate(key);
            const input = usage.input + usage.cacheRead + usage.cacheWrite;
            if (input <= 0)
                return;
            let chars = 0, images = 0;
            for (const message of messages) {
                chars += estimateMessageChars(message, { ...options, imageTokens: 0 });
                if (typeof message.content !== "string")
                    for (const block of message.content)
                        if (block.type === "image")
                            images++;
            }
            const sample = chars / (input - images * (options.imageTokens ??
                tokens(options.imageChars ?? 4800, options)));
            if (sample > 0 && Number.isFinite(sample)) {
                const previous = learned.get(key);
                learned.set(key, previous === undefined ? sample : previous + weight * (sample - previous));
            }
        },
        // Pi 1.10 selectCut counts at 3.5 chars/token. Express the learned
        // retention target in that unit before Pi chooses a tool-safe boundary.
        policy(settings = {}) {
            const modelOverrides = { ...settings.modelOverrides };
            for (const [key, ratio] of learned) {
                const keep = modelOverrides[key]?.keepRecentTokens ?? settings.keepRecentTokens ?? DEFAULT_COMPACTION_POLICY.keepRecentTokens;
                modelOverrides[key] = { ...modelOverrides[key], keepRecentTokens: Math.ceil(keep * ratio / PI_CHARS_PER_TOKEN) };
            }
            return { ...settings, modelOverrides, enabled: true };
        },
    };
}
//# sourceMappingURL=calibration.js.map