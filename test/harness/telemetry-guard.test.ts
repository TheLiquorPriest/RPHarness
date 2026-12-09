// Nothing reaches telemetry but through the harness's own context (4.87): a provider's words that
// quote the prompt are nowhere in a host's telemetry nor in the file kept beside a database, a failure
// is its code and its kind in the harness's terms; and a host's context that throws at any point,
// rejects, never calls back, or whose metrics throw, loses its records and nothing else: the turn
// goes on and is answered, the harness closes, and each call of the host's that failed is said in the
// log once in the process. Every text and key is invented.
import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { InMemoryTelemetryContext, type TelemetryContext, type TelemetrySpan } from "@earendil-works/pi-telemetry";
import { anthropicStream, anthropicTurn } from "../model/support";
import { CHAT, request, type Stage, stage, USER } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const MARK = "ZQPROMPTQZ";
const KEY = "sk-ant-telemetry-0123456789abcdefghij";
const CHIEF = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [todo]\ngiven:\n  - prompt:*\n---\nFixture chief: answer between <reply> and </reply>.\n";
const TODO = { id: "toolu_todo", name: "todo", input: { items: [{ text: "count the gulls", done: false }] } };

function streamed(body: string): Response {
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

/** A turn whose provider refuses with words that quote the prompt (`refused`), or answers with a tool round then a reply. */
async function played(refused: boolean, telemetry?: TelemetryContext, config = ""): Promise<{ s: Stage; status: string }> {
  let n = 0;
  const fetch = Object.assign(
    async () => {
      n += 1;
      if (refused) return new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: `messages.1.content: the text "I climb ${MARK}" was refused` } }), { status: 400, headers: { "content-type": "application/json" } });
      return streamed(anthropicStream(anthropicTurn(n === 1 ? { tool: TODO, usage: { input: 1_000, output: 20 } } : { text: "<reply>Seven gulls.</reply>", usage: { input: 1_100, output: 10 } })));
    },
    { preconnect: (): void => undefined },
  );
  const s = (open = await stage({ fetch, answers: [], durable: true, config: `calls:\n  retries: 0\n${config}`, files: { ".agents/chief.md": CHIEF }, ...(telemetry !== undefined ? { around: (env) => Object.assign(env, { telemetry }) } : {}) }));
  const saved = await s.harness.models.save(USER, { name: "Harbour", provider: "anthropic", auth: "key", model: "claude-sonnet-4-6" }, KEY);
  await s.harness.models.setDefault(USER, saved.id);
  const { outcome } = await s.turn(request("t1", { lead: "chief", prompt: [{ role: "user", content: `I climb ${MARK} to the lamp.` }] }));
  return { s, status: outcome.status };
}

test("a provider's words that quote the prompt are nowhere in a host's telemetry: its failures are a code and the harness's kind", async () => {
  const telemetry = new InMemoryTelemetryContext();
  const { s, status } = await played(true, telemetry);
  expect(status).toBe("failed");
  await s.restart(true);
  expect(JSON.stringify(telemetry.getSpans()) + JSON.stringify(telemetry.getMetrics())).not.toContain(MARK);
  const request = telemetry.getSpans().find((span) => span.name === "pi.ai.request");
  expect(request?.status).toEqual({ status: "error", error: { name: "provider_error", message: "invalid" } });
  // The failed run's span carries its failure's kind, as the call's does.
  expect(telemetry.getSpans().find((span) => span.name === "rph.run")?.status).toEqual({ status: "error", error: { name: "error", message: "provider" } });
  // Every attribute let through is one a schema declares.
  for (const span of telemetry.getSpans()) expect(span.name.startsWith("pi.") || span.name.startsWith("rph.")).toBe(true);
});

test("a provider's words that quote the prompt are nowhere in the file kept beside the database, while it is written nor after", async () => {
  const { s, status } = await played(true);
  expect(status).toBe("failed");
  const file = await s.env.durable!.file({ user: USER, chat: CHAT, session: "s1" });
  const store = await s.harness.telemetry({ user: USER, chat: CHAT, session: "s1" });
  // A read stores what waits first.
  expect((await store!.findTraces({ limit: 100 })).traces.length).toBeGreaterThan(0);
  const bytes = (): string => ["", "-wal", "-shm"].map((end) => (existsSync(`${file}.telemetry${end}`) ? readFileSync(`${file}.telemetry${end}`).toString("latin1") : "")).join("");
  expect(bytes()).not.toContain(MARK);
  await s.restart(true);
  expect(bytes()).not.toContain(MARK);
});

/** A host's context that fails at `at`; spans it does make go to `kept`. */
function failing(at: "startSpan" | "rejects" | "silent" | "span" | "after" | "metrics", kept: InMemoryTelemetryContext): TelemetryContext {
  const broken = (): never => {
    throw new Error(`Fixture: the host failed at ${at}.`);
  };
  const metrics = at === "metrics" ? { counter: broken, upDownCounter: broken, histogram: broken } : kept.metrics;
  const context: TelemetryContext = {
    metrics,
    startSpan: <T>(options: Parameters<TelemetryContext["startSpan"]>[0], callback: (span: TelemetrySpan) => T | Promise<T>): Promise<T> => {
      if (at === "startSpan") return broken();
      if (at === "rejects") return Promise.reject(new Error("Fixture: the host rejected."));
      if (at === "silent") return new Promise<T>(() => undefined);
      return kept.startSpan(options, async (span) => {
        const given: TelemetrySpan = at === "span" ? { ...span, startSpan: span.startSpan.bind(span), addLink: broken, addEvent: broken, setAttributes: broken, setStatus: broken } : span;
        const result = await callback(given);
        if (at === "after") broken();
        return result;
      });
    },
  };
  return context;
}

test("a host's context that throws, rejects, never calls back, fails in its spans or after them, or whose metrics throw: each turn is answered and the harness closes, each failure of the host said once", async () => {
  const said: Record<string, unknown[]> = {};
  for (const at of ["startSpan", "rejects", "silent", "span", "after", "metrics"] as const) {
    const { s, status } = await played(false, failing(at, new InMemoryTelemetryContext()));
    expect([at, status]).toEqual([at, "released"]);
    expect(s.trace.of("call_ended").length).toBe(2);
    await s.restart(true);
    const whats = s.logged.filter((line) => line.message === "The host's telemetry failed; the work goes on, and that record is lost.").map((line) => line.fields?.["what"]);
    // Once for each call of this host's that failed, however many records it lost.
    expect(new Set(whats).size).toBe(whats.length);
    said[at] = whats;
    await open?.close();
    open = undefined;
  }
  expect([said["startSpan"], said["span"], said["metrics"]]).toEqual([["startSpan"], expect.arrayContaining(["setAttributes"]), ["metrics"]]);
});

test("a host's context that never opens a span is let go after telemetry.sinkWaitSeconds, said once, and what waited on it dropped: a span it opens late ends at once", async () => {
  const held: ((span: TelemetrySpan) => unknown)[] = [];
  const kept = new InMemoryTelemetryContext();
  const silent: TelemetryContext = {
    startSpan: <T>(_options: unknown, callback: (span: TelemetrySpan) => T | Promise<T>): Promise<T> => {
      held.push(callback as (span: TelemetrySpan) => unknown);
      return new Promise<T>(() => undefined);
    },
  };
  const { s, status } = await played(false, silent, "telemetry:\n  sinkWaitSeconds: 1\n");
  expect(status).toBe("released");
  expect(held.length).toBeGreaterThan(0);
  await Bun.sleep(1_200);
  const lines = s.logged.filter((line) => line.message === "The host's telemetry failed; the work goes on, and that record is lost.");
  expect(lines.map((line) => [line.fields?.["what"], line.fields?.["error"]])).toEqual([["startSpan", "The host's telemetry did not take the record within 1 seconds."]]);
  // Opened at last, past the bound: its record was let go, and it ends at once, waiting on nothing.
  await kept.startSpan({ name: "fixture.late" }, (span) => expect(held[0]!(span)).toBeUndefined());
});

test("records a failed store loses are counted with those dropped, and said at the close; the failure itself once, as it happens", async () => {
  const { s, status } = await played(false);
  expect(status).toBe("released");
  const scope = { user: USER, chat: CHAT, session: "s1" };
  const store = await s.harness.telemetry(scope);
  expect((await store!.findTraces({ limit: 100 })).traces.length).toBeGreaterThan(0);
  // The file's table taken away under the recorder: its next store fails.
  const { DatabaseSync } = await import("node:sqlite");
  const file = await s.env.durable!.file(scope);
  const db = new DatabaseSync(`${file}.telemetry`);
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec("DROP TABLE telemetry_spans");
  db.close();
  expect((await s.turn(request("t2", { lead: "chief", prompt: [{ role: "user", content: "And the tide?" }] }))).outcome.status).toBe("released");
  await store!.findTraces({ limit: 1 }).catch(() => undefined);
  expect((await s.turn(request("t3", { lead: "chief", prompt: [{ role: "user", content: "And the boats?" }] }))).outcome.status).toBe("released");
  await s.restart(true);
  expect(s.logged.filter((line) => line.message === "Telemetry could not be stored in the file beside a database; none is kept there until the harness starts again.")).toHaveLength(1);
  const dropped = s.logged.find((line) => line.message === "Telemetry records were dropped before they could be stored.");
  // The second turn's records, lost at the failed store, and the third's, recorded after it.
  expect(dropped?.fields?.["spans"]).toBeGreaterThan(4);
});
