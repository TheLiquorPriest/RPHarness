// CONTRACT §§3.1, 11.3–11.4. Pi AI's normalized transcript already carries
// the worker's zoned messages. Never turn private thinking into prompt text.
import type { Context } from "@earendil-works/pi-ai";
import { getCurrentSystemPrompt, normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { compile, type JsonSchema } from "@earendil-works/pi-schema";
import type { AcpContent } from "../acp-client/protocol.ts";

export function actorPrompt(context: Context, replay: boolean) {
  const { messages } = normalizeContext(context);
  const prompt: AcpContent[] = [];
  const previous = replay ? -1 : messages.findLastIndex(message => message.role === "assistant");
  const system = getCurrentSystemPrompt(messages);
  if (system && previous < 0) prompt.push({ type: "text", text: system });
  for (let i = previous + 1; i < messages.length; i++) {
    const message = messages[i];
    if (message.role === "system") {
      if (previous >= 0) {
        const update = getCurrentSystemPrompt([message]);
        if (update) prompt.push({ type: "text", text: update });
      }
    } else if (message.role === "user") {
      if (typeof message.content === "string") prompt.push({ type: "text", text: message.content });
      else for (const part of message.content) prompt.push(part.type === "image"
        ? { type: "image", data: part.data, mimeType: part.mimeType } : { type: "text", text: part.text });
    } else {
      const content = message.content.flatMap<object>(part => part.type === "thinking" ? [] :
        part.type === "toolCall" ? [{ type: part.type, name: part.name, arguments: part.arguments }] : [part]);
      if (content.length) prompt.push({ type: "text", text: JSON.stringify({ role: message.role, content,
        ...(message.role === "toolResult" && { toolName: message.toolName, isError: message.isError }) }) });
    }
  }
  if (!prompt.length) throw new Error("acp_missing_prompt");
  return prompt;
}

export class AcpSchemaError extends Error {
  readonly code = "schema_invalid";
  constructor() { super("schema_invalid"); }
}

export function structuredTurn(schema: JsonSchema) {
  let validator;
  try { validator = compile(schema); }
  catch { throw new AcpSchemaError(); }
  const { check } = validator;
  let captured: unknown;
  return {
    submit(value: unknown) {
      if (!check(value)) throw new AcpSchemaError();
      captured = value;
    },
    output(text: string) {
      if (captured !== undefined) return captured;
      let value: unknown;
      try { value = JSON.parse(text); }
      catch { return undefined; }
      return check(value) ? value : undefined;
    },
    repair(): AcpContent[] {
      return [{ type: "text", text: JSON.stringify({ code: "schema_invalid", tool: "submit_structured_output",
        inputSchema: schema }) }];
    },
  };
}
