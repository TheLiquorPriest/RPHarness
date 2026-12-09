// A number of thinking tokens the user set, on Anthropic's API, under each bound of a call's room as
// the run reaches it: a limit's (the tokens a turn may still write), as the model's longest reply's and
// the call's own are held at the model layer (test/model/calls.test.ts). Sent as set where the room
// holds it beside the 1,024 a reply keeps; held back to what the room holds; where that is under
// 1,024, the call goes without thinking, within its room. Every text and key is invented.
import { afterEach, expect, test } from "bun:test";
import { anthropicStream, anthropicTurn } from "../model/support";
import { request, type Stage, stage, USER } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

/** What the lead's first call (effort max, high on this model) sends of its room and its thinking (`max_tokens`/`budget_tokens`), the turn held to `tokensOut` written, with `set` as the number at high. */
async function sent(tokensOut: number, set?: number): Promise<string> {
  let body: Record<string, unknown> | undefined;
  const fetch = Object.assign(
    async (_url: unknown, init?: RequestInit) => {
      body ??= JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return new Response(anthropicStream(anthropicTurn({ text: "<reply>The sea is grey.</reply>" })), { status: 200, headers: { "content-type": "text/event-stream" } });
    },
    { preconnect: (): void => undefined },
  );
  const config = `limits:\n  turn:\n    tokensOut: ${tokensOut}\n${set !== undefined ? `calls:\n  thinkingBudgets:\n    high: ${set}\n` : ""}`;
  const s = (open = await stage({ fetch, answers: [], config }));
  const saved = await s.harness.models.save(USER, { name: "Anthropic", provider: "anthropic", auth: "key", model: "claude-haiku-4-5" }, "sk-ant-api03-fixture-0123456789abcdef");
  await s.harness.models.setDefault(USER, saved.id);
  await s.turn(request("t1", { lead: "lead" }));
  await open.close();
  open = undefined;
  const thinking = body?.thinking as { budget_tokens?: unknown } | undefined;
  return `${String(body?.max_tokens)}/${String(thinking?.budget_tokens)}`;
}

test("under a limit's room: held in full, held back, or without thinking within the room", async () => {
  // Held in full: 6,000 at 7,025, and 900 (under the least) at 3,000.
  expect(await sent(7_025, 6_000)).toBe("7025/6000");
  expect(await sent(3_000, 900)).toBe("3000/900");
  // Held back to what the room holds beside the 1,024 a reply keeps.
  expect(await sent(3_000, 6_000)).toBe("3000/1976");
  expect(await sent(20_000, 20_000)).toBe("20000/18976");
  // 1,500 holds 476, under the least: the call goes without thinking, its room the limit's, never pi-ai's own number on top of it.
  expect(await sent(1_500)).toBe("1500/undefined");
  expect(await sent(1_500, 6_000)).toBe("1500/undefined");
  expect(await sent(1_500, 900)).toBe("1500/undefined");
});
