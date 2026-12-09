// An agent runs on the layer's model as it would on any: a turn that calls a tool goes to the
// provider twice through pi-ai, the second time with the model's own turn and the tool's result,
// and the answer comes back to the agent's runner, on its seat's loop. The agent's session is the
// prompt cache's key, and its effort is the level asked of the model.

import { afterEach, describe, expect, test } from "bun:test";
import type { JsonValue } from "../../src/contract";
import type { LoopTool } from "../../src/loop";
import type { Rig, SeatedAgent } from "./support";
import { anthropicStream, anthropicTurn, bodyOf, eventStream, MemoryStore, rig, seatedAgent, textOf, USER } from "./support";
import type { UserMessage } from "@earendil-works/pi-ai";

const KEY = "sk-ant-api03-0123456789abcdef";

/** What the player says, as a user's message of text parts, as pi's own prompt makes one. */
function said(text: string): UserMessage {
  return { role: "user", content: [{ type: "text", text }], timestamp: 1 };
}

let r: Rig | undefined;
afterEach(async () => {
  await r?.done();
  r = undefined;
});

/** A turn whose model first calls `lookup`, then answers; the requests that left, and what the agent was asked and answered. */
async function lookupTurn(made: Rig, session?: string, messageThreads?: true, who = USER): Promise<{ run: SeatedAgent; asked: JsonValue[]; text: string; status: string; bodies: Record<string, unknown>[] }> {
  const saved = await made.layer.api.save(who, { name: "Claude", provider: "anthropic", auth: "key", model: "claude-sonnet-4-5", ...(messageThreads ? { messageThreads } : {}) }, KEY);
  const agent = await made.layer.agentModel({ user: who, connectionId: saved.id, model: null, effort: "high" });
  expect(agent.thinkingLevel).toBe("high");
  const asked: JsonValue[] = [];
  const lookup: LoopTool = {
    name: "lookup",
    description: "Looks up where a thing in the house is.",
    parameters: { type: "object", properties: { what: { type: "string" } }, required: ["what"] },
    run: async (args) => {
      asked.push(args);
      return { content: [{ type: "text", text: "under the mat" }] };
    },
  };
  const run = await seatedAgent(agent, { instructions: "You find things in the house.", tools: [lookup], ...(session !== undefined ? { session } : {}) });
  const outcome = await run.ask([said("Where are the keys?")]);
  return { run, asked, text: outcome.text, status: outcome.status, bodies: made.sent.map(bodyOf) };
}

/** The provider's two answers: thinking and a call to `lookup`, then the answer. */
function lookupAnswers(_sent: unknown, index: number): Response {
  return eventStream(anthropicStream(index % 2 === 0 ? anthropicTurn({ thinking: { text: "The keys first.", signature: "sig-1" }, tool: { id: "toolu_1", name: "lookup", input: { what: "keys" } } }) : anthropicTurn({ text: "Under the mat.", usage: { input: 40, output: 6, cacheRead: 900 } })));
}

describe("a turn on the layer's model, run by an agent's runner on a seat", () => {
  test("calls a tool, sends its result back after the model's own turn with its signed thinking, and answers", async () => {
    r = rig({ script: lookupAnswers });
    const { run, asked, text, status, bodies } = await lookupTurn(r);
    expect(status).toBe("done");
    expect(asked).toEqual([{ what: "keys" }]);
    expect(text).toBe("Under the mat.");
    expect(run.recorder.records.flatMap((record) => (record.event.kind === "call_ended" ? [record.event.usage] : [])).at(-1)).toMatchObject({ cacheRead: 900, output: 6 });
    expect(bodies.length).toBe(2);
    const [first, second] = bodies;
    expect(textOf(first?.system)).toBe("You find things in the house.");
    expect((first?.tools as { name: string }[]).map((t) => t.name)).toEqual(["lookup"]);
    // The effort asked, as a budget within the model's longest reply (pi's 64,000 for this model).
    expect(first?.thinking).toEqual({ type: "enabled", budget_tokens: 16_384, display: "summarized" });
    expect(first?.max_tokens).toBe(64_000);
    const messages = second?.messages as { role: string; content: { type: string }[] }[];
    expect(messages.map((m) => [m.role, m.content.map((b) => b.type)])).toEqual([
      ["user", ["text"]],
      ["assistant", ["thinking", "tool_use"]],
      ["user", ["tool_result"]],
    ]);
    expect(messages[1]?.content[0]).toMatchObject({ type: "thinking", thinking: "The keys first.", signature: "sig-1" });
  });

  test("in an agent session, every request carries the whole conversation: Anthropic's message threads are off", async () => {
    r = rig({ script: lookupAnswers });
    const { status, bodies } = await lookupTurn(r, "agent-session-7");
    expect(status).toBe("done");
    expect(bodies.map((b) => Object.keys(b).includes("thread"))).toEqual([false, false]);
    expect((bodies[1]?.messages as { role: string; content: { type: string }[] }[]).map((m) => [m.role, m.content.map((b) => b.type)])).toEqual([
      ["user", ["text"]],
      ["assistant", ["thinking", "tool_use"]],
      ["user", ["tool_result"]],
    ]);
  });

  test("a connection that turns threads on: Anthropic's endpoint keeps the conversation, the next call sends only what is new, until the session ends", async () => {
    r = rig({ script: lookupAnswers });
    const { run, status, bodies } = await lookupTurn(r, "agent-session-7", true);
    expect(status).toBe("done");
    expect(bodies[0]?.thread).toEqual({ type: "create" });
    expect(bodies[1]?.thread).toEqual({ type: "continue", previous_message_id: "msg_1" });
    expect((bodies[1]?.messages as { role: string; content: { type: string }[] }[]).map((m) => [m.role, m.content.map((b) => b.type)])).toEqual([["user", ["tool_result"]]]);
    // Once the session has ended, what pi-ai kept of it is let go: the same session starts anew.
    r.layer.ended(USER, "agent-session-7");
    await run.ask([said("And the door?")]);
    expect(bodyOf(r.sent[2]).thread).toEqual({ type: "create" });
  });

  test("two users with the same session id: each has a thread of his own, and one's ended keeps the other's", async () => {
    r = rig({ script: lookupAnswers });
    const ilse = await lookupTurn(r, "scene-7", true);
    const other = await lookupTurn(r, "scene-7", true, "lantern-keeper");
    // The second user's first call starts a thread: none of the first's is his.
    expect([bodyOf(r.sent[2]).thread, bodyOf(r.sent[3]).thread]).toEqual([{ type: "create" }, { type: "continue", previous_message_id: "msg_1" }]);
    r.layer.ended(USER, "scene-7");
    await other.run.ask([said("And the door?")]);
    expect(bodyOf(r.sent[4]).thread).toMatchObject({ type: "continue" });
    await ilse.run.ask([said("And the door?")]);
    expect(bodyOf(r.sent[6]).thread).toEqual({ type: "create" });
  });

  test("a connection removed while a call is made ready is met as one removed before it: the default stands in, with no try failed and no wait", async () => {
    let hold: PromiseWithResolvers<void> | undefined;
    const entered = Promise.withResolvers<void>();
    r = rig({
      script: () => eventStream(anthropicStream(anthropicTurn({ text: "At the quay." }))),
      held: async () => {
        if (hold === undefined) return;
        entered.resolve();
        await hold.promise;
      },
    });
    const harbour = await r.layer.api.save(USER, { name: "Harbour", provider: "anthropic", auth: "key", model: "claude-sonnet-4-5" }, KEY);
    await r.layer.api.setDefault(USER, harbour.id);
    const gull = await r.layer.api.save(USER, { name: "Gull", provider: "anthropic", auth: "key", model: "claude-opus-4-6" }, KEY);
    const run = await seatedAgent(await r.layer.agentModel({ user: USER, connectionId: gull.id, model: null, effort: "off" }));
    hold = Promise.withResolvers<void>();
    const asked = run.ask([said("Where is Ilse?")]);
    // The call is held where it is made ready; its connection is removed, and it goes on.
    await entered.promise;
    await r.layer.api.remove(USER, gull.id);
    hold.resolve();
    expect((await asked).text).toBe("At the quay.");
    const kinds = run.recorder.records.map((record) => record.event.kind);
    expect(kinds.filter((kind) => kind === "call_failed")).toEqual([]);
    expect(run.recorder.records.flatMap((record) => (record.event.kind === "connection_stand_in" ? [record.event] : []))).toEqual([{ kind: "connection_stand_in", named: gull.id, used: "Harbour" }]);
    expect(bodyOf(r.sent[0]).model).toBe("claude-sonnet-4-5");
  });

  test("a call made while a connection's removal is half written goes on the connection as it stood, its key with it: the book's connections and their keys change together", async () => {
    // The store holds the connections' document open once the removal has written the secrets.
    let hold: PromiseWithResolvers<void> | undefined;
    const entered = Promise.withResolvers<void>();
    const store = new (class extends MemoryStore {
      override async saveConnections(...args: Parameters<MemoryStore["saveConnections"]>): Promise<void> {
        if (hold !== undefined) {
          entered.resolve();
          await hold.promise;
        }
        return super.saveConnections(...args);
      }
    })();
    r = rig({ store, script: () => eventStream(anthropicStream(anthropicTurn({ text: "At the quay." }))) });
    const harbour = await r.layer.api.save(USER, { name: "Harbour", provider: "anthropic", auth: "key", model: "claude-sonnet-4-5" }, KEY);
    await r.layer.api.setDefault(USER, harbour.id);
    const gull = await r.layer.api.save(USER, { name: "Gull", provider: "anthropic", auth: "key", model: "claude-opus-4-6" }, "sk-ant-api03-gull0123456789abcdef");
    const run = await seatedAgent(await r.layer.agentModel({ user: USER, connectionId: gull.id, model: null, effort: "off" }));
    hold = Promise.withResolvers<void>();
    const removed = r.layer.api.remove(USER, gull.id);
    await entered.promise;
    const outcome = await run.ask([said("Where is Ilse?")]);
    hold.resolve();
    await removed;
    expect(outcome.text).toBe("At the quay.");
    expect(run.recorder.records.filter((record) => record.event.kind === "call_failed")).toEqual([]);
    expect(r.sent.map((sent) => [bodyOf(sent).model, sent.headers["x-api-key"]])).toEqual([["claude-opus-4-6", "sk-ant-api03-gull0123456789abcdef"]]);
  });

  test("a call's connection is read as it stands at the time of the call: a key changed since goes with the next call", async () => {
    r = rig({ script: () => eventStream(anthropicStream(anthropicTurn({ text: "At the quay." }))) });
    const claude = { name: "Claude", provider: "anthropic", auth: "key", model: "claude-sonnet-4-5" } as const;
    const saved = await r.layer.api.save(USER, claude, KEY);
    const agent = await r.layer.agentModel({ user: USER, connectionId: saved.id, model: null, effort: "off" });
    const run = await seatedAgent(agent);
    await run.ask([said("Where is Ilse?")]);
    await r.layer.api.save(USER, { ...claude, id: saved.id }, "sk-ant-api03-fedcba9876543210");
    await run.ask([said("And Okoro?")]);
    expect(r.sent.map((s) => s.headers["x-api-key"])).toEqual([KEY, "sk-ant-api03-fedcba9876543210"]);
  });
});
