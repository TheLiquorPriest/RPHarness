// PLAN §4.3. Pi Durable publishes live work and usage in conversation docs.
// Read visible message text only, never flatten system prompts or thinking.
import type { LiveState, UsageState } from "@earendil-works/pi-durable";
import type { EntryRecord, SessionSnapshot } from "rp-harness/client";

export function liveState(snapshot: SessionSnapshot) {
  return (snapshot.view.docs["pi.live"] ?? {}) as LiveState;
}

export function usageState(snapshot: SessionSnapshot) {
  return snapshot.view.docs["pi.usage"] as UsageState | undefined;
}

export function liveText(live: LiveState) {
  return live.generation?.message?.content.map(block => block.type === "text" ? block.text : "").join("") ?? "";
}

export function liveThinking(live: LiveState) {
  return live.generation?.message?.content
    .map(block => block.type === "thinking" && typeof block.thinking === "string" ? block.thinking : "")
    .filter(Boolean)
    .join(" ")
    .trim();
}

export function entryText(entry: EntryRecord) {
  return entry.model?.map(message => typeof message.content === "string" ? message.content :
    message.content.map(block => block.type === "text" ? block.text : "").join("")).join("\n") ?? "";
}

export function entryThinking(entry: EntryRecord) {
  return entry.model?.map(message => typeof message.content === "string" ? "" :
    message.content
      .map(block => block.type === "thinking" && typeof block.thinking === "string" ? block.thinking : "")
      .filter(Boolean)
      .join(" "))
    .filter(Boolean)
    .join(" ")
    .trim() ?? "";
}
