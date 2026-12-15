// What this repository's patches give Pi's code mode (`patches/@earendil-works%2Fpi-codemode@1.10.0.patch` and the code
// mode's hunks of `patches/@earendil-works%2Fpi-durable@1.10.0.patch`): every message a script's result, its failure, its
// own code and its options line carry is the application's to word; the fixed values of a script (its heap, its output
// and store, its output budget, its model calls at once, its search's hits) are the application's to set, and a script
// taken up after a restart runs under the values it began with; and the models a script lists and calls are the ones
// the application gives it. Tested as Pi tests its tools (a provider of the test's own, a Harness on memory storage, the
// code mode extension on Pi's worker sandbox), so that a move of the pin that loses a hunk fails here. Every script,
// text and number is invented.
import { describe, expect, test } from "bun:test";

import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { type Api, type AssistantMessage, createAssistantMessageEventStream, type Model, type TranscriptContext } from "@earendil-works/pi-ai";
import { createModels, createProvider } from "@earendil-works/pi-ai/models";
import { CodemodeSandbox, InlineCodemodeSandbox, loadQuickJSWasm, parseCodemodeSource } from "@earendil-works/pi-codemode";
import { createRegistry, defineDoc, defineTool, Harness, MemoryStorage, type Storage, type ToolRegistration } from "@earendil-works/pi-durable";
import { type CodemodeToolOptions, createCodemodeExtension } from "@earendil-works/pi-durable/codemode";
import { obj } from "@earendil-works/pi-schema";

const MODEL: Model<Api> = { id: "m", name: "m", api: "rig", provider: "conn:1", baseUrl: "", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 200_000, maxTokens: 400 };

const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

/** The text of the last tool result a request carried. */
function lastResult(sent: TranscriptContext): string {
  const message = [...sent.messages].reverse().find((one) => one.role === "toolResult");
  if (message === undefined || message.role !== "toolResult") return "";
  return message.content.map((part) => (part.type === "text" ? part.text : "")).join("");
}

/**
 * A chat whose first answer calls `codemode` with `script`, and whose next answer records what it was sent of the
 * call; with the code mode extension over `options` (a sandbox of its own unless given) and `tools` beside it.
 */
async function chat(script: string, options: Partial<CodemodeToolOptions>, store: Storage = new MemoryStorage(), tools: ToolRegistration[] = []) {
  const seen: string[] = [];
  let answers = 0;
  const stream = (_model: Model<Api>, sent: TranscriptContext) => {
    const out = createAssistantMessageEventStream();
    const first = answers++ === 0 && !sent.messages.some((one) => one.role === "toolResult");
    if (!first) seen.push(lastResult(sent));
    const content: AssistantMessage["content"] = first ? [{ type: "toolCall", id: "call-1", name: "codemode", arguments: { code: script } }] : [{ type: "text", text: "done" }];
    const made: AssistantMessage = { role: "assistant", content, api: "rig", provider: "conn:1", model: "m", usage, stopReason: first ? "toolUse" : "stop", timestamp: 1 };
    queueMicrotask(() => {
      out.push({ type: "start", partial: made });
      out.push({ type: "done", reason: made.stopReason as "stop" | "toolUse", message: made });
      out.end(made);
    });
    return out;
  };
  const models = createModels();
  models.setProvider(createProvider({ id: "conn:1", name: "conn:1", auth: { apiKey: { name: "rig", resolve: async () => ({ auth: {} }) } }, models: [MODEL], api: { stream, streamSimple: stream } }));
  const sandbox = options.sandbox ?? new CodemodeSandbox();
  const registry = createRegistry();
  const extension = createCodemodeExtension({ ...options, sandbox });
  registry.install({ ...extension, tools: [...(extension.tools ?? []), ...tools] });
  const harness = await Harness.open(store, { models, registry, settings: { retry: { enabled: false }, compaction: { enabled: false } } }, context);
  const root = await harness.root(context, { agent: { model: { provider: "conn:1", modelId: "m" } } });
  harness.resume();
  const close = async () => {
    await harness.close(context);
    await sandbox.close();
  };
  return { harness, root, seen, close };
}

/** Words that mark every message they word, so a test sees whose words reached the result. */
const marked: CodemodeToolOptions["words"] = (key, fills) => (key === "header" ? `[${fills["ok"] === true ? "completed" : "failed"}]\n` : key === "script_error" ? `[error] ${String(fills["error"])}` : undefined);

describe("words", () => {
  test("a script's result, and what its own code reads past its output limit, are the application's words", async () => {
    const { root, seen, close } = await chat(`text("y".repeat(100));`, { words: marked, limits: { maxOutputChars: 64 }, sandboxWords: { script: { output_limit: "past {chars} characters" } } });
    expect((await (await root.submit({ type: "input", content: "run it" }, context)).wait(context)).status).toBe("done");
    expect(seen[0]).toStartWith("[failed]\n");
    expect(seen[0]).toContain("[error] RangeError: past 64 characters");
    await close();
  });

  test("what is wrong with the options line is the application's words, with its code", () => {
    let thrown: unknown;
    try {
      parseCodemodeSource("   ", { empty: () => "nothing to run" } as never);
    } catch (error) {
      thrown = error;
    }
    expect(thrown instanceof Error ? thrown.message : undefined).toBe("nothing to run");
    expect(thrown instanceof Error && "code" in thrown ? thrown.code : undefined).toBe("empty");
  });
});

describe("the numbers", () => {
  test("with no output budget, a long output reaches the result whole", async () => {
    const { root, seen, close } = await chat(`text("z".repeat(60000));`, { words: marked, maxOutputTokens: null });
    expect((await (await root.submit({ type: "input", content: "run it" }, context)).wait(context)).status).toBe("done");
    expect(seen[0]).toStartWith("[completed]\n");
    expect(seen[0]).toContain("z".repeat(60000));
    await close();
  });

  test("a run's own heap stands over the sandbox's, and is what its fingerprint says", async () => {
    const sandbox = new CodemodeSandbox({ memoryLimitBytes: 16 * 1024 * 1024 });
    let fingerprint = "";
    const run = sandbox.start("return 1;", { startedAt: 0, seed: 1, onCall: () => {}, onStarted: (given) => (fingerprint = given), memoryLimitBytes: 48 * 1024 * 1024 });
    expect((await run.result).ok).toBe(true);
    expect(fingerprint).toContain(`heap ${48 * 1024 * 1024}`);
    await sandbox.close();
  });

  test.each([2, 3])("restart under version 3 after a version %i start", async (version) => {
    const doc = defineDoc<{ start?: { version: number } }>({ kind: "pi.codemode.run", scope: "task", version: 1, initial: () => ({}), checkpointWhen: () => false });
    const storage = new MemoryStorage();
    let dead = false;
    const dying = new Proxy(storage, {
      get(target, property) {
        const value = Reflect.get(target, property, target);
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => (dead ? new Promise(() => {}) : value.apply(target, args));
      },
    }) as Storage;
    const reached = Promise.withResolvers<void>();
    let completed = 0;
    const extra = defineTool({ name: "other", description: "hold", parameters: obj({}), replay: "safe", execute: async () => {
      completed++;
      return { output: [] };
    } });
    const holding = defineTool({ name: "hold", description: "hold", parameters: obj({}), replay: "safe", execute: async (_args, api) => {
      const parent = api.parent!;
      await api.commit(async (tx) => {
        const run = await tx.doc(doc, parent.taskId);
        expect(run.start?.version).toBe(3);
        if (run.start !== undefined) run.start.version = version;
      }, context);
      reached.resolve();
      await new Promise(() => {});
      return { output: [] };
    } });
    const script = `await tools.other({}); const a = await searchTools("hold"); await tools.HOLD({}); const b = await searchTools("hold"); text([a.length,b.length].join(",") + "w".repeat(40));`;
    const first = await chat(script, { words: marked, searchLimit: 1, limits: { maxOutputChars: 64 }, memoryLimitBytes: 48 * 1024 * 1024 }, dying, [holding, extra]);
    const id = (await first.root.submit({ type: "input", content: "run it" }, context)).id;
    // The script waits on its call of `hold`, whose intent is committed before it runs: the process dies there.
    await reached.promise;
    dead = true;
    let resumed = 0;
    const released = defineTool({ name: "hold", description: "hold", parameters: obj({}), replay: "safe", execute: async () => {
      resumed++;
      return { output: [{ type: "text", text: "go" }] };
    } });
    // Under these the script would fail (10 characters) and could not resume (another heap): it runs under its start's.
    const second = await chat(script, { words: (key, fields) => key === "cannot_resume_version" ? [fields["was"], fields["now"]].join("/") : marked?.(key, fields), searchLimit: 2, limits: { maxOutputChars: 10 }, memoryLimitBytes: 16 * 1024 * 1024 }, storage, [released, extra]);
    expect((await (await second.harness.submission(id, context))!.wait(context)).status).toBe("done");
    expect(completed).toBe(1);
    if (version === 2) {
      expect(second.seen.at(-1)).toBe("2/3");
    } else {
      expect(resumed).toBe(1);
      expect(second.seen.at(-1)).toStartWith("[completed]\n");
      expect(second.seen.at(-1)).toContain("1,1" + "w".repeat(40));
    }
    await second.close();
  });
});

describe("models", () => {
  test("inline discovery keeps its word callbacks and the disabled model catalog stays absent", async () => {
    const sandbox = new InlineCodemodeSandbox({ wasm: loadQuickJSWasm() });
    const script = `text(typeof models); try { await searchTools("x", {limit: 0}); } catch (error) { text(error.message); } text(await api({ query: "zzz" }));`;
    const { root, seen, close } = await chat(script, { sandbox, models: false, words: (key, fields) => key === "search_bad_limit" || key === "api_no_matches" ? key : marked?.(key, fields) });
    try {
      expect((await (await root.submit({ type: "input", content: "run it" }, context)).wait(context)).status).toBe("done");
      expect(seen[0]).toContain("undefined");
      expect(seen[0]).toContain("search_bad_limit");
      expect(seen[0]).toContain("api_no_matches");
    } finally {
      await close();
    }
  });

  test("a script lists and calls the models the application gives it, and no other", async () => {
    const painter = { id: "painter", name: "painter", api: "rig-images", provider: "conn:2", baseUrl: "", input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
    const asked: string[] = [];
    const view = {
      getModelsOfType: () => [],
      getAvailableOfType: async (type: string) => (type === "image" ? [painter] : []),
      getModelOfType: (type: string, provider: string, id: string) => (type === "image" && provider === "conn:2" && id === "painter" ? painter : undefined),
      generateImages: async (model: { id: string }) => {
        asked.push(model.id);
        return { role: "assistant", output: [], stopReason: "stop", api: "rig-images", provider: "conn:2", model: "painter", usage, timestamp: 1 };
      },
    };
    const script = `const found = await models.getAvailableOfType("image"); const drawn = await models.generateImages(found[0], { input: [{ type: "text", text: "a harbour" }] }); text(found.map((one) => one.id).join(",") + "|" + drawn.stopReason);`;
    const { root, seen, close } = await chat(script, { words: marked, models: view as never });
    expect((await (await root.submit({ type: "input", content: "run it" }, context)).wait(context)).status).toBe("done");
    expect(seen[0]).toContain("painter|stop");
    expect(asked).toEqual(["painter"]);
    await close();
  });
});
