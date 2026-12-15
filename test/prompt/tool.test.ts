// The `prompt` tool (§4.8): on the first turn, with nothing learned, the raw layout answers it: the
// map with no names, each part with its size in tokens, and the text of any part by name. Its words
// are lines of a file.
import { expect, test } from "bun:test";
import type { JsonValue, LoreEntry } from "../../src/contract";
import { TurnPrompt } from "../../src/prompt/prompt";
import { promptTool } from "../../src/prompt/tools";
import { laid, promptWords } from "../../src/prompt/words";
import { tokensOf } from "../../src/tools/pull";
import { A_TEXT, B_TEXT, type BuiltPrompt, ctxOf, ENTRIES, memoryHost, presetA, presetB, SCOPE, shippedParts, shippedTool, SIZES } from "./support";

async function call(built: BuiltPrompt, lore: string[], args: JsonValue, edits: Record<string, string> = {}) {
  const host = memoryHost();
  host.set(built, lore);
  const prompt = await TurnPrompt.read({ env: host.env, scope: SCOPE, messages: built.messages });
  const tool = promptTool({ prompt: async () => prompt, guidance: shippedParts(edits), texts: new Map([["prompt", await shippedTool("prompt")]]), env: host.env, reading: { sizes: () => SIZES } });
  const result = await tool.run(args, ctxOf());
  return { text: result.content.map((part) => (part.type === "text" ? part.text : "")).join(""), error: result.error === true, tool };
}

/** A size as the map tells it. */
const tokens = (chars: number): number => tokensOf(chars, SIZES);

test("with no names, the first turn's map: the chat application's block names, the lore, the history, each with its size, and the notice that nothing is mapped", async () => {
  const { text, tool } = await call(presetA({ history: 4, lore: ["e-1", "e-2"] }), ["e-1", "e-2"], {});
  expect(tool.description).toContain("history[-30:]");
  expect(text.split("\n")).toEqual([
    "This prompt has no map yet. Its parts are named by the chat application's own block names where it gave them, and by their place where it did not: message[3] is the fourth message.",
    `Main Prompt - other, ${tokens(A_TEXT.main.length)} tokens`,
    `message[1] - lore, ${tokens(119)} tokens`,
    `Persona - other, ${tokens(A_TEXT.persona.length)} tokens`,
    `Character Description - other, ${tokens(A_TEXT.card.length)} tokens`,
    `Style Guide - other, ${tokens(A_TEXT.style.length)} tokens`,
    `history - 4 chat messages, #0 to #3, ${tokens(154)} tokens`,
    `Post-History Instructions - other, ${tokens(A_TEXT.post.length)} tokens`,
    "Lore entries in this prompt, each read whole as lore[id]:",
    `lore[e-1] - The Gilded Hart (River Book), ${tokens(ENTRIES["e-1"]!.text.length)} tokens`,
    `lore[e-2] - The Ferry (River Book), ${tokens(ENTRIES["e-2"]!.text.length)} tokens`,
    "This preset's prompt has not been mapped yet. The whole prompt is in front of you as always. Its parts are named by place until it is mapped.",
  ]);
});

test("with names, each part's text exactly as it stands, under its head", async () => {
  const { text, error } = await call(presetA({ history: 4, lore: ["e-1"] }), ["e-1"], { names: ["Persona", "history[-2:]"] });
  expect(error).toBe(false);
  expect(text).toBe(
    [`[Persona]\n${A_TEXT.persona}`, "#2 (m2) Tam, user\nTam: I ask about the river, time 2.", "#3 (m3) Wren, assistant\nWren: The river is high tonight, answer 3."].join("\n\n"),
  );
});

test("preset B, with no blocks: the parts go by place, and a name the prompt does not have says so", async () => {
  const built = presetB({ history: 4, lore: ["e-3"] });
  const { text } = await call(built, ["e-3"], { names: ["message[0]", "Main Prompt"] });
  expect(text).toBe(`[message[0]]\n${B_TEXT.rules}\n\n${B_TEXT.style}\n\nThis prompt has no part named Main Prompt.`);
  const unknown = await call(built, ["e-3"], { names: ["persona"] });
  expect(unknown).toMatchObject({ text: "This prompt has no part named persona.", error: true });
});

test("the words are the file's: a line taken out of it takes those words out of the answer", async () => {
  const shipped = await Bun.file(`${import.meta.dir}/../../guidance/.prompts/prompt-map.md`).text();
  const edited = shipped
    .split("\n")
    .filter((line) => !line.startsWith("slice_head:"))
    .join("\n");
  const { text } = await call(presetA({ history: 2, lore: [] }), [], { names: ["Style Guide"] }, { "prompt-map": edited });
  expect(text).toBe(A_TEXT.style);
});

test("with no prompt in view, the tool says so", async () => {
  const host = memoryHost();
  const tool = promptTool({ prompt: async () => undefined, guidance: shippedParts(), texts: new Map(), env: host.env, reading: { sizes: () => SIZES } });
  const result = await tool.run({}, ctxOf());
  expect(result).toEqual({ content: [{ type: "text", text: "There is no prompt to read: this work is not for a reply." }], error: true });
});

test("the people an entry is known only to are named once in its head and in its line, with three of them, and the sentence is not said where it is known to none", async () => {
  const words = await promptWords(shippedParts());
  const entry = (names: string[] | undefined): LoreEntry => ({ id: "e-9", source: "River Book", title: "The Toll", keys: ["toll"], text: "[The Toll] Two coppers a head.", ...(names !== undefined ? { knowing: { by: "characters" as const, names } } : {}) });
  const known = "Known only to Wren, Tam, Bram.";
  const times = (said: string): number => said.split("Known only to").length - 1;

  const head = laid([{ type: "entry", entry: entry(["Wren", "Tam", "Bram"]) }], words);
  expect(head).toBe(`[e-9] The Toll (River Book). ${known}\n[The Toll] Two coppers a head.`);
  const line = laid([{ type: "entry", entry: entry(["Wren", "Tam", "Bram"]), letGo: { tokens: 12 } }], words);
  expect(line).toBe(`[e-9] The Toll (River Book), 12 tokens, let go by the lead. ${known} lore_read {"ids": ["e-9"]} reads it whole.`);
  expect([times(head), times(line)]).toEqual([1, 1]);

  for (const none of [entry(undefined), entry([])]) {
    expect(laid([{ type: "entry", entry: none }], words)).not.toContain("Known only to");
    expect(laid([{ type: "entry", entry: none, letGo: { tokens: 12 } }], words)).not.toContain("Known only to");
  }
});

test("overlapping prompt names use one activation snapshot, preserve variants and propagate refusal and cancellation", async () => {
  const host = memoryHost();
  const ids = Array.from({ length: 107 }, (_, i) => "e-" + (i + 1));
  const built = presetA({ history: 1, lore: ["e-1"] });
  host.set(built, [...ids, "e-1"]);
  const prompt = await TurnPrompt.read({ env: host.env, scope: SCOPE, messages: built.messages });
  const tool = promptTool({ prompt: async () => prompt, guidance: shippedParts(), texts: new Map(), env: host.env, reading: { sizes: () => SIZES } });
  const stop = new AbortController();
  const ctx = { ...ctxOf(), signal: stop.signal };
  const requests: string[][] = [];
  host.env.lore.read = async (_, asked, reader, signal, purpose) => {
    expect(reader).toEqual(ctx.agent);
    expect(signal).toBe(stop.signal);
    expect(purpose).toBe("activation");
    requests.push(asked);
    return asked.toReversed().flatMap((id): LoreEntry[] => id === "e-2" ? [] : (id === "e-1" ? ["East", "West"] : ["South"]).map((source) => ({
      id, source, title: id, text: source + "/" + id, keys: [], knowing: { by: "characters", names: [source + "er"] },
    })));
  };
  const read = async (names: string[]) => (await tool.run({ names }, ctx)).content.map((part) => part.type === "text" ? part.text : "").join("");
  expect(await read(["lore[e-1]", "lore[absent]"])).toMatch(/East.*Easter.*East\/e-1.*West.*Wester.*West\/e-1/s);
  const whole = await read(["kind(lore)", "lore[e-1]"]);
  expect(whole.indexOf("East/e-1")).toBeLessThan(whole.indexOf("South/e-3"));
  expect(whole.match(/West\/e-1\b/g)).toHaveLength(2);
  expect(whole).toContain("South/e-107");
  expect(whole).not.toMatch(/South\/e-2\b/);
  expect(requests).toEqual([["e-1"], ids]);
  const hidden = await tool.run({ names: ["lore[e-2]"] }, ctx);
  expect(hidden.error).toBe(true);
  host.env.lore.read = async () => { throw Object.assign(new Error("private-detail"), { name: "ReadRefused", reason: "oversized" }); };
  for (const names of [[], ["lore[e-1]"]]) {
    const result = await tool.run({ names }, ctx);
    expect(result.error).toBe(true);
    expect(JSON.stringify(result)).toContain("oversized");
    expect(JSON.stringify(result)).not.toContain("private-detail");
  }
  stop.abort();
  await expect(read(["kind(lore)"])).rejects.toMatchObject({ name: "AbortError" });
});

test("activation discovery refuses safely instead of substituting an empty list", async () => {
  const host = memoryHost();
  host.env.lore.activated = async () => { throw new Error("private-detail"); };
  await expect(TurnPrompt.read({ env: host.env, scope: SCOPE, messages: [] })).rejects.toMatchObject({
    name: "ReadRefused", message: "unavailable", fields: { reason: "unavailable", retryable: true },
  });
});
