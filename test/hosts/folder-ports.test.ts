// The folder host's ports for standing sessions and shared windows: the chat's line of turns from the
// prompts it was given, each after the turn its request follows, across its sessions, with a swiped
// turn off the line; no branch; a `plays` found among the chat's characters by id or name, else the
// words as both; and the chat's own windows folder, which RPH writes and an agent does not.
// Everything here is invented.

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "bun:test";
import type { AgentRef, Scope } from "../../src/contract/index";
import type { FolderHost, GivenPrompt } from "../../src/hosts/folder/index";
import { KIT_SEED } from "../../src/testing/kit/index";
import { makeFolderHost } from "./folder-kit";

const scope: Scope = { user: KIT_SEED.scope.user, chat: KIT_SEED.scope.chat, session: KIT_SEED.scope.session };
const PROMPT: GivenPrompt = { messages: [{ role: "user", content: "The lamp is out." }] };
const keeper: AgentRef = { id: "kit-keeper", definition: "character", parent: "kit-lead" };

let place: string;
let host: FolderHost;

beforeEach(async () => {
  place = await mkdtemp(join(tmpdir(), "rph-folder-ports-"));
  host = await makeFolderHost(KIT_SEED, place);
});

afterEach(async () => {
  await host.close();
  await rm(place, { recursive: true, force: true });
});

test("the line follows each turn's parent: a swiped turn leaves it, its sibling stands in its place, and another session's turn goes on from it", async () => {
  const line = host.chat.line;
  if (line === undefined) throw new Error("The folder host gives no line.");
  const turns = ["kit-l1", "kit-l2", "kit-l3", "kit-l4"];
  await host.givePrompt({ ...scope, turn: "kit-l1" }, PROMPT, null);
  // No parent named: it follows the newest turn on the line.
  await host.givePrompt({ ...scope, turn: "kit-l2" }, PROMPT);
  expect(await line(scope, turns)).toEqual([0, 1, null, null]);
  // A swipe of the second: it leaves the path, and its sibling follows the first.
  await host.turnLeft({ ...scope, turn: "kit-l2" });
  await host.givePrompt({ ...scope, turn: "kit-l3" }, PROMPT, "kit-l1");
  expect(await line(scope, turns)).toEqual([0, null, 1, null]);
  // The swiped turn's own line still holds it, and not its sibling.
  expect(await line({ ...scope, turn: "kit-l2" }, turns)).toEqual([0, 1, null, null]);
  // A turn of another session of the chat goes on from the line as it stands.
  await host.givePrompt({ ...scope, session: "kit-other", turn: "kit-l4" }, PROMPT);
  expect(await line(scope, turns)).toEqual([0, null, 1, 2]);
  // Given again (a turn gone on with), a turn keeps the place it was first given.
  await host.givePrompt({ ...scope, turn: "kit-l3" }, PROMPT, null);
  expect(await line({ ...scope, turn: "kit-l4" }, turns)).toEqual([0, null, 1, 2]);
});

test("the folder host makes no branches", async () => {
  expect(await host.chat.source?.(scope)).toBeUndefined();
});

test("a `plays` is found among the chat's characters by id or by name; words it keeps no character by come back as both", async () => {
  const path = join(place, "host", "chats", scope.chat, "chat.json");
  const chat = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
  await writeFile(path, JSON.stringify({ ...chat, characters: [{ id: "kit-c-12", name: "Wren Alder" }] }));
  const played = host.names?.played;
  if (played === undefined) throw new Error("The folder host gives no names.played.");
  const wren = { id: "kit-c-12", name: "Wren Alder" };
  expect(await played(scope, "kit-c-12", "character")).toEqual(wren);
  expect(await played(scope, "wren alder", "character")).toEqual(wren);
  expect(await played(scope, "Tamsin")).toEqual({ id: "Tamsin", name: "Tamsin" });
  expect(await played(scope, "  ")).toBeUndefined();
  // An agent is named by its definition's name, as without the port.
  expect(host.names?.agent(scope, keeper, 1)).toEqual({ name: "character" });
});

test("the chat's own windows are a folder RPH writes as itself and an agent does not", async () => {
  const places = await host.files.places({ ...scope, turn: KIT_SEED.scope.turn });
  expect(places.windows).toBe("windows/");
  expect(places.writable).not.toContain("windows/");
  expect((await host.files.places(scope)).windows).toBe("windows/");
  expect(await host.files.write(scope, "windows/kit-table/record.jsonl", { op: "append", text: "{}\n" }, "harness")).toMatchObject({ status: "written" });
  expect(await host.files.write(scope, "windows/kit-table/record.jsonl", { op: "append", text: "{}\n" }, keeper)).toMatchObject({ status: "refused" });
});
