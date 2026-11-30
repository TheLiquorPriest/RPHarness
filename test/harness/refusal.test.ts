// A turn whose lead's request the provider refused under its own policy (the owner's word on a
// refused turn): made again as it is as `calls.refusalRetries` says, the refused request kept whole in
// the turn's folder and named by the trace, the player told in the progress file's words, and the
// turn failed as `refused` with the provider's words; or, with a connection named for refused calls,
// the lead's work goes on there and the reply is released.
import { expect, test } from "bun:test";
import { request, stage } from "./support";

/** No wait between tries, so the turn needs no clock moved. */
const NO_WAIT = "calls:\n  retryWaitSeconds: 0\n";
// Invented words in the shape of a provider's.
const WORDS = "This request was blocked as it seems to violate the provider's Terms of Service. Fixture words.";
const REFUSED = { pieces: [{ thinking: "Fixture thought." }], end: { error: WORDS, stop: "refusal" } };

test("refused on each try: the request is kept whole, the player is told, and the turn fails as refused in the provider's words", async () => {
  const s = await stage({ config: NO_WAIT, answers: [REFUSED, REFUSED] });

  const { outcome, sink } = await s.turn(request("t1", { lead: "lead" }));

  expect(outcome).toMatchObject({ status: "failed", error: { code: "provider", detail: WORDS, broke: { failure: "refused", tries: 2 } } });
  const failed = s.trace.of("call_failed").map((record) => record.event);
  expect(failed.map((event) => [event.failure, event.tries, event.retries, event.retried])).toEqual([
    ["refused", 1, 1, true],
    ["refused", 2, 1, false],
  ]);
  expect(sink.lines.map((line) => line.line)).toContain("A call to the model failed (the provider refused the request under its own policy). Trying again at once, try 2 of 2.");
  expect(sink.lines.map((line) => line.line).some((line) => line.startsWith("The model's provider refused a request of ") && line.includes("Its work ends there"))).toBe(true);
  const path = failed[1]?.kept ?? "";
  expect(path).toEndWith(".refused-2.json");
  await s.harness.close();
  const read = await s.env.files.read(request("t1").scope, path);
  if (read.status !== "read") throw new Error(`The kept request was not read: ${read.status}`);
  const kept = JSON.parse(read.text) as { refused: { words: string; connection: string; model: string }; messages: { role: string }[] };
  expect(kept.refused).toMatchObject({ words: WORDS, model: s.model.model.id });
  expect(kept.messages[0]?.role).toBe("system");
  expect(kept.messages.length).toBeGreaterThan(1);
});

test("with a connection named for refused calls, the lead's work goes on there and its reply is released", async () => {
  const s = await stage({ config: `${NO_WAIT}  refusalFallback: spare\n`, answers: [REFUSED, REFUSED, { pieces: [{ text: "<intent>Calm.</intent><reply>The hall is dark.</reply>" }] }] });

  const { outcome, sink } = await s.turn(request("t1", { lead: "lead" }));

  expect(outcome).toMatchObject({ status: "released", reply: "The hall is dark." });
  expect(s.trace.of("call_fallback").map((record) => record.event)).toEqual([{ kind: "call_fallback", call: 2, failure: "refused", from: { connection: expect.any(String), model: s.model.model.id }, to: { connection: "spare", model: s.model.model.id } }]);
  expect(sink.lines.map((line) => line.line).some((line) => line.startsWith("The model's provider refused a request of ") && line.endsWith("so its work goes on on the connection spare."))).toBe(true);
});
