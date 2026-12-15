// A kill at the points the review's probes did not reach (task 4.89): a turn killed between two
// rounds (its tool's result kept, its next request not made), a talk killed in its model call, and a
// piece of a standing session killed in its model call and in a tool call. Each run is left parked and
// taken up whole by what it belongs to: the turn at its resume, with its tool's result as the tool
// gave it and the tool not run again; the talk at the thread's next message; the piece at the
// session's next words, its cut call answered as cut off. Nothing then waits. The process killed is
// this file run again (`POINTS_CHILD`). Every text is invented.
import { expect, test } from "bun:test";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunScope, TraceRecord } from "../../src/contract";
import { SeatWork } from "../../src/durable/work";
import type { RecordedRequest } from "../../src/testing/rig";
import { CHAT, type HostToolFixture, request, stageAt, textOf, USER, WatchedSink } from "../harness/support";
import { all } from "../standing/support";

const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [lamp_check]\n---\nFixture keeper: you look after the lamp.\n";
const WARDEN = "---\nname: warden\ndescription: Fixture warden.\nmodel: default\nstanding: true\ntools: [lamp_check]\n---\nFixture warden: you keep the gate.\n";
const FILES = { ".agents/keeper.md": KEEPER, ".agents/warden.md": WARDEN };
const THREAD: RunScope = { user: USER, chat: CHAT, session: "talk-1" };
const CALL = { pieces: [{ call: "lamp_check", args: {}, id: "l-1" }] };

type Shape = "rounds" | "talk-model" | "piece-model" | "piece-tool";

if (process.env.POINTS_CHILD !== undefined) {
  const dir = process.env.POINTS_CHILD;
  const shape = process.env.POINTS_SHAPE as Shape;
  const ready = (): void => void process.stdout.write("ready\n");
  const hangs = (): Promise<never> => {
    ready();
    return new Promise<never>(() => undefined);
  };
  if (shape === "rounds") {
    // Killed once the round's tool results are kept, before the next request.
    const afterTools = SeatWork.prototype.afterTools;
    SeatWork.prototype.afterTools = async function () {
      const ends = await afterTools.call(this);
      process.kill(process.pid, "SIGKILL");
      return ends;
    };
  }
  const lamp: HostToolFixture = {
    tier: "read",
    description: "Fixture: checks the lamp.",
    run: async () => {
      appendFileSync(join(dir, "ran.txt"), "lamp\n");
      if (shape === "piece-tool") return hangs();
      return { content: [{ type: "text", text: "Fixture: the wick is trimmed." }] };
    },
  };
  const answers = shape === "rounds" || shape === "piece-tool" ? [CALL] : [hangs];
  const s = await stageAt(dir, { durable: true, files: FILES, tools: { lamp_check: lamp }, answers });
  if (shape === "rounds") void s.turn(request("t1", { lead: "keeper" }));
  else if (shape === "talk-model") void s.harness.talk!(THREAD, "keeper", "Fixture: is the lamp lit?", new WatchedSink());
  else void s.harness.live.tell(USER, CHAT, "@warden", "Fixture words: is the gate shut?");
} else {
  async function killed(shape: Shape): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "rph-points-"));
    const child = Bun.spawn([process.execPath, import.meta.path], { env: { ...process.env, POINTS_CHILD: dir, POINTS_SHAPE: shape }, stdout: "pipe", stderr: "inherit" });
    if (shape !== "rounds") {
      const reader = child.stdout.getReader();
      let heard = "";
      while (!heard.includes("ready")) {
        const { value, done } = await reader.read();
        if (done) break;
        heard += new TextDecoder().decode(value);
      }
      expect(heard).toContain("ready");
      child.kill(9);
    }
    const late = setTimeout(() => child.kill(9), 20_000);
    expect(await child.exited).toBe(137);
    clearTimeout(late);
    return dir;
  }

  /** What the request gives the call `id`, as text; undefined where it holds none. */
  function resultOf(r: RecordedRequest, id: string): string | undefined {
    const result = r.messages.find((message) => message.role === "toolResult" && message.toolCallId === id);
    return result === undefined ? undefined : textOf(result);
  }

  function ran(dir: string): number {
    return existsSync(join(dir, "ran.txt")) ? readFileSync(join(dir, "ran.txt"), "utf8").trim().split("\n").length : 0;
  }

  function of(key: string, kind: TraceRecord["event"]["kind"]): (record: TraceRecord) => boolean {
    return (record) => record.event.kind === kind && (record.agent?.key === key || record.agent?.definition === key);
  }

  const lamp: HostToolFixture = { tier: "read", description: "Fixture: checks the lamp.", run: async () => ({ content: [{ type: "text", text: "Fixture: checked again." }] }) };

  test("a turn killed between two rounds, its tool's result kept and its next request not made, is parked and taken up whole at its resume: its next request has the tool's result as the tool gave it, and the tool does not run again", async () => {
    const dir = await killed("rounds");
    expect(ran(dir)).toBe(1);
    const s = await stageAt(dir, { durable: true, files: FILES, tools: { lamp_check: lamp }, answers: [{ pieces: [{ text: "<reply>The lamp is lit.</reply>" }] }] });
    try {
      expect(await s.harness.resumable(request("t1").scope)).toMatchObject({ cause: "restart", whole: true, parked: true });
      const { outcome } = await s.turn(request("t1", { lead: "keeper", resume: {} }));
      expect(outcome).toMatchObject({ status: "released", resumed: { after: "restart" } });
      expect(s.model.requests).toHaveLength(1);
      expect(resultOf(s.model.requests[0]!, "l-1")).toBe("Fixture: the wick is trimmed.");
      expect(ran(dir)).toBe(1);
      expect(await s.harness.live.waiting(USER, CHAT)).toEqual([]);
    } finally {
      await s.close();
    }
  });

  test("a talk killed in its model call is parked, listed as waiting, and taken up whole by the thread's next message, which is answered", async () => {
    const s = await stageAt(await killed("talk-model"), { durable: true, files: FILES, tools: { lamp_check: lamp }, answers: [{ pieces: [{ text: "Lit since dusk." }] }, { pieces: [{ text: "Still lit." }] }] });
    try {
      expect(await s.harness.live.waiting(USER, CHAT)).toEqual([expect.objectContaining({ what: "talk", wait: { on: "taken-up" } })]);
      const sink = new WatchedSink();
      await s.harness.talk!(THREAD, "keeper", "Fixture: and now?", sink);
      expect(sink.errors).toEqual([]);
      expect(sink.text).not.toBe("");
      expect(all(s.model.requests[0]!)).toContain("Fixture: is the lamp lit?");
      expect(s.model.requests.some((r) => all(r).includes("Fixture: and now?"))).toBe(true);
      expect(await s.harness.live.waiting(USER, CHAT)).toEqual([]);
    } finally {
      await s.close();
    }
  });

  for (const point of ["model", "tool"] as const) {
    test(`a piece of a standing session killed in its ${point} call is parked, listed as waiting, and taken up whole at the session's next words, which are answered${point === "tool" ? ", its cut call answered as cut off and not run again" : ""}`, async () => {
      const dir = await killed(point === "model" ? "piece-model" : "piece-tool");
      const s = await stageAt(dir, { durable: true, files: FILES, tools: { lamp_check: lamp }, answers: Array(4).fill({ pieces: [{ text: "Fixture warden: the gate is shut." }] }) });
      try {
        expect(await s.harness.live.waiting(USER, CHAT)).toEqual([expect.objectContaining({ what: "stretch", wait: { on: "taken-up" } })]);
        await s.harness.live.tell(USER, CHAT, "@warden", "Fixture words: and the lamp?");
        await s.trace.seen(() => s.model.requests.some((r) => all(r).includes("Fixture words: and the lamp?")));
        await s.trace.seen(of("warden", "agent_ended"));
        expect(all(s.model.requests[0]!)).toContain("Fixture words: is the gate shut?");
        if (point === "tool") {
          expect(resultOf(s.model.requests[0]!, "l-1")).toBe("lamp_check was stopped before it finished. Its effects may have outlasted the interruption. Check what changed and use any result already recorded. Repeat a change only if you can verify that it never took effect. If you cannot tell, leave that change pending and say what remains uncertain.");
          expect(ran(dir)).toBe(1);
        }
        expect(await s.harness.live.waiting(USER, CHAT)).toEqual([]);
      } finally {
        await s.close();
      }
    });
  }
}
