// Pi's telemetry for a host (task 4.87 (c)): a host that gives a telemetry context at the opening
// receives the spans of a turn: the harness's own for the run and each agent, the root traces Pi
// Durable starts for each agent's work linked to them, and pi-ai's span of every model call, with its
// tokens and cost under the connection that served it. A host that gives none finds the same spans
// kept by the harness in a file beside each database, read with chord's reader. Every text and key
// is invented.
import { afterEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { openTelemetryStore } from "@earendil-works/chord/telemetry-sqlite/node";
import { InMemoryTelemetryContext } from "@earendil-works/pi-telemetry";
import { anthropicStream, anthropicTurn } from "../model/support";
import { CHAT, request, type Stage, stage, USER } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const CHIEF = "---\nname: chief\ndescription: Fixture lead of the telemetry's turns.\nmodel: default\ntools: [task]\ngiven:\n  - prompt:*\n  - briefing\n---\nFixture chief: you run the turn and answer between <reply> and </reply>.\n";
const SCRIBE_SAYS = "Fixture scribe: read what you are handed.";
const SCRIBE = `---\nname: scribe\ndescription: Fixture reader of logs.\nmodel: default\ntools: []\n---\n${SCRIBE_SAYS}\n`;
const TASK = { id: "toolu_task", name: "task", input: { agent: "scribe", pieces: [{ brief: "Fixture brief: read the harbour log." }] } };

/** The chief's turn on an Anthropic connection: it starts the scribe, which answers, then it replies. */
async function played(telemetry?: InMemoryTelemetryContext): Promise<{ s: Stage; connection: string }> {
  let chief = 0;
  const fetch = Object.assign(
    async (_url: unknown, init?: RequestInit) => {
      const scribe = typeof init?.body === "string" && init.body.includes(SCRIBE_SAYS);
      const turn = scribe ? { text: "The log is kept.", usage: { input: 300, output: 20 } } : (chief += 1) === 1 ? { tool: TASK, usage: { input: 1_000, output: 200 } } : { text: "<reply>The log is kept.</reply>", usage: { input: 1_400, output: 50 } };
      return new Response(anthropicStream(anthropicTurn(turn)), { status: 200, headers: { "content-type": "text/event-stream" } });
    },
    { preconnect: (): void => undefined },
  );
  const s = (open = await stage({ fetch, answers: [], durable: true, files: { ".agents/chief.md": CHIEF, ".agents/scribe.md": SCRIBE }, ...(telemetry !== undefined ? { around: (env) => Object.assign(env, { telemetry }) } : {}) }));
  const saved = await s.harness.models.save(USER, { name: "Harbour", provider: "anthropic", auth: "key", model: "claude-sonnet-4-6" }, "sk-telemetry-0123456789abcdefghij");
  await s.harness.models.setDefault(USER, saved.id);
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  return { s, connection: `connection:${saved.id}` };
}

test.failing("a host's telemetry context receives a turn's spans: the run's and each agent's, Pi's traces of their work linked to them, and every model call with its tokens and cost under its connection (fails today: no context is given to Pi; turns plain at 4.87's fifth commit)", async () => {
  const telemetry = new InMemoryTelemetryContext();
  const { s, connection } = await played(telemetry);
  await s.restart(true);
  const spans = telemetry.getSpans();
  const run = spans.find((span) => span.name === "rph.run");
  expect(run?.attributes["run.id"]).toBe(s.trace.records[0]!.run);
  const agents = spans.filter((span) => span.name === "rph.agent");
  expect(agents.map((span) => span.attributes["agent.id"]).length).toBe(2);
  // Each agent's work in Pi is a root trace of its own, linked to the agent's span.
  const submits = spans.filter((span) => span.name === "pi.durable.submit");
  expect(submits.length).toBeGreaterThanOrEqual(2);
  for (const submit of submits) expect(submit.links.length).toBe(1);
  const requests = spans.filter((span) => span.name === "pi.ai.request");
  expect(requests.map((span) => [span.attributes["provider"], span.attributes["usage.input"]]).sort()).toEqual([
    [connection, 1_000],
    [connection, 1_400],
    [connection, 300],
  ]);
  for (const span of requests) expect(span.attributes["cost.total"]).toBeGreaterThan(0);
});

test.failing("a host that gives no context finds a turn's spans kept beside its session's database, read by chord's reader after the harness is gone (fails today: no telemetry is kept; turns plain at 4.87's fifth commit)", async () => {
  const { s, connection } = await played();
  const file = await s.env.durable!.file({ user: USER, chat: CHAT, session: "s1" });
  await s.restart(true);
  expect(existsSync(`${file}.telemetry`)).toBe(true);
  const store = await openTelemetryStore(`${file}.telemetry`);
  try {
    const { traces } = await store.findTraces({ limit: 100 });
    const requests = traces.flatMap((trace) => trace.spans).filter((span) => span.name === "pi.ai.request");
    expect(requests.length).toBe(3);
    for (const span of requests) expect(span.attributes["provider"]).toBe(connection);
  } finally {
    await store.close();
  }
});
