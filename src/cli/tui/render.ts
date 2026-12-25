// PLAN §§4.3, 2.1.1.10 (W4). Chord supplies the palette and terminal. Lay out a
// viewport from Pi's paged transcript with human titles, semantic actor names,
// compact provenance, humanized tool summaries, and full wrapped thinking blocks.
import type { BridgeTerminal, TerminalTheme } from "@earendil-works/chord/tui";
import type { AgentState, EntryRecord } from "@earendil-works/pi-durable";
import type { EntryProvenance, RphSessionClient, SessionSnapshot, SessionSummary, TranscriptItem } from "rp-harness/client";
import { isRawMachineTitle } from "rp-harness/contracts";
import {
  cleanDisplayName,
  humanizeToolName,
  humanSessionTitle,
  resolveActorDisplayName,
  resolveAssistantMeta,
  summarizeToolStep,
} from "../../ui/components/entry-helpers.ts";
import {
  artifactInfo, channelName, coordination, lineage, seatName, stageMessages, type Channel, type View,
} from "../../ui/components/multiplex.ts";
import { entryText, entryThinking, liveState, liveText, liveThinking } from "../commands/view.ts";

export const enter = "\x1b[?1049h\x1b[?2004h\x1b[2J\x1b[H";
export const leave = "\x1b[0m\x1b[?2004l\x1b[?25h\x1b[?1049l";

export type Screen = {
  terminal: BridgeTerminal;
  theme: TerminalTheme;
  client?: RphSessionClient;
  summary?: SessionSummary;
  title: string;
  notice: string;
  list?: Pick<readonly string[], "length" | "at">;
  stage?: { view: View; viewer: string; room?: Channel };
  thinking?: boolean;
  offset: number;
  input: string[];
  cursor: number;
};

const clean = (text: string) => text.replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, "");
const width = (ch: string) => /\p{Mark}/u.test(ch) ? 0 :
  /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\uff01-\uff60]|\p{Emoji_Presentation}/u.test(ch) ? 2 : 1;
function clip(text: string, columns: number) {
  let out = "";
  for (const ch of clean(text).replaceAll("\n", " ")) {
    if ((columns -= width(ch)) < 0) break;
    out += ch;
  }
  return out;
}

function wrap(text: string, columns: number) {
  const lines: string[] = [];
  let row = "", size = 0;
  for (const ch of clean(text)) {
    const n = width(ch);
    if (ch === "\n" || size + n > columns) {
      const at = ch === "\n" || ch === " " ? -1 : row.lastIndexOf(" ");
      lines.push(at < 1 ? row : row.slice(0, at));
      row = at < 1 ? "" : row.slice(at + 1);
      size = [...row].reduce((sum, c) => sum + width(c), 0);
      if (ch === " ") continue;
    }
    if (ch !== "\n") { row += ch; size += n; }
  }
  lines.push(row);
  return lines;
}

function readProvenance(client?: RphSessionClient): Record<string, EntryProvenance> | undefined {
  if (!client || !("provenance" in client)) return undefined;
  return (client as RphSessionClient & { provenance?: Record<string, EntryProvenance> }).provenance;
}

function rowsFor(
  item: TranscriptItem,
  columns: number,
  state?: SessionSnapshot,
  provenance?: Record<string, EntryProvenance>,
  pairedResults?: ReadonlyMap<string, EntryRecord>,
  expanded?: boolean,
) {
  if (item.kind !== "entry") return [];
  const { entry } = item;
  if (entry.kind === "pi.system" || entry.kind === "rph.window" || entry.kind === "rph.excise") return [];
  const actors = state?.actors ?? [];
  const convId = state?.view.conversation.id ?? entry.conversationId;
  const agent = (state?.view.docs["pi.agent"] ?? {}) as AgentState;
  const isLiveRunning = Boolean(state && liveState(state).run);

  if (entry.kind === "pi.user") {
    return wrap("You  " + entryText(entry), columns);
  }
  if (entry.kind === "rph.room.speech") {
    const data = entry.data as { actorId?: string; roomId?: string; text?: string } | undefined;
    const label = resolveActorDisplayName(data?.actorId, actors, "Participant");
    const text = typeof data?.text === "string" && data.text.trim() ? data.text.trim() : entryText(entry);
    return wrap(label + "  " + text, columns);
  }
  if (entry.kind === "pi.tool-result") {
    const msg = entry.model?.[0];
    const name = msg?.role === "toolResult" ? humanizeToolName(msg.toolName) : "Tool result";
    const status = msg?.role === "toolResult" && msg.isError ? "Failed" : "Completed";
    const text = entryText(entry).trim();
    return wrap(`[${name} · ${status}]${text ? "  " + text : ""}`, columns);
  }
  if (entry.kind === "pi.assistant") {
    const meta = resolveAssistantMeta({
      entry,
      provenance: provenance?.[String(entry.id)],
      viewDocs: state?.view.docs,
      agent,
      actors,
      conversationId: convId,
    });
    const thinking = entryThinking(entry);
    const body = entryText(entry).trim();
    const msg = entry.model?.[0];
    const calls = msg?.role === "assistant" ? msg.content.filter(b => b.type === "toolCall") : [];
    const lines: string[] = [];
    if (thinking) lines.push(...wrap(expanded ? "[Thinking] " + thinking : "[Thinking] /thinking to expand", columns));
    const header = meta.metaLine ? `${meta.speaker} (${meta.metaLine})` : meta.speaker;
    if (body) lines.push(...wrap(header + "  " + body, columns));
    for (const call of calls) {
      const resultEntry = pairedResults?.get(call.id);
      const step = summarizeToolStep({
        name: call.name,
        arguments: call.arguments as Record<string, unknown> | undefined,
        resultEntry,
        isLiveRunning,
      });
      const summaryLine = `${body ? "" : header + "  "}[${step.title} · ${step.status}]`;
      lines.push(...wrap(summaryLine, columns));
      if (step.resultText) lines.push(...wrap("  " + step.resultText, columns));
    }
    return lines;
  }
  const label = entry.kind === "pi.compaction" ? "Summary" : entry.kind === "pi.reset" ? "Window reset" : "Event";
  const body = entryText(entry).trim();
  return wrap(body ? `${label}  ${body}` : label, columns);
}

export function paint(screen: Screen) {
  const { terminal, theme, client, input, cursor } = screen;
  const cols = Math.max(3, terminal.columns);
  const height = Math.max(3, terminal.rows);
  const state = client?.getSnapshot();
  const live = state && liveState(state);
  const approval = !screen.stage && state?.pendingApprovals[0], question = !screen.stage && state?.pendingQuestions[0];
  const liveOut = live ? liveText(live) : "";
  const liveThought = live ? liveThinking(live) : "";
  const status = state?.status !== "live" ? state?.status ?? "connecting" :
    approval || question ? "waiting" : live?.compactions?.length ? "compacting" :
    live?.run ? (liveOut ? "writing" : liveThought ? "thinking" : "working") : "ready";
  const tokens = state?.contextInventory.tokens != null ? state.contextInventory.tokens.toLocaleString() : "–";
  const cap = state?.contextInventory.capacity != null ? "/" + state.contextInventory.capacity.toLocaleString() : "";
  const details = cols < 60 ? "  " + tokens + "t  " : "  ·  " + tokens + cap + " tokens  ·  ";
  const safeTitle = screen.title && !isRawMachineTitle(screen.title)
    ? screen.title
    : humanSessionTitle(screen.summary);
  const heading = " RPH  " + (screen.stage ? "Preview  ·  " : status + details) +
    (state ? lineage(state.multiplexSummary).label + "  ·  " + safeTitle : "");
  const hint = screen.stage && screen.notice ? screen.notice : screen.list ? "↑ ↓ Browse   Esc Back" :
    screen.stage ? "/seat   /room   /context   Esc Conversation" :
    approval ? "[y/n] " + humanizeToolName(approval.tool ?? "action") + " " + JSON.stringify(approval.args) :
    question ? "Reply  " + question.question + " " + (question.choices ?? []).join(" / ") :
    screen.notice || (live?.runFailure && "Interrupted") || (screen.offset ? "↑ Earlier   ↓ Later   End Latest" :
      "/sessions  /seat  /room  /fork [list]  /context  /thinking  /new  /compact  /abort  /quit");
  const footer = wrap(hint, cols).slice(0, Math.max(1, Math.floor(height / 3)));
  const count = height - 2 - footer.length;
  const items = client?.transcript.getSnapshot().items ?? [];
  const provenance = readProvenance(client);
  const lines: string[] = [];
  let page: Exclude<TranscriptItem, { kind: "entry" }> | undefined;
  if (screen.list) {
    screen.offset = Math.min(screen.offset, Math.max(0, screen.list.length - count));
    const end = Math.min(screen.offset + count, screen.list.length);
    for (let i = screen.offset; i < end; i++) lines.push(clip(screen.list.at(i) ?? "", cols));
  } else if (screen.stage) {
    const { view, viewer, room } = screen.stage;
    const name = seatName(view.seats.find(s => s.id === viewer));
    const stage = [
      "View as: " + name + (room ? " · " + channelName(room) : ""),
      ...coordination(view),
      ...view.artifacts.map(a => (cleanDisplayName(a.kind) ?? "Document") + " · " + artifactInfo(a)),
      ...stageMessages(view).map(m => m.name + " · " + channelName(m.channel) + " · " + m.timestamp + "\n" + m.text),
    ];
    for (const line of stage) lines.push(...wrap(line, cols));
  } else {
    if (live?.run) {
      const activeActor = state?.actors.find(a => a.conversationId === state.view.conversation.id);
      const speaker = cleanDisplayName(activeActor?.name) ?? "Assistant";
      const text = liveOut || (live.tools?.[0] ? `[${humanizeToolName(live.tools[0].name)}…]` : "…");
      for (const line of wrap(speaker + "  " + text + " ▍", cols).reverse()) lines.push(line);
      if (liveThought) {
        for (const line of wrap(screen.thinking === false ? "[Thinking]" : "[Thinking] " + liveThought, cols).reverse()) lines.push(line);
      }
    }
    const callIds = new Set<string>();
    for (const item of items) {
      if (item.kind !== "entry") continue;
      const msg = item.entry.model?.[0];
      if (msg?.role === "assistant") {
        for (const block of msg.content) if (block.type === "toolCall") callIds.add(block.id);
      }
    }
    const pairedResults = new Map<string, EntryRecord>();
    const pairedResultIds = new Set<number>();
    if (callIds.size > 0) {
      for (const item of items) {
        if (item.kind !== "entry") continue;
        const msg = item.entry.model?.[0];
        if (msg?.role === "toolResult" && callIds.has(msg.toolCallId)) {
          pairedResults.set(msg.toolCallId, item.entry);
          pairedResultIds.add(item.entry.id);
        }
      }
    }
    for (let i = items.length - 1; i >= 0 && lines.length < screen.offset + count; i--) {
      const item = items[i];
      if (item.kind !== "entry") { page = item; break; }
      if (pairedResultIds.has(item.entry.id)) continue;
      const rows = rowsFor(item, cols, state, provenance, pairedResults, screen.thinking);
      const take = screen.offset + count - lines.length;
      for (let j = rows.length - 1; j >= Math.max(0, rows.length - take); j--) lines.push(rows[j]);
    }
  }
  if (!screen.list) screen.offset = Math.min(Math.max(0, lines.length - count), screen.offset);
  const visible = screen.list ? lines : lines.slice(screen.offset, screen.offset + count);
  if (!screen.list && !screen.stage) visible.reverse();
  const bar = clip(heading, cols);
  const rows = [theme.bg("accent", theme.fg("bg", bar + " ".repeat(cols - [...bar].reduce((n, c) => n + width(c), 0))))];
  for (let i = 0; i < count; i++) {
    const text = visible[i] ?? "";
    rows.push(text.startsWith("You  ") ? theme.fg("accent", text) : text);
  }
  for (const line of footer) rows.push(theme.fg(approval || question ? "warning" : "muted", line));
  let left = cursor, col = 3;
  while (left > 0 && col + width(input[left - 1]) <= cols) col += width(input[--left]);
  rows.push(theme.fg("accent", "› ") + clip(input.slice(left, left + cols).join(""), cols - 2));
  terminal.write("\x1b[?25l\x1b[H" + rows.map(row => "\x1b[2K" + row).join("\r\n") +
    "\x1b[" + height + ";" + col + "H\x1b[?25h");
  return page;
}
