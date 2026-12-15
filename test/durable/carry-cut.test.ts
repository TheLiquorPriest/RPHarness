// A chat whose process the published build was killed in, inside a turn's lead's tool call and a job's
// agent's tool call (the fixture `build-4-cut`, made by that build's own code), is carried into the
// chat's database at its first hold (task 4.112), and going on with both sends the model exactly what
// the published build sends going on with them: request for request, each call cut by the kill
// answered in the runner's words for a call cut off, never with an empty result. Every text is
// invented.
import { afterEach, expect, test } from "bun:test";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SHIPPED_GUIDANCE } from "../../src/helpers";
import { CHAT, request, said, type Stage, stageAt, textOf, USER } from "../harness/support";

const FIXTURE = join(import.meta.dir, "fixtures", "build-4-cut");
const CHIEF = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [bell]\n---\nFixture chief: you run the turn.\n";
const KEEPER = "---\nname: keeper\ndescription: Fixture keeper of the tower's records.\nmodel: default\ntools: [bell]\n---\nFixture keeper: you count what you are asked to count.\n";

let open: Stage | undefined;
let dir: string | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
  if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  dir = undefined;
});

test("going on with a lead's call and a job's call the published build's killed process cut sends what that build sends", async () => {
  const kept = JSON.parse(await readFile(join(FIXTURE, "requests.json"), "utf8")) as { job: string; requests: [string, string][][] };
  dir = await mkdtemp(join(tmpdir(), "rph-carry-cut-"));
  await cp(FIXTURE, dir, { recursive: true, filter: (path) => !path.endsWith("requests.json") });
  // Use the two original template inputs from 00c0c747. The recorded requests remain independent of these inputs.
  const tools = await readFile(join(SHIPPED_GUIDANCE, ".prompts/tool-notices.md"), "utf8");
  const notices = await readFile(join(SHIPPED_GUIDANCE, ".prompts/notices.md"), "utf8");
  const s = (open = await stageAt(dir, {
    shipped: {
      ".prompts/tool-notices.md": tools.replace(/^unfinished: .*$/m, "unfinished: {{tool}} was stopped before it finished. It may have done its work, or not."),
      ".prompts/notices.md": notices.replace(/\{\{#cutOff\}\}.*?\{\{\/cutOff\}\}/, "{{#cutOff}} A call that was under way when the work was cut off is answered as cut off. Make it again if you still need what it was for.{{/cutOff}}"),
    },
    durable: true,
    config: "durable:\n  resumeJobs: false\n",
    files: { ".agents/chief.md": CHIEF, ".agents/keeper.md": KEEPER },
    tools: { bell: { tier: "read", description: "Fixture: rings the tower's bell and says what answered.", parameters: { type: "object", properties: { times: { type: "number" } } }, run: async () => said("Fixture: the bell rang.") } },
    answers: [{ pieces: [{ text: "<reply>Fixture: the bell is silent.</reply>" }] }, { pieces: [{ text: "Fixture: counted five bells." }] }],
  }));
  expect((await s.turn(request("t1", { lead: "chief", scope: { user: USER, chat: CHAT, session: "s1", turn: "t1" }, resume: {} }))).outcome.status).toBe("released");
  await s.harness.jobs.resume(USER, kept.job);
  await s.trace.seen((record) => record.event.kind === "job" && record.event.job.id === kept.job && record.event.job.state === "done");
  const sent = s.model.requests.map((one) => one.messages.filter((message) => message.role !== "system").map((message) => [message.role, textOf(message)]));
  expect(sent).toEqual(kept.requests);
});
