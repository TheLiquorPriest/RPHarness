// `lore_read` and `lore_search` over the folder host's seeded lore: entries in full by id, marked
// with who may know them for the lead; a character's agent given only what its character may know;
// an id the lore does not have said rather than thrown.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { toolUse } from "../../../src/tools/search";
import { bench as searchBench, ctxOf, standIn } from "../search/support";
import type { AgentRef, JsonValue, LoreEntry, LorePort, ReaderSource } from "../../../src/contract";
import { KIT_SEED } from "../../../src/testing/kit";
import { type Bench, bench, textOf } from "./support";

let b: Bench;
beforeAll(async () => {
  b = await bench();
});
afterAll(() => b.close());

const entry = (id: string) => KIT_SEED.lore.find((e) => e.id === id)!;
const LIGHTHOUSE = entry("e-101");
const BELL = entry("w-7");

/** A character's agent: Tamsin, who is not among those the bell's entry is known to. */
const TAMSIN: AgentRef = { id: "tamsin", definition: "character", parent: "lead", plays: "Tamsin" };

describe("lore_read", () => {
  test("gives each entry asked for in full, in the order asked, with its title, source and keys", async () => {
    const result = await b.call("lore_read", { ids: ["w-7", "e-101"] });
    const answer = textOf(result);

    expect(result.error).toBeUndefined();
    expect(answer).toContain(BELL.text);
    expect(answer).toContain(LIGHTHOUSE.text);
    expect(answer.indexOf(BELL.text)).toBeLessThan(answer.indexOf(LIGHTHOUSE.text));
    expect(answer).toContain(`[e-101] ${LIGHTHOUSE.title} (${LIGHTHOUSE.source})`);
    for (const key of LIGHTHOUSE.keys) expect(answer).toContain(key);
  });

  test("the lead sees an entry known only to some characters, marked with who they are", async () => {
    const answer = textOf(await b.call("lore_read", { ids: ["w-7"] }));

    expect(answer).toContain(BELL.text);
    expect(answer).toContain("Wren Alder");
  });

  test("a character's agent is not given an entry its character may not know, and is told there is no such entry", async () => {
    const result = await b.call("lore_read", { ids: ["e-101", "w-7"] }, { agent: TAMSIN });
    const answer = textOf(result);

    expect(answer).toContain(LIGHTHOUSE.text);
    expect(answer).not.toContain(BELL.text);
    expect(answer).toContain("w-7");
  });

  test("an id the lore does not have is said, not thrown", async () => {
    const result = await b.call("lore_read", { ids: ["e-999"] });

    expect(result.error).toBe(true);
    expect(textOf(result)).toContain("e-999");
  });
});

describe("lore_search", () => {
  test("finds the entries that hold the words, with their ids and titles", async () => {
    const answer = textOf(await b.call("lore_search", { query: "drowned bell" }));

    expect(answer).toContain(`[w-7] ${BELL.title}`);
    expect(answer).toContain("[e-102]");
    expect(answer).not.toContain("[e-101]");
  });

  test("searches only the sources named", async () => {
    const answer = textOf(await b.call("lore_search", { query: "drowned bell", sources: ["Kit World"] }));

    expect(answer).toContain("[w-7]");
    expect(answer).not.toContain("[e-102]");
  });

  test("a character's agent finds nothing its character may not know", async () => {
    const answer = textOf(await b.call("lore_search", { query: "bronze bell" }, { agent: TAMSIN }));

    expect(answer).not.toContain("[w-7]");
  });
});

const group = { id: "pair", definition: "ensemble" };
const variants: LoreEntry[] = ["Reed", "Slate"].map((name, i) => ({
  id: "e-9", source: `book-${i}`, title: `title-${i}`, keys: [`key-${i}`], revision: String(i),
  knowing: { by: "characters", names: [name] }, text: `first-${i}\nsecond-${i}`, gist: `gist-${i}`,
}));

function over(read: LorePort["read"], search = b.host.lore.search) {
  return { env: { ...b.host, lore: { ...b.host.lore, read, search } } };
}

test("a three-argument group port gives every reading per requested id without sharing restricted text", async () => {
  const kept: string[] = [];
  const extra = {
    ...over(async (_scope, ids, reader) => {
      expect(ids).toEqual(["e-9", "absent", "e-101"]);
      expect(reader).toEqual(group);
      return [LIGHTHOUSE, ...variants];
    }),
    perCall: 3, keepLore: (_: unknown, item: LoreEntry) => { kept.push(item.id); },
  };
  for (const how of ["whole", "part", "gist"]) {
    const result = await b.call("lore_read", { ids: ["e-9", "absent", "e-9", "e-101", "later"], how, start: 2, end: 2 }, { agent: group, extra });
    const text = textOf(result);
    const pieces = text.split("[e-9]");
    expect(pieces).toHaveLength(3);
    for (const [i, name] of ["Reed", "Slate"].entries()) {
      const piece = pieces[i + 1]!;
      for (const field of [name, `book-${i}`, `title-${i}`, `key-${i}`, how === "gist" ? `gist-${i}` : `second-${i}`]) expect(piece).toContain(field);
      expect(piece.includes(`first-${i}`)).toBe(how === "whole");
      expect(piece).not.toContain(`book-${1 - i}`);
    }
    expect(text.indexOf("Slate")).toBeLessThan(text.indexOf("absent"));
    expect(text.indexOf("absent")).toBeLessThan(text.indexOf("[e-101]"));
    expect(text).toContain("later");
  }
  expect(kept).toEqual(["e-101"]);
});

test("tool_use hands the reader separate sources without taking another id as an alias", async () => {
  const search = await searchBench();
  try {
    const ctx = ctxOf("question", group);
    let sources: readonly ReaderSource[] = [];
    ctx.reader = async (_, given) => { sources = given; return { content: [] }; };
    const tools = b.tools(over(async (_scope, _ids, reader, signal) => {
      expect(signal).toBe(ctx.signal);
      expect(reader).toEqual(group);
      return [...variants, { ...LIGHTHOUSE, id: "lore-1" }];
    }));
    const use = toolUse(search.deps(standIn(tools)));
    const result = await use.run({ name: "lore_read", args: { ids: ["e-9", "lore-1", "absent"], question: "Which?", how: "gist" } }, ctx);
    expect(sources).toHaveLength(3);
    expect(new Set(sources.map((s) => s.name)).size).toBe(3);
    expect(sources[2]?.name).toBe("lore-1");
    for (const [i, entry] of variants.entries()) {
      expect(sources[i]?.text).toContain(entry.text);
      expect(sources[i]?.text).not.toContain(variants[1 - i]!.text);
    }
    expect(result.reports?.join("")).toContain("absent");
    expect(textOf(result)).not.toContain("first-");
  } finally {
    await search.close();
  }
});

test("reads and searches expose only the approved refusal fields", async () => {
  const part = await b.guidance.part("base-tools");
  if (part?.format !== "lines") throw new Error();
  for (const reason of ["oversized", "stale", "timeout", "unavailable", "overload", "private-detail"]) {
    const refuse = async () => { throw Object.assign(new Error("private-detail"), { name: "ReadRefused", reason, retryable: reason === "oversized" }); };
    const extra = over(refuse, refuse);
    for (const name of ["lore_read", "lore_search"]) {
      const result = await b.call(name, { ids: ["e-9"], query: "reed" }, { extra });
      expect(result.error).toBe(true);
      expect(textOf(result)).toBe(part.line("lore_refused", { reason: reason === "private-detail" ? "unavailable" : reason, retryable: reason !== "oversized" })!);
      expect(result.data).toBeUndefined();
    }
  }
});

test("an invalid batch cannot leak to the reader, output or cache", async () => {
  const ctx = ctxOf();
  const kept: string[] = [];
  ctx.reader = async () => { kept.push("reader"); return { content: [] }; };
  for (const read of [
    async () => [LIGHTHOUSE, BELL],
    async () => [LIGHTHOUSE, { ...LIGHTHOUSE, keys: [null] } as unknown as LoreEntry],
    async () => { throw new Error(BELL.text); },
  ]) {
    const tool = b.tools({ ...over(read), keepLore: (_, item) => { kept.push(item.id); } }).find((t) => t.name === "lore_read")!;
    const cases: JsonValue[] = [{ ids: ["e-101"] }, { ids: ["e-101"], question: "Which?" }];
    for (const args of cases) {
      const result = await tool.run(args, ctx);
      expect(result.error).toBe(true);
      expect(textOf(result)).toContain("unavailable");
      expect(textOf(result)).not.toContain(BELL.text);
    }
  }
  expect(kept).toEqual([]);
});

test("cancellation stops waiting even for an old port and discards late failures", async () => {
  const stop = new AbortController();
  const began = Promise.withResolvers<void>();
  const late = Promise.withResolvers<LoreEntry[]>();
  let calls = 0;
  const tool = b.tools(over(async () => { calls++; began.resolve(); return late.promise; })).find((t) => t.name === "lore_read")!;
  const ctx = { ...ctxOf(), signal: stop.signal };
  const pending = tool.run({ ids: ["e-9"] }, ctx);
  await began.promise;
  stop.abort(new Error("private-detail"));
  try {
    await expect(pending).rejects.toMatchObject({ name: "AbortError", message: "" });
    await expect(tool.run({ ids: ["e-9"] }, ctx)).rejects.toMatchObject({ name: "AbortError" });
    expect(calls).toBe(1);
  } finally {
    late.reject(new Error("private-detail"));
  }
});

test("a single restricted reading is not public just because the caller plays no character", async () => {
  const kept: string[] = [];
  const extra = { ...over(async () => [variants[0]!]), keepLore: (_: unknown, item: LoreEntry) => { kept.push(item.id); } };
  expect(textOf(await b.call("lore_read", { ids: ["e-9"] }, { extra, agent: group }))).toContain("Reed");
  expect(kept).toEqual([]);
});

test("an unrequested search source yields no structured hits or snippets", async () => {
  const extra = over(async () => [], async () => [{ id: "e-9", source: "other", title: "Tides", how: "words", snippet: "private-detail" }]);
  const result = await b.call("lore_search", { query: "tides", sources: ["coast"] }, { extra });
  expect(result.error).toBe(true);
  expect(result.data).toBeUndefined();
  expect(textOf(result)).not.toContain("private-detail");
});

test("direct reads stay tool-bounded and search forwards its own signal", async () => {
  const stop = new AbortController();
  const ctx = { ...ctxOf(), signal: stop.signal };
  const ids = Array.from({ length: 109 }, (_, i) => "entry-" + i);
  const tools = b.tools(over(async (_, asked, reader, signal, purpose) => {
    expect(asked).toEqual(ids.slice(0, 100));
    expect(signal).toBe(stop.signal);
    expect(purpose).toBe("tool");
    return [];
  }, async (_, query, reader, signal) => {
    expect(signal).toBe(stop.signal);
    stop.abort();
    return [];
  }));
  expect(textOf(await tools.find((tool) => tool.name === "lore_read")!.run({ ids }, ctx))).toContain("entry-108");
  await expect(tools.find((tool) => tool.name === "lore_search")!.run({ query: "reed" }, ctx)).rejects.toMatchObject({ name: "AbortError" });
});
