// pi-ai providers that stand in for the built-in ones are the rig's alone (`createTestHarness`): a
// harness a host makes with `createHarness` calls the provider of the connection's kind, whatever
// its options carry, so a host's options can't take its calls past the connections it keeps.
// Every key and address is invented.
import { expect, test } from "bun:test";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import type { CreateHarnessOptions } from "../../src";
import { createHarness } from "../../src";
import { createTestHarness } from "../../src/testing/rig";
import { anthropicStream, anthropicTurn } from "../model/support";
import { stage, USER } from "./support";

const STAND_IN = "http://stand-in.invalid";

/** The address a connection's test call went to, on a harness made over `s`'s host by `make`, with a stand-in for Anthropic's provider in its options. */
async function calledAt(make: typeof createHarness): Promise<string> {
  const urls: string[] = [];
  const fetch = Object.assign(
    async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      urls.push(new Request(input, init).url);
      return new Response(anthropicStream(anthropicTurn({ text: "Ready." })), { status: 200, headers: { "content-type": "text/event-stream" } });
    },
    { preconnect: (): void => undefined },
  );
  const s = await stage({ answers: [] });
  const real = anthropicProvider();
  const standIn = { ...real, getModels: () => real.getModels().map((model) => ({ ...model, baseUrl: STAND_IN })) };
  // A host's options carry no providers by their type; one that passes them anyway, from JavaScript or by a cast.
  const harness = make(s.env, { fetch, providers: [standIn] } as CreateHarnessOptions);
  const saved = await harness.models.save(USER, { name: "Claude", provider: "anthropic", auth: "key", model: "claude-sonnet-4-6" }, "sk-ant-api03-stand-in-0123456789abcdef");
  await harness.models.test(USER, saved.id);
  await harness.close?.();
  await s.close();
  expect(urls.length).toBeGreaterThan(0);
  return urls[0]!;
}

test("a harness a host makes calls the connection's own provider, whatever stand-ins its options carry", async () => {
  expect(await calledAt(createHarness)).not.toStartWith(STAND_IN);
});

test("the testing entry's harness calls the stand-in it is given", async () => {
  expect(await calledAt(createTestHarness)).toStartWith(STAND_IN);
});
