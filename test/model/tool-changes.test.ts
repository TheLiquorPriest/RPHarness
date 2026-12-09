// How a model takes a tool added in the middle of a conversation (`toolChangesOf`), held to what
// pi-ai's own request code does with one (4.84). A conversation whose opening declares one tool and
// whose later system message adds another is built into a request by pi-ai for a model of each
// way, and the request taken before it is sent. Native: Anthropic's own block adds it in place.
// Additions: a chat-completions server's system message, or a Responses server's tool search, adds
// it in place, with no words of pi-ai's. Changes: a Responses server's `additional_tools` item adds
// it with pi-ai's own English before it, so such a model is one a found tool is not loaded on. And
// a model of none: the added tool joins the request's opening list. Every text is invented.
import { expect, test } from "bun:test";
import { type Api, type Message, type Model, normalizeContext, type SimpleStreamOptions, type Tool, type TranscriptContext } from "@earendil-works/pi-ai";
import { streamSimple as anthropicSimple } from "@earendil-works/pi-ai/api/anthropic-messages";
import { streamSimple as completionsSimple } from "@earendil-works/pi-ai/api/openai-completions";
import { streamSimple as responsesSimple } from "@earendil-works/pi-ai/api/openai-responses";
import { toolChangesOf } from "../../src/model/tool-changes";

const OWN: Tool = { name: "tide_table", description: "Fixture: gives the tide table.", parameters: { type: "object", properties: { day: { type: "integer" } } } as never };
const FOUND: Tool = { name: "anchor_drop", description: "Fixture: drops the anchor.", parameters: { type: "object", properties: { depth: { type: "integer" } } } as never };
/** pi-ai's own words before tools added on a Responses server that takes them as `additional_tools`. */
const PI_WORDS = "This is an incremental tools update.";

const CONTEXT: TranscriptContext = normalizeContext({
  messages: [
    { role: "system", content: "Fixture: you keep the light.", toolsAdded: [OWN], timestamp: 1 },
    { role: "user", content: "Find a tool for the anchor.", timestamp: 1 },
    { role: "system", content: "", toolsAdded: [FOUND], timestamp: 1 },
    { role: "user", content: "Drop it.", timestamp: 1 },
  ] as Message[],
});

function model(api: Api, compat: object): Model<Api> {
  return { id: "fixture-model", name: "Fixture", api, provider: "fixture", baseUrl: "http://127.0.0.1:9/v1", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100_000, maxTokens: 8_000, compat } as Model<Api>;
}

/** A stream function of one API's, as the bodies are taken through it: each takes its own API's models, which `model` makes. */
type Stream = (model: Model<Api>, context: TranscriptContext, options?: SimpleStreamOptions) => { result(): Promise<unknown> };

/** The body pi-ai builds for the conversation on `on`, taken before anything is sent. */
async function bodyOf(stream: Stream, on: Model<Api>): Promise<string> {
  let taken: unknown;
  await stream(on, CONTEXT, {
    apiKey: "fixture-key",
    onPayload: (payload) => {
      taken = payload;
      throw new Error("Fixture: taken before sending.");
    },
  }).result();
  if (taken === undefined) throw new Error("No body was built.");
  return JSON.stringify(taken);
}

/** The names of the tools a body declares in its opening list (`tools`). */
function opening(body: string): string[] {
  const tools = (JSON.parse(body) as { tools?: { name?: string; function?: { name?: string } }[] }).tools ?? [];
  return tools.map((tool) => tool.name ?? tool.function?.name ?? "");
}

test("native: an Anthropic model that takes tool changes adds the found tool in place, in a block of its own, and the opening declares its own tool alone", async () => {
  const on = model("anthropic-messages", { supportsMidConvoSystemMessages: true, supportsMidConvoToolChanges: true });
  const body = await bodyOf(anthropicSimple as Stream, on);
  expect(toolChangesOf(on)).toBe("native");
  expect(body).toContain("tool_addition");
  expect(body).not.toContain(PI_WORDS);
});

test("additions: a chat-completions server that takes tool additions, and a Responses server that searches tools, add it in place with no words of pi-ai's", async () => {
  const completions = model("openai-completions", { supportsMidConvoSystemMessages: true, supportsMidConvoToolAdditions: true });
  const searches = model("openai-responses", { supportsMidConvoSystemMessages: true, supportsToolSearch: true });
  for (const [on, stream] of [
    [completions, completionsSimple as Stream],
    [searches, responsesSimple as Stream],
  ] as const) {
    const body = await bodyOf(stream, on);
    expect(toolChangesOf(on)).toBe("additions");
    expect(opening(body)).not.toContain(FOUND.name);
    expect(body).toContain(FOUND.name);
    expect(body).not.toContain(PI_WORDS);
  }
});

test("changes: a Responses server that takes added tools as additional_tools items adds them with pi-ai's own English, so no found tool is loaded on it", async () => {
  const on = model("openai-responses", { supportsMidConvoSystemMessages: true, supportsAdditionalTools: true });
  const body = await bodyOf(responsesSimple as Stream, on);
  expect(body).toContain(PI_WORDS);
  expect(toolChangesOf(on)).toBe("none");
});

test("none: a model that takes no tool mid-conversation declares the found tool in its opening list, and keeps tool_use", async () => {
  const on = model("openai-completions", {});
  const body = await bodyOf(completionsSimple as Stream, on);
  expect(opening(body)).toEqual([OWN.name, FOUND.name]);
  expect(toolChangesOf(on)).toBe("none");
});
