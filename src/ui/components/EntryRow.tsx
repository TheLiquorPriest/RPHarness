// PLAN §§4, 2.1.1.10 (W4). Render Pi messages as text nodes with collapsible
// thinking blocks, AI provenance metadata, real timestamps, and paired tool cards.
import type { ComponentChildren } from "preact";
import { useMemo } from "preact/hooks";
import type { AgentState, LiveState } from "@earendil-works/pi-durable";
import type { EntryRecord } from "rp-harness/client";
import type { ChatProps } from "../hooks/useClient.ts";
import {
  cleanDisplayName,
  extractLiveThinking,
  extractThinking,
  formatTimestamp,
  humanizeToolName,
  resolveActorDisplayName,
  resolveAssistantMeta,
  summarizeToolStep,
} from "./entry-helpers.ts";
import { channelName, seatName } from "./multiplex.ts";
import { classifyEntry } from "./virtualizer.ts";

function inline(text: string) {
  return text.split(/(\x60[^\x60\n]+\x60|\*\*[^*\n]+\*\*|\*[^*\n]+\*|_[^_\n]+_)/g).map((part, i) => {
    if (i % 2 === 0) return part;
    if (part.startsWith("**")) return <strong>{part.slice(2, -2)}</strong>;
    if (part.startsWith("`")) return <code>{part.slice(1, -1)}</code>;
    return <em>{part.slice(1, -1)}</em>;
  });
}

function prose(text: string) {
  const blocks: ComponentChildren[] = [];
  const lines = text.split(/\r?\n/);
  const list = /^\s*([-+*]|\d+\.)\s+(.+)/;
  for (let i = 0; i < lines.length;) {
    const line = lines[i++];
    if (!line.trim()) continue;
    if (line.startsWith("```")) {
      const start = i;
      while (i < lines.length && !lines[i].startsWith("```")) i++;
      blocks.push(<pre><code>{lines.slice(start, i++).join("\n")}</code></pre>);
      continue;
    }
    const heading = line.match(/^(#{1,6})\s+(.+)/);
    if (heading) {
      const Tag = heading[1].length === 1 ? "h2" : heading[1].length === 2 ? "h3" : "h4";
      blocks.push(<Tag>{inline(heading[2])}</Tag>);
      continue;
    }
    if (list.test(line)) {
      const Tag = /^\s*\d/.test(line) ? "ol" : "ul";
      const items = [line];
      while (i < lines.length && list.test(lines[i])) items.push(lines[i++]);
      blocks.push(<Tag>{items.map(item => <li>{inline(item.replace(list, "$2"))}</li>)}</Tag>);
      continue;
    }
    const start = i - 1;
    while (i < lines.length && lines[i].trim() && !list.test(lines[i]) && !/^(?:#|\x60{3})/.test(lines[i])) i++;
    blocks.push(<p>{inline(lines.slice(start, i).join("\n"))}</p>);
  }
  return blocks;
}

export function Prose({ text }: { text: string }) {
  const content = useMemo(() => prose(text), [text]);
  return <div class="prose">{content}</div>;
}

export function liveState(session: ChatProps["session"]) {
  return (session.view.docs["pi.live"] ?? {}) as LiveState;
}

export function Streaming({ session, speakerName }: Pick<ChatProps, "session" | "speakerName">) {
  const live = liveState(session);
  if (!live.run && !live.compactions?.length) {
    const problem = live.runFailure ?? live.compactionFailure;
    if (!problem) return null;
    const reason = "reason" in problem ? problem.reason : "compaction";
    const label = reason === "no_model" ? "Choose a model to continue." : reason === "compaction"
      ? "Couldn’t summarize this window." : reason === "aborted" ? "Reply stopped." : "The reply was interrupted.";
    return <div class="notice" role="status">{label}</div>;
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

  return <article class="turn streaming" data-rph="stream">
    <div class="byline"><span class="pulse" /><span>{label}</span></div>
    {thinking && <details class="thinking" open data-rph="live-thinking">
      <summary>Thought process</summary>
      <div class="thinking-body"><Prose text={thinking} /></div>
    </details>}
    {text && <Prose text={text} />}
  </article>;
}

export function entryText(entry: EntryRecord) {
  return entry.model?.map(message => typeof message.content === "string" ? message.content :
    message.content.map(block => block.type === "text" ? block.text : block.type === "image" ? "[Image]" : "").join("")
  ).join("\n") ?? "";
}

function speechProse(entry: EntryRecord, raw: string) {
  const data = entry.data as { text?: unknown } | undefined;
  if (typeof data?.text === "string" && data.text.trim()) return data.text;
  const lines = raw.split(/\r?\n/);
  let i = 0;
  while (i < lines.length && (!lines[i].trim() || /^#{1,3}\s+(Said to you|From\s+)/i.test(lines[i]))) i++;
  const body = lines.slice(i).join("\n").trim();
  return body || raw;
}

export function EntryRow({
  entry,
  multiplex,
  session,
  slots,
  speakerName,
  models,
  provenance,
  pairedResults,
  children,
}: ChatProps & {
  entry: EntryRecord;
  pairedResults?: ReadonlyMap<string, EntryRecord>;
  children?: ComponentChildren;
}) {
  const kind = classifyEntry(entry);
  const text = useMemo(() => {
    const raw = entryText(entry);
    return kind === "speech" ? speechProse(entry, raw) : raw;
  }, [entry, kind]);
  const thinking = useMemo(() => (kind === "assistant" ? extractThinking(entry) : ""), [entry, kind]);
  const timestamp = entry.model?.[0]?.timestamp;
  const clock = useMemo(() => formatTimestamp(timestamp), [timestamp]);

  if (kind === "event" || kind === "reset" || kind === "compaction") {
    if (entry.kind === "rph.window" || entry.kind === "rph.excise") return null;
    const label = kind === "compaction" ? "Context summary"
      : kind === "reset" ? "Context window reset"
        : entry.kind === "pi.system" ? "Instructions updated"
          : "Conversation update";
    return text ? <details class="event"><summary>{label}</summary><Prose text={text} /></details>
      : <div class="event">{label}</div>;
  }

  const message = entry.model?.[0];
  const calls = message?.role === "assistant" ? message.content.filter(block => block.type === "toolCall") : [];
  const tool = kind === "tool" || calls.length > 0;
  const agent = (session.view.docs["pi.agent"] ?? {}) as AgentState;
  const isLiveRunning = Boolean(liveState(session).run);
  const assistantMeta = useMemo(() => {
    if (kind !== "assistant") return undefined;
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

  const data = entry.data as { actorId?: string; roomId?: string } | undefined;
  const seat = multiplex?.seats.find(s => s.id === data?.actorId);
  const room = multiplex?.visibleChannels.find(c => c.id === data?.roomId);
  const speechSpeaker = [seat ? seatName(seat) : resolveActorDisplayName(data?.actorId, session.actors, "Participant"),
    room ? channelName(room) : undefined].filter(Boolean).join(" · ");

  const renderToolSection = () => {
    if (!tool) return null;
    if (slots?.renderToolCard) {
      const custom = slots.renderToolCard(entry, session, pairedResults);
      if (custom != null) return custom;
    }
    if (calls.length > 0) {
      return <div class="tool-steps">
        {calls.map(call => {
          const resultEntry = pairedResults?.get(call.id);
          const step = summarizeToolStep({
            name: call.name,
            arguments: call.arguments as Record<string, unknown> | undefined,
            resultEntry,
            isLiveRunning,
          });
          const statusClass = step.isError ? " err" : step.isInterrupted ? " warn" : "";
          return <details class="tool tool-step" key={call.id} data-rph="tool-step">
            <summary>
              <span class="tool-title">{step.title}</span>
              <small class={"tool-status" + statusClass}>{step.status}</small>
            </summary>
            <div class="tool-body">
              {step.resultText && <div class="tool-result-preview">{step.resultText}</div>}
              <details class="tool-raw">
                <summary>Request &amp; raw output</summary>
                <pre>{JSON.stringify(call.arguments ?? {}, null, 2)}</pre>
                {resultEntry && <pre>{step.resultText || JSON.stringify(resultEntry.data ?? {}, null, 2)}</pre>}
              </details>
            </div>
          </details>;
        })}
      </div>;
    }
    const label = message?.role === "toolResult"
      ? `${humanizeToolName(message.toolName)} · ${message.isError ? "Failed" : "Completed"}`
      : "Tool result";
    return <details class="tool tool-step" data-rph="tool-step">
      <summary><span class="tool-title">{label}</span></summary>
      <div class="tool-body">
        {text && <div class="tool-result-preview">{text}</div>}
        <details class="tool-raw">
          <summary>Raw output</summary>
          <pre>{text || JSON.stringify(entry.data, null, 2)}</pre>
        </details>
      </div>
    </details>;
  };

  return <article class={"turn " + kind} data-rph-entry={entry.id}>
    {kind !== "tool" && <div class="byline">
      <div class="byline-main">
        {kind !== "user" && <span class="nib" aria-hidden="true">✦</span>}
        <span class="speaker">{kind === "user" ? "You" : kind === "assistant" ? assistantMeta?.speaker : speechSpeaker}</span>
      </div>
      {kind === "assistant" && assistantMeta?.metaLine
        ? <span class="provenance" data-rph="provenance">{assistantMeta.metaLine}</span>
        : clock ? <time>{clock}</time> : null}
    </div>}
    {thinking && <details class="thinking" data-rph="thinking">
      <summary>Thought process</summary>
      <div class="thinking-body"><Prose text={thinking} /></div>
    </details>}
    {kind === "user" ? <div class="bubble">{text}</div>
      : kind !== "tool" && text ? <Prose text={text} /> : null}
    {renderToolSection()}
    {children}
  </article>;
}
