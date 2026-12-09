// A kept agent on a seat (build 2): `delegate` with `keep: true` makes its agent's conversation
// owned by a background task `rph.kept` its call creates, not by the call. It answers, is then sent
// two messages at once: one continues it, and the other reaches it while it works, goes in with its
// work, and is answered as taken; what it says comes back to the call that set it going. The task
// holds while the turn goes on and ends with the turn's work. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ConversationRecord } from "@earendil-works/pi-durable";
import { keptLoop } from "../../src/durable/kept";
import { Seat } from "../../src/durable/seat";
import type { Answer, RecordedRequest } from "../../src/testing/rig";
import { definition, type Stage, stage, textOf } from "./support";

let opened: Stage | undefined;
let seat: Seat | undefined;
let dir: string | undefined;
afterEach(async () => {
  await opened?.close();
  await seat?.close();
  if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  opened = undefined;
  seat = undefined;
  dir = undefined;
});

const LEAD = definition("lead", { model: "lead-model", tools: ["delegate", "agent_message"] }, "Fixture lead: you run the turn.");
const GM = definition("gm", { model: "gm-model", tools: [] }, "Fixture GM: you rule on what you are asked.");

/** Everything a request carries, as text. */
function sent(request: RecordedRequest): string {
  return request.messages.map(textOf).join("\n");
}

/** The GM rules, then answers what it was asked, both questions once it has heard both. */
const GM_ANSWERS: Answer[] = Array.from({ length: 6 }, (): Answer => (request) => {
  const all = sent(request);
  const wide = all.includes("How wide is the gap?");
  const wet = all.includes("Is the ledge wet?");
  if (!wide && !wet) return { pieces: [{ text: "Ruled: too far." }] };
  return { pieces: [{ text: wide && wet ? "Twenty feet, and wet." : "Twenty feet." }] };
});

/** The live `rph.kept` tasks of the seat. */
async function keptTasks(on: Seat): Promise<number> {
  return (await on.harness.inspect(BACKGROUND_CONTEXT)).tasks.filter((task) => task.record.kind === "rph.kept").length;
}

test("a kept agent on a seat lives under a task of its own: it takes a message while it works and one after it has answered, and its task ends with its turn", async () => {
  dir = await mkdtemp(join(tmpdir(), "rph-kept-"));
  const own = (seat = await Seat.open({ file: join(dir, "sessions", "s1", "rph.sqlite"), restartLimit: 5, progressMs: 100, persistWithinMs: 1000, report: () => undefined }));
  // The seat's loops for a team, a kept agent's among them.
  const loops = own.teamLoops("s1");
  own.teamLoops = () => ({ ...loops, kept: loops.kept ?? (() => keptLoop(own)) });
  const s = (opened = await stage({
    seat: own,
    files: { ".agents/lead.md": LEAD, ".agents/gm.md": GM },
    models: {
      "lead-model": [
        { pieces: [{ call: "delegate", args: { agent: "gm", brief: "Rule on the jump to the far ledge.", keep: true }, id: "d-1" }] },
        {
          pieces: [
            { call: "agent_message", args: { agent: "gm-1", message: "How wide is the gap?" }, id: "m-1" },
            { call: "agent_message", args: { agent: "gm-1", message: "Is the ledge wet?" }, id: "m-2" },
          ],
        },
        { pieces: [{ text: "Settled." }] },
      ],
      "gm-model": GM_ANSWERS,
    },
  }));

  const played = await s.play("She eyes the far ledge.");
  expect(await played.done).toMatchObject({ status: "done", text: "Settled." });

  // It answered the call that made it; then one message continued it, and the other reached it while it worked, answered as taken.
  const results = s.models["lead-model"]!.requests[2]!.messages.flatMap((message) => (message.role === "toolResult" ? [{ id: message.toolCallId, text: textOf(message), error: message.isError }] : []));
  expect(results.find((one) => one.id === "d-1")?.text).toContain("Ruled: too far.");
  const messaged = results.filter((one) => one.id === "m-1" || one.id === "m-2");
  expect(messaged.map((one) => one.text.includes("Twenty feet, and wet.")).sort()).toEqual([false, true]);
  const taken = messaged.find((one) => !one.text.includes("Twenty feet"))!;
  expect(taken).toMatchObject({ text: "gm-1 is still at work. What it says comes back to the call that set it going.", error: false });
  // Both messages went in with its work.
  expect(s.models["gm-model"]!.requests.some((request) => sent(request).includes("How wide is the gap?") && sent(request).includes("Is the ledge wet?"))).toBe(true);

  // Its conversation is owned by a background task of its own, which holds while the turn goes on.
  const conversations: readonly ConversationRecord[] = await own.harness.commit(async (tx) => (await tx.scanConversations({}, 100)).items, BACKGROUND_CONTEXT);
  const keptBy = await Promise.all(conversations.map(async (record) => (record.owner === undefined ? undefined : own.harness.getTask(record.owner.taskId, BACKGROUND_CONTEXT))));
  const anchor = keptBy.find((task) => task?.kind === "rph.kept");
  expect(anchor?.background).toBe(true);
  expect(await keptTasks(own)).toBe(1);

  // The turn's work is over: the task ends with it.
  await played.team.over();
  expect(await keptTasks(own)).toBe(0);
  expect((await own.harness.getTask(anchor!.id, BACKGROUND_CONTEXT))?.state.status).toBe("terminal");
});
