// PLAN §4. Render Pi messages as text nodes. The small prose grammar deliberately
// has no HTML, links or external resource loads. Hosts can supply their own tool cards.
import type { ComponentChildren } from "preact";
import { useMemo } from "preact/hooks";
import type { LiveState } from "@earendil-works/pi-durable";
import type { EntryRecord } from "rp-harness/client";
import type { ChatProps } from "../hooks/useClient.ts";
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

export function Streaming({ session }: Pick<ChatProps, "session">) {
  const live = liveState(session);
  if (!live.run && !live.compactions?.length) {
    const problem = live.runFailure ?? live.compactionFailure;
    if (!problem) return null;
    return <div class="notice" role="status">{"reason" in problem
      ? [problem.reason.replaceAll("_", " "), problem.detail].filter(Boolean).join(" · ") : problem.error}</div>;
  }
  const generation = live.generation;
  const tool = live.tools?.find(t => t.status !== "done");
  const phase = live.compactions?.length ? "Compacting" : tool ? tool.name + " · " + tool.status
    : generation?.retry ? "Retrying" : generation?.message ? "Writing" : "Thinking";
  const text = generation?.message?.content.map(part => part.type === "text" ? part.text : "").join("");
  return <article class="turn streaming" data-rph="stream">
    <div class="byline"><span class="pulse" />{phase}</div>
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
  // Strip LLM-only delivery wrapper lines (# Said to you... / ## From ..., at <epoch>) on legacy or unannotated speech.
  const lines = raw.split(/\r?\n/);
  let i = 0;
  while (i < lines.length && (!lines[i].trim() || /^#{1,3}\s+(Said to you|From\s+)/i.test(lines[i]))) i++;
  const body = lines.slice(i).join("\n").trim();
  return body || raw;
}

export function EntryRow({ entry, session, slots, children }: ChatProps & {
  entry: EntryRecord; children?: ComponentChildren;
}) {
  const kind = classifyEntry(entry);
  const text = useMemo(() => {
    const raw = entryText(entry);
    return kind === "speech" ? speechProse(entry, raw) : raw;
  }, [entry, kind]);
  const timestamp = entry.model?.[0]?.timestamp;
  const clock = useMemo(() => timestamp ? new Date(timestamp).toLocaleTimeString([], {
    hour: "numeric", minute: "2-digit",
  }) : "", [timestamp]);
  if (kind === "event" || kind === "reset" || kind === "compaction") {
    const label = kind === "compaction" ? "Context summary" : kind === "reset" ? "Context reset"
      : entry.kind === "pi.system" ? "Instructions updated" : entry.kind.replace(/^(pi|rph)\./, "").replaceAll("-", " ");
    return text ? <details class="event"><summary>{label}</summary><Prose text={text} /></details>
      : <div class="event">{label}</div>;
  }
  const message = entry.model?.[0];
  const calls = message?.role === "assistant" ? message.content.filter(block => block.type === "toolCall") : [];
  const tool = kind === "tool" || calls.length > 0;
  const data = entry.data as { actorId?: string; roomId?: string } | undefined;
  const speaker = kind === "speech" ? [data?.actorId, data?.roomId].filter(Boolean).join(" · ") : "Assistant";
  return <article class={"turn " + kind}>
    {kind !== "tool" && <div class="byline">
      {kind !== "user" && <span class="nib" aria-hidden="true">✦</span>}
      {kind === "user" ? "You" : speaker}<time>{clock}</time>
    </div>}
    {kind === "user" ? <div class="bubble">{text}</div>
      : kind !== "tool" && text ? <Prose text={text} /> : null}
    {tool && (slots?.renderToolCard?.(entry, session) ?? <details class="tool">
      <summary>{calls.length ? calls.map(c => c.name).join(", ") : message?.role === "toolResult"
        ? message.toolName + (message.isError ? " · Error" : " · Result") : "Tool result"}</summary>
      <pre>{calls.length ? calls.map(c => JSON.stringify(c.arguments, null, 2)).join("\n") :
        text || JSON.stringify(entry.data, null, 2)}</pre>
    </details>)}
    {children}
  </article>;
}
