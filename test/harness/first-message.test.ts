// The notices' first message (`notices.md` `notice_first_message`) is read where it is needed: on a
// request to Bedrock's Converse, which takes no conversation beginning with the assistant's words, and
// on no request to any other API. Counted as the reads of the notices' file one connection's test call
// makes, on Anthropic's Messages and on Bedrock's Claude (over HTTP/2 to a server of the test's that
// answers in Bedrock's event stream). Every key and address is invented.
import { afterEach, expect, test } from "bun:test";
import { createServer, type ServerHttp2Stream } from "node:http2";
import type { Provider } from "@earendil-works/pi-ai";
import { amazonBedrockProvider } from "@earendil-works/pi-ai/providers/amazon-bedrock";
import type { ConnectionInput, FilesPort } from "../../src/contract";
import { anthropicStream, anthropicTurn } from "../model/support";
import { type Stage, stage, USER } from "./support";
import { bedrockStreamed } from "./wire-answers";

let open: Stage | undefined;
const closing: (() => void)[] = [];
afterEach(async () => {
  await open?.close();
  open = undefined;
  for (const close of closing.splice(0)) close();
});

/** pi-ai's Bedrock provider, its models at an HTTP/2 server that answers every request with a text. */
async function bedrock(): Promise<Provider> {
  const h2 = createServer();
  h2.on("stream", (stream: ServerHttp2Stream) => {
    stream.on("data", () => undefined);
    stream.on("end", () => {
      stream.respond({ ":status": 200, "content-type": "application/vnd.amazon.eventstream" });
      stream.end(Buffer.from(bedrockStreamed({ text: "Ready." }, 1)));
    });
  });
  const listening = Promise.withResolvers<void>();
  h2.listen(0, "127.0.0.1", () => listening.resolve());
  await listening.promise;
  closing.push(() => h2.close());
  const address = `http://127.0.0.1:${(h2.address() as { port: number }).port}`;
  const real = amazonBedrockProvider();
  return { ...real, getModels: () => real.getModels().map((model) => ({ ...model, baseUrl: address })) };
}

/** How many times one test call on `connection` reads the notices' file. */
async function readsOf(connection: ConnectionInput, key: string, providers?: readonly Provider[]): Promise<number> {
  let reads = 0;
  let counting = false;
  const fetch = Object.assign(async (): Promise<Response> => new Response(anthropicStream(anthropicTurn({ text: "Ready." })), { status: 200, headers: { "content-type": "text/event-stream" } }), { preconnect: (): void => undefined });
  const s = (open = await stage({
    fetch,
    ...(providers !== undefined ? { providers } : {}),
    answers: [],
    filesPort: (inner): FilesPort => ({
      ...inner,
      read: async (scope, path, range) => {
        if (counting && /(^|\/)notices\.md$/.test(path)) reads += 1;
        return inner.read(scope, path, range);
      },
    }),
  }));
  const saved = await s.harness.models.save(USER, connection, key);
  counting = true;
  const tested = await s.harness.models.test(USER, saved.id);
  counting = false;
  expect(tested.ok).toBe(true);
  return reads;
}

test("a call to Anthropic's Messages reads the notices' file not at all", async () => {
  expect(await readsOf({ name: "Claude", provider: "anthropic", auth: "key", model: "claude-sonnet-4-6" }, "sk-ant-api03-first-0123456789abcdef")).toBe(0);
});

test("a call to Bedrock's Claude reads it, once", async () => {
  expect(await readsOf({ name: "Bedrock", provider: "amazon-bedrock", auth: "key", model: "anthropic.claude-haiku-4-5-20251001-v1:0" }, "bedrock-api-key-first-0123456789", [await bedrock()])).toBe(1);
});
