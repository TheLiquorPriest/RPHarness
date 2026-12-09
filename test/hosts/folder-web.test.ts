// The folder host's web searcher: a search that is answered gives its hits as it did, and one that
// is not rejects with an error whose `cause` names why (status, page, late, unreachable, moved, other),
// the address never in its words. The searcher here is a local server of invented answers.

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "bun";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { RunScope, WebSearchPort } from "../../src/contract/index";
import { hostDisk, machineEnv } from "../../src/hosts/disk";
import { Site } from "../../src/hosts/folder/site";
import { folderWeb } from "../../src/hosts/folder/web";

const scope: RunScope = { user: "reader", session: "s1" };

let place: string;
let server: Server<undefined>;

beforeAll(async () => {
  place = await mkdtemp(join(tmpdir(), "rph-folder-web-"));
  await mkdir(join(place, "host"), { recursive: true });
  server = Bun.serve({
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
});

afterAll(async () => {
  await server.stop(true);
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
    const web = await searcher(`http://localhost:${server.port}/ok`);

    expect(await web.search(scope, { text: "bells" })).toEqual([{ ref: "https://example.org/bronze-bells", title: "Bronze bells", snippet: "They keep under salt water.", how: "words" }]);
  });

  test("each way a search fails is a cause the contract names, and never holds the address", async () => {
    const base = `http://localhost:${server.port}`;
    const down = await rejection(await searcher(`${base}/down`));
    const page = await rejection(await searcher(`${base}/page`));
    const moved = await rejection(await searcher(`${base}/moved`));
    // The wait is the platform's own `AbortSignal.timeout`, which no fake clock drives: a real 200 ms.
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
