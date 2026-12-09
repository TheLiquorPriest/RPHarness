// A message given to an agent at work on a seat (a person's message to a busy talk thread,
// `agent_message` to a kept agent at work: both reach the runner as a steer) is stored the moment it
// is given. The process is killed after the message was given and before the request that would
// carry it: opened again, the run goes on and its next request carries the message exactly once.
// Killed after a request carried it, the message is in the work and is not given again. The process
// killed is this file run again. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Message } from "@earendil-works/pi-ai";
import { Seat } from "../../src/durable/seat";
import type { LoopMaker } from "../../src/loop";
import { type Answer, rigAgent, said, textOf, tool, user } from "../loop/support";

const MESSAGE = "Fixture: and ring the fog bell too.";

function open(file: string): Promise<Seat> {
  return Seat.open({ file, restartLimit: 5, progressMs: 100, persistWithinMs: 1000, report: () => undefined });
}

/** The keeper on a seat's loop, with `lamp_check`, which does `during` while it runs. */
async function keeper(loop: LoopMaker, answers: readonly Answer[], during: () => Promise<void>) {
  const tools = [
    tool("lamp_check", async () => {
      await during();
      return said("The lamp is trimmed.");
    }),
  ];
  return await rigAgent({ id: "keeper-1", definition: "keeper" }, answers, { tools, context: [user("Fixture brief: keep the lamp.")], loop });
}

/** How many times the message stands in a request. */
function times(request: { messages: Message[] }): number {
  return request.messages.filter((message) => textOf(message).includes(MESSAGE)).length;
}

if (process.env.QUEUED_CHILD !== undefined) {
  // The process that is killed. `before`: the message is given while the tool runs, and the process waits there once it is stored. `after`: it is given while the tool runs, and the process waits in the request that carries it.
  const file = process.env.QUEUED_CHILD;
  const before = process.env.QUEUED_AT === "before";
  const seat = await open(file);
  const conversation = await seat.conversation("keeper-1", BACKGROUND_CONTEXT);
  const loop = await seat.loop(conversation, { fresh: true }, BACKGROUND_CONTEXT);
  const hang = (): Promise<never> => {
    process.stdout.write("asked\n");
    return new Promise(() => undefined);
  };
  const rig = await keeper(loop, [{ pieces: [{ call: "lamp_check", args: {}, id: "c-1" }] }, () => hang()], async () => {
    rig.runner.tell(MESSAGE);
    if (before) {
      await seat.queued(conversation, BACKGROUND_CONTEXT);
      await hang();
    }
  });
  void rig.runner.start({ messages: [user("Is the lamp ready?")] });
} else {
  let seat: Seat | undefined;
  let dir: string | undefined;
  afterEach(async () => {
    await seat?.close();
    if (dir !== undefined) await rm(dir, { recursive: true, force: true });
    seat = undefined;
    dir = undefined;
  });

  async function killedAt(file: string, at: "before" | "after"): Promise<void> {
    const child = Bun.spawn([process.execPath, import.meta.path], { env: { ...process.env, QUEUED_CHILD: file, QUEUED_AT: at }, stdout: "pipe", stderr: "inherit" });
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
  }

  for (const at of ["before", "after"] as const) {
    test(`a message given to an agent at work, the process killed ${at === "before" ? "before the request that would carry it" : "in the request that carries it"}, is in the resumed request exactly once`, async () => {
      dir = await mkdtemp(join(tmpdir(), "rph-queued-"));
      const file = join(dir, "sessions", "s1", "rph.sqlite");
      await killedAt(file, at);

      seat = await open(file);
      const rig = await keeper(await seat.loop(await seat.conversation("keeper-1", BACKGROUND_CONTEXT), { fresh: false }, BACKGROUND_CONTEXT), [{ pieces: [{ text: "Lit, and the bell rung." }] }], async () => undefined);
      const outcome = await rig.runner.start({ resume: true }).done;

      expect(outcome).toMatchObject({ status: "done", text: "Lit, and the bell rung." });
      const [again] = rig.scripted.requests;
      expect(times(again!)).toBe(1);
      // It stands after the call's result, where a steer goes in.
      expect(textOf(again!.messages.at(-1)!)).toContain(MESSAGE);
    });
  }
}
