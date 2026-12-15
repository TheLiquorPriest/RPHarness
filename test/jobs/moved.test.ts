// A job kept under a definition's name that moved (`4.01-definitions.md`, section 7) goes on under
// the new name: carried on after the move, its agent is the new definition's, from its own session
// where it stood. The host's table of names, the definitions and every word here are invented.
import { afterEach, expect, test } from "bun:test";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { heard, request, type Stage, stage, textOf, USER } from "../harness/support";
import { jobOf } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const COUNTER = (name: string): string => `---\nname: ${name}\ndescription: Fixture keeper of the tower's records.\nmodel: default\ntools: [todo]\n---\nFixture ${name}: you count what you are asked to count.\n`;

test("a job kept under a definition's old name, carried on after the name moved, goes on under the new name from where it stood", async () => {
  const ear = heard();
  const s = (open = await stage({
    filesPort: ear.wrap,
    config: "files:\n  watchPolling: true\n",
    files: { ".agents/keeper.md": COUNTER("keeper") },
    answers: [{ pieces: [{ call: "todo", args: { items: [{ text: "count the bells", done: false }] }, id: "c-1" }] }, { pieces: [{ text: "Seven bells." }] }],
  }));
  const ended = (count: number) => s.trace.seen(() => s.trace.of("job").filter((record) => record.event.job.state === "done").length >= count);
  const job = jobOf(await s.harness.jobs.start(request("t1").scope, { agent: "keeper", brief: "Count the bells.", limits: { calls: 1 } }));
  await ended(1);
  expect((await s.harness.jobs.get(USER, job.id))?.limit?.limit).toBe("calls");

  // The name moves: the host's table says so, and the definition is kept under the new name.
  await writeFile(join(s.dir, "host", "moved.json"), JSON.stringify({ definitions: { keeper: "warden" } }), "utf8");
  await rm(join(s.dir, "files", ".agents", "keeper.md"));
  await writeFile(join(s.dir, "files", ".agents", "warden.md"), COUNTER("warden"), "utf8");
  await ear.until(() => ear.paths.includes("@global/.agents/warden.md"));

  jobOf(await s.harness.jobs.carryOn(USER, job.id, { calls: 2 }));
  await ended(2);
  expect(await s.harness.jobs.get(USER, job.id)).toMatchObject({ state: "done", report: "Seven bells." });
  // Its agent was the new definition's, and it went on from its earlier call.
  expect(s.trace.of("run_started").map((record) => record.agent?.definition)).toEqual(["keeper", "warden"]);
  const second = s.model.requests[1]!.messages;
  expect(second.some((message) => message.role === "toolResult" && message.toolCallId === "c-1")).toBe(true);
  expect(second.map((message) => textOf(message)).join("\n")).toContain("Fixture warden: you count what you are asked to count.");
});
