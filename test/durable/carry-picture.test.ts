// A turn the published build stopped in the middle of its lead's call, the player's last message
// holding a picture (the fixture `build-4-picture`, made by that build's own code), is carried into
// the chat's database at its first hold (task 4.112), and going on with it sends the model exactly
// what the published build sends going on with it: request for request, by role, text and pictures.
// Every text and picture is invented.
import { afterEach, expect, test } from "bun:test";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PromptMessage } from "../../src/contract";
import { CHAT, PROMPT, request, type Stage, stageAt, USER } from "../harness/support";

const FIXTURE = join(import.meta.dir, "fixtures", "build-4-picture");
/** The picture the player's message held, as the fixture's maker gave it. */
const PICTURE = { type: "image" as const, data: "iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAIAAAA7ljmRAAAAJklEQVR4nAXBsQ0AAAjDsCwVUgc2/s3p2ICDi4cQJ268CHXq1qsPeo0Guz8EBhsAAAAASUVORK5CYII=", mimeType: "image/png" };

let open: Stage | undefined;
let dir: string | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
  if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  dir = undefined;
});

/** A request's messages after the system's, each by its role, its text and its pictures, as the fixture keeps them. */
function sentOf(messages: readonly { role: string; content: unknown }[]): [string, string, { data: string; mimeType: string }[]][] {
  return messages
    .filter((message) => message.role !== "system")
    .map((message) => {
      const parts = typeof message.content === "string" ? [{ type: "text", text: message.content }] : (message.content as { type: string; text?: string; data?: string; mimeType?: string }[]);
      return [message.role, parts.flatMap((part) => (part.type === "text" ? [part.text ?? ""] : [])).join("\n"), parts.flatMap((part) => (part.type === "image" ? [{ data: part.data ?? "", mimeType: part.mimeType ?? "" }] : []))];
    });
}

test("going on with a turn the published build stopped, a picture in its prompt, sends what that build sends, the picture with it", async () => {
  const kept = JSON.parse(await readFile(join(FIXTURE, "requests.json"), "utf8")) as { requests: unknown[] };
  dir = await mkdtemp(join(tmpdir(), "rph-carry-picture-"));
  await cp(FIXTURE, dir, { recursive: true, filter: (path) => !path.endsWith("requests.json") });
  const s = (open = await stageAt(dir, { durable: true, answers: [{ pieces: [{ text: "<reply>Fixture: Wren traces the cove with a finger.</reply>" }] }] }));
  const prompt: PromptMessage[] = [...PROMPT.slice(0, -1), { role: "user", content: [{ type: "text", text: "I show Wren the map of the cove." }, PICTURE] }];
  const at = { user: USER, chat: CHAT, session: "s1", turn: "t1" };
  expect(await s.harness.resumable(at)).toBeDefined();
  expect((await s.turn(request("t1", { lead: "lead", scope: at, prompt, resume: {} }))).outcome.status).toBe("released");
  expect(s.model.requests.map((one) => sentOf(one.messages))).toEqual(kept.requests as never);
});
