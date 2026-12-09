// The ratio an agent is counted at (release 3.2.2's means, section 2.2): one for each agent, the one
// its runner counts its calls at now. A call made on a connection that stood in for one gone is heard
// under the name of the one that carried it, and the agent is counted there, for that call alone: the
// next starts from its own connection. After its work went on the connection for refusals, its calls
// are heard, and it is counted, there. One request is counted the same by the run's point and by the
// limits, a writer's prefilled start in both. Every text is invented.
import { expect, test } from "bun:test";
import type { StreamFn } from "../../src/model/source";
import type { Message } from "@earendil-works/pi-ai";
import type { RequestPoint } from "../../src/loop/types";
import type { LayerOptions } from "../../src/model/source";
import type { ConnectionRatios } from "../../src/model/ratio";
import { promptChars, promptTokens } from "../../src/model/tokens";
import { FakeClock, type Reply, rigAgent, said, scriptedModel, terms, tool, user } from "./support";

const author = { id: "author", definition: "author" };

/** Ratios that keep each call heard, by the connection it was heard under, and answer each connection's last. */
class Heard implements ConnectionRatios {
  readonly calls: { connection: string; chars: number; tokens: number }[] = [];
  of(connection: string): number | undefined {
    const last = this.calls.findLast((one) => one.connection === connection);
    return last === undefined ? undefined : last.chars / last.tokens;
  }
  heard(connection: string, chars: number, tokens: number): void {
    this.calls.push({ connection, chars, tokens });
  }
}

/** An answer whose provider reports a token for every two characters sent. */
const halved = (text: string) => (req: { messages: Parameters<typeof promptChars>[0] }): Reply => ({ pieces: [{ text }], usage: { input: Math.ceil(promptChars(req.messages).chars / 2), output: 5 } });

test("a call made on a connection that stood in for one gone is heard under the stand-in's name; once it ended, the agent is counted at its own connection's ratio", async () => {
  const heard = new Heard();
  const scripted = scriptedModel([halved("Fixture: north.")], { id: "model-a" });
  const standIn: StreamFn = (model, context, options) => {
    (options as LayerOptions | undefined)?.heard?.({ kind: "connection_stand_in", named: "connection-a", used: "connection-s" });
    return scripted.streamFn(model, context, options);
  };
  const { runner, trace, clock } = await rigAgent(author, [], { model: scripted.model, streamFn: standIn, terms: { ...terms, ratios: heard } });
  const outcome = await clock.settle(runner.start({ messages: [user("Where is the hall?")] }).done);
  expect(outcome.status).toBe("done");
  expect(heard.calls.map((one) => one.connection)).toEqual(["connection-s"]);
  expect(heard.of("connection-s")).not.toBe(terms.charsPerToken);
  expect(trace.ratioOf(author.id)).toBe(terms.charsPerToken);
});

test("the call after a stand-in's is sized and checked at its own connection's ratio, not the stand-in's", async () => {
  const heard = new Heard();
  // Some 42,000 characters: some 13,000 tokens at the setting's ratio, 84,000 at the stand-in's half a character a token.
  const lookup = tool("lookup", async () => said("Fixture tide. ".repeat(3_000)));
  const scripted = scriptedModel([(req) => ({ pieces: [{ call: "lookup", args: { note: "hall" } }], usage: { input: promptChars(req.messages).chars * 2, output: 5 } }), { pieces: [{ text: "Fixture: north." }] }], { id: "model-a" });
  let calls = 0;
  const standInOnce: StreamFn = (model, context, options) => {
    if ((calls += 1) === 1) (options as LayerOptions | undefined)?.heard?.({ kind: "connection_stand_in", named: "connection-a", used: "connection-s" });
    return scripted.streamFn(model, context, options);
  };
  // A call of more than 40,000 tokens in is past the agent's limit: sized at the stand-in's ratio, the second would be.
  const { runner, clock } = await rigAgent(author, [], { model: scripted.model, streamFn: standInOnce, tools: [lookup], limits: { callTokensIn: 40_000 }, terms: { ...terms, ratios: heard } });
  const outcome = await clock.settle(runner.start({ messages: [user("Where is the hall?")] }).done);
  expect([outcome.status, outcome.limit]).toEqual(["done", undefined]);
  expect(scripted.requests).toHaveLength(2);
});

test("after its work went on the connection for refusals, its calls are heard there and it is counted at that connection's ratio", async () => {
  const heard = new Heard();
  const clock = new FakeClock();
  const refused: Reply = { pieces: [{ thinking: "Fixture thought." }], end: { error: "Fixture words of a refusal.", stop: "refusal" } };
  const other = scriptedModel([halved("Fixture: north.")], { clock, id: "model-b" });
  const fallback = async () => ({ model: other.model, streamFn: other.streamFn, connection: "connection-b", thinkingLevel: "off" as const });
  const { runner, trace } = await rigAgent(author, [refused, refused], { clock, fallback, terms: { ...terms, ratios: heard } });
  const outcome = await clock.settle(runner.start({ messages: [user("Where is the hall?")] }).done);
  expect(outcome.status).toBe("done");
  expect(heard.calls.map((one) => one.connection)).toEqual(["connection-b"]);
  expect(trace.ratioOf(author.id)).toBe(heard.of("connection-b")!);
});

test("a stand-in's name holds for the call it carried: a later call the agent's own connection carries is heard under its own name", async () => {
  const heard = new Heard();
  const lookup = tool("lookup", async () => said("The hall is north."));
  const scripted = scriptedModel([(req) => ({ ...halved("")(req), pieces: [{ call: "lookup", args: { note: "hall" } }] }), halved("Fixture: north.")], { id: "model-a" });
  let calls = 0;
  const standInOnce: StreamFn = (model, context, options) => {
    if ((calls += 1) === 1) (options as LayerOptions | undefined)?.heard?.({ kind: "connection_stand_in", named: "connection-a", used: "connection-s" });
    return scripted.streamFn(model, context, options);
  };
  const { runner, trace, clock } = await rigAgent(author, [], { model: scripted.model, streamFn: standInOnce, tools: [lookup], terms: { ...terms, ratios: heard } });
  const outcome = await clock.settle(runner.start({ messages: [user("Where is the hall?")] }).done);
  expect(outcome.status).toBe("done");
  expect(heard.calls.map((one) => one.connection)).toEqual(["connection-s", "connection-a"]);
  expect(trace.ratioOf(author.id)).toBe(heard.of("connection-a")!);
});

test("a writer's prefilled start is in the size the run's point weighs, as it is in the limits' count of the request that is sent", async () => {
  const seen: number[] = [];
  const point: RequestPoint = { reserve: 0, resend: 0, check: async (request) => (seen.push(request.tokens), undefined) };
  const prefill = { role: "assistant", content: [{ type: "text", text: "<reply>Fixture start of a long prefilled reply. ".repeat(40) }], api: "anthropic-messages", provider: "anthropic", model: "m", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "stop", timestamp: 0 } as Message;
  const { runner, scripted, clock } = await rigAgent(author, [{ pieces: [{ text: "Fixture: north." }] }], { point, instructions: "Fixture instructions.", prefill });
  expect((await clock.settle(runner.start({ messages: [user("Where is the hall?")] }).done)).status).toBe("done");
  const sent = scripted.requests[0]!.messages;
  expect(sent.at(-1)).toMatchObject({ role: "assistant" });
  expect(seen[0]).toBe(promptTokens(sent, terms.charsPerToken, terms.pictureTokens));
});

test("a call a stand-in carries is fitted at the stand-in's ratio: the ratio the layer reads, once it said who carries the call, is the stand-in's", async () => {
  const heard = new Heard();
  // The stand-in was heard before at two characters a token; the agent's own connection never.
  heard.heard("connection-s", 2_000, 1_000);
  const scripted = scriptedModel([{ pieces: [{ text: "Fixture: north." }] }], { id: "model-a" });
  const fittedAt: (number | undefined)[] = [];
  const standIn: StreamFn = (model, context, options) => {
    const layer = options as LayerOptions | undefined;
    layer?.heard?.({ kind: "connection_stand_in", named: "connection-a", used: "connection-s" });
    fittedAt.push(layer?.ratio?.());
    return scripted.streamFn(model, context, options);
  };
  const { runner, clock } = await rigAgent(author, [], { model: scripted.model, streamFn: standIn, terms: { ...terms, ratios: heard } });
  expect((await clock.settle(runner.start({ messages: [user("Where is the hall?")] }).done)).status).toBe("done");
  expect(fittedAt).toEqual([2]);
});
