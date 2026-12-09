// What the folder host is asked to change in one file is done in the order it was asked, through each of its doors:
// two changes asked back to back, the second without waiting for the first, many times over; the file ends as the
// second leaves it. Each door finds its file first (a user's folder, a chat's, a view's path), which takes its
// own time, and the changes of one file take turns in Pi's queue, whose turns follow the order the file's path
// resolves in; neither may change the order asked. Everything here is invented.

import { readFile, rm } from "node:fs/promises";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "bun:test";
import type { AgentRef, ApprovalAsk, JobView, PromptMap, Scope } from "../../src/contract/index";
import type { FolderHost } from "../../src/hosts/folder/index";
import { questionFile } from "../../src/hosts/folder/approvals";
import { KIT_SEED } from "../../src/testing/kit/index";
import { makeFolderHost } from "./folder-kit";

/** How many pairs each door is asked: enough that a door which loses the order loses it in some of them. */
const PAIRS = 40;
const scope: Scope = { user: KIT_SEED.scope.user, chat: KIT_SEED.scope.chat, session: KIT_SEED.scope.session };
const user = { user: scope.user };
const keeper: AgentRef = { id: "kit-keeper", definition: "character", parent: "kit-lead" };
const NO_USAGE = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, calls: 0, cost: 0 } as unknown as JobView["usage"];

let place: string;
let host: FolderHost;

beforeEach(async () => {
  place = await mkdtemp(join(tmpdir(), "rph-folder-order-"));
  host = await makeFolderHost(KIT_SEED, place, false);
});

afterEach(async () => {
  await host.close();
  await rm(place, { recursive: true, force: true });
});

/** The pairs of `asked` whose file did not end as the second of the pair leaves it, by `ended`. */
async function outOfOrder(asked: (i: number) => [Promise<unknown>, Promise<unknown>], ended: (i: number) => Promise<boolean>): Promise<number[]> {
  const out: number[] = [];
  for (let i = 0; i < PAIRS; i++) {
    await Promise.all(asked(i));
    if (!(await ended(i))) out.push(i);
  }
  return out;
}

const chatRecords = (): string => join(place, "host", "chats", scope.chat);

test("the store: a value set twice is the second; one set and then deleted is gone; two updates run in the order asked", async () => {
  expect(await outOfOrder((i) => [host.store.set(user, `kit/set-${i}`, 1), host.store.set(user, `kit/set-${i}`, 2)], async (i) => (await host.store.get(user, `kit/set-${i}`)) === 2)).toEqual([]);
  expect(await outOfOrder((i) => [host.store.set(user, `kit/gone-${i}`, 1), host.store.delete(user, `kit/gone-${i}`)], async (i) => (await host.store.get(user, `kit/gone-${i}`)) === undefined)).toEqual([]);
  expect(
    await outOfOrder(
      (i) => [host.store.update(user, `kit/count-${i}`, (n) => (n === undefined ? "first" : `${String(n)} then first`)), host.store.update(user, `kit/count-${i}`, (n) => (n === undefined ? "second" : `${String(n)} then second`))],
      async (i) => (await host.store.get(user, `kit/count-${i}`)) === "first then second",
    ),
  ).toEqual([]);
});

test("the store's job records: a record set twice is the second", async () => {
  const job = (i: number, report: string): JobView => ({ id: `kit-job-${i}`, agent: "indexer", brief: "Index the lore.", state: "done", scope: { ...user, chat: scope.chat, session: `kit-job-session-${i}` }, startedBy: "user", started: 1_000 + i, usage: NO_USAGE, report });
  expect(await outOfOrder((i) => [host.store.jobs.set(user, job(i, "First.")), host.store.jobs.set(user, job(i, "Second."))], async (i) => (await host.store.jobs.get(user, `kit-job-${i}`))?.report === "Second.")).toEqual([]);
});

test("the file port: a file written twice holds the second", async () => {
  const places = await host.files.places(scope);
  const note = (i: number): string => `${places.notes}kit/order-${i}.md`;
  expect(
    await outOfOrder(
      (i) => [host.files.write(scope, note(i), { op: "write", text: "first\n" }, "harness"), host.files.write(scope, note(i), { op: "write", text: "second\n" }, "harness")],
      async (i) => {
        const read = await host.files.read(scope, note(i));
        return read.status === "read" && read.text === "second\n";
      },
    ),
  ).toEqual([]);
});

test("the file port in a turn: an agent's note written twice holds the second", async () => {
  const places = await host.files.places(scope);
  const note = (i: number): string => `${places.notes}kit/agent-${i}.md`;
  const turn: Scope = { ...scope, turn: KIT_SEED.scope.turn };
  expect(
    await outOfOrder(
      (i) => [host.files.write(turn, note(i), { op: "write", text: "first\n" }, keeper), host.files.write(turn, note(i), { op: "write", text: "second\n" }, keeper)],
      async (i) => {
        const read = await host.files.read(scope, note(i));
        return read.status === "read" && read.text === "second\n";
      },
    ),
  ).toEqual([]);
});

test("the models: connections saved twice are the second; secrets saved twice are the second", async () => {
  const doc = (i: number, name: string) => ({ v: 1 as const, default: `kit-conn-${i}`, connections: [{ id: `kit-conn-${i}`, name, provider: "deepseek", auth: "key" as const, model: "kit-model" }] });
  expect(await outOfOrder((i) => [host.models.saveConnections(user, doc(i, "First")), host.models.saveConnections(user, doc(i, "Second"))], async (i) => {
          const saved = (await host.models.loadConnections(user)) as ReturnType<typeof doc> | null;
          return saved?.default === `kit-conn-${i}` && saved.connections[0]?.name === "Second";
        })).toEqual([]);
  const secrets = (key: string) => ({ v: 1 as const, keys: { "kit-conn": key }, signins: {} });
  expect(await outOfOrder(() => [host.models.saveSecrets(user, secrets("sk-first-000000000000")), host.models.saveSecrets(user, secrets("sk-second-00000000000"))], async () => ((await host.models.loadSecrets(user)) as ReturnType<typeof secrets> | null)?.keys["kit-conn"] === "sk-second-00000000000")).toEqual([]);
});

test("the events: two told back to back are kept in the order told", async () => {
  const run = { ...scope, turn: "kit-turn-events" };
  expect(
    await outOfOrder(
      (i) => [host.events.intent(run, `first ${i}`), host.events.intent(run, `second ${i}`)],
      async (i) => {
        const texts = (await readFile(join(chatRecords(), "events.jsonl"), "utf8")).trim().split("\n").map((line) => (JSON.parse(line) as { text?: string }).text);
        return texts.indexOf(`first ${i}`) >= 0 && texts.indexOf(`first ${i}`) < texts.indexOf(`second ${i}`);
      },
    ),
  ).toEqual([]);
});

test("the prompts given: a turn given its prompt twice keeps the second; two turns given back to back stand on the line in the order given", async () => {
  const turn = (i: number): Scope => ({ ...scope, turn: `kit-given-${i}` });
  expect(
    await outOfOrder(
      (i) => [host.givePrompt(turn(i), { messages: [{ role: "user", content: "First." }] }), host.givePrompt(turn(i), { messages: [{ role: "user", content: "Second." }] })],
      async (i) => (JSON.parse(await readFile(join(chatRecords(), "turns", `kit-given-${i}`, "prompt.json"), "utf8")) as { messages: { content: string }[] }).messages[0]?.content === "Second.",
    ),
  ).toEqual([]);
  const next = (i: number, n: number): Scope => ({ ...scope, turn: `kit-line-${i}-${n}` });
  expect(
    await outOfOrder(
      (i) => [host.givePrompt(next(i, 1), { messages: [{ role: "user", content: "One." }] }), host.givePrompt(next(i, 2), { messages: [{ role: "user", content: "Two." }] })],
      async (i) => {
        // The second stands right after the first on its line.
        const [one, two] = await host.chat.line!(next(i, 2), [`kit-line-${i}-1`, `kit-line-${i}-2`]);
        return typeof one === "number" && two === one + 1;
      },
    ),
  ).toEqual([]);
});

test("the prompt maps: a map saved twice is the second, and so is the chat's readable view of it; a turn's located prompt saved twice is the second", async () => {
  const map = (line: string): PromptMap => ({ format: 1, preset: KIT_SEED.preset!, slices: [{ marker: "history", kind: "history", line, behaviour: "turn", find: { after: "lore" } }] });
  expect(
    await outOfOrder(
      () => [host.prompt.saveMap(scope, map("The first map."), keeper), host.prompt.saveMap(scope, map("The second map."), keeper)],
      async () => (await host.prompt.map(scope))?.slices[0]?.line === "The second map." && (await host.files.read(scope, "PROMPT-MAP.md").then((read) => read.status === "read" && read.text.includes("The second map."))),
    ),
  ).toEqual([]);
  const turn: Scope = { ...scope, turn: KIT_SEED.scope.turn };
  const located = (end: number) => ({ preset: KIT_SEED.preset!, slices: [], unclaimed: [{ message: 0, start: 0, end }], notices: [], front: { length: 0 } });
  expect(
    await outOfOrder(
      () => [host.prompt.saveLocated(turn, located(1)), host.prompt.saveLocated(turn, located(2))],
      async () => (JSON.parse(await readFile(join(chatRecords(), "turns", KIT_SEED.scope.turn!, "located.json"), "utf8")) as { unclaimed: { end: number }[] }).unclaimed[0]?.end === 2,
    ),
  ).toEqual([]);
});

test("the questions: one asked and then settled is gone", async () => {
  const ask = (i: number): ApprovalAsk => ({ id: `kit-ask-${i}`, agent: keeper, callId: `kit-call-${i}`, tool: "kit_stamp", lane: "engine", args: { name: "bell" }, at: 1_000 + i }) as ApprovalAsk;
  expect(
    await outOfOrder(
      (i) => [host.approvals!.asked(scope, ask(i)), host.approvals!.settled(scope, `kit-ask-${i}`, "answered" as never)],
      async (i) =>
        readFile(join(chatRecords(), "asks", `${questionFile(`kit-ask-${i}`)}.json`)).then(
          () => false,
          () => true,
        ),
    ),
  ).toEqual([]);
});
