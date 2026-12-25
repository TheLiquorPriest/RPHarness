// CONTRACT §3.1. Pi Durable records positional section deltas. Project those
// into Pi AI messages before any provider can fold them into the system prefix,
// then redistribute Pi's native cache hints on the final provider payload.
import type { Context, Message, Models, SystemMessage, UserMessage } from "@earendil-works/pi-ai";
import { contentText, renderSystemMessageUpdate } from "@earendil-works/pi-ai/utils/text";
import { getCurrentSystemMessage, getInitialSystemMessage } from "@earendil-works/pi-ai/utils/transcript";
import { AgentDoc, GenerationTask, hook, LiveDoc, type HookApi } from "@earendil-works/pi-durable";
import { compileZonedPrompt, type CompiledPromptSegment, type CompileZonedPromptOptions,
  type PromptZoneBlock } from "./compiler.ts";

function sectionBlock(id: string, content: string): PromptZoneBlock {
  const base = { id, slot: id, role: "system" as const, content };
  if (id === "instructions" || id.startsWith("z0.")) return { ...base, zone: 0, volatility: "static" };
  if (id === "rph.actor" || id === "rph.faux.actor" || id.startsWith("z1."))
    return { ...base, zone: 1, volatility: "session_stable" };
  if (id === "rph.map" || id.startsWith("z2.") || /(^|[.:-])working[-_]set($|[.:-])/.test(id))
    return { ...base, zone: 2, volatility: "working_set" };
  return { ...base, zone: 3, volatility: "volatile" };
}

type Hint = { type: string; ttl?: string };
type Marked = { cache_control?: Hint };
type Part = Marked & { type?: string; text?: string };
type Content = string | Part[] | null;
type Payload = Marked & {
  system?: Content;
  messages: (Marked & { role: string; content?: Content })[];
  tools?: Marked[];
};

function hasMessages(payload: unknown): payload is Payload {
  return !!payload && typeof payload === "object" && "messages" in payload && Array.isArray(payload.messages);
}

export type PromptBreakpointOptions = Pick<CompileZonedPromptOptions,
  "api" | "provider" | "cacheControlFormat" | "supportsEphemeralBreakpoints" | "statelessWindow">;

// Match Pi's rendered text, or segments supplied as individual native parts.
// Split only at exact byte-preserving boundaries, retaining provider preambles,
// the separator before each following section, and any provider metadata.
function markSystem(system: Content, segments: readonly CompiledPromptSegment[], hint: Hint, stateless: boolean) {
  if (!system) return system;
  const parts = typeof system === "string" ? [{ type: "text", text: system }] : system;
  const blocks = segments.filter(block => block.text.length > 0);
  if (!blocks.length) return system;
  const text = parts.map(part => part.text ?? "").join("");
  const separator = ["\n\n", "\n", ""].find(joiner => text.endsWith(blocks.map(b => b.text).join(joiner)));
  if (separator === undefined) return system;
  const ends = new Map<number, number>();
  let cursor = text.length;
  for (let i = blocks.length - 1; i >= 0; i--) {
    const { zone, text } = blocks[i];
    if ((zone < 2 || (stateless && zone === 2)) && !ends.has(zone)) ends.set(zone, cursor);
    cursor -= text.length + separator.length;
  }
  if (!ends.size) return system;
  const result: Part[] = [];
  let offset = 0;
  const boundaries = [...ends.values()].reverse();
  for (const part of parts) {
    if (!part.text) {
      result.push(part);
      continue;
    }
    let start = 0;
    for (const end of boundaries) {
      if (end <= offset || end > offset + part.text.length) continue;
      result.push({ ...part, text: part.text.slice(start, end - offset), cache_control: hint });
      start = end - offset;
    }
    if (start < part.text.length) result.push(start ? { ...part, text: part.text.slice(start) } : part);
    offset += part.text.length;
  }
  return result;
}

/** Redistribute cache checkpoints in place. A direct caller may opt in on a
 * generic payload. At the Pi hook boundary its own retention decision wins. */
export function applyPromptBreakpoints<T>(payload: T, segments: readonly CompiledPromptSegment[],
  options: PromptBreakpointOptions = {}): T {
  if (!hasMessages(payload)) return payload;
  const { messages } = payload;
  const first = messages[0];
  const instruction = first?.role === "system" || first?.role === "developer";
  let hint: Hint | undefined;
  function clear(item: Marked) {
    if (item.cache_control?.type === "ephemeral") hint ??= item.cache_control;
    delete item.cache_control;
  }
  clear(payload);
  if (Array.isArray(payload.system)) payload.system.forEach(clear);
  for (const message of messages) {
    clear(message);
    if (Array.isArray(message.content)) message.content.forEach(clear);
  }
  const tools = payload.tools?.filter(tool => tool.cache_control) ?? [];
  const tool = tools.at(-1);
  for (const item of tools) clear(item);
  const enabled = options.supportsEphemeralBreakpoints ?? (!!hint || options.provider === "anthropic" ||
    options.api === "anthropic-messages" || options.cacheControlFormat === "anthropic" ||
    segments.some(segment => segment.cacheControl));
  if (!enabled) return payload;
  hint ??= { type: "ephemeral" };
  const stateless = options.statelessWindow ?? segments.some(part => part.zone >= 2);
  if (payload.system) payload.system = markSystem(payload.system, segments, hint, stateless);
  else if (instruction && first.content) first.content = markSystem(first.content, segments, hint, stateless);

  // The final message is the live turn. A stateless envelope may already
  // contain volatile text before the transcript, so never cache beyond it.
  const volatileSystem = stateless && segments.some(part => part.zone === 3 && part.text);
  if (!volatileSystem) {
    for (let i = messages.length - 2; i >= 0; i--) {
      const settled = messages[i];
      if (settled.role === "system" || settled.role === "developer") continue;
      if (typeof settled.content === "string" && settled.content.length) {
        settled.content = [{ type: "text", text: settled.content, cache_control: hint }];
        break;
      }
      if (Array.isArray(settled.content)) {
        const part = settled.content.findLast(item => item.type !== "thinking" && item.type !== "redacted_thinking"
          && (item.type !== "text" || !!item.text));
        if (part) {
          part.cache_control = hint;
          break;
        }
      }
    }
  }
  // Pi can also cache the last tool. A stateless third system boundary
  // takes its place when we also checkpoint settled conversation history.
  const thirdBoundary = stateless && segments.some(part => part.zone === 2 && part.text);
  if (tool && (volatileSystem || !thirdBoundary)) tool.cache_control = hint;
  return payload;
}

function frame(blocks: readonly CompiledPromptSegment[], timestamp: number): UserMessage & { content: string } {
  return { role: "user", content: blocks.map(block => block.text).join("\n\n"), timestamp };
}

function workingDelta(message: SystemMessage) {
  const blocks: PromptZoneBlock[] = [];
  for (const [id, text] of Object.entries(message.sections ?? {})) {
    const block = sectionBlock(id, text ?? "");
    if (block.zone !== 2) continue;
    if (text === null) blocks.push({ ...block, content: renderSystemMessageUpdate({
      role: "system", content: "", sections: { [id]: null }, timestamp: message.timestamp,
    }) });
    else if (text) blocks.push(block);
  }
  if (blocks.length) return frame(compileZonedPrompt(blocks).workingSetBlocks, message.timestamp);
}

function projectTranscript(messages: readonly Message[], initial: SystemMessage, statelessWindow: boolean) {
  const current = getCurrentSystemMessage(messages)!;
  const head = statelessWindow ? current : initial;
  const base = contentText(head.content);
  const blocks = Object.entries(current.sections ?? {}).flatMap(([id, text]) => {
    if (!text) return [];
    const block = sectionBlock(id, text);
    return !statelessWindow && block.zone === 2 ? [] : [block];
  });
  // Pi moves the first system entry to the head. Restore its working set at
  // the turn that produced it. Later patches stay at their original turns.
  if (!statelessWindow) {
    for (const [id, text] of Object.entries(initial.sections ?? {})) {
      if (!text) continue;
      const block = sectionBlock(id, text);
      if (block.zone === 2) blocks.push(block);
    }
  }
  if (base) blocks.unshift({ id: "content", slot: "content", role: "system", content: base,
    zone: 0, volatility: "static" });
  const compiled = compileZonedPrompt(blocks, { supportsEphemeralBreakpoints: true, statelessWindow });
  const segments = compiled.systemBlocks;
  const sections = Object.fromEntries(segments.slice(base ? 1 : 0).map(part => [part.id, part.text]));
  const output: Message[] = [{ ...head, sections }];
  if (statelessWindow) return { segments, messages: [...output, ...messages.filter(m => m.role !== "system")] };

  const working = compiled.workingSetBlocks;
  const anchor = working.length && initial.timestamp > 0
    ? messages.findLastIndex(m => m.role === "user" && m.timestamp <= initial.timestamp) : -1;
  const position = anchor >= 1 ? anchor : messages.at(-1)?.role === "user" ? messages.length - 1 : messages.length;
  for (let i = 1; i < messages.length; i++) {
    if (working.length && i === position) output.push(frame(working, initial.timestamp));
    const message = messages[i];
    if (message.role !== "system") {
      output.push(message);
      continue;
    }
    const delta = workingDelta(message);
    if (delta) {
      const index = output.length - (output.at(-1)?.role === "user" ? 1 : 0);
      output.splice(index, 0, delta);
    }
    const { sections: _, ...rest } = message;
    if (rest.toolsAdded?.length || rest.toolsRemoved?.length || contentText(rest.content)) output.push(rest);
  }
  if (working.length && position === messages.length) output.push(frame(working, initial.timestamp));
  if (compiled.volatileBlocks.length) {
    const last = output.at(-1)!;
    const tail = frame(compiled.volatileBlocks, last.timestamp);
    if (last.role === "user" && last === messages.findLast(m => m.role !== "system")) {
      const text = "\n\n" + tail.content;
      output[output.length - 1] = { ...last, content: typeof last.content === "string" ? last.content + text :
        [...last.content, { type: "text", text }] };
    } else output.push(tail);
  }
  return { segments, messages: output };
}

// §8.7. Strip foreign signatures before Pi AI can turn private thinking into
// ordinary text. Keep the assistant frame even when all of its blocks went.
export function normalizeCrossProviderThinking(messages: readonly Message[], targetProvider: string): Message[] {
  return messages.map(message => {
    if (message.role !== "assistant" || message.provider === targetProvider) return message;
    const content = message.content.filter(({ type }: { type: string }) =>
      type !== "thinking" && type !== "redacted_thinking");
    return content.length === message.content.length ? message : { ...message, content };
  });
}

// The worker's host resolves aliases after beforeRequest. Its inner Pi AI
// stream sees the effective model, including a route changed during a hold.
const routed = new WeakSet<Models>();
export function thinkingAtDispatch(models: Models) {
  routed.add(models);
  return (context: Context, targetProvider: string): Context => ({
    ...context, messages: normalizeCrossProviderThinking(context.messages, targetProvider),
  });
}

export function zonedPromptHook({ statelessWindow = false }: Pick<CompileZonedPromptOptions, "statelessWindow"> = {}) {
  // Pi reuses the invocation for provider retries. Concurrent seats and new
  // attempts must never share a rendered prefix.
  const prompts = new WeakMap<HookApi, readonly CompiledPromptSegment[]>();
  return hook(GenerationTask, {
    async beforeRequest(request, api, ctx) {
      let messages = request.messages;
      if (!routed.has(api.models)) {
        const ref = (await api.snapshot(LiveDoc, api.conversationId, ctx))?.generation?.model ??
          (await api.snapshot(AgentDoc, api.conversationId, ctx))?.model;
        const targetProvider = ref && api.models.getModel(ref.provider, ref.modelId)?.provider;
        if (targetProvider) messages = normalizeCrossProviderThinking(messages, targetProvider);
      }
      const initial = getInitialSystemMessage(messages);
      if (!initial) return { messages };
      const next = projectTranscript(messages, initial, statelessWindow);
      prompts.set(api, next.segments);
      return { messages: next.messages };
    },
    beforeProviderRequest({ model, payload }, api) {
      if (model.api !== "anthropic-messages" && model.api !== "openai-completions") return;
      if (!hasMessages(payload)) return;
      // A missing native hint means disabled retention or an automatic
      // prefix cache. Do not inject Anthropic controls into that request.
      const hinted = (parts?: Content) => Array.isArray(parts) && parts.some(part => part.cache_control);
      if (!hinted(payload.system) && !payload.messages.some(m => hinted(m.content)) &&
        !payload.tools?.some(tool => tool.cache_control)) return;
      applyPromptBreakpoints(payload, prompts.get(api) ?? [], { statelessWindow });
      return { payload };
    },
  });
}
