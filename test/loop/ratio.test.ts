// The ratio an agent is counted at (release 3.2.2's means, section 2.2): one for each agent, the one
// its runner counts its calls at now. A call made on a connection that stood in for one gone is heard
// under the name of the one that carried it, and the agent is counted there; after its work went on
// the connection for refusals, its calls are heard, and it is counted, there. Every text is invented.
import { expect, test } from "bun:test";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import type { LayerOptions } from "../../src/model/source";
import type { ConnectionRatios } from "../../src/model/ratio";
import { promptChars } from "../../src/model/tokens";
import { FakeClock, type Reply, rigAgent, scriptedModel, terms, user } from "./support";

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

test("a call made on a connection that stood in for one gone is heard under the stand-in's name, and the agent is counted at its ratio", async () => {
  const heard = new Heard();
  const scripted = scriptedModel([halved("Fixture: north.")], { id: "model-a" });
  const standIn: StreamFn = (model, context, options) => {
    (options as LayerOptions | undefined)?.heard?.({ kind: "connection_stand_in", named: "connection-a", used: "connection-s" });
    return scripted.streamFn(model, context, options);
  };
  const { runner, trace, clock } = rigAgent(author, [], { model: scripted.model, streamFn: standIn, terms: { ...terms, ratios: heard } });
  const outcome = await clock.settle(runner.start({ messages: [user("Where is the hall?")] }).done);
  expect(outcome.status).toBe("done");
  expect(heard.calls.map((one) => one.connection)).toEqual(["connection-s"]);
  expect(trace.ratioOf(author.id)).toBe(heard.of("connection-s")!);
  expect(heard.of("connection-s")).not.toBe(terms.charsPerToken);
});

test("after its work went on the connection for refusals, its calls are heard there and it is counted at that connection's ratio", async () => {
  const heard = new Heard();
  const clock = new FakeClock();
  const refused: Reply = { pieces: [{ thinking: "Fixture thought." }], end: { error: "Fixture words of a refusal.", stop: "refusal" } };
  const other = scriptedModel([halved("Fixture: north.")], { clock, id: "model-b" });
  const fallback = async () => ({ model: other.model, streamFn: other.streamFn, connection: "connection-b", thinkingLevel: "off" as const });
  const { runner, trace } = rigAgent(author, [refused, refused], { clock, fallback, terms: { ...terms, ratios: heard } });
  const outcome = await clock.settle(runner.start({ messages: [user("Where is the hall?")] }).done);
  expect(outcome.status).toBe("done");
  expect(heard.calls.map((one) => one.connection)).toEqual(["connection-b"]);
  expect(trace.ratioOf(author.id)).toBe(heard.of("connection-b")!);
});
