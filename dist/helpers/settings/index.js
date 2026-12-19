// PLAN §1, 2.1.1.2. Pure RPH 2.1.1 settings registry, config level merge, value validation,
// shipped guidance path, connection place key, and closing-harness error.
import { dirname, isAbsolute, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
const NAMED_PARTS = new Set(["<connection>", "<definition>", "<profile>", "<selector>", "<key>", "<tool>"]);
function keyParts(key, names) {
    let at = 0;
    return key.split(".").map(part => {
        if (!NAMED_PARTS.has(part) || names === undefined)
            return part;
        const name = typeof names === "string" ? names : names[at];
        at += 1;
        return name ?? part;
    });
}
export function valueWords(value) {
    return typeof value === "number" && !Number.isFinite(value) ? String(value) : JSON.stringify(value);
}
function takesWords(def) {
    const t = def.takes;
    const what = t.type === "whole"
        ? t.most === undefined ? `a whole number, at least ${t.least}` : `a whole number from ${t.least} to ${t.most}`
        : t.type === "number"
            ? t.least === undefined
                ? t.most === undefined ? "a number" : `a number, at most ${t.most}`
                : t.most === undefined ? `a number, at least ${t.least}` : `a number from ${t.least} to ${t.most}`
            : t.type === "oneOf"
                ? `one of ${t.values.join(", ")}`
                : t.type === "yesNo"
                    ? "true or false"
                    : t.type === "text"
                        ? "a line of text"
                        : t.type === "texts"
                            ? "a list of names"
                            : `a mapping of names, each one of ${t.values.join(", ")}`;
    return def.orNone === true ? `${what}, or ~ for ${def.none ?? "none"}` : what;
}
export function checkSettingValue(def, value, names) {
    const key = keyParts(def.key, names).join(".");
    const refused = { ok: false, why: `${key} takes ${takesWords(def)}, not ${valueWords(value)}.` };
    if (value === null)
        return def.orNone === true ? { ok: true, value: null } : refused;
    const t = def.takes;
    switch (t.type) {
        case "whole":
            return typeof value === "number" && Number.isInteger(value) && value >= t.least && (t.most === undefined || value <= t.most)
                ? { ok: true, value } : refused;
        case "number":
            return typeof value === "number" && Number.isFinite(value) && (t.least === undefined || value >= t.least) && (t.most === undefined || value <= t.most)
                ? { ok: true, value } : refused;
        case "oneOf":
            return typeof value === "string" && t.values.includes(value) ? { ok: true, value } : refused;
        case "yesNo":
            return typeof value === "boolean" ? { ok: true, value } : refused;
        case "text":
            return typeof value === "string" && value.trim() !== "" ? { ok: true, value: value.trim() } : refused;
        case "texts": {
            if (!Array.isArray(value))
                return refused;
            const valid = value.filter((item) => typeof item === "string" && item.trim() !== "");
            if (valid.length === value.length)
                return { ok: true, value: valid };
            const bad = value.filter(item => typeof item !== "string" || item.trim() === "").map(valueWords);
            return { ok: false, why: `${key} takes a list of names, and ${bad.join(", ")} ${bad.length === 1 ? "is not one" : "are not names"}.`, kept: valid };
        }
        case "choices": {
            if (typeof value !== "object" || Array.isArray(value))
                return refused;
            const kept = {};
            const bad = [];
            for (const [name, choice] of Object.entries(value)) {
                if (name.trim() !== "" && typeof choice === "string" && t.values.includes(choice))
                    kept[name] = choice;
                else
                    bad.push(`${valueWords(name)}: ${valueWords(choice)}`);
            }
            if (bad.length === 0)
                return { ok: true, value: kept };
            return { ok: false, why: `${key} takes a mapping of names, each one of ${t.values.join(", ")}, and ${bad.join(", ")} ${bad.length === 1 ? "is not one" : "are not"}.`, kept };
        }
    }
}
function isMapping(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
export const mergedConfig = function merged(far, near) {
    const out = { ...far };
    for (const [key, value] of Object.entries(near)) {
        const before = out[key];
        out[key] = isMapping(before) && isMapping(value) ? merged(before, value) : value;
    }
    return out;
};
function freezeDeep(value) {
    if (typeof value === "object" && value !== null) {
        for (const inner of Object.values(value))
            freezeDeep(inner);
        Object.freeze(value);
    }
    return value;
}
export const SETTINGS = freezeDeep([
    {
        key: "compaction.reserveTokens",
        takes: { type: "whole", least: 0 },
        default: 16384,
        perConnection: false,
        name: "Tokens kept free for compaction",
        about: "Context headroom reserved so Pi CompactionTask summarizes before hitting the model's window limit.",
    },
    {
        key: "compaction.keepRecentTokens",
        takes: { type: "whole", least: 0 },
        default: 20000,
        perConnection: false,
        name: "Recent tokens kept verbatim on compaction",
        about: "Recent conversation tokens retained uncompacted when Pi CompactionTask summarizes older entries.",
    },
    {
        key: "compaction.backgroundTokens",
        takes: { type: "whole", least: 0 },
        default: 0,
        orNone: true,
        none: "no background threshold",
        perConnection: false,
        name: "Background compaction threshold",
        about: "Token count at which Pi CompactionTask prepares a summary in the background.",
    },
    {
        key: "compaction.keepTurns",
        takes: { type: "whole", least: 0 },
        default: 6,
        perConnection: false,
        name: "Recent turns kept before compaction",
        about: "Minimum number of recent turns preserved verbatim when compacting a session.",
    },
    {
        key: "results.doorTokens",
        takes: { type: "whole", least: 0 },
        default: 4000,
        orNone: true,
        none: "no inline limit",
        perConnection: false,
        name: "Attachment outline threshold",
        about: "Attachments larger than this token count are surfaced as sized references until opened.",
    },
    {
        key: "calls.retries",
        takes: { type: "whole", least: 0 },
        default: 3,
        perConnection: false,
        name: "Model call retries",
        about: "How many times a failed model call is retried before giving up.",
    },
    {
        key: "calls.refusalRetries",
        takes: { type: "whole", least: 0 },
        default: 1,
        perConnection: false,
        name: "Refusal retries",
        about: "How many times a classified refusal is retried before falling back or stopping.",
    },
    {
        key: "calls.retryWaitSeconds",
        takes: { type: "number", least: 0 },
        default: 2,
        perConnection: false,
        name: "Wait before retrying a model call",
        about: "Base wait in seconds before retrying a failed model call.",
    },
    {
        key: "calls.refusalFallback",
        takes: { type: "text" },
        default: null,
        orNone: true,
        none: "no fallback connection",
        perConnection: false,
        name: "Refusal fallback connection",
        about: "Optional fallback provider/model route used when the primary model refuses.",
    },
    {
        key: "calls.silentAfterSeconds",
        takes: { type: "number", least: 0 },
        default: 120,
        orNone: true,
        none: "no silence limit",
        perConnection: false,
        name: "Silent model call wait",
        about: "Seconds a model stream may stay silent before the call is retried.",
    },
    {
        key: "tokens.charsPerToken",
        takes: { type: "number", least: 0.1 },
        default: 4,
        perConnection: false,
        name: "Initial characters per token",
        about: "Starting estimate for characters per token before calibration learns from live usage.",
    },
    {
        key: "tokens.pictureTokens",
        takes: { type: "whole", least: 0 },
        default: 1200,
        perConnection: false,
        name: "Tokens counted per picture",
        about: "Estimated token budget counted for each image block attached to a turn.",
    },
    {
        key: "tools.perCall",
        takes: { type: "whole", least: 1 },
        default: 50,
        perConnection: false,
        name: "Items returned per tool page",
        about: "Default page size for bounded file, search, and history tool reads.",
    },
    {
        key: "tools.maxAnswerBytes",
        takes: { type: "whole", least: 1024 },
        default: 262144,
        perConnection: false,
        name: "Maximum tool response bytes",
        about: "Maximum bytes accepted for a single external HTTP or tool response.",
    },
    {
        key: "tools.reader",
        takes: { type: "text" },
        default: "reader",
        orNone: true,
        none: "no reader agent",
        perConnection: false,
        name: "Reader agent definition",
        about: "Agent definition used when delegating large document reads.",
    },
    {
        key: "tools.fixedTokens",
        takes: { type: "whole", least: 0 },
        default: 10000,
        perConnection: false,
        name: "Fixed tool list token mark",
        about: "Advisory token budget for an agent's fixed tool schemas.",
    },
    {
        key: "turn.lead",
        takes: { type: "text" },
        default: "author",
        perConnection: false,
        name: "Lead agent for a turn",
        about: "Agent definition that leads a story turn.",
    },
    {
        key: "resume.turns",
        takes: { type: "whole", least: 0 },
        default: 0,
        perConnection: false,
        name: "Automatic resume attempts",
        about: "How many interrupted turns resume automatically on startup.",
    },
    {
        key: "progress.silenceSeconds",
        takes: { type: "number", least: 0 },
        default: 15,
        perConnection: false,
        name: "Progress silence interval",
        about: "Seconds between heartbeat progress updates while a turn is working.",
    },
    {
        key: "progress.thinking",
        takes: { type: "oneOf", values: ["lines", "lead", "all"] },
        default: "all",
        perConnection: false,
        name: "Thinking visibility",
        about: "Whose reasoning streams into the chat thinking block.",
    },
    {
        key: "reply.form",
        takes: { type: "oneOf", values: ["tool", "text", "auto"] },
        default: "auto",
        perConnection: false,
        name: "Reply writing form",
        about: "How the lead writes its reply.",
    },
    {
        key: "connections.<connection>.reply.form",
        takes: { type: "oneOf", values: ["tool", "text", "auto"] },
        default: null,
        orNone: true,
        none: "as reply.form sets",
        perConnection: true,
        name: "Reply writing form for connection",
        about: "Per-connection override for reply.form.",
    },
    {
        key: "reply.partsAtOnce",
        takes: { type: "whole", least: 1 },
        default: 4,
        perConnection: false,
        name: "Reply parts written at once",
        about: "Maximum reply draft parts prepared concurrently.",
    },
    {
        key: "reply.releaseParts",
        takes: { type: "yesNo" },
        default: true,
        perConnection: false,
        name: "Release reply parts as ready",
        about: "Whether finished reply parts stream to the chat as they complete.",
    },
    {
        key: "codemode.maxOutputChars",
        takes: { type: "whole", least: 0 },
        default: 32000,
        orNone: true,
        none: "no character limit",
        perConnection: false,
        name: "Codemode output character limit",
        about: "Maximum characters returned from one codemode script execution.",
    },
    {
        key: "codemode.maxOutputTokens",
        takes: { type: "whole", least: 0 },
        default: 8000,
        orNone: true,
        none: "no token limit",
        perConnection: false,
        name: "Codemode output token limit",
        about: "Maximum estimated tokens returned from one codemode script execution.",
    },
    {
        key: "limits.turn.calls",
        takes: { type: "whole", least: 1 },
        default: null,
        orNone: true,
        none: "no limit",
        perConnection: false,
        name: "Calls in a turn",
        about: "Optional limit on model calls in a single turn; unset means no limit.",
    },
]);
function resolveShippedRoot() {
    const env = process.env.RPH_GUIDANCE_DIR;
    if (env) {
        const abs = env.startsWith("file:")
            ? fileURLToPath(env)
            : isAbsolute(env)
                ? env
                : import.meta.url?.startsWith("file:")
                    ? fileURLToPath(new URL(env, import.meta.url))
                    : resolve(env);
        return abs.endsWith(sep) ? abs : abs + sep;
    }
    const here = dirname(fileURLToPath(import.meta.url));
    const root = resolve(here, "../../../guidance");
    return root.endsWith(sep) ? root : root + sep;
}
export const SHIPPED_GUIDANCE = resolveShippedRoot();
function addressOf(baseUrl) {
    const address = baseUrl?.trim() ?? "";
    if (address === "")
        return null;
    try {
        const url = new URL(address);
        return `${url.origin}${url.pathname}`.replace(/\/+$/, "");
    }
    catch {
        return address;
    }
}
export function placeOf(provider, baseUrl, asked = [], settings = {}) {
    const beside = Object.keys(settings).filter(name => asked.includes(name)).sort();
    const place = [provider, addressOf(baseUrl)];
    if (beside.length > 0)
        place.push(Object.fromEntries(beside.map(name => [name, settings[name]])));
    return JSON.stringify(place);
}
export class HarnessClosed extends Error {
    code = "harness_closed";
    entry;
    constructor(entry, words) {
        super(words === "" ? `harness_closed: ${entry}` : words);
        this.entry = entry;
        this.name = "HarnessClosed";
    }
}
//# sourceMappingURL=index.js.map