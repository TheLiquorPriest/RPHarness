// PLAN §4.3. Chord supplies the palette and terminal. Lay out a viewport
// from the tail of Pi's paged transcript without rendering the whole history.
import type { BridgeTerminal, TerminalTheme } from "@earendil-works/chord/tui";
import type { RphSessionClient, TranscriptItem } from "rp-harness/client";
import { entryText, entryThinking, liveState, liveText, liveThinking } from "../commands/view.ts";
import { isRawMachineTitle } from "../../context/window/zoom.ts";

export const enter = "\x1b[?1049h\x1b[?2004h\x1b[2J\x1b[H";
export const leave = "\x1b[0m\x1b[?2004l\x1b[?25h\x1b[?1049l";

export type Screen = {
  terminal: BridgeTerminal; theme: TerminalTheme; client?: RphSessionClient;
  title: string; notice: string; list?: string[]; offset: number;
  input: string[]; cursor: number;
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

const cached = new WeakMap<object, { columns: number; lines: string[] }>();
function rowsFor(item: TranscriptItem, columns: number) {
  if (item.kind !== "entry") return [];
  const { entry } = item;
  if (entry.kind === "pi.system") return [];
  const prior = cached.get(entry);
  if (prior?.columns === columns) return prior.lines;
  const label = entry.kind === "pi.user" ? "You" : entry.kind === "pi.assistant" ? "Assistant" : entry.kind;
  const thinking = entry.kind === "pi.assistant" ? entryThinking(entry) : "";
  const body = entryText(entry);
  const lines = [
    ...(thinking ? wrap("[Thinking] " + thinking.slice(0, 140) + (thinking.length > 140 ? "…" : ""), columns) : []),
    ...wrap(label + "  " + body, columns),
  ];
  cached.set(entry, { columns, lines });
  return lines;
}

export function paint(screen: Screen) {
  const { terminal, theme, client, input, cursor } = screen;
  const cols = Math.max(3, terminal.columns);
  const height = Math.max(3, terminal.rows);
  const state = client?.getSnapshot();
  const live = state && liveState(state);
  const approval = state?.pendingApprovals[0], question = state?.pendingQuestions[0];
  const liveOut = live ? liveText(live) : "";
  const liveThought = live ? liveThinking(live) : "";
  const status = state?.status !== "live" ? state?.status ?? "connecting" :
    approval || question ? "waiting" : live?.compactions?.length ? "compacting" :
    live?.run ? (liveOut ? "writing" : liveThought ? "thinking" : "working") : "ready";
  const tokens = state?.contextInventory.tokens != null ? state.contextInventory.tokens.toLocaleString() : "–";
  const cap = state?.contextInventory.capacity != null ? "/" + state.contextInventory.capacity.toLocaleString() : "";
  const details = cols < 60 ? "  " + tokens + "t  " : "  ·  " + tokens + cap + " tokens  ·  ";
  const safeTitle = screen.title && !isRawMachineTitle(screen.title) ? screen.title : "Untitled";
  const heading = " RPH  " + status + (state ? details + state.id.slice(0, 8) + "  " + safeTitle : "");
  const hint = screen.list ? "↑ ↓ Browse   /use ID   Esc Back" : approval ? "[y/n] " + approval.tool + " " + JSON.stringify(approval.args) :
    question ? "Reply  " + question.question + " " + (question.choices ?? []).join(" / ") :
    screen.notice || live?.runFailure?.reason || (screen.offset ? "↑ Earlier   ↓ Later   End Latest" :
      "/sessions   /context   /new   /use ID   /compact   /abort   /quit");
  const footer = wrap(hint, cols).slice(0, Math.max(1, Math.floor(height / 3)));
  const count = height - 2 - footer.length;
  const items = client?.transcript.getSnapshot().items ?? [];
  const lines: string[] = [];
  let page: Exclude<TranscriptItem, { kind: "entry" }> | undefined;
  if (screen.list) {
    for (const line of screen.list) {
      const [id, title] = line.split("\n");
      if (!title || cols >= id.length + 14) lines.push(clip(line.replace("\n", "  "), cols));
      else {
        for (const part of wrap(id, cols)) lines.push(part);
        lines.push(clip("  " + title, cols));
      }
    }
  } else {
    if (live?.run) {
      const text = liveOut || live.tools?.[0]?.name || "…";
      for (const line of wrap("Assistant  " + text + " ▍", cols).reverse()) lines.push(line);
      if (liveThought) {
        for (const line of wrap("[Thinking] " + liveThought.slice(0, 140) + (liveThought.length > 140 ? "…" : ""), cols).reverse()) lines.push(line);
      }
    }
    for (let i = items.length - 1; i >= 0 && lines.length < screen.offset + count; i--) {
      const item = items[i];
      if (item.kind !== "entry") { page = item; break; }
      const rows = rowsFor(item, cols);
      const take = screen.offset + count - lines.length;
      for (let j = rows.length - 1; j >= Math.max(0, rows.length - take); j--) lines.push(rows[j]);
    }
  }
  screen.offset = Math.min(Math.max(0, lines.length - count), screen.offset);
  const visible = lines.slice(screen.offset, screen.offset + count);
  if (!screen.list) visible.reverse();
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
