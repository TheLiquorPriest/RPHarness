// What a provider receives (the wire) for a standing session's piece begun by several words and a
// payload, byte for byte: the owner's words wake the keeper, and while its piece works he says it
// words that do not wake and then two that do; when its piece ends, the next begins with them all,
// laid as one inbox (`.prompts/inbox.md`: the words that woke it, then what reached it without
// waking, each oldest first). Both pieces' requests are held to the record beside this file
// (`fixtures/wire-pieces/<case>.json`), on a connection of each way a system message is placed. Task
// 4.89 moves the words said to a session onto Pi's inputs, placed by Pi; this record is what that
// move must keep, made on the line before it.
//
// The recorder (`wired`, `onRecord`, `heldToRecord`) is a copy, function for function, of the one
// `wire-failures.test.ts` shares on task 4.85's branch (`wire-record.ts`), which is not on this line
// yet; once both are merged it is taken from there. `wire.test.ts` keeps its own. To make the record
// again: `RPH_WIRE_RECORD=1 bun test test/harness/wire-pieces.test.ts`. Sign-ins, keys and words are
// invented.
import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ConnectionInput } from "../../src/contract";
import { gate } from "../../src/testing/rig";
import { anthropicStream, anthropicTurn, chatStream, chunk } from "../model/support";
import { CHAT, type Stage, stage, USER } from "./support";

const RECORDS = join(import.meta.dir, "fixtures", "wire-pieces");
const RECORD = process.env.RPH_WIRE_RECORD === "1";

/** One request as its provider received it. */
interface Wired {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
}

/** Keeps a request as its server got it, its headers in order of name. */
async function wired(input: string | URL | Request, init?: RequestInit): Promise<Wired> {
  const sent = new Request(input, init);
  const body = sent.method === "GET" ? "" : await sent.text();
  return { url: sent.url, method: sent.method, headers: Object.fromEntries([...sent.headers].sort(([a], [b]) => a.localeCompare(b))), body };
}

/** What a request may carry of the machine it runs on, by the name the record writes it as. */
const MACHINE: readonly [string, string][] = [
  ["<runtime-version>", process.versions.bun ?? ""],
  ["<node-version>", process.version],
  ["<node-version>", process.version.replace(/^v/, "")],
  ["<platform>", process.platform],
  ["<arch>", process.arch],
];

/** What of the machine a header's value names, written as its name: only within a header known to carry it, so no body byte is touched. */
const MACHINE_HEADERS: Readonly<Record<string, true>> = { "user-agent": true, "x-stainless-os": true, "x-stainless-arch": true, "x-stainless-runtime": true, "x-stainless-runtime-version": true, "x-goog-api-client": true };

/** The OS's name as the Stainless clients write it. */
const STAINLESS_OS: Readonly<Record<string, string>> = { darwin: "MacOS", linux: "Linux", win32: "Windows" };

/** A request as its record writes it. */
function onRecord(request: Wired): Wired {
  const headers = Object.fromEntries(
    Object.entries(request.headers).map(([name, value]) => {
      if (!Object.hasOwn(MACHINE_HEADERS, name)) return [name, value];
      let named = name === "x-stainless-os" ? value.replace(STAINLESS_OS[process.platform] ?? process.platform, "<os>") : value;
      for (const [label, actual] of MACHINE) if (actual !== "") named = named.split(actual).join(label);
      return [name, named];
    }),
  );
  return { ...request, headers };
}

/** Holds `requests` to the record `<folder>/<name>.json`, byte for byte; writes it instead where `RECORD` is set. */
async function heldToRecord(folder: string, name: string, requests: readonly Wired[]): Promise<void> {
  const file = join(folder, `${name}.json`);
  if (RECORD) {
    await mkdir(folder, { recursive: true });
    await writeFile(file, `${JSON.stringify(requests, null, 2)}\n`, "utf8");
  }
  expect(existsSync(file)).toBe(true);
  const kept = JSON.parse(await readFile(file, "utf8")) as Wired[];
  expect(requests.length).toBe(kept.length);
  for (const [at, request] of requests.entries()) {
    const was = kept[at];
    expect(request.url).toBe(was?.url ?? "");
    expect(request.method).toBe(was?.method ?? "");
    expect(request.headers).toEqual(was?.headers ?? {});
    // The body as text, so that a byte that moved shows as well as one that changed.
    expect(request.body).toBe(was?.body ?? "");
  }
}

const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\nstanding: true\ntools: []\n---\nFixture keeper: you keep the lamp.\n";
const FIRST = "Fixture words one: light the lamp.";
const PAYLOAD = "Fixture note: the oil was delivered at noon.";
const SECOND = "Fixture words two: trim the wick.";
const THIRD = "Fixture words three: wind the clock.";

interface Case {
  name: string;
  connection: ConnectionInput;
  key?: string;
}

const CASES: readonly Case[] = [
  { name: "anthropic", connection: { name: "Anthropic", provider: "anthropic", auth: "key", model: "claude-sonnet-4-6" }, key: "sk-ant-api03-wire-0123456789abcdefghij" },
  { name: "compatible-completions", connection: { name: "Harbour", provider: "openai-compatible", auth: "none", baseUrl: "http://127.0.0.1:8080/v1", model: "fixture-model" } },
];

let open: Stage | undefined;
const realFetch = globalThis.fetch;
// Words said to a session are stamped with the time they were said, laid in the inbox's heading: on this line from the process's own clock, after task 4.82 from the stage's, which stands at 0. Both stand at 0 here, so the record holds across that change.
beforeEach(() => {
  globalThis.fetch = realFetch;
  setSystemTime(new Date(0));
});
afterEach(async () => {
  globalThis.fetch = realFetch;
  setSystemTime();
  await open?.close();
  open = undefined;
});

/** The keeper's two pieces on the case's one connection: every request its server received, the first held at the server until the words after it are said. */
async function played(c: Case): Promise<Wired[]> {
  const kept: Wired[] = [];
  const first = gate();
  const answer = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const request = await wired(input, init);
    kept.push(request);
    const n = kept.length;
    if (n === 1) await first.opened;
    const text = `Fixture keeper: done ${n}.`;
    const body = request.url.includes("/messages") ? anthropicStream(anthropicTurn({ text })) : chatStream([chunk({ role: "assistant", content: text }), chunk({}, "stop")]);
    return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
  };
  // Every client goes out through the layer's own fetch: the process's own refuses, so a request that went another way fails the case.
  globalThis.fetch = Object.assign(
    async (): Promise<Response> => {
      throw new Error("A request went out through the process's own fetch.");
    },
    { preconnect: (): void => undefined },
  );
  const s = (open = await stage({ durable: true, fetch: Object.assign(answer, { preconnect: (): void => undefined }), answers: [], files: { ".agents/keeper.md": KEEPER } }));
  const saved = await s.harness.models.save(USER, c.connection, c.key);
  await s.harness.models.setDefault(USER, saved.id);
  const ended = (count: number) => s.trace.seen(() => s.trace.of("agent_ended").filter((record) => record.agent?.key === "keeper").length === count);

  expect(await s.harness.live.tell(USER, CHAT, "@keeper", FIRST)).toBe("woken");
  await s.trace.seen((record) => record.agent?.key === "keeper" && record.event.kind === "call_started");
  expect(await s.harness.live.tell(USER, CHAT, "@keeper", PAYLOAD, { wake: false })).toBe("inbox");
  expect(await s.harness.live.tell(USER, CHAT, "@keeper", SECOND)).toBe("inbox");
  expect(await s.harness.live.tell(USER, CHAT, "@keeper", THIRD)).toBe("inbox");
  first.open();
  await ended(2);
  expect(kept).toHaveLength(2);
  return kept.map(onRecord);
}

for (const c of CASES) {
  test(`a standing session's piece begun by two waking words and a payload said while its piece before worked sends, on a connection of ${c.name}, byte for byte the record's requests`, async () => {
    const requests = await played(c);
    // What the record holds is the inbox as it is laid: the second piece's request holds every word said, once.
    for (const words of [FIRST, PAYLOAD, SECOND, THIRD]) expect(requests[1]!.body.split(words).length - 1).toBe(1);
    await heldToRecord(RECORDS, c.name, requests);
  });
}
