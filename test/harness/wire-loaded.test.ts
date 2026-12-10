// A tool loaded in the middle of a conversation, on a model that takes it there, and a later call of
// the same work that goes to another model (4.84): the call's own model decides how the loaded tools
// are declared to it. The lead, on an Anthropic model that takes tool changes, loads `anchor_drop`
// by search; its next call is refused twice under the provider's policy and carried to the
// connection for refused calls, of another kind. That connection's requests still declare the
// loaded tool, which is called by its own name and runs; and none carries a sentence of pi-ai's own:
// on a model that takes no tool added mid-conversation, or one on a Responses server where pi-ai
// would announce the change in its own words, the request declares the loaded tools with the
// opening's. Played over the model layer's own fetch on a scripted server; no record is kept. Keys and
// words are invented.
import { afterEach, beforeEach, expect, test } from "bun:test";
import type { ConnectionInput } from "../../src/contract";
import { anthropicStream, anthropicTurn } from "../model/support";
import { request, type Stage, stage, USER } from "./support";
import { callsOf, expectCachedStart } from "./cached-start";
import { apiOf, type Step, streamed } from "./wire-answers";
import { type Wired, wired as kept } from "./wire-record";

const REPLY = "<reply>The anchor holds.</reply>";
const LEAD = "---\nname: lead\ndescription: Fixture lead.\nmodel: default\ntools: [tool_search, tool_use]\n---\nFixture lead: you keep the harbour and answer between <reply> and </reply>.\n";
const ANCHOR = { tier: "read" as const, family: "harbour", description: "Fixture: says how deep the anchor would hold at a depth.", parameters: { properties: { depth: { type: "integer" } }, required: ["depth"] }, run: async () => ({ content: [{ type: "text" as const, text: "It holds." }] }) };
const CAPABLE: ConnectionInput = { name: "Anthropic", provider: "anthropic", auth: "key", model: "claude-sonnet-5-5" };
const ANTHROPIC_KEY = "sk-ant-api03-wire-0123456789abcdefghij";
const KEY = "sk-wire-0123456789abcdefghij";
/** pi-ai's own sentences, where it announces a tool change on a Responses server in its own words. */
const PI_WORDS = ["incremental tools update", "no longer available"];

/** The connections a refused call is carried to: one of each way a model takes, or does not take, a tool added mid-conversation. */
const FALLBACKS: readonly { name: string; connection: ConnectionInput }[] = [
  { name: "a chat-completions model that takes none", connection: { name: "DeepSeek flash", provider: "deepseek", auth: "key", model: "deepseek-flash" } },
  { name: "a Responses model that takes none", connection: { name: "OpenAI", provider: "openai", auth: "key", model: "gpt-4.1" } },
  { name: "a Responses model pi-ai would announce the change on", connection: { name: "OpenAI sol", provider: "openai", auth: "key", model: "gpt-5.6-sol" } },
];

/** One answer of the server: a step, or a reply the provider stopped as refused under its own policy. */
type Answer = Step | { refused: true };

function server(answers: readonly Answer[]): { fetch: typeof globalThis.fetch; wired: Wired[] } {
  const wired: Wired[] = [];
  const respond = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const request = await kept(input, init);
    wired.push(request);
    const answer = answers[wired.length - 1] ?? { text: REPLY };
    const text =
      "refused" in answer
        ? anthropicStream(anthropicTurn({}).map((event) => (event.type === "message_delta" ? { ...event, delta: { stop_reason: "refusal" } } : event)))
        : streamed(apiOf(request.url), answer, wired.length);
    return new Response(text, { status: 200, headers: { "content-type": "text/event-stream" } });
  };
  return { fetch: Object.assign(respond, { preconnect: (): void => undefined }), wired };
}

/** The names of the tools a request's body declares: in its list, or (on a Responses server that takes tool changes, as pi-ai declares every tool there) in its `additional_tools` items. */
function listed(body: string): string[] {
  type Declared = { name?: string; function?: { name?: string } };
  const sent = JSON.parse(body) as { tools?: Declared[]; input?: { type?: string; tools?: Declared[] }[] };
  const tools = [...(sent.tools ?? []), ...(sent.input ?? []).flatMap((item) => (item.type === "additional_tools" ? (item.tools ?? []) : []))];
  return tools.map((tool) => tool.name ?? tool.function?.name ?? "");
}

let open: Stage | undefined;
const realFetch = globalThis.fetch;
beforeEach(() => {
  globalThis.fetch = realFetch;
});
afterEach(async () => {
  globalThis.fetch = realFetch;
  await open?.close();
  open = undefined;
});

for (const fallback of FALLBACKS) {
  test(`a tool loaded on a model that takes it in place, the work then carried to ${fallback.name}: its requests declare the tool with the opening's, carry no words of pi-ai's, and the tool runs by its own name`, async () => {
    const { fetch, wired } = server([{ call: "tool_search", args: { words: "anchor" } }, { refused: true }, { refused: true }, { call: "anchor_drop", args: { depth: 4 } }, { text: REPLY }]);
    globalThis.fetch = Object.assign(
      async (): Promise<Response> => {
        throw new Error("A request went out through the process's own fetch.");
      },
      { preconnect: (): void => undefined },
    );
    const s = (open = await stage({ fetch, answers: [], config: `calls:\n  retryWaitSeconds: 0\n  refusalFallback: ${fallback.connection.name}\n`, files: { ".agents/lead.md": LEAD }, tools: { anchor_drop: ANCHOR } }));
    const saved = await s.harness.models.save(USER, CAPABLE, ANTHROPIC_KEY);
    await s.harness.models.setDefault(USER, saved.id);
    await s.harness.models.save(USER, fallback.connection, KEY);

    expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");

    expect(wired).toHaveLength(5);
    expectCachedStart({ requests: wired, calls: callsOf(s.trace.records, ["t1"]) });
    // Loaded in place on the first model: the search's answer, then the tool's own block.
    expect(wired[1]?.body).toContain('"tool_addition"');
    const carried = wired.slice(3);
    for (const sent of carried) {
      expect(new URL(sent.url).host).not.toBe(new URL(wired[0]?.url ?? "").host);
      expect(listed(sent.body)).toContain("anchor_drop");
      for (const words of PI_WORDS) expect(sent.body).not.toContain(words);
    }
    expect(carried[1]?.body).toContain("It holds.");
  });
}
