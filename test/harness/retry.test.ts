// A turn whose model call failed (the owner's word of 18 Nov): made again, the player sees one reply
// with nothing twice and a progress line that says the call is tried again; the trace shows each
// failed try; with its tries used up, the failure says how many tries were made and the last cause.
import { expect, test } from "bun:test";
import { eventStream, scriptedFetch } from "../model/support";
import { gate, request, stage, USER, WatchedSink } from "./support";

/** No wait between tries, so the turn needs no clock moved. */
const NO_WAIT = "calls:\n  retryWaitSeconds: 0\n";
const RESET = "The connection was closed or reset: The socket connection was closed unexpectedly.";

test("a call reset part-way through the reply: one reply, nothing twice, a progress line saying it is tried again, and the failed try in the trace", async () => {
  const s = await stage({
    config: NO_WAIT,
    answers: [
      { pieces: [{ text: "<intent>Calm first.</intent><reply>The hall is dark. Her candle gutters. " }], end: { error: RESET } },
      { pieces: [{ text: "<reply>Her candle gutters. Something moves.</reply>" }] },
    ],
  });

  const { outcome, sink } = await s.turn(request("t1", { lead: "lead" }));

  expect(outcome).toMatchObject({ status: "released", reply: "The hall is dark. Her candle gutters. Something moves." });
  expect(sink.text).toBe("The hall is dark. Her candle gutters. Something moves.");
  expect(sink.lines.map((line) => line.line)).toContain("A call to the model failed (the connection was lost). Trying again at once, try 2 of 3.");
  expect(s.trace.of("call_failed").map((record) => record.event)).toEqual([{ kind: "call_failed", call: 1, failure: "connection", words: RESET, at: "shown", tries: 1, retries: 2, retried: true, wait: 0 }]);
});

test("with its tries used up, the turn fails naming how many tries were made and what broke the last", async () => {
  const s = await stage({ config: NO_WAIT, answers: [0, 1, 2].map(() => ({ pieces: [], end: { error: "529: Overloaded (overloaded_error)" } })) });

  const { outcome } = await s.turn(request("t1", { lead: "lead" }));

  expect(outcome).toMatchObject({ status: "failed", error: { code: "provider", detail: "529: Overloaded (overloaded_error)", broke: { failure: "overloaded", tries: 3 } } });
  expect(s.trace.of("call_failed").map((record) => [record.event.tries, record.event.retried, record.event.at])).toEqual([
    [1, true, "before"],
    [2, true, "before"],
    [3, false, "before"],
  ]);
});

test("the wait before a call is made again is said in words, never as a count of seconds", async () => {
  const s = await stage({ config: "calls:\n  retryWaitSeconds: 5\n", answers: [{ pieces: [], end: { error: "529: Overloaded (overloaded_error)" } }, { pieces: [{ text: "<intent>Calm.</intent><reply>The hall is dark.</reply>" }] }] });
  const sink = new WatchedSink(s.clock);

  const turn = s.turn(request("t1", { lead: "lead" }), sink);
  await s.trace.seen((record) => record.event.kind === "call_failed");
  await s.clock.idle();
  const { run, agent } = s.trace.of("call_failed")[0]!;
  expect(await s.harness.live.runOn!(USER, run, agent!.id, { connection: "rig", model: "scripted", effort: "off" })).toBe(true);
  expect(await s.harness.live.retry!("other", run, agent!.id)).toBeNull();
  expect(await s.harness.live.retry!(USER, run, agent!.id)).toBe("now");

  expect((await turn).outcome.status).toBe("released");
  expect(sink.lines.map((line) => line.line)).toContain("A call to the model failed (the provider is busy). Trying again in 5 seconds, try 2 of 3.");
});

test("while a call has been sent and nothing of its answer has come, the chat is told the turn still works, once a minute", async () => {
  const held = gate();
  const s = await stage({ answers: [{ pieces: [{ hold: held }, { text: "<intent>Calm.</intent><reply>The hall is dark.</reply>" }] }] });
  const sink = new WatchedSink(s.clock);

  const turn = s.turn(request("t1", { lead: "lead" }), sink);
  await s.trace.seen((record) => record.event.kind === "call_started");
  await s.clock.idle();
  for (const _minute of [1, 2]) {
    s.clock.advance(60_000);
    await s.clock.idle();
  }
  expect(sink.lines.map((line) => line.line).filter((line) => line.startsWith("Still working"))).toEqual(["Still working (1:00).", "Still working (2:00)."]);
  held.open();
  expect((await turn).outcome).toMatchObject({ status: "released", reply: "The hall is dark." });
});

test("an answer OpenRouter stopped empty for its upstream's failure is a failed call made again, its record carrying the provider's own reason", async () => {
  // Loaded before the turn: pi-ai loads its API at the first call.
  await import("@earendil-works/pi-ai/api/openai-completions");
  const chunk = (delta: Record<string, unknown>, finish: string | null = null, native?: string): string =>
    `data: ${JSON.stringify({ id: "chatcmpl-1", object: "chat.completion.chunk", created: 1, model: "served-model", choices: [{ index: 0, delta, finish_reason: finish, ...(native !== undefined ? { native_finish_reason: native } : {}) }] })}\n\n`;
  const streams = [
    `${chunk({ role: "assistant", reasoning: "Weighing the dark hall." })}${chunk({}, "stop", "insufficient_system_resource")}data: [DONE]\n\n`,
    `${chunk({ role: "assistant", content: "<intent>Calm.</intent><reply>The hall is dark.</reply>" })}${chunk({}, "stop")}data: [DONE]\n\n`,
  ];
  let n = 0;
  const { fetch } = scriptedFetch(() => eventStream(streams[Math.min(n++, streams.length - 1)]!));
  const s = await stage({ config: NO_WAIT, fetch, answers: [] });
  const saved = await s.harness.models.save(USER, { name: "Router", provider: "openrouter", auth: "key", model: "deepseek/deepseek-v4-flash" }, "sk-or-v1-0123456789abcdefghijklmn");
  await s.harness.models.setDefault(USER, saved.id);

  const { outcome } = await s.turn(request("t1", { lead: "lead" }));

  expect(outcome).toMatchObject({ status: "released", reply: "The hall is dark." });
  expect(s.trace.of("call_failed").map((record) => [record.event.failure, record.event.retried, record.event.stop])).toEqual([["other", true, "stop.insufficient_system_resource"]]);
});
