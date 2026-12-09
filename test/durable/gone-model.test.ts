// A job's run left at work by a crash, in its model call or in a tool call, taken up when RPH starts
// again after the connection it ran on was removed (another the default) (the reader's probe of task
// 4.83): either way the run parks before its next request, its cut model call made again from the top
// (task 4.89), and the job's loop takes it up configured to the model its agent has now; the job goes
// on and ends, and nothing ends for want of its model, nor as a call RPH's stop cut off. The process
// killed is this file run again (`GONE_CHILD`). A close that cuts the model call is taken up so too.
// Every text and key is invented.
import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CHAT, type HostToolFixture, stageAt, USER } from "../harness/support";
import { anthropicStream, anthropicTurn, eventStream } from "../model/support";

const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [lamp_check]\n---\nFixture keeper: you look after the lamp.\n";
const A = { name: "Harbour A", provider: "anthropic", auth: "key", model: "claude-sonnet-4-6" } as const;
const B = { name: "Harbour B", provider: "anthropic", auth: "key", model: "claude-opus-4-6" } as const;
const KEY = "sk-gone-0123456789abcdefghij";
const CUT = "A model call was cut off by RPH stopping while the model answered; the agent's work goes on from what its session's database holds.";

type Phase = "tool" | "model";

/** A server that answers as `answer` says, with every request's body kept. */
function served(answer: (n: number) => Response | Promise<Response>) {
  let n = 0;
  const bodies: string[] = [];
  const fetch = Object.assign(
    async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const sent = new Request(input, init);
      bodies.push(sent.method === "GET" ? "" : await sent.text());
      n += 1;
      return answer(n);
    },
    { preconnect: (): void => undefined },
  );
  return { fetch, bodies };
}

if (process.env.GONE_CHILD !== undefined) {
  // The process that is killed: a job on A whose agent calls the tool that never finishes, or whose model call never answers; it says so and waits.
  const phase = process.env.GONE_PHASE as Phase;
  const said = (): void => void setTimeout(() => process.stdout.write("asked\n"), 500);
  const hangs: HostToolFixture = {
    tier: "read",
    description: "Fixture: checks the lamp.",
    run: () => {
      said();
      return new Promise(() => undefined);
    },
  };
  const { fetch } = served(() => {
    if (phase === "model") {
      said();
      return new Promise<Response>(() => undefined);
    }
    return eventStream(anthropicStream(anthropicTurn({ tool: { id: "toolu_1", name: "lamp_check", input: {} } })));
  });
  const s = await stageAt(process.env.GONE_CHILD, { durable: true, fetch, answers: [], files: { ".agents/keeper.md": KEEPER }, tools: { lamp_check: hangs } });
  const a = await s.harness.models.save(USER, A, KEY);
  await s.harness.models.setDefault(USER, a.id);
  await s.harness.models.save(USER, B, KEY);
  await s.harness.jobs.start({ user: USER, chat: CHAT, session: "s1" }, { agent: "keeper", brief: "Fixture: check the lamp." });
} else {
  /** Runs this file as the process that is killed, until its job's run is where `phase` says, then kills it. */
  async function crashed(phase: Phase): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "rph-gone-"));
    const child = Bun.spawn([process.execPath, import.meta.path], { env: { ...process.env, GONE_CHILD: dir, GONE_PHASE: phase }, stdout: "pipe", stderr: "inherit" });
    const reader = child.stdout.getReader();
    let heard = "";
    while (!heard.includes("asked")) {
      const { value, done } = await reader.read();
      if (done) break;
      heard += new TextDecoder().decode(value);
    }
    child.kill(9);
    await child.exited;
    expect(heard).toContain("asked");
    return dir;
  }

  test("a job's run a close cut in its model call, whose connection was removed before RPH started again, parks as the database opens and is taken up on the default's model: the job goes on and ends, and nothing of it ends on the way", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rph-gone-"));
    // The first request never answers, until the close cuts it; every other is answered.
    const { fetch, bodies } = served((n) => (n === 1 ? new Promise<Response>(() => undefined) : eventStream(anthropicStream(anthropicTurn({ text: "The lamp is lit." })))));
    const done: HostToolFixture = { tier: "read", description: "Fixture: checks the lamp.", run: async () => ({ content: [{ type: "text", text: "Lit." }] }) };
    const s = await stageAt(dir, { durable: true, fetch, answers: [], files: { ".agents/keeper.md": KEEPER }, tools: { lamp_check: done } });
    try {
      const a = await s.harness.models.save(USER, A, KEY);
      await s.harness.models.setDefault(USER, a.id);
      const b = await s.harness.models.save(USER, B, KEY);
      await s.harness.jobs.start({ user: USER, chat: CHAT, session: "s1" }, { agent: "keeper", brief: "Fixture: check the lamp." });
      while (bodies.length === 0) await Bun.sleep(5);
      await s.restart(true);
      await s.harness.models.setDefault(USER, b.id);
      await s.harness.models.remove(USER, a.id);

      await s.harness.jobs.list({ user: USER });
      await s.trace.seen(() => s.trace.of("job").some((record) => record.event.job.state === "done"));
      expect((await s.harness.jobs.list({ user: USER })).jobs[0]).toMatchObject({ state: "done", report: "The lamp is lit." });
      expect(bodies.map((body): unknown => JSON.parse(body).model)).toEqual(["claude-sonnet-4-6", "claude-opus-4-6"]);
      expect(s.logged.filter((line) => line.message === CUT)).toEqual([]);
    } finally {
      await s.close();
    }
  }, 30_000);

  for (const phase of ["model", "tool"] as const) {
    test(`a job's run cut off in its ${phase} call, taken up after a restart once its connection was removed, parks and goes on on the default's model and ends, and nothing of it ends on the way`, async () => {
      const dir = await crashed(phase);
      const { fetch, bodies } = served(() => eventStream(anthropicStream(anthropicTurn({ text: "The lamp is lit." }))));
      const done: HostToolFixture = { tier: "read", description: "Fixture: checks the lamp.", run: async () => ({ content: [{ type: "text", text: "Lit." }] }) };
      const s = await stageAt(dir, { durable: true, fetch, answers: [], files: { ".agents/keeper.md": KEEPER }, tools: { lamp_check: done } });
      try {
        const { connections } = await s.harness.models.list(USER);
        const a = connections.find((c) => c.name === A.name)!;
        const b = connections.find((c) => c.name === B.name)!;
        await s.harness.models.setDefault(USER, b.id);
        await s.harness.models.remove(USER, a.id);

        await s.harness.jobs.list({ user: USER });
        await s.trace.seen(() => s.trace.of("job").some((record) => record.event.job.state === "done"));
        expect((await s.harness.jobs.list({ user: USER })).jobs[0]).toMatchObject({ state: "done", report: "The lamp is lit." });
        expect(bodies.map((body): unknown => JSON.parse(body).model)).toEqual(["claude-opus-4-6"]);
        // Cut off in its model call or in a tool call, the run parks and goes on, on the model its agent has now: it neither ends as a call RPH's stop cut off nor for want of its model.
        expect(s.logged.filter((line) => line.message === CUT)).toEqual([]);
      } finally {
        await s.close();
      }
    }, 30_000);
  }
}
