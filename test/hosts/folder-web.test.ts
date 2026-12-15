// The folder host's web searcher: a search that is answered gives its hits as it did, and one that
// is not rejects with an error whose `cause` names why (status, page, late, unreachable, moved, other),
// the address never in its words. The searcher here is a local server of invented answers.

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "bun";
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import type { RunScope, WebSearchPort } from "../../src/contract/index";
import { hostDisk, machineEnv } from "../../src/hosts/disk";
import { Site } from "../../src/hosts/folder/site";
import { folderWeb } from "../../src/hosts/folder/web";

const scope: RunScope = { user: "reader", session: "s1" };

let place: string;
let server: Server<undefined> | undefined;

beforeAll(async () => {
  place = await mkdtemp(join(tmpdir(), "rph-folder-web-"));
  await mkdir(join(place, "host"), { recursive: true });
});

/** Only the two loopback cases need a server. The streaming fixtures supply their own transport. */
function loopback() {
  return server ??= Bun.serve({
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/ok") return Response.json([{ url: "https://example.org/bronze-bells", title: "Bronze bells", snippet: "They keep under salt water." }]);
      if (path === "/down") return new Response("The service is down.", { status: 503 });
      if (path === "/page") return new Response("<html><body>Please sign in.</body></html>", { headers: { "content-type": "text/html" } });
      if (path === "/moved") return new Response(null, { status: 302, headers: { location: "/ok" } });
      // Never answers: the searcher's own wait ends it.
      if (path === "/slow") await new Promise<never>(() => {});
      return Response.json([]);
    },
  });
}

afterAll(async () => {
  await server?.stop(true);
  await rm(place, { recursive: true, force: true });
});

/** The searcher, its config naming `address`, and the wait it holds a search to. */
async function searcher(address: string, waitMs?: number): Promise<WebSearchPort> {
  await writeFile(join(place, "host", "config.json"), JSON.stringify({ web: { address } }), "utf8");
  return folderWeb(new Site(place, "reader", hostDisk(machineEnv(), { flushFolders: true })), waitMs);
}

/** What a search rejects with. */
async function rejection(web: WebSearchPort): Promise<Error> {
  try {
    await web.search(scope, { text: "bells" });
  } catch (error) {
    if (error instanceof Error) return error;
  }
  throw new Error("The search did not fail.");
}

describe("folderWeb", () => {
  test("a search that is answered gives its hits", async () => {
    const web = await searcher(`http://localhost:${loopback().port}/ok`);

    expect(await web.search(scope, { text: "bells" })).toEqual([{ ref: "https://example.org/bronze-bells", title: "Bronze bells", snippet: "They keep under salt water.", how: "words" }]);
  });

  test("each way a search fails is a cause the contract names, and never holds the address", async () => {
    const server = loopback();
    const base = `http://localhost:${server.port}`;
    const down = await rejection(await searcher(`${base}/down`));
    const page = await rejection(await searcher(`${base}/page`));
    const moved = await rejection(await searcher(`${base}/moved`));
    // The provider's deadline uses a real 200 ms.
    const late = await rejection(await searcher(`${base}/slow`, 200));
    const closed = Bun.serve({ port: 0, fetch: () => new Response("") });
    const away = `http://localhost:${closed.port}/search?key=secret-key`;
    await closed.stop(true);
    const unreachable = await rejection(await searcher(away));
    const unwritten = await rejection(await searcher("this is no address?key=secret-key"));

    expect([down.cause, page.cause, moved.cause, late.cause, unreachable.cause]).toEqual([{ kind: "status", status: 503 }, { kind: "page" }, { kind: "moved" }, { kind: "late", seconds: 0.2 }, { kind: "unreachable" }]);
    expect(unwritten.cause).toMatchObject({ kind: "other" });
    for (const error of [down, page, moved, late, unreachable, unwritten]) {
      expect(error.message).not.toContain("secret-key");
      expect(error.message).not.toContain(String(server.port));
      expect(JSON.stringify(error.cause)).not.toContain("secret-key");
    }
  });
});

describe("folderWeb simulated provider", () => {
  const address = "https://search.example/find";
  test("rejected responses retain only the contract cause and close unread bodies", async () => {
    const web = await searcher(address);
    const cancelled: unknown[] = [];
    const unread = () => new ReadableStream({ cancel(reason) { cancelled.push(reason); } });
    const replies = [
      new Response(unread(), { status: 503 }),
      new Response(unread(), { status: 307, headers: { location: "https://other.example/" } }),
      new Response("fixture"),
      Response.error(),
    ];
    const stub = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async () => replies.shift()!, { preconnect: fetch.preconnect }));
    try {
      for (const cause of [{ kind: "status", status: 503 }, { kind: "moved" }, { kind: "page" }, { kind: "unreachable" }]) {
        const error = await rejection(web);
        expect(error.cause).toEqual(cause);
        expect(error.message).not.toMatch(/fixture|\.example/);
      }
      expect(cancelled).toEqual([undefined, undefined]);
    } finally {
      stub.mockRestore();
    }
  });

  test("chatless requests keep controls private and count UTF-8 bytes even across split characters", async () => {
    const web = await searcher(address);
    const row = { url: "https://pages.example/book", title: "A€", snippet: "字🗺" };
    const bytes = new TextEncoder().encode(JSON.stringify({ results: [row] }));
    const sent: string[] = [];
    const bodies: ReadableStream<Uint8Array>[] = [];
    const stub = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (...[input, init]: Parameters<typeof fetch>) => {
      sent.push(String(input), String(init?.redirect));
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array());
          for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
          controller.close();
        },
      });
      bodies.push(body);
      return new Response(body);
    }, { preconnect: fetch.preconnect }));
    try {
      const query = { text: "page", limit: 1, signal: new AbortController().signal, maxBytes: bytes.length, privateField: "fixture" };
      expect(await web.search(scope, query)).toEqual([{ ref: row.url, title: row.title, snippet: row.snippet, how: "words" }]);
      await expect(web.search(scope, { ...query, maxBytes: bytes.length - 1 })).rejects.toMatchObject({ cause: { kind: "page" } });
      await writeFile(join(place, "host", "config.json"), JSON.stringify({ web: { address }, tools: { maxAnswerBytes: bytes.length - 1 } }));
      await expect(web.search(scope, query)).rejects.toMatchObject({ cause: { kind: "page" } });
      for (const maxBytes of [0, -1, 1.5, NaN, Infinity]) {
        await expect(web.search(scope, { ...query, maxBytes })).rejects.toMatchObject({ cause: { kind: "page" } });
      }
      await expect(web.search(scope, { ...query, signal: AbortSignal.abort("fixture") })).rejects.toMatchObject({ cause: { kind: "unreachable" } });
      expect(sent).toEqual(Array(3).fill([address + "?q=page&limit=1", "error"]).flat());
      expect(bodies.map((body) => body.locked)).toEqual([false, false, false]);
    } finally {
      stub.mockRestore();
    }
  });

  test("caller stop, smaller host deadline and excess bytes close pending bodies and release their readers", async () => {
    for (const reason of ["stop", "late", "over", "empty"]) {
      const web = await searcher(address, reason === "late" ? 100 : undefined);
      const stop = new AbortController();
      const waiting = Promise.withResolvers<void>();
      let first = true;
      let transport: AbortSignal | null | undefined;
      const cancelled: unknown[] = [];
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (reason === "empty") controller.enqueue(new Uint8Array());
          else if (first) controller.enqueue(new TextEncoder().encode("[{"));
          else waiting.resolve();
          first = false;
        },
        cancel(value) { cancelled.push(value); },
      }, { highWaterMark: 0 });
      const stub = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (...[, init]: Parameters<typeof fetch>) => {
        transport = init?.signal;
        return new Response(body);
      }, { preconnect: fetch.preconnect }));
      try {
        const result = web.search(scope, { text: "page", signal: stop.signal, maxBytes: reason === "over" ? 1 : 2 });
        if (reason === "stop") {
          await waiting.promise;
          stop.abort(new Error("fixture"));
        }
        const cause = reason === "stop" ? { kind: "unreachable" } : reason === "late" ? { kind: "late", seconds: 0.1 } : { kind: "page" };
        await expect(result).rejects.toMatchObject({ cause });
        expect(transport?.aborted).toBe(reason === "stop" || reason === "late");
        expect(cancelled).toEqual([undefined]);
        expect(body.locked).toBe(false);
      } finally {
        stop.abort();
        stub.mockRestore();
      }
    }
  });

  test("a late response is discarded and a transport cannot pass its own cause through", async () => {
    const web = await searcher(address);
    const stop = new AbortController();
    const started = Promise.withResolvers<void>();
    const pending = Promise.withResolvers<Response>();
    const cancelled = Promise.withResolvers<void>();
    const stub = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async () => {
      if (stop.signal.aborted) throw new Error("fixture", { cause: { kind: "other", words: "fixture" } });
      started.resolve();
      return pending.promise;
    }, { preconnect: fetch.preconnect }));
    try {
      const result = web.search(scope, { text: "page", signal: stop.signal });
      await started.promise;
      stop.abort();
      await expect(result).rejects.toMatchObject({ cause: { kind: "unreachable" } });
      pending.resolve(new Response(new ReadableStream({ cancel: () => cancelled.resolve() })));
      await cancelled.promise;
      const error = await rejection(web);
      expect(error.cause).toEqual({ kind: "unreachable" });
      expect(error.message).not.toContain("fixture");
    } finally {
      stop.abort();
      stub.mockRestore();
    }
  });
});
