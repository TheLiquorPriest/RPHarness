import { jsx as _jsx, jsxs as _jsxs } from "preact/jsx-runtime";
import { useMemo } from "preact/hooks";
import { cleanDisplayName, extractLiveThinking, extractThinking, formatTimestamp, humanizeToolName, resolveActorDisplayName, resolveAssistantMeta, summarizeToolStep, } from "./entry-helpers.js";
import { channelName, seatName } from "./multiplex.js";
import { classifyEntry } from "./virtualizer.js";
function inline(text) {
    return text.split(/(\x60[^\x60\n]+\x60|\*\*[^*\n]+\*\*|\*[^*\n]+\*|_[^_\n]+_)/g).map((part, i) => {
        if (i % 2 === 0)
            return part;
        if (part.startsWith("**"))
            return _jsx("strong", { children: part.slice(2, -2) });
        if (part.startsWith("`"))
            return _jsx("code", { children: part.slice(1, -1) });
        return _jsx("em", { children: part.slice(1, -1) });
    });
}
function prose(text) {
    const blocks = [];
    const lines = text.split(/\r?\n/);
    const list = /^\s*([-+*]|\d+\.)\s+(.+)/;
    for (let i = 0; i < lines.length;) {
        const line = lines[i++];
        if (!line.trim())
            continue;
        if (line.startsWith("```")) {
            const start = i;
            while (i < lines.length && !lines[i].startsWith("```"))
                i++;
            blocks.push(_jsx("pre", { children: _jsx("code", { children: lines.slice(start, i++).join("\n") }) }));
            continue;
        }
        const heading = line.match(/^(#{1,6})\s+(.+)/);
        if (heading) {
            const Tag = heading[1].length === 1 ? "h2" : heading[1].length === 2 ? "h3" : "h4";
            blocks.push(_jsx(Tag, { children: inline(heading[2]) }));
            continue;
        }
        if (list.test(line)) {
            const Tag = /^\s*\d/.test(line) ? "ol" : "ul";
            const items = [line];
            while (i < lines.length && list.test(lines[i]))
                items.push(lines[i++]);
            blocks.push(_jsx(Tag, { children: items.map(item => _jsx("li", { children: inline(item.replace(list, "$2")) })) }));
            continue;
        }
        const start = i - 1;
        while (i < lines.length && lines[i].trim() && !list.test(lines[i]) && !/^(?:#|\x60{3})/.test(lines[i]))
            i++;
        blocks.push(_jsx("p", { children: inline(lines.slice(start, i).join("\n")) }));
    }
    return blocks;
}
export function Prose({ text }) {
    const content = useMemo(() => prose(text), [text]);
    return _jsx("div", { class: "prose", children: content });
}
export function liveState(session) {
    return (session.view.docs["pi.live"] ?? {});
}
export function Streaming({ session, speakerName }) {
    const live = liveState(session);
    if (!live.run && !live.compactions?.length) {
        const problem = live.runFailure ?? live.compactionFailure;
        if (!problem)
            return null;
        const reason = "reason" in problem ? problem.reason : "compaction";
        const label = reason === "no_model" ? "Choose a model to continue." : reason === "compaction"
            ? "Couldn’t summarize this window." : reason === "aborted" ? "Reply stopped." : "The reply was interrupted.";
        return _jsx("div", { class: "notice", role: "status", children: label });
    }
    const generation = live.generation;
    const tool = live.tools?.find(t => t.status !== "done");
    const thinking = extractLiveThinking(live);
    const text = generation?.message?.content.map(part => part.type === "text" ? part.text : "").join("") ?? "";
    const phase = live.compactions?.length
        ? "Compacting…"
        : tool
            ? `${humanizeToolName(tool.name)} · ${tool.status}`
            : generation?.retry
                ? "Retrying…"
                : text
                    ? "Writing…"
                    : "Thinking…";
    const label = cleanDisplayName(speakerName) ? `${speakerName} · ${phase}` : phase;
    return _jsxs("article", { class: "turn streaming", "data-rph": "stream", children: [_jsxs("div", { class: "byline", children: [_jsx("span", { class: "pulse" }), _jsx("span", { children: label })] }), thinking && _jsxs("details", { class: "thinking", open: true, "data-rph": "live-thinking", children: [_jsx("summary", { children: "Thought process" }), _jsx("div", { class: "thinking-body", children: _jsx(Prose, { text: thinking }) })] }), text && _jsx(Prose, { text: text })] });
}
export function entryText(entry) {
    return entry.model?.map(message => typeof message.content === "string" ? message.content :
        message.content.map(block => block.type === "text" ? block.text : block.type === "image" ? "[Image]" : "").join("")).join("\n") ?? "";
}
function speechProse(entry, raw) {
    const data = entry.data;
    if (typeof data?.text === "string" && data.text.trim())
        return data.text;
    const lines = raw.split(/\r?\n/);
    let i = 0;
    while (i < lines.length && (!lines[i].trim() || /^#{1,3}\s+(Said to you|From\s+)/i.test(lines[i])))
        i++;
    const body = lines.slice(i).join("\n").trim();
    return body || raw;
}
export function EntryRow({ entry, multiplex, session, slots, speakerName, models, provenance, pairedResults, children, }) {
    const kind = classifyEntry(entry);
    const text = useMemo(() => {
        const raw = entryText(entry);
        return kind === "speech" ? speechProse(entry, raw) : raw;
    }, [entry, kind]);
    const thinking = useMemo(() => (kind === "assistant" ? extractThinking(entry) : ""), [entry, kind]);
    const timestamp = entry.model?.[0]?.timestamp;
    const clock = useMemo(() => formatTimestamp(timestamp), [timestamp]);
    if (kind === "event" || kind === "reset" || kind === "compaction") {
        if (entry.kind === "rph.window" || entry.kind === "rph.excise")
            return null;
        const label = kind === "compaction" ? "Context summary"
            : kind === "reset" ? "Context window reset"
                : entry.kind === "pi.system" ? "Instructions updated"
                    : "Conversation update";
        return text ? _jsxs("details", { class: "event", children: [_jsx("summary", { children: label }), _jsx(Prose, { text: text })] })
            : _jsx("div", { class: "event", children: label });
    }
    const message = entry.model?.[0];
    const calls = message?.role === "assistant" ? message.content.filter(block => block.type === "toolCall") : [];
    const tool = kind === "tool" || calls.length > 0;
    const agent = (session.view.docs["pi.agent"] ?? {});
    const isLiveRunning = Boolean(liveState(session).run);
    const assistantMeta = useMemo(() => {
        if (kind !== "assistant")
            return undefined;
        return resolveAssistantMeta({
            entry,
            provenance: provenance?.[String(entry.id)],
            viewDocs: session.view.docs,
            agent,
            actors: session.actors,
            conversationId: session.view.conversation.id,
            speakerName,
            models,
        });
    }, [kind, entry, provenance, session.view.docs, agent, session.actors, session.view.conversation.id, speakerName, models]);
    const data = entry.data;
    const seat = multiplex?.seats.find(s => s.id === data?.actorId);
    const room = multiplex?.visibleChannels.find(c => c.id === data?.roomId);
    const speechSpeaker = [seat ? seatName(seat) : resolveActorDisplayName(data?.actorId, session.actors, "Participant"),
        room ? channelName(room) : undefined].filter(Boolean).join(" · ");
    const renderToolSection = () => {
        if (!tool)
            return null;
        if (slots?.renderToolCard) {
            const custom = slots.renderToolCard(entry, session, pairedResults);
            if (custom != null)
                return custom;
        }
        if (calls.length > 0) {
            return _jsx("div", { class: "tool-steps", children: calls.map(call => {
                    const resultEntry = pairedResults?.get(call.id);
                    const step = summarizeToolStep({
                        name: call.name,
                        arguments: call.arguments,
                        resultEntry,
                        isLiveRunning,
                    });
                    const statusClass = step.isError ? " err" : step.isInterrupted ? " warn" : "";
                    return _jsxs("details", { class: "tool tool-step", "data-rph": "tool-step", children: [_jsxs("summary", { children: [_jsx("span", { class: "tool-title", children: step.title }), _jsx("small", { class: "tool-status" + statusClass, children: step.status })] }), _jsxs("div", { class: "tool-body", children: [step.resultText && _jsx("div", { class: "tool-result-preview", children: step.resultText }), _jsxs("details", { class: "tool-raw", children: [_jsx("summary", { children: "Request & raw output" }), _jsx("pre", { children: JSON.stringify(call.arguments ?? {}, null, 2) }), resultEntry && _jsx("pre", { children: step.resultText || JSON.stringify(resultEntry.data ?? {}, null, 2) })] })] })] }, call.id);
                }) });
        }
        const label = message?.role === "toolResult"
            ? `${humanizeToolName(message.toolName)} · ${message.isError ? "Failed" : "Completed"}`
            : "Tool result";
        return _jsxs("details", { class: "tool tool-step", "data-rph": "tool-step", children: [_jsx("summary", { children: _jsx("span", { class: "tool-title", children: label }) }), _jsxs("div", { class: "tool-body", children: [text && _jsx("div", { class: "tool-result-preview", children: text }), _jsxs("details", { class: "tool-raw", children: [_jsx("summary", { children: "Raw output" }), _jsx("pre", { children: text || JSON.stringify(entry.data, null, 2) })] })] })] });
    };
    return _jsxs("article", { class: "turn " + kind, "data-rph-entry": entry.id, children: [kind !== "tool" && _jsxs("div", { class: "byline", children: [_jsxs("div", { class: "byline-main", children: [kind !== "user" && _jsx("span", { class: "nib", "aria-hidden": "true", children: "\u2726" }), _jsx("span", { class: "speaker", children: kind === "user" ? "You" : kind === "assistant" ? assistantMeta?.speaker : speechSpeaker })] }), kind === "assistant" && assistantMeta?.metaLine
                        ? _jsx("span", { class: "provenance", "data-rph": "provenance", children: assistantMeta.metaLine })
                        : clock ? _jsx("time", { children: clock }) : null] }), thinking && _jsxs("details", { class: "thinking", "data-rph": "thinking", children: [_jsx("summary", { children: "Thought process" }), _jsx("div", { class: "thinking-body", children: _jsx(Prose, { text: thinking }) })] }), kind === "user" ? _jsx("div", { class: "bubble", children: text })
                : kind !== "tool" && text ? _jsx(Prose, { text: text }) : null, renderToolSection(), children] });
}
//# sourceMappingURL=EntryRow.js.map