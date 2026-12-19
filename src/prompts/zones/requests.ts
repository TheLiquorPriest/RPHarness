// CONTRACT-SPEC §3.1. Pi Durable renders and replays section deltas. Order the
// initial sections at request time, then refine Pi AI's single prompt checkpoint
// where the provider payload actually supports ephemeral caching.
import { contentText } from "@earendil-works/pi-ai/utils/text";
import { getInitialSystemMessage } from "@earendil-works/pi-ai/utils/transcript";
import { GenerationTask, hook, type HookApi } from "@earendil-works/pi-durable";
import { compileZonedPrompt, type CompiledPromptSegment, type PromptZoneBlock } from "./compiler.ts";

function sectionBlock(id: string, content: string): PromptZoneBlock {
  const base = { id, slot: id, role: "system" as const, content };
  switch (id) {
    case "instructions": return { ...base, zone: 0, volatility: "static" };
    case "rph.actor": return { ...base, zone: 1, volatility: "session_stable" };
    case "rph.map": return { ...base, zone: 2, volatility: "working_set" };
    default: return { ...base, zone: 3, volatility: "volatile" };
  }
}

type Part = { type?: string; text?: string; cache_control?: { type: string; ttl?: string } };
type Payload = { system?: Part[]; messages: { role: string; content: string | Part[] }[] };

function hasMessages(payload: unknown): payload is Payload {
  return !!payload && typeof payload === "object" && "messages" in payload && Array.isArray(payload.messages);
}

// Preserve Pi's retention (including disabled caching), provider preamble and
// tool declarations. Only replace a text part we can reconstruct byte-for-byte.
function applyPromptBreakpoints(payload: Payload, segments: readonly CompiledPromptSegment[]) {
  const first = payload.messages[0];
  const instruction = first?.role === "system" || first?.role === "developer" ? first.content : undefined;
  const system = payload.system ?? instruction;
  if (Array.isArray(system) && segments.length && system.some(part => part.cache_control?.type === "ephemeral")) {
    const parts = segments.filter(segment => segment.text.length > 0);
    const text = parts.map(part => part.text).join("\n\n");
    const index = system.findIndex(part => part.type === "text" && part.text === text && part.cache_control?.type === "ephemeral");
    if (index >= 0) {
      // Pi can prepend a separate provider identity. Its bytes are already
      // covered by the first checkpoint, so avoid spending a second one.
      for (let i = 0; i < index; i++) {
        if (system[i].cache_control?.type === "ephemeral") delete system[i].cache_control;
      }
      const { cache_control: hint, ...template } = system[index];
      system.splice(index, 1, ...parts.map((part, i) => ({
        ...template, text: (i ? "\n\n" : "") + part.text, ...(part.cacheControl ? { cache_control: hint } : {}),
      })));
    }
  }
  // Pi also checkpoints the final conversation part. It belongs to the
  // uncached turn delta and must never invalidate any of the three prefixes.
  const last = payload.messages.at(-1);
  if (last && (last !== first || !instruction) && Array.isArray(last.content)) {
    const part = last.content.findLast(item => item.cache_control?.type === "ephemeral");
    if (part) delete part.cache_control;
  }
}

export function zonedPromptHook() {
  // Pi reuses the invocation for provider retries. Concurrent seats and new
  // attempts must never share a rendered prefix.
  const prompts = new WeakMap<HookApi, readonly CompiledPromptSegment[]>();
  return hook(GenerationTask, {
    beforeRequest({ messages }, api) {
      const initial = getInitialSystemMessage(messages);
      if (!initial) return;
      const base = contentText(initial.content);
      const blocks = Object.entries(initial.sections ?? {}).flatMap(([id, text]) =>
        text ? [sectionBlock(id, text)] : []);
      if (base) blocks.unshift({ id: "content", slot: "content", role: "system", content: base,
        zone: 0, volatility: "static" });
      // These are candidate boundaries only. Pi decides whether to emit
      // cache_control for this model, request and retention policy.
      const compiled = compileZonedPrompt(blocks, { supportsEphemeralBreakpoints: true });
      prompts.set(api, compiled.systemBlocks);
      if (!initial.sections) return;
      const ordered = compiled.blocks.slice(base ? 1 : 0);
      const sections = Object.fromEntries(ordered.map(block => [block.id, block.content]));
      return { messages: [{ ...initial, sections }, ...messages.slice(1)] };
    },
    beforeProviderRequest({ model, payload }, api) {
      if (model.api !== "anthropic-messages" && model.api !== "openai-completions") return;
      if (!hasMessages(payload)) return;
      applyPromptBreakpoints(payload, prompts.get(api) ?? []);
      return { payload };
    },
  });
}
