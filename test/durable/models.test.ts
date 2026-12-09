// The seat on the real model (task 4.83): each conversation of a root session's database is
// configured to the model its agent runs on as the user's pi-ai models list it (`connection:<id>` and
// the model) at the level its calls are sent at, none where the provider's own default stands; pi
// durable's ledger of each conversation (`pi.usage`) holds each call's tokens and cost under the connection that served it; a call moved
// to the connection for refusals is configured there before it goes again; and a connection removed
// while its agent works leaves the work going on the default, the next run configured to it. Every
// text and key is invented.
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { createModels, createProvider } from "@earendil-works/pi-ai/models";
import { AgentDoc, type AgentState, type ConversationId, type Cursor, LiveDoc, UsageDoc, type UsageState } from "@earendil-works/pi-durable";
import type { ConnectionInput } from "../../src/contract";
import type { DurableLoop } from "../../src/durable/loop";
import { Seat, seatModels } from "../../src/durable/seat";
import { INPUT } from "../../src/durable/view";
import type { AgentLoop, LoopMaker } from "../../src/loop/types";
import type { ConnectionRatios } from "../../src/model/ratio";
import { promptChars } from "../../src/model/tokens";
import { rigAgent, type Rigged, scriptedModel, terms, user } from "../loop/support";
import { memorySeat } from "../../src/testing/rig";
import { CHAT, request, type Stage, stage, USER } from "../harness/support";
import { anthropicStream, anthropicTurn, chatStream, chunk } from "../model/support";
import { type Api, type AssistantMessageEventStream, createAssistantMessageEventStream, type Model } from "@earendil-works/pi-ai";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const KEY = "sk-seat-0123456789abcdefghij";
const SONNET: ConnectionInput = { name: "Harbour", provider: "anthropic", auth: "key", model: "claude-sonnet-4-6" };
const CALL = { id: "toolu_1", name: "todo", input: { items: [{ text: "count the gulls", done: false }] } };
const NOTE = (usage: { input: number; output: number }): string => anthropicStream(anthropicTurn({ tool: CALL, usage }));
const REPLY = (text: string, usage = { input: 2_000, output: 100 }): string => anthropicStream(anthropicTurn({ text: `<reply>${text}</reply>`, usage }));

/** A lead that sets no effort: the provider's own default stands. */
const PLAIN = "---\nname: lead\ndescription: Fixture lead with no effort of its own.\nmodel: default\ntools: [todo]\ngiven:\n  - prompt:*\n  - briefing\n---\nFixture lead: answer the player.\n";

/** A stage over a durable database, whose server answers each request as `answer` writes it. */
async function staged(answer: (n: number) => Response | Promise<Response>, config?: string, files?: Record<string, string>): Promise<Stage> {
  let n = 0;
  const fetch = Object.assign(async () => answer((n += 1)), { preconnect: (): void => undefined });
  return (open = await stage({ fetch, answers: [], durable: true, ...(config !== undefined ? { config } : {}), ...(files !== undefined ? { files } : {}) }));
}

function streamed(body: string): Response {
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

/** Every conversation of the scene's database with a model configured: its agent and its ledger, read once the harness let it go. */
async function conversations(s: Stage): Promise<{ id: ConversationId; agent: AgentState; usage: UsageState | undefined }[]> {
  const file = await s.env.durable!.file({ user: USER, chat: CHAT, session: "s1" });
  await s.restart(true);
  const seat = await Seat.open({ file, restartLimit: 5, progressMs: 100, persistWithinMs: 1000, readOnly: true, report: () => undefined });
  try {
    const found: { id: ConversationId; agent: AgentState; usage: UsageState | undefined }[] = [];
    let cursor: Cursor | undefined;
    for (;;) {
      const page = await seat.harness.commit((tx) => tx.scanConversations({}, 500, cursor), BACKGROUND_CONTEXT);
      for (const record of page.items) {
        const agent = await seat.harness.snapshot(AgentDoc, record.id, BACKGROUND_CONTEXT);
        if (agent?.model !== undefined) found.push({ id: record.id, agent, usage: await seat.harness.snapshot(UsageDoc, record.id, BACKGROUND_CONTEXT) });
      }
      if (page.next === undefined) break;
      cursor = page.next;
    }
    return found;
  } finally {
    await seat.close();
  }
}

test("a lead's conversation names its connection's provider and model, with no level where the provider's own default stands, and its ledger holds each call's tokens and cost", async () => {
  const s = await staged((n) => streamed(n === 1 ? NOTE({ input: 1_000, output: 200 }) : REPLY("The gulls are seven.")), undefined, { ".agents/lead.md": PLAIN });
  const saved = await s.harness.models.save(USER, SONNET, KEY);
  await s.harness.models.setDefault(USER, saved.id);
  const { outcome } = await s.turn(request("t1", { lead: "lead" }));
  expect(outcome.status).toBe("released");
  expect(s.trace.of("agent_started")[0]?.event).not.toHaveProperty("set");

  const [lead, ...others] = await conversations(s);
  expect(others).toEqual([]);
  expect(lead?.agent.model).toEqual({ provider: `connection:${saved.id}`, modelId: "claude-sonnet-4-6" });
  expect(lead?.agent.thinkingLevel).toBeUndefined();
  // pi durable keys its ledger by the model each attempt was requested on: the connection's, whatever names the answer gives.
  const spent = lead?.usage?.models[`connection:${saved.id}/claude-sonnet-4-6`] as { input: number; output: number; cost: { total: number } } | undefined;
  const rate = anthropicProvider().getModels().find((m) => m.id === "claude-sonnet-4-6")!.cost;
  expect(spent?.input).toBe(3_000);
  expect(spent?.output).toBe(300);
  expect(spent?.cost.total).toBeCloseTo((3_000 * rate.input + 300 * rate.output) / 1e6, 12);
  expect(outcome.usage?.cost?.total).toBeCloseTo(spent?.cost.total ?? 0, 12);
});

test("a conversation is configured at the level its calls are sent at", async () => {
  const s = await staged(() => streamed(REPLY("Low water.")), undefined, { ".agents/lead.md": PLAIN });
  const saved = await s.harness.models.save(USER, { ...SONNET, effort: "low" }, KEY);
  await s.harness.models.setDefault(USER, saved.id);
  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
  expect(s.trace.of("agent_started")[0]?.event).toMatchObject({ effort: "low" });

  const [lead] = await conversations(s);
  expect(lead?.agent).toMatchObject({ model: { provider: `connection:${saved.id}`, modelId: "claude-sonnet-4-6" }, thinkingLevel: "low" });
});

test("a call refused on its connection is configured to the connection for refusals before it goes again there", async () => {
  const refused = [
    { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: "claude-sonnet-4-6", content: [], stop_reason: null, usage: { input_tokens: 10, output_tokens: 1 } } },
    { type: "message_delta", delta: { stop_reason: "refusal" }, usage: { output_tokens: 3 } },
    { type: "message_stop" },
  ];
  const s = await staged((n) => streamed(n <= 2 ? anthropicStream(refused) : REPLY("The hall is dark.")), "calls:\n  retryWaitSeconds: 0\n  refusalFallback: Spare\n");
  const first = await s.harness.models.save(USER, SONNET, KEY);
  const spare = await s.harness.models.save(USER, { name: "Spare", provider: "anthropic", auth: "key", model: "claude-opus-4-6" }, KEY);
  await s.harness.models.setDefault(USER, first.id);
  const { outcome } = await s.turn(request("t1", { lead: "lead" }));
  expect(outcome).toMatchObject({ status: "released", reply: "The hall is dark." });

  const [lead] = await conversations(s);
  expect(lead?.agent.model).toEqual({ provider: `connection:${spare.id}`, modelId: "claude-opus-4-6" });
  // The answer made there is pi durable's record of it, under that connection's model; the refused tries under the first's.
  expect(Object.keys(lead?.usage?.models ?? {}).sort()).toEqual([`connection:${first.id}/claude-sonnet-4-6`, `connection:${spare.id}/claude-opus-4-6`].sort());
});

test("a connection removed while its agent works leaves the work going on the default, and the next turn's conversation is configured to the default", async () => {
  let removed: Promise<void> | undefined;
  let s!: Stage;
  let gone!: string;
  s = await staged((n) => {
    // The lead's connection is removed while its first call answers.
    if (n === 1) removed = s.harness.models.remove(USER, gone);
    return streamed(n === 1 ? NOTE({ input: 1_000, output: 200 }) : REPLY(n === 2 ? "The gulls are seven." : "Still seven."));
  }, undefined, { ".agents/lead/config.yml": 'connection: "Gull"\n' });
  const fallback = await s.harness.models.save(USER, SONNET, KEY);
  await s.harness.models.setDefault(USER, fallback.id);
  gone = (await s.harness.models.save(USER, { name: "Gull", provider: "anthropic", auth: "key", model: "claude-opus-4-6" }, KEY)).id;

  const first = await s.turn(request("t1", { lead: "lead" }));
  await removed;
  expect(first.outcome).toMatchObject({ status: "released", reply: "The gulls are seven." });
  expect(s.trace.of("agent_started")[0]?.event).toMatchObject({ connection: "Gull", model: "claude-opus-4-6" });
  expect(s.trace.of("connection_stand_in").map((record) => record.event)).toEqual([expect.objectContaining({ named: gone, used: "Harbour" })]);
  expect(s.trace.of("call_ended").length).toBe(2);
  const second = await s.turn(request("t2", { lead: "lead" }));
  expect(second.outcome).toMatchObject({ status: "released", reply: "Still seven." });

  const [lead] = await conversations(s);
  expect(lead?.agent.model).toEqual({ provider: `connection:${fallback.id}`, modelId: "claude-sonnet-4-6" });
});

test("an agent on a model its connection's server has not listed has its conversation find that model, and its turn is answered", async () => {
  const s = await staged(() => streamed(chatStream([chunk({ role: "assistant", content: "<reply>Low water.</reply>" }), chunk({}, "stop")])), undefined, { ".agents/lead.md": PLAIN, ".agents/lead/config.yml": 'model: "second-model"\n' });
  const saved = await s.harness.models.save(USER, { name: "Harbour", provider: "openai-compatible", auth: "none", baseUrl: "http://127.0.0.1:8080/v1", model: "first-model" });
  await s.harness.models.setDefault(USER, saved.id);
  expect((await s.turn(request("t1", { lead: "lead" }))).outcome).toMatchObject({ status: "released", reply: "Low water." });
  expect(s.trace.of("agent_started")[0]?.event).toMatchObject({ model: "second-model" });

  const [lead] = await conversations(s);
  expect(lead?.agent.model).toEqual({ provider: `connection:${saved.id}`, modelId: "second-model" });
});

test("a run no run of this process works on parks before its request, whether or not the seat finds its conversation's model (in the user's models where no loop of its holds it, or nowhere): no request is made, and nothing ends for want of its model", async () => {
  const models = createModels();
  const unmade = (): never => {
    throw new Error("Fixture: the seat makes every request through its loops.");
  };
  const listed = { id: "harbour-7b", name: "Harbour 7B", api: "openai-completions", provider: "connection:c-1", baseUrl: "http://127.0.0.1:8080/v1", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 8_000, maxTokens: 1_000 } as const;
  models.setProvider(createProvider({ id: "connection:c-1", name: "Harbour", auth: { apiKey: { name: "Harbour", resolve: async () => ({ auth: {} }) } }, models: [{ ...listed, input: [...listed.input] }], api: { stream: unmade, streamSimple: unmade } }));
  const failures: (string | undefined)[] = [];
  for (const given of [true, false]) {
    const seat = await Seat.open({ memory: true, restartLimit: 5, progressMs: 100, persistWithinMs: 1000, report: () => undefined, ...(given ? { models: () => models } : {}) });
    try {
      const id = await seat.conversation("harbour", BACKGROUND_CONTEXT);
      const handle = await seat.harness.conversation(id, BACKGROUND_CONTEXT);
      await handle!.configure({ model: { provider: "connection:c-1", modelId: "harbour-7b" } }, BACKGROUND_CONTEXT);
      await handle!.submit({ type: "write", entry: { kind: INPUT, model: [{ role: "user", content: "Is the ferry running?", timestamp: 1 }] } }, BACKGROUND_CONTEXT);
      // Its run parks at its gate: the submission's wait would wait for the run's end.
      await handle!.submit({ type: "continue" }, BACKGROUND_CONTEXT);
      expect(await seat.parked(id, BACKGROUND_CONTEXT)).toBe(true);
      failures.push((await seat.harness.snapshot(LiveDoc, id, BACKGROUND_CONTEXT))?.runFailure?.reason);
    } finally {
      await seat.close();
    }
  }
  expect(failures).toEqual([undefined, undefined]);
});

test("a seat's models find a model in the user's list first, else as a loop of the seat holds it, else none; and each request goes to the seat's stream", () => {
  const models = createModels();
  const unmade = (): never => {
    throw new Error("Fixture: the seat makes every request through its loops.");
  };
  const listed = { id: "harbour-7b", name: "Harbour 7B", api: "openai-completions", provider: "connection:c-1", baseUrl: "http://127.0.0.1:8080/v1", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 8_000, maxTokens: 1_000 } as const;
  models.setProvider(createProvider({ id: "connection:c-1", name: "Harbour", auth: { apiKey: { name: "Harbour", resolve: async () => ({ auth: {} }) } }, models: [{ ...listed, input: [...listed.input] }], api: { stream: unmade, streamSimple: unmade } }));
  // A loop holds a model its user no longer lists (its connection removed while it works), and one holds a copy of a listed model under another name.
  const held: Model<Api> = { ...listed, input: [...listed.input], id: "harbour-old", name: "Fixture: the removed connection's model.", provider: "connection:c-2" };
  const copy: Model<Api> = { ...listed, input: [...listed.input], name: "Fixture: the loop's copy." };
  // Neither has a count of its own yet: a model is given as it is found.
  const loops = [{ configuredModel: held, estimate: () => undefined }, { configuredModel: copy, estimate: () => undefined }] as unknown as DurableLoop[];
  const handed: string[] = [];
  const stream = (model: Model<Api>): AssistantMessageEventStream => {
    handed.push(`${model.provider}/${model.id}`);
    return createAssistantMessageEventStream();
  };
  const found = seatModels(() => models, () => loops, stream);
  expect(found.getModel("connection:c-1", "harbour-7b")?.name).toBe("Harbour 7B");
  expect(found.getModel("connection:c-2", "harbour-old")?.name).toBe(held.name);
  expect(found.getModel("connection:c-3", "harbour-7b")).toBeUndefined();
  // With no models of the user's, a model is found only as a loop holds it.
  const loopsOnly = seatModels(undefined, () => loops, stream);
  expect(loopsOnly.getModel("connection:c-1", "harbour-7b")?.name).toBe(copy.name);
  expect(loopsOnly.getModel("connection:c-2", "harbour-7b")).toBeUndefined();
  found.stream(held, { messages: [] }, { sessionId: "fixture-session" });
  found.streamSimple(listed as unknown as Model<Api>, { messages: [] });
  expect(handed).toEqual(["connection:c-2/harbour-old", "connection:c-1/harbour-7b"]);
});

/** What the conversation of an agent holding `tool` is configured to now (`provider/modelId`), read from a copy of its database while the harness holds it. */
function configuredNow(file: string, tool: string): string[] {
  const folder = mkdtempSync(join(tmpdir(), "rph-models-"));
  const copy = join(folder, "copy.sqlite");
  copyFileSync(file, copy);
  if (existsSync(`${file}-wal`)) copyFileSync(`${file}-wal`, `${copy}-wal`);
  const db = new DatabaseSync(copy);
  try {
    const rows = db.prepare("SELECT r.document_id, r.content FROM document_revisions r JOIN documents d ON d.id = r.document_id WHERE d.kind = 'pi.agent' ORDER BY r.document_id, r.seq").all() as { document_id: number; content: string }[];
    const newest = new Map<number, { tools?: string[]; model?: { provider: string; modelId: string } }>();
    for (const row of rows) newest.set(row.document_id, JSON.parse(row.content));
    return [...newest.values()].filter((agent) => agent.tools?.includes(tool) === true && agent.model !== undefined).map((agent) => `${agent.model!.provider}/${agent.model!.modelId}`);
  } finally {
    db.close();
    rmSync(folder, { recursive: true, force: true });
  }
}

test("a connection removed in the middle of a run: the conversation is configured to the default's model before the next call goes there, and stays so for the call after it", async () => {
  const DROPS = "---\nname: lead\ndescription: Fixture lead that lets its connection go.\nmodel: default\ntools: [todo, drop]\ngiven:\n  - prompt:*\n  - briefing\n---\nFixture lead: answer the player.\n";
  let s!: Stage;
  let ids!: { a: string; b: string };
  const seen: { model: string; configured: string[] }[] = [];
  const fetch = Object.assign(
    async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const body = JSON.parse(await new Request(input, init).text()) as { model: string };
      const file = await s.env.durable!.file({ user: USER, chat: CHAT, session: "s1" });
      seen.push({ model: body.model, configured: configuredNow(file, "drop") });
      const n = seen.length;
      return streamed(n === 1 ? anthropicStream(anthropicTurn({ tool: { id: "toolu_1", name: "drop", input: {} } })) : n === 2 ? NOTE({ input: 1_000, output: 200 }) : REPLY("The gulls are seven."));
    },
    { preconnect: (): void => undefined },
  );
  s = open = await stage({
    fetch,
    answers: [],
    durable: true,
    files: { ".agents/lead.md": DROPS },
    tools: {
      drop: {
        tier: "read",
        description: "Fixture: lets the lead's connection go, the other the default.",
        run: async () => {
          await s.harness.models.setDefault(USER, ids.b);
          await s.harness.models.remove(USER, ids.a);
          return { content: [{ type: "text", text: "Let go." }] };
        },
      },
    },
  });
  const a = await s.harness.models.save(USER, SONNET, KEY);
  const b = await s.harness.models.save(USER, { name: "Gull", provider: "anthropic", auth: "key", model: "claude-opus-4-6" }, KEY);
  ids = { a: a.id, b: b.id };
  await s.harness.models.setDefault(USER, a.id);
  const { outcome } = await s.turn(request("t1", { lead: "lead" }));
  expect(outcome).toMatchObject({ status: "released", reply: "The gulls are seven." });
  // Each call as it went out: the model it was sent on, and what the lead's conversation was configured to then.
  expect(seen).toEqual([
    { model: "claude-sonnet-4-6", configured: [`connection:${a.id}/claude-sonnet-4-6`] },
    { model: "claude-opus-4-6", configured: [`connection:${b.id}/claude-opus-4-6`] },
    { model: "claude-opus-4-6", configured: [`connection:${b.id}/claude-opus-4-6`] },
  ]);
});

test("an agent whose connection changed between two runs of its own (a kept agent's) is configured to the model its next call goes on before that run starts", async () => {
  let moved: Model<Api> | undefined;
  const seat = await memorySeat();
  /** What the agent's conversation is configured to. */
  const configured = async (): Promise<string[]> => {
    const named: string[] = [];
    const page = await seat.seat.harness.commit((tx) => tx.scanConversations({}, 500, undefined), BACKGROUND_CONTEXT);
    for (const record of page.items) {
      const model = (await seat.seat.harness.snapshot(AgentDoc, record.id, BACKGROUND_CONTEXT))?.model;
      if (model !== undefined) named.push(`${model.provider}/${model.modelId}`);
    }
    return named;
  };
  /** What the conversation was configured to as each request was made. */
  const asked: string[][] = [];
  const answer = (text: string) => async () => (asked.push(await configured()), { pieces: [{ text }] });
  const rig: Rigged = await rigAgent({ id: "keeper-1", definition: "keeper" }, [answer("Lit."), answer("Still lit.")], { loop: await seat.loop(), next: async () => ({ model: moved ?? rig.scripted.model, thinkingLevel: "off" }) });
  const { runner } = rig;
  expect(await runner.start({ messages: [user("Is the lamp lit?")] }).done).toMatchObject({ status: "done", text: "Lit." });
  // Its connection now gives another model.
  moved = { ...rig.scripted.model, provider: "rig-moved", id: "model-moved" };
  expect(await runner.start({ messages: [user("And now?")] }).done).toMatchObject({ status: "done", text: "Still lit." });
  expect(asked).toEqual([["rig/model-of-keeper-1"], ["rig-moved/model-moved"]]);
  await seat.close();
});

/** Ratios that answer each connection's last call heard. */
class Heard implements ConnectionRatios {
  readonly #last = new Map<string, number>();
  of(connection: string): number | undefined {
    return this.#last.get(connection);
  }
  heard(connection: string, chars: number, tokens: number): void {
    this.#last.set(connection, chars / tokens);
  }
}

test("the model pi durable is given for a conversation carries its agent's count as it stands when pi durable asks: the setting's ratio before the connection reports, the connection's own after, a picture at tokens.pictureTokens", async () => {
  const seat = await memorySeat();
  const heard = new Heard();
  const inner = await seat.loop();
  let made: AgentLoop | undefined;
  const loop: LoopMaker = (options, tools, unfinished) => (made = inner(options, tools, unfinished));
  // Its provider reports a token for every two characters sent.
  const scripted = scriptedModel([(req) => ({ pieces: [{ text: "Lit." }], usage: { input: Math.ceil(promptChars(req.messages).chars / 2), output: 5 } })], { id: "model-a" });
  const { runner } = await rigAgent({ id: "keeper-1", definition: "keeper" }, [], { loop, model: scripted.model, streamFn: scripted.streamFn, terms: { ...terms, ratios: heard } });
  const models = seatModels(undefined, () => [made as DurableLoop], () => createAssistantMessageEventStream());
  const asked = (): unknown => models.getModel(scripted.model.provider, scripted.model.id)?.estimate;
  const at = (ratio: number): unknown => ({ charsPerToken: ratio, imageTokens: terms.pictureTokens });
  expect(asked()).toEqual(at(terms.charsPerToken));
  expect(await runner.start({ messages: [user("Is the lamp lit?")] }).done).toMatchObject({ status: "done", text: "Lit." });
  const reported = heard.of("connection-a");
  expect(reported).toBeDefined();
  expect(reported).not.toBe(terms.charsPerToken);
  expect(asked()).toEqual(at(reported!));
  await seat.close();
});
