// PLAN §§3,7 W4. Invented scripts run through Pi AI's faux provider and
// real Pi Durable submissions, task scheduler, signals and conversations.
import assert from "node:assert/strict";
import { setTimeout as pause } from "node:timers/promises";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall, type FauxResponseStep } from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, Harness, MemoryStorage, type Conversation, type Extension, type Storage, type JsonObject } from "@earendil-works/pi-durable";
import { createRphToolsExtensions, type RphToolsOptions } from "../../src/tools/window/tools.ts";

export { ctx };
export const done = fauxAssistantMessage("finished");
export function call(name: string, args: JsonObject) {
  return fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
}
export async function eventually<T>(read: () => Promise<T | undefined>): Promise<T> {
  for (let i = 0; i < 400; i++) {
    const found = await read();
    if (found !== undefined) return found;
    await pause(5);
  }
  throw new Error("awaited state absent");
}
export async function messages(root: Conversation) {
  return (await root.context(ctx)).messages;
}
export async function output(root: Conversation, name: string) {
  const last = (await messages(root)).findLast(m => m.role === "toolResult" && m.toolName === name);
  assert(last?.role === "toolResult", JSON.stringify(await messages(root)));
  return last.content.flatMap(block => block.type === "text" ? [block.text] : []).join("");
}
export async function session(options: Omit<RphToolsOptions, "harness"> = {}, extra: Extension[] = [],
  storage: Storage = new MemoryStorage()) {
  const models = createModels();
  const faux = fauxProvider({ tokensPerSecond: 100000 });
  models.setProvider(faux.provider);
  const registry = createRegistry();
  const extensions = createRphToolsExtensions({ ...options, harness: () => harness });
  for (const ext of [...extra, ...extensions]) registry.install(ext);
  const harness = await Harness.open(storage, { models, registry, onReport: info => console.error(info.error) }, ctx);
  const root = await harness.root(ctx, { agent: { model: { provider: faux.provider.id, modelId: faux.models[0].id } } });
  harness.resume();
  async function start(...steps: FauxResponseStep[]) {
    faux.setResponses(steps);
    return root.submit({ type: "input", content: "invented input" }, ctx);
  }
  async function run(...steps: FauxResponseStep[]) {
    const record = await (await start(...steps)).wait(ctx);
    assert.equal(record.status, "done", JSON.stringify(record));
  }
  async function invoke(name: string, args: JsonObject) {
    await run(call(name, args), done);
    return output(root, name);
  }
  return { root, harness, start, run, invoke, faux, close: () => harness.close(ctx) };
}
