// PLAN 2.1.1.10 (W4). Pure formatting helpers for AI provenance, real timestamps,
// thinking blocks, human session titles, and paired human-readable tool summaries.
import type { AgentState, EntryRecord, LiveState } from "@earendil-works/pi-durable";
import type {
  ActorSummary,
  EntryProvenance,
  HostModelInfo,
  SessionSummary,
} from "rp-harness/contracts";

const RAW_TITLE_RE = /^(talk|chat|session|thread|conv|assistant)[-_]?[0-9a-f-]{6,}$/i;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isRawTitle(title: string | undefined): boolean {
  const trimmed = (title ?? "").trim();
  if (!trimmed) return true;
  if (UUID_RE.test(trimmed)) return true;
  if (RAW_TITLE_RE.test(trimmed)) return true;
  return false;
}

export function formatShortDate(ms?: number): string {
  const date = new Date(ms && Number.isFinite(ms) ? ms : Date.now());
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const dd = String(date.getDate()).padStart(2, "0");
  return `${mm}/${dd}/${date.getFullYear()}`;
}

export function formatTimestamp(ms?: number): string {
  if (!ms || !Number.isFinite(ms)) return "";
  const date = new Date(ms);
  const day = formatShortDate(ms);
  const time = date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true });
  return `${day}, ${time}`;
}

export function humanSessionTitle(row?: SessionSummary, opts: { includeDate?: boolean } = {}): string {
  if (!row) return "Conversation";
  const trimmed = row.title.trim();
  if (trimmed && !isRawTitle(trimmed)) return trimmed;
  const label = row.kind === "assistant" ? "Assistant Thread" : row.kind === "standing" ? "Standing Thread" : "Session";
  return opts.includeDate === false ? label : `${label} · ${formatShortDate(row.createdAt || row.updatedAt)}`;
}

export function capitalizeEffort(effort?: string): string {
  if (!effort) return "";
  if (effort === "xhigh") return "XHigh";
  return effort.charAt(0).toUpperCase() + effort.slice(1);
}

export function extractThinking(entry: EntryRecord): string {
  if (!entry.model) return "";
  const parts: string[] = [];
  for (const msg of entry.model) {
    if (typeof msg.content === "string") continue;
    for (const block of msg.content) {
      if (block.type === "thinking" && typeof block.thinking === "string" && block.thinking.trim()) {
        parts.push(block.thinking.trim());
      }
    }
  }
  return parts.join("\n\n");
}

export function extractLiveThinking(live: LiveState): string {
  const content = live.generation?.message?.content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (block.type === "thinking" && typeof block.thinking === "string" && block.thinking.trim()) {
      parts.push(block.thinking.trim());
    }
  }
  return parts.join("\n\n");
}

export function findModelInfo(
  models: readonly HostModelInfo[] | undefined,
  provider?: string,
  modelId?: string,
): HostModelInfo | undefined {
  if (!models?.length || !modelId) return undefined;
  return models.find(m =>
    m.modelId === modelId && (!provider || m.provider === provider || m.targetProvider === provider),
  ) ?? models.find(m => m.modelId === modelId);
}

export function formatConnectionLabel(
  models: readonly HostModelInfo[] | undefined,
  provider?: string,
  modelId?: string,
  explicitConnection?: string,
): string {
  const raw = explicitConnection && explicitConnection !== "seat" ? explicitConnection : undefined;
  const info = findModelInfo(models, provider, modelId);
  const conn = raw ?? info?.connectionName ?? info?.name ?? (provider && provider !== "seat" ? provider : undefined);
  if (conn && modelId) return `${conn} · ${modelId}`;
  if (modelId) return modelId;
  if (conn) return conn;
  return "Choose model";
}

export function resolveAssistantMeta(args: {
  entry: EntryRecord;
  provenance?: EntryProvenance;
  agent: AgentState;
  actors: readonly ActorSummary[];
  conversationId: number;
  speakerName?: string;
  models?: readonly HostModelInfo[];
}): { speaker: string; metaLine: string; clock: string } {
  const { entry, provenance, agent, actors, conversationId, speakerName, models } = args;
  const msg = entry.model?.[0];
  const data = entry.data as Record<string, unknown> | undefined;
  const provData = (data?.provenance && typeof data.provenance === "object"
    ? data.provenance : data) as Record<string, unknown> | undefined;

  const actor = actors.find(a => a.conversationId === conversationId);
  const actorLabel = actor?.name && actor.name.toLowerCase() !== "lead" ? actor.name : undefined;
  const speaker = provenance?.actorName
    ?? (typeof provData?.actorName === "string" && provData.actorName.toLowerCase() !== "lead" ? provData.actorName : undefined)
    ?? (speakerName && speakerName.toLowerCase() !== "lead" ? speakerName : undefined)
    ?? actorLabel
    ?? "Assistant";

  const provider = provenance?.provider
    ?? (typeof provData?.provider === "string" ? provData.provider : undefined)
    ?? (msg?.role === "assistant" && typeof msg.provider === "string" ? msg.provider : undefined)
    ?? agent.model?.provider;

  const model = provenance?.model
    ?? (typeof provData?.model === "string" ? provData.model : undefined)
    ?? (msg?.role === "assistant" && typeof msg.model === "string" ? msg.model : undefined)
    ?? agent.model?.modelId;

  const info = findModelInfo(models, provider, model);
  const rawConn = provenance?.connectionName
    ?? (typeof provData?.connectionName === "string" ? provData.connectionName : undefined)
    ?? info?.connectionName
    ?? info?.name
    ?? provider;
  const connection = rawConn && rawConn !== "seat" ? rawConn : undefined;

  const effort = provenance?.effort
    ?? (typeof provData?.effort === "string" ? provData.effort : undefined)
    ?? (typeof provData?.thinkingLevel === "string" ? provData.thinkingLevel : undefined)
    ?? agent.thinkingLevel;

  const ts = provenance?.timestamp ?? (typeof msg?.timestamp === "number" ? msg.timestamp : undefined);
  const clock = formatTimestamp(ts);
  const parts: string[] = [];
  if (connection) parts.push(connection);
  if (model && model !== connection) parts.push(model);
  if (effort) parts.push(`Effort: ${capitalizeEffort(effort)}`);
  if (clock) parts.push(clock);

  return { speaker, metaLine: parts.join(" · "), clock };
}

function firstStringArg(args: Record<string, unknown> | undefined): string {
  if (!args) return "";
  for (const key of ["query", "path", "file", "name", "title", "topic", "target", "roomId", "question", "id", "command", "summary"]) {
    const val = args[key];
    if (typeof val === "string" && val.trim()) {
      const clean = val.trim().replace(/\s+/g, " ");
      return clean.length > 48 ? clean.slice(0, 47) + "…" : clean;
    }
  }
  return "";
}

export function humanizeToolName(name: string): string {
  const clean = name.replace(/^(rph|rpe|pi)[._-]/i, "");
  const known: Record<string, string> = {
    tool_search: "Searched tools",
    ask_user: "Asked a question",
    delegate: "Delegated task",
    read_file: "Read file",
    write_file: "Wrote file",
    edit_file: "Edited file",
    list_files: "Listed files",
    search_files: "Searched files",
    chronicle_lookup: "Looked up chronicle",
    lore_lookup: "Looked up lore",
    cast_lookup: "Looked up cast",
    room_say: "Spoke in room",
    set_room_part: "Updated room",
  };
  if (known[clean]) return known[clean]!;
  const words = clean.replace(/[_.-]+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : "Tool call";
}

export function summarizeToolStep(args: {
  name: string;
  arguments?: Record<string, unknown>;
  resultEntry?: EntryRecord;
}): { title: string; status: string; isError: boolean; resultText: string } {
  const label = humanizeToolName(args.name);
  const subject = firstStringArg(args.arguments);
  const msg = args.resultEntry?.model?.[0];
  const isError = msg?.role === "toolResult" ? Boolean(msg.isError) : false;
  let resultText = "";
  if (msg?.role === "toolResult") {
    resultText = msg.content
      .map(b => b.type === "text" ? b.text : b.type === "image" ? "[Image]" : "")
      .join("\n")
      .trim();
  }
  const status = !args.resultEntry ? "Running…" : isError ? "Failed" : "Completed";
  const title = subject ? `${label}: ${subject}` : label;
  return { title, status, isError, resultText };
}

export function shouldShowContinue(live: LiveState, entries: readonly EntryRecord[]): boolean {
  if (live.run || live.compactions?.length) return false;
  if (live.runFailure) return true;
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]!;
    if (entry.kind === "pi.system" || entry.kind === "rph.window" || entry.kind === "rph.excise") continue;
    const msg = entry.model?.[0];
    if (entry.kind === "pi.assistant" && msg?.role === "assistant") {
      return msg.stopReason === "aborted" || msg.stopReason === "error" || msg.stopReason === "length";
    }
    if (entry.kind === "pi.user" || entry.kind === "pi.tool-result") {
      return true;
    }
    return false;
  }
  return false;
}
