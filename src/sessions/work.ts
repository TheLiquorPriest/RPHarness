// An agent's own work as its session's file keeps it (§11, §13.4), read back as pi's transcript, so
// a job carried on or resumed goes on from where it stood (§13.5): each message its model wrote,
// with the calls it made, then what came back to each. Where a summary of its own older calls
// stands, its work starts from that summary. A call the file holds no answer to (the run was cut off
// while it ran) is answered with the runner's text for a call left unfinished: it may have done its
// work, or not. Its thinking is never kept, so none comes back; a tool found through `tool_use` comes
// back as the call of that tool the file names.
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Api, AssistantMessage, Model, ThinkingContent, ToolResultMessage } from "@earendil-works/pi-ai";
import type { JsonObject, ResumePoint } from "../contract";
import { assistantMessage, userMessage } from "../harness/prompt";
import type { CallEntry, ResultEntry, SessionEntry, SessionLog } from "./file";

/** A call's arguments as the model wrote them. */
function argumentsOf(entry: CallEntry): JsonObject {
  return typeof entry.args === "object" && entry.args !== null && !Array.isArray(entry.args) ? { ...entry.args } : {};
}

/** What came back to a call, as the model read it: its text, then each report. */
function resultOf(entry: ResultEntry): ToolResultMessage {
  return { role: "toolResult", toolCallId: entry.callId, toolName: entry.tool, content: [entry.text, ...(entry.reports ?? [])].map((text) => ({ type: "text" as const, text })), isError: entry.error === true, timestamp: entry.at };
}

/** A turn's entries on the path to its tip, after the entry `after` in the order of the file where one is named, and after the newest summary of the agent's own older calls among them. */
function workEntries(log: SessionLog, turn: string, after: string | undefined): SessionEntry[] | undefined {
  const tip = log.tip(turn);
  if (tip === undefined) return undefined;
  const from = after === undefined ? -1 : log.place(after);
  const entries = log.path(tip).filter((entry) => "turn" in entry && entry.turn === turn && log.place(entry.id) > from);
  const summary = entries.findLast((entry) => entry.type === "compacted" && entry.of === "run");
  return summary === undefined ? entries : entries.slice(entries.indexOf(summary));
}

/**
 * The agent's work in `turn` of its session's file (a job's turn is its id), on the model it runs on;
 * `unfinished` words the answer to a call nothing came back to. `after`: only what was written after
 * that entry (where the work a run went on with began). `thinking`: what was kept of a message's
 * thinking beside the file, by the message's entry, put back before its text.
 */
export function keptWork(log: SessionLog, turn: string, model: Model<Api>, unfinished: (tool: string) => string | undefined, after?: string, thinking?: ReadonlyMap<string, ThinkingContent[]>): AgentMessage[] {
  const found = workEntries(log, turn, after);
  if (found === undefined) return [];
  const summary = found[0]?.type === "compacted" ? found[0] : undefined;
  const entries = summary === undefined ? found : found.slice(1);
  const messages: AgentMessage[] = summary !== undefined ? [userMessage(summary.summary, summary.at)] : [];
  let open: { message: AssistantMessage; results: Map<string, ToolResultMessage> } | undefined;
  const close = (): void => {
    if (open === undefined) return;
    messages.push(open.message);
    for (const part of open.message.content) {
      if (part.type !== "toolCall") continue;
      const line = unfinished(part.name);
      messages.push(open.results.get(part.id) ?? { role: "toolResult", toolCallId: part.id, toolName: part.name, content: line === undefined ? [] : [{ type: "text", text: line }], isError: true, timestamp: open.message.timestamp });
    }
    open = undefined;
  };
  for (const entry of entries) {
    if (entry.type === "message") {
      close();
      // A message cut short or failed left the transcript as it ran (the runner's settle, a retry); one a rule cut left it at the cut, its words with it; one its provider cut to fit was taken out to send its request again: so here.
      if (entry.stop === "error" || entry.stop === "aborted" || entry.stop === "cut" || entry.cutToFit === true) continue;
      const message = assistantMessage(entry.text, model, entry.at);
      const thought = thinking?.get(entry.id) ?? [];
      open = { message: { ...message, content: [...thought, ...(entry.text === "" ? [] : message.content)] }, results: new Map() };
    } else if (entry.type === "call" && open !== undefined && entry.via !== "codemode") {
      // A call a script made is no call of the message: its answer reached the agent only as the script printed it.
      open.message.content.push({ type: "toolCall", id: entry.callId, name: entry.tool, arguments: argumentsOf(entry) });
      open.message.stopReason = "toolUse";
    } else if (entry.type === "result" && open !== undefined) open.results.set(entry.callId, resultOf(entry));
  }
  close();
  return messages;
}

/**
 * What of the agent's work in `turn` can be gone back to (`ResumePoint`): each message of its that
 * ended whole, numbered from 1 in that work, with the tools it called; and how many calls of its
 * model the work holds, failed tries and answers cut to fit among them. `after` as for `keptWork`.
 */
export function workPoints(log: SessionLog, turn: string, after?: string): { points: ResumePoint[]; calls: number } {
  const points: ResumePoint[] = [];
  let calls = 0;
  let open: ResumePoint | undefined;
  for (const entry of workEntries(log, turn, after) ?? []) {
    if (entry.type === "message") {
      calls += 1;
      open = undefined;
      if (entry.stop === "error" || entry.stop === "aborted" || entry.stop === "cut" || entry.cutToFit === true) continue;
      open = { call: points.length + 1, at: entry.at, tools: [] };
      points.push(open);
    } else if (entry.type === "call" && open !== undefined && entry.via !== "codemode") open.tools.push(entry.tool);
  }
  return { points, calls };
}
