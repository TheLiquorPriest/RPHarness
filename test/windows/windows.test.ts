// Shared windows (release 1.2.2's design, section 6), over a folder in memory: a turn's window with
// its parts and their versions, a lock and the owner's amendment of it, members added and removed, and
// its conversation, whose words go to its owner and writers and never to a reader; a scene's window
// read as two lines stand; a window laid out for a member and for nobody else; a window read whole by
// a host, every version whole; the turn's reply draft as the window `reply`; a window a call or a host
// names by a name that moved; and a window kept before a name moved, whose members written by the old
// name are the new one. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import type { AgentRef, Attestation, Ref, SharedWindowView, ToolAdmission, ToolCtx, TrustedChatScope } from "../../src/contract";
import { movesOf } from "../../src/files/moved";
import { ReplyDraft } from "../../src/reply/draft";
import { carryTurnWindows, openWindows, windowReader } from "../../src/windows";
import { RunTrace } from "../../src/loop";
import { FakeClock, TraceRecorder } from "../loop/support";
import type { WindowAnswer } from "../../src/windows/api";
import { AUTHOR, folder, GM, lineOf, MARA, PLACES, QUIET, ROOK, SCOUT, SESSION, windows } from "./support";
import type { Tx } from "@earendil-works/pi-durable";
import { Seats } from "../../src/durable/seats";
import { DEFAULT_SETTINGS } from "../../src/harness/settings";
import { bench, scope as base } from "../files/support";
import { access, bytes, chunks, hash, type Target, type WindowAuthority, WindowError } from "../../src/windows/storage";
import { sharedWindows } from "../../src/windows/shared";
import { windowBridge } from "../../src/windows/commit";
import { commitWindow, type Command, type WindowWriter } from "../../src/windows/actions";
import { windowPages } from "../../src/windows/pages";
import { projectWindow } from "../../src/windows/project";
import { carryShared, windowCut } from "../../src/windows/carry";
import { windowWriteTool } from "../../src/tools/window-write";
import { windowTool } from "../../src/tools/window";

function ok(answer: WindowAnswer | { hear: string[] }): SharedWindowView {
  if (!("ok" in answer)) throw new Error(`refused: ${JSON.stringify(answer)}`);
  return answer.ok;
}

test("a turn's window: its parts and their versions, a lock the owner alone writes through with a reason, members added and removed, and its conversation for its owner and writers alone", async () => {
  const f = folder();
  const { shared, recorder } = windows(f, "t1", () => ["t1"]);
  const TURN = PLACES("t1").turn!;

  ok(await shared.make(GM, "camp", { life: "turn", members: [{ who: "@character:c-1", as: "writer" }, { who: "@character:c-2", as: "reader" }], parts: [{ name: "fire", text: "The fire is low." }] }));
  expect(await shared.make(MARA, "camp", { life: "turn" })).toEqual({ refused: "exists", window: "camp" });
  expect(shared.role(GM, "camp")).toBe("owner");
  expect(shared.role(MARA, "camp")).toBe("writer");
  expect(shared.role(ROOK, "camp")).toBe("reader");
  expect(shared.role(SCOUT, "camp")).toBeUndefined();

  // A writer writes and mends; a reader and a stranger do not.
  ok(await shared.write(MARA, "camp", "fire", { old: "low", new: "roaring", all: false }));
  ok(await shared.write(MARA, "camp", "watch", { text: "Mara takes the first watch." }));
  expect(await shared.write(ROOK, "camp", "fire", { text: "Out." })).toMatchObject({ refused: "not_writer" });
  expect(await shared.write(SCOUT, "camp", "fire", { text: "Out." })).toMatchObject({ refused: "not_member" });
  expect(await shared.write(MARA, "camp", "fire", { old: "ash", new: "coal", all: false })).toMatchObject({ refused: "unmatched" });

  // Locked: the writer is refused with the owner named; the owner writes only with a reason, kept as an amendment.
  ok(await shared.lock(GM, "camp", "watch"));
  expect(await shared.lock(MARA, "camp")).toMatchObject({ refused: "not_owner", owner: "@gm" });
  expect(await shared.write(MARA, "camp", "watch", { text: "Rook takes it." })).toEqual({ refused: "locked", window: "camp", part: "watch", owner: "@gm" });
  expect(await shared.write(GM, "camp", "watch", { text: "Rook takes it." })).toMatchObject({ refused: "no_reason" });
  const amended = ok(await shared.write(GM, "camp", "watch", { text: "Rook takes the first watch." }, "Mara is hurt."));
  const watch = amended.parts.find((part) => part.name === "watch")!;
  expect(watch.lock).toMatchObject({ by: "gm" });
  expect(watch.versions.map((version) => [version.version, version.by, version.text, version.reason])).toEqual([
    [1, "character:c-1", "Mara takes the first watch.", undefined],
    [2, "gm", "Rook takes the first watch.", "Mara is hurt."],
  ]);
  expect(amended.parts.find((part) => part.name === "fire")!.versions.map((version) => version.text)).toEqual(["The fire is low.", "The fire is roaring."]);

  // Words said go to the owner and the writers that are sessions, never to a reader, and never to the speaker.
  expect(await shared.say(MARA, "camp", "Who has the flint?")).toMatchObject({ line: "l1", hear: ["gm"] });
  expect(await shared.say(GM, "camp", "I do.")).toMatchObject({ line: "l2", hear: ["character:c-1"] });
  expect(await shared.say({ owner: true }, "camp", "Rain begins.")).toMatchObject({ line: "l3", hear: ["gm", "character:c-1"] });
  expect(await shared.say(SCOUT, "camp", "Hello?")).toMatchObject({ refused: "not_member" });

  // The owner adds and removes members, and stays.
  expect(await shared.members(MARA, "camp", { remove: ["@character:c-2"] })).toMatchObject({ refused: "not_owner" });
  expect(await shared.members(GM, "camp", { remove: ["@gm"] })).toMatchObject({ refused: "owner_stays", owner: "@gm" });
  const changed = ok(await shared.members(GM, "camp", { add: [{ who: "@character:c-2", as: "writer" }], remove: ["@character:c-1"] }));
  expect(changed.members).toEqual({ owner: "@gm", writers: ["@character:c-2"], readers: [] });
  expect(await shared.say(GM, "camp", "Rook, the fire.")).toMatchObject({ line: "l4", hear: ["character:c-2"] });

  const view = ok(await shared.read(ROOK, "camp"));
  expect(view.conversation.map((line) => [line.from, line.text, line.turn])).toEqual([
    ["character:c-1", "Who has the flint?", "t1"],
    ["gm", "I do.", "t1"],
    ["owner", "Rain begins.", "t1"],
    ["gm", "Rook, the fire.", "t1"],
  ]);
  await f.settled();
  // A turn's window keeps each part's newest text in its folder, and its record, versions and words as lines.
  expect(f.held.get(`${TURN}windows/camp/parts/02-watch.md`)).toBe("Rook takes the first watch.");
  expect(f.held.get(`${TURN}windows/camp/parts/01-fire.md`)).toBe("The fire is roaring.");
  expect(f.held.get(`${TURN}windows/camp/said.jsonl`)!.trim().split("\n")).toHaveLength(4);
  // The trace was told each change by the agent that made it; the user's words are the host's to tell.
  expect(recorder.records.flatMap((record) => (record.event.kind === "window_changed" ? [[record.agent?.id, record.event.op, record.event.part]] : []))).toEqual([
    ["gm-1", "made", undefined],
    ["mara-1", "edited", "fire"],
    ["mara-1", "wrote", "watch"],
    ["gm-1", "locked", "watch"],
    ["gm-1", "amended", "watch"],
    ["mara-1", "said", undefined],
    ["gm-1", "said", undefined],
    ["gm-1", "members", undefined],
    ["gm-1", "said", undefined],
  ]);
});

test("what changed after a change an agent saw: each version, line and change of members, in order, and nothing before", async () => {
  const f = folder();
  const { shared } = windows(f, "t1", () => ["t1"]);
  ok(await shared.make(GM, "camp", { life: "turn", members: [{ who: "@character:c-1", as: "writer" }], parts: [{ name: "fire", text: "Low." }] }));
  const seen = Math.max(...(await shared.since("camp", 0)).map((change) => change.to));
  ok(await shared.write(MARA, "camp", "fire", { old: "Low", new: "High", all: false }));
  await shared.say(GM, "camp", "Good.");
  const changes = await shared.since("camp", seen);
  expect(changes.map((change) => [change.by, change.part, change.edits, change.said?.map((line) => line.text)])).toEqual([
    ["character:c-1", "fire", [{ old: "Low", new: "High", all: false }], undefined],
    ["gm", undefined, undefined, ["Good."]],
  ]);
  expect(await shared.since("camp", Math.max(...changes.map((change) => change.to)))).toEqual([]);
});

test("a scene's window reads as the line stands: what a turn off the line wrote, locked or changed of its members is not there, and comes back with the turn", async () => {
  const f = folder();
  let line = ["t1", "t2"];
  const first = windows(f, "t1", () => line);
  ok(await first.shared.make(GM, "camp", { life: "scene", members: [{ who: "@character:c-1", as: "writer" }], parts: [{ name: "fire", text: "Low." }] }));
  await f.settled();
  const second = windows(f, "t2", () => line);
  ok(await second.shared.write(MARA, "camp", "fire", { text: "High." }));
  ok(await second.shared.lock(GM, "camp"));
  ok(await second.shared.members(GM, "camp", { add: [{ who: "@character:c-2", as: "reader" }] }));
  await f.settled();
  expect(f.held.has(`${SESSION}windows/camp/record.jsonl`)).toBe(true);

  // The second turn swiped away: a sibling stands in its place.
  line = ["t1", "t2b"];
  const sibling = windows(f, "t2b", () => line);
  const off = ok(await sibling.shared.read(GM, "camp"));
  expect(off.parts[0]!.versions.map((version) => version.text)).toEqual(["Low."]);
  expect(off.lock).toBeNull();
  expect(off.members.readers).toEqual([]);
  ok(await sibling.shared.write(MARA, "camp", "fire", { text: "Smoking." }));

  // Shown again, the second turn's work is back, and the sibling's is not.
  line = ["t1", "t2"];
  const back = ok(await windows(f, "t2", () => line).shared.read(GM, "camp"));
  expect(back.parts[0]!.versions.map((version) => version.text)).toEqual(["Low.", "High."]);
  expect(back.lock).toMatchObject({ by: "gm" });
  expect(back.members.readers).toEqual(["@character:c-2"]);
});

test("a window is laid out for a member, whole or by a part, and for nobody else", async () => {
  const f = folder();
  const { shared } = windows(f, "t1", () => ["t1"]);
  ok(await shared.make(GM, "camp", { life: "chat", members: [{ who: "character", as: "reader" }], parts: [{ name: "fire", text: "Low." }, { name: "watch", text: "Mara." }] }));
  await shared.say(GM, "camp", "Quiet now.");
  expect(await shared.text(MARA, "camp")).toBe("# camp\n\n## fire\n\nLow.\n\n## watch\n\nMara.\n\ngm: Quiet now.");
  expect(await shared.text(ROOK, "camp", "watch")).toBe("# camp\n\n## watch\n\nMara.");
  expect(await shared.text(SCOUT, "camp")).toBeUndefined();
  expect(await shared.text(MARA, "camp", "absent")).toBeUndefined();
  expect(await shared.text(MARA, "nowhere")).toBeUndefined();
});

test("a host reads a window whole, every version of each part whole, the windows inside it by name, as the line of the scope's turn stands", async () => {
  const f = folder();
  const { shared } = windows(f, "t1", () => ["t1"]);
  ok(await shared.make(GM, "camp", { life: "scene", parts: [{ name: "fire", text: "The fire is low and the wind is up." }] }));
  ok(await shared.make(GM, "camp/tent", { life: "scene" }));
  ok(await shared.write(GM, "camp", "fire", { old: "low", new: "high", all: false }));
  ok(await shared.write(GM, "camp", "fire", { old: "up", new: "down", all: false }));
  await f.settled();
  const read = windowReader({ files: f.files, places: async (scope) => PLACES(scope.turn ?? "t1"), line: () => lineOf(() => ["t1"]) });
  const view = await read({ user: "u1", chat: "c1", session: "s1", turn: "t1" }, "camp");
  expect(view?.parts[0]?.versions.map((version) => version.text)).toEqual(["The fire is low and the wind is up.", "The fire is high and the wind is up.", "The fire is high and the wind is down."]);
  expect(view?.inside).toEqual(["camp/tent"]);
  expect(await read({ user: "u1", chat: "c1", session: "s1", turn: "t1" }, "nowhere")).toBeUndefined();
});

test("the reply draft is the turn's window reply: its making and each part's versions kept in windows/reply/, its parts where the draft keeps them; a writer of the window mends a part as reply_edit does, a reader does not", async () => {
  const f = folder();
  const { shared } = windows(f, "t1", () => ["t1"]);
  const TURN = PLACES("t1").turn!;
  const draft = shared.reply();
  expect(draft).toBeInstanceOf(ReplyDraft);
  draft.made(AUTHOR, ["narrator", "@character:c-1"]);
  const scribe = { id: "narrator-1", definition: "narrator" };
  draft.write("arrival", "Wren reaches the quay.", scribe);
  expect(shared.role(ROOK, "reply")).toBe("reader");
  ok(await shared.write(MARA, "reply", "arrival", { old: "quay", new: "pier", all: false }));
  expect(await shared.write(ROOK, "reply", "arrival", { text: "No." })).toMatchObject({ refused: "not_writer" });
  // The writer is shown what was changed, as after reply_edit.
  expect(draft.seen()).toEqual([{ part: "arrival", edits: [{ old: "quay", new: "pier", all: false }] }]);
  await f.settled();
  expect(f.held.get(`${TURN}output/draft/01-arrival.md`)).toBe("Wren reaches the pier.");
  const view = ok(await shared.read(ROOK, "reply"));
  expect(view.members).toEqual({ owner: "@author", writers: ["narrator", "@character:c-1"], readers: ["*"] });
  expect(view.parts.map((part) => [part.name, part.order, part.versions.map((version) => [version.by, version.text])])).toEqual([
    ["arrival", 1, [["narrator-1", "Wren reaches the quay."], ["character:c-1", "Wren reaches the pier."]]],
  ]);

  // A turn gone on with: the draft read back keeps its parts, and its window its record.
  const again = windows(f, "t1", () => ["t1"], { draft: [{ name: "arrival", order: 1, text: "Wren reaches the pier." }] });
  again.shared.reply().made(AUTHOR, ["narrator"]);
  again.shared.reply().write("turn", "The boat is gone.", scribe);
  await f.settled();
  const read = ok(await again.shared.read(ROOK, "reply"));
  expect(read.members.writers).toEqual(["narrator", "@character:c-1"]);
  expect(read.parts.map((part) => [part.name, part.order, part.versions.length])).toEqual([
    ["arrival", 1, 2],
    ["turn", 2, 1],
  ]);
});

test("a reply drafted by the build before, with no record of its window, is read whole by a host from the draft's folder", async () => {
  const f = folder();
  const TURN = PLACES("t1").turn!;
  f.held.set(`${TURN}output/draft/01-arrival.md`, "Wren reaches the quay.");
  const read = windowReader({ files: f.files, places: async () => PLACES("t1"), line: () => lineOf(() => ["t1"]) });
  const view = await read({ user: "u1", chat: "c1", session: "s1", turn: "t1" }, "reply");
  expect(view?.members.readers).toEqual(["*"]);
  expect(view?.parts.map((part) => [part.name, part.versions.map((version) => version.text)])).toEqual([["arrival", ["Wren reaches the quay."]]]);
});

test("a call that names a window by a name that moved finds the new window from its first call, its role among them; an entry of the table that moves a pattern is not read in a call", async () => {
  const f = folder();
  const { shared } = windows(f, "t1", () => ["t1"], { moves: movesOf({ windows: { campfire: "hearth", "camp*": "fire*" } }) });
  // The table was read before the windows opened: the role is right at once.
  ok(await shared.make(GM, "campfire", { life: "turn", members: [{ who: "@character:c-1", as: "writer" }], parts: [{ name: "fire", text: "The fire is low." }] }));
  expect([shared.role(GM, "campfire"), shared.role(GM, "hearth"), shared.role(MARA, "campfire")]).toEqual(["owner", "owner", "writer"]);
  expect(ok(await shared.read(MARA, "campfire")).name).toBe("hearth");
  ok(await shared.write(MARA, "campfire", "fire", { text: "The fire is roaring." }));
  expect(ok(await shared.read(GM, "hearth")).parts.find((part) => part.name === "fire")?.versions.map((version) => version.text)).toEqual(["The fire is low.", "The fire is roaring."]);
  // `camp*` moves a pattern: a window a call names by a name it matches keeps that name.
  ok(await shared.make(GM, "campside", { life: "turn" }));
  expect([shared.role(GM, "campside"), shared.role(GM, "fireside")]).toEqual(["owner", undefined]);
});

test("a host reads a window by a name that moved, as the host's table gives it at the read", async () => {
  const f = folder();
  const { shared } = windows(f, "t1", () => ["t1"]);
  ok(await shared.make(GM, "hearth", { life: "scene", parts: [{ name: "fire", text: "The fire is low." }] }));
  await f.settled();
  const files = { ...f.files, moved: async () => ({ windows: { campfire: "hearth" } }) };
  const read = windowReader({ files, places: async (scope) => PLACES(scope.turn ?? "t1"), line: () => lineOf(() => ["t1"]) });
  const view = await read({ user: "u1", chat: "c1", session: "s1", turn: "t1" }, "campfire");
  expect([view?.name, view?.parts.map((part) => part.name)]).toEqual(["hearth", ["fire"]]);
});

test("a window kept before a name moved: a member written by the old name is the new one, for a role, for whom a line wakes and for a change of members, and a session still kept under its old key keeps its role", async () => {
  const f = folder();
  const CHIEF: AgentRef = { id: "chief-1", definition: "chief", key: "chief" };
  const SLUICER: AgentRef = { id: "sluicer-1", definition: "sluicer", key: "sluicer" };
  // Made before the move: the chief's, with the sluicer's session and every pilot as its writers; and one the sluicer made.
  const before = windows(f, "t1", () => ["t1", "t2"]);
  ok(await before.shared.make(CHIEF, "lock", { life: "scene", members: [{ who: "@sluicer", as: "writer" }, { who: "pilot", as: "writer" }], parts: [{ name: "gate", text: "The gate is shut." }] }));
  ok(await before.shared.make(SLUICER, "sluice", { life: "scene" }));
  await f.settled();
  // After it, `sluicer` is `lockkeeper` and `pilot` is `navigator`.
  const { shared } = windows(f, "t2", () => ["t1", "t2"], { moves: movesOf({ definitions: { sluicer: "lockkeeper", pilot: "navigator" } }) });
  const NEW: AgentRef = { id: "lockkeeper-1", definition: "lockkeeper", key: "lockkeeper" };
  const KEPT: AgentRef = { id: "lockkeeper-2", definition: "lockkeeper", key: "sluicer" };
  const HELPER: AgentRef = { id: "lockkeeper-3", definition: "lockkeeper" };
  const NAVIGATOR: AgentRef = { id: "navigator-1", definition: "navigator" };
  // Its view names each member by the name it stands for now; its record keeps them as written.
  expect(ok(await shared.read(NEW, "lock")).members).toEqual({ owner: "@chief", writers: ["@lockkeeper", "navigator"], readers: [] });
  expect(f.held.get(`${SESSION}windows/lock/record.jsonl`)).toContain('"writers":["@sluicer","pilot"]');
  expect([shared.role(NEW, "lock"), shared.role(KEPT, "lock"), shared.role(NAVIGATOR, "lock"), shared.role(HELPER, "lock")]).toEqual(["writer", "writer", "writer", undefined]);
  ok(await shared.write(NEW, "lock", "gate", { text: "The gate is open." }));
  ok(await shared.write(NAVIGATOR, "lock", "gate", { old: "open", new: "wide open", all: false }));
  // A line wakes the session by the new name, and never the speaker, by either name.
  expect(await shared.say(CHIEF, "lock", "Who opened the gate?")).toMatchObject({ line: "l1", hear: ["lockkeeper"] });
  expect(await shared.say(KEPT, "lock", "I did.")).toMatchObject({ line: "l2", hear: ["chief"] });
  expect(await shared.say(NEW, "lock", "I did.")).toMatchObject({ line: "l3", hear: ["chief"] });
  // A change of members names a member by either name.
  ok(await shared.members(CHIEF, "lock", { add: [{ who: "@lockkeeper", as: "reader" }] }));
  expect(ok(await shared.read(KEPT, "lock")).members).toEqual({ owner: "@chief", writers: ["navigator"], readers: ["@lockkeeper"] });
  expect(shared.role(KEPT, "lock")).toBe("reader");
  ok(await shared.members(CHIEF, "lock", { remove: ["@sluicer", "navigator"] }));
  expect(ok(await shared.read(CHIEF, "lock")).members).toEqual({ owner: "@chief", writers: [], readers: [] });
  expect([shared.role(NEW, "lock"), shared.role(KEPT, "lock"), shared.role(NAVIGATOR, "lock")]).toEqual([undefined, undefined, undefined]);
  // The sluicer's window is the session's by the new name, whose owner it stays by either name.
  ok(await shared.read(NEW, "sluice"));
  expect(shared.role(NEW, "sluice")).toBe("owner");
  expect(await shared.members(NEW, "sluice", { remove: ["@lockkeeper"] })).toMatchObject({ refused: "owner_stays", owner: "@lockkeeper" });
  expect(await shared.members(KEPT, "sluice", { add: [{ who: "@lockkeeper", as: "writer" }] })).toMatchObject({ refused: "owner_stays", owner: "@lockkeeper" });
});

test("a window kept under a name that moved is found under the name it bears now, and by the old one: a host reads it by either, and a run that opens it by the new name writes on in the folder it was kept in", async () => {
  const f = folder();
  // Made before the move, in a folder under its old name.
  const before = windows(f, "t1", () => ["t1", "t2"]);
  ok(await before.shared.make(GM, "campfire", { life: "scene", members: [{ who: "@character:c-1", as: "writer" }], parts: [{ name: "fire", text: "The fire is low." }] }));
  ok(await before.shared.make(GM, "campfire/tent", { life: "scene" }));
  expect(await before.shared.say(GM, "campfire", "Keep it lit.")).toMatchObject({ line: "l1", hear: ["character:c-1"] });
  await f.settled();
  const table = { windows: { campfire: "hearth" } };
  const files = { ...f.files, moved: async () => table };
  const read = windowReader({ files, places: async (scope) => PLACES(scope.turn ?? "t2"), line: () => lineOf(() => ["t1", "t2"]) });
  const scope = { user: "u1", chat: "c1", session: "s1", turn: "t2" };
  for (const asked of ["campfire", "hearth"]) {
    const view = await read(scope, asked);
    expect([view?.name, view?.parts.map((part) => part.versions.at(-1)?.text), view?.conversation.map((line) => line.text), view?.members.writers, view?.inside]).toEqual(["hearth", ["The fire is low."], ["Keep it lit."], ["@character:c-1"], ["campfire/tent"]]);
  }
  // A run opens it by the new name; what is written to it goes on in the folder it was kept in.
  const { shared } = windows(f, "t2", () => ["t1", "t2"], { moves: movesOf(table) });
  expect(ok(await shared.read(MARA, "hearth")).name).toBe("hearth");
  expect([shared.role(GM, "hearth"), shared.role(MARA, "hearth")]).toEqual(["owner", "writer"]);
  ok(await shared.write(MARA, "hearth", "fire", { text: "The fire is roaring." }));
  expect(await shared.make(GM, "hearth", { life: "scene" })).toEqual({ refused: "exists", window: "hearth" });
  await f.settled();
  expect(f.held.get(`${SESSION}windows/campfire/versions.jsonl`)).toContain("The fire is roaring.");
  expect([...f.held.keys()].some((path) => path.includes("windows/hearth/"))).toBe(false);
  expect(ok(await shared.read(GM, "campfire")).parts[0]?.versions.map((version) => version.text)).toEqual(["The fire is low.", "The fire is roaring."]);
});

test("a member written by a name that moved twice is the end of it: its session has its role, and the view names it so", async () => {
  const f = folder();
  const KEEPER: AgentRef = { id: "keeper-1", definition: "beacon", key: "keeper" };
  const before = windows(f, "t1", () => ["t1", "t2"]);
  ok(await before.shared.make(GM, "lamp", { life: "scene", members: [{ who: "@keeper", as: "writer" }] }));
  await f.settled();
  const { shared } = windows(f, "t2", () => ["t1", "t2"], { moves: movesOf({ definitions: { keeper: "warden", warden: "beacon" } }) });
  const BEACON: AgentRef = { id: "beacon-1", definition: "beacon", key: "beacon" };
  const WARDEN: AgentRef = { id: "warden-1", definition: "warden", key: "warden" };
  expect(ok(await shared.read(BEACON, "lamp")).members).toEqual({ owner: "@gm", writers: ["@beacon"], readers: [] });
  expect([shared.role(BEACON, "lamp"), shared.role(KEEPER, "lamp"), shared.role({ ...WARDEN, definition: "beacon" }, "lamp")]).toEqual(["writer", "writer", "writer"]);
  expect(await shared.say(GM, "lamp", "Light it.")).toMatchObject({ line: "l1", hear: ["beacon"] });
});

test("a window made weighty keeps that in its record, for a piece woken through it to run on its purpose's weighty profile; one made plainly keeps nothing of it", async () => {
  const f = folder();
  const { shared } = windows(f, "t1", () => ["t1"]);
  const TURN = PLACES("t1").turn!;
  ok(await shared.make(GM, "duel", { life: "turn", weighty: true, members: [{ who: "@character:c-1", as: "writer" }] }));
  ok(await shared.make(GM, "camp", { life: "turn" }));
  await f.settled();
  const made = (window: string) => JSON.parse(f.held.get(`${TURN}windows/${window}/record.jsonl`)!.trim().split("\n")[0]!) as Record<string, unknown>;
  expect([made("duel").op, made("duel").weighty]).toEqual(["made", true]);
  expect(Object.hasOwn(made("camp"), "weighty")).toBe(false);
});

test("1.2.2.4.12: SharedWindows.write honors writeGranted from windowRight on non-reply windows (outline, plot, sandbox)", async () => {
  const f = folder();
  const scope = { user: "u1", chat: "c1", session: "s1", turn: "t1" };
  const trace = new RunTrace(new TraceRecorder(), scope, "run-t1", new FakeClock());
  const rights = new Map<string, "read" | "write" | "open">([
    ["outline", "write"],
    ["sandbox", "write"],
    ["plot", "read"],
  ]);
  const shared = openWindows({
    files: f.files,
    scope,
    turn: PLACES("t1").turn,
    places: async () => PLACES("t1"),
    line: lineOf(() => ["t1"]),
    trace,
    track: f.track,
    log: { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined },
    windowRight: async (_agent, name) => rights.get(name),
  });

  // ROOK is listed only as a reader on `outline`, `sandbox`, and `plot`.
  rights.set("outline", "open");
  rights.set("sandbox", "open");
  rights.set("plot", "open");
  ok(await shared.make(GM, "outline", { life: "turn", members: [{ who: "@character:c-2", as: "reader" }], parts: [{ name: "beats", text: "Opening beats." }] }));
  ok(await shared.make(GM, "sandbox", { life: "turn", members: [{ who: "@character:c-2", as: "reader" }], parts: [{ name: "scratch", text: "Draft notes." }] }));
  ok(await shared.make(GM, "plot", { life: "scene", members: [{ who: "@character:c-2", as: "reader" }], parts: [{ name: "arc", text: "Act one." }] }));

  // Grant `write` on `outline` and `sandbox`, keep `read` on `plot`.
  rights.set("outline", "write");
  rights.set("sandbox", "write");
  rights.set("plot", "read");

  const editedOutline = ok(await shared.write(ROOK, "outline", "beats", { old: "Opening", new: "Revised", all: false }));
  expect(editedOutline.parts[0]?.versions.at(-1)?.text).toBe("Revised beats.");
  const editedSandbox = ok(await shared.write(ROOK, "sandbox", "scratch", { text: "Updated scratch." }));
  expect(editedSandbox.parts[0]?.versions.at(-1)?.text).toBe("Updated scratch.");
  // `read` right still refuses writes on `plot`.
  expect(await shared.write(ROOK, "plot", "arc", { text: "Blocked." })).toMatchObject({ refused: "not_writer" });
});

test("1.2.2.4.12: carryTurnWindows carries scene-life campfire windows alongside turn windows and excludes post-reply versions and conversation lines", async () => {
  const f = folder();
  const clock = new FakeClock(1_000);
  const scope1 = { user: "u1", chat: "c1", session: "s1", turn: "t1" };
  const scope2 = { user: "u1", chat: "c1", session: "s1", turn: "t2" };
  const filesWithPlaces = {
    ...f.files,
    places: async (s: { turn?: string }) => PLACES(s.turn ?? "t1"),
  };
  let activeLine = ["t1"];
  const trace1 = new RunTrace(new TraceRecorder(), scope1, "run-t1", clock);
  const shared1 = openWindows({
    files: filesWithPlaces,
    scope: scope1,
    turn: PLACES("t1").turn,
    places: async () => PLACES("t1"),
    line: lineOf(() => activeLine),
    trace: trace1,
    track: f.track,
    log: { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined },
  });

  // Pre-reply writes at t=1000..1020 on both `outline` (turn) and `campfire` (scene).
  ok(await shared1.make(GM, "outline", { life: "turn", members: [{ who: "@character:c-1", as: "writer" }], parts: [{ name: "beats", text: "Pre-reply beats." }] }));
  clock.advance(10);
  await shared1.say(MARA, "outline", "Pre-reply outline note.");
  clock.advance(10);
  ok(await shared1.make(GM, "campfire", { life: "scene", members: [{ who: "@character:c-1", as: "writer" }], parts: [{ name: "fire", text: "Pre-reply embers." }] }));
  clock.advance(10);
  await shared1.say(MARA, "campfire", "Pre-reply campfire line.");
  await f.settled();

  const releaseAt = clock.now();
  const watermarks = shared1.turnWatermarks?.() ?? {};
  expect(watermarks["outline"]).toBeGreaterThanOrEqual(1);
  expect(watermarks["campfire"]).toBeGreaterThanOrEqual(1);

  // Post-reply writes at t=releaseAt+50 on both windows (must be excluded by carry).
  clock.advance(50);
  ok(await shared1.write(GM, "outline", "beats", { text: "Post-reply outline mutation." }));
  await shared1.say(GM, "outline", "Post-reply outline chatter.");
  ok(await shared1.write(GM, "campfire", "fire", { text: "Post-reply campfire mutation." }));
  await shared1.say(GM, "campfire", "Post-reply campfire chatter.");
  await f.settled();

  // Carry as of release onto `t2`, then swipe `t1` off line (`activeLine = ["t2"]`).
  const res = await carryTurnWindows(filesWithPlaces, scope1, scope2, { asOf: "release" }, { at: releaseAt, windows: watermarks });
  expect(res.carried.sort()).toEqual(["campfire", "outline"]);
  expect(res.skipped).toEqual([]);

  activeLine = ["t2"];
  const read = windowReader({ files: filesWithPlaces, places: async (s) => PLACES(s.turn ?? "t2"), line: () => lineOf(() => activeLine) });

  const carriedOutline = await read(scope2, "outline");
  expect(carriedOutline?.parts[0]?.versions.map((v) => v.text)).toEqual(["Pre-reply beats."]);
  expect(carriedOutline?.conversation.map((c) => c.text)).toEqual(["Pre-reply outline note."]);

  const carriedCampfire = await read(scope2, "campfire");
  expect(carriedCampfire?.parts[0]?.versions.map((v) => v.text)).toEqual(["Pre-reply embers."]);
  expect(carriedCampfire?.conversation.map((c) => c.text)).toEqual(["Pre-reply campfire line."]);

  // Also test explicit `{ at: releaseAt }` timestamp cutoff onto `t2b` without watermarks.
  const scope2b = { user: "u1", chat: "c1", session: "s1", turn: "t2b" };
  const resAt = await carryTurnWindows(filesWithPlaces, scope1, scope2b, { asOf: { at: releaseAt } });
  expect(resAt.carried.sort()).toEqual(["campfire", "outline"]);
  activeLine = ["t2b"];
  const carriedCampfireAt = await read(scope2b, "campfire");
  expect(carriedCampfireAt?.parts[0]?.versions.map((v) => v.text)).toEqual(["Pre-reply embers."]);
  expect(carriedCampfireAt?.conversation.map((c) => c.text)).toEqual(["Pre-reply campfire line."]);
});


// §5.contracts and §5.3. Invented windows use the same held Pi seat as the
// artifact service. The disposable host supplies authority and the projection disk.

const dispose: (() => Promise<void>)[] = [];
afterEach(async () => { for (const done of dispose.splice(0).reverse()) await done(); });
const ref = (id: string, kind = "source"): Ref => ({ space: "bay", kind, id, rev: "one", digest: hash(id) });
const trusted: TrustedChatScope = { ...base, host: "local", principal: "gm", grant: ref("seat"),
  generation: "first", path: { space: "bay", branch: "main", epoch: "one", turn: base.turn } };

async function stock(disk: boolean) {
  const b = await bench();
  dispose.push(b.close);
  const settings = DEFAULT_SETTINGS.durable;
  const open = () => new Seats(disk ? b.host.durable : undefined, b.host.log, settings);
  let seats = open();
  dispose.push(() => seats.close());
  const t: Target = { id: "room", artifact: "work", name: "hall/map", life: "turn", state: "active",
    membership: "first", access: "first" };
  const state = { writable: true, visible: true, current: true, admitted: true, rows: 0, settles: 0 };
  const auth: WindowAuthority = {
    initial: target => ({ children: [target.name + "/key"], members: [{ who: "@gm", as: "owner" }, { who: "@guest", as: "reader" }] }),
    resolve: a => ("name" in a ? [t.name, "former"].includes(a.name) : "id" in a ? a.id === t.id : a.artifact === t.artifact) ? t : undefined,
    allows(_, right, row) {
      if (row && "section" in row) state.rows++;
      return right === "read" || state.writable;
    },
    visible: r => r.space === "bay" && (state.visible || r.id !== "leaf"),
    references: () => [], owns: () => state.writable, current: () => state.current,
    pin: () => state.writable, pinOwner: () => hash(trusted),
    proof: (_, window, proof, parts) => proof.role === "maker" && proof.digest === hash([window, parts]) && proof.by === "gm",
  };
  const options: WindowWriter = {
    now: () => 30, cursorKey: new Uint8Array([5, 13]),
    limits: () => ({ nodes: 1024, rows: 8, documentBytes: 65536, bytes: 4096, scan: 12, chunk: 4 }),
    hold: () => seats.hold(base, settings), withAuthority: (_, __, run) => run(auth),
    authorize: async (_, __, cmd) => state.admitted && cmd.op !== "bare",
    settle: async () => { state.settles++; return true; },
  };
  const bridge = windowBridge(options, trusted, auth, code => new WindowError(code === "unresolved" ? "unknown" : code));
  const write = <T>(apply: (tx: Tx) => Promise<T>) => access(options, trusted, "write", db => apply(db.tx!));
  const changes = [{ key: "title", value: "abc🌗xyz", sources: [ref("leaf")] },
    { key: "path", value: { z: 2, a: true }, sources: [] }];
  const make = () => write(tx => bridge.write(tx, "work", undefined, changes));
  const pages = windowPages(options);
  const head = async () => {
    const h = await pages.head(trusted, t.name);
    if ("unavailable" in h) throw new Error(h.unavailable);
    return h.revision;
  };
  const say = (expected: string, op: string): Command => ({
    op, expected, index: 0, sources: [], action: { kind: "say", name: "former", by: GM, text: op },
  });
  return { auth, bridge, options, t, pages, state, make, write, head, say, files: b.host.files,
    async reopen() {
      expect(seats.live(base)).toBe(false);
      await seats.close();
      seats = open();
    },
  };
}

test("an ordered insert reindexes only parts and requires every unchanged key exactly once", async () => {
  const f = await stock(true);
  const { window, parts } = await f.make();
  const item = { key: "first", value: "start", sources: [] };
  const insert = (keys: readonly string[]) => f.write(tx => f.bridge.write(tx, "work", window, [item], undefined, keys));
  const order = ["first", "title", "path"] as const;
  for (const keys of [["first"], ["first", "path", "path"], ["title", "path", "extra"], [...order, "extra"]]) {
    await expect(insert(keys)).rejects.toThrow();
  }
  await f.reopen();
  expect(await f.head()).toBe(window.rev);
  const firstPage = await f.pages.page(trusted, f.t.name, window.rev, "parts", { limit: 1 });
  const next = await insert(order);
  expect(next.parts.slice(1)).toEqual(parts);
  expect(await f.bridge.valid(next.window, next.parts, undefined)).toBe(true);
  expect(await f.bridge.valid(next.window, [...parts, next.parts[0]!], undefined)).toBe(false);
  const part = (cursor?: string) => f.pages.page(trusted, f.t.name, next.window.rev, "parts", { limit: 1, cursor });
  expect((await part(firstPage.next)).unavailable).toBe("stale");
  const page = await part();
  await f.reopen();
  const old = await f.pages.page(trusted, f.t.name, window.rev, "parts", { limit: 1, cursor: firstPage.next });
  expect(old.items).toMatchObject([{ name: "path", order: 2, detail: parts[1] }]);
  const second = await part(page.next);
  const last = await part(second.next);
  expect([...page.items, ...second.items, ...last.items]).toEqual(order.map((name, i) =>
    ({ section: "parts", name, order: i + 1, version: 1, detail: next.parts[i] })));
  expect(last.more).toBe(false);
  const history = await f.pages.page(trusted, f.t.name, next.window.rev, "history", {});
  expect(history.items).toMatchObject([{ detail: parts[0] }, { detail: parts[1] }, { detail: next.parts[0] }]);
  const fields = await f.write(tx => f.bridge.write(tx, "work", next.window,
    [{ key: "aaa", value: "new", sources: [] }, { ...item, value: "edited" }]));
  expect(fields.parts.map(p => p.part)).toEqual([...order, "aaa"]);
  expect(fields.parts.slice(1, 3)).toEqual(parts);
  f.state.visible = false;
  await expect(f.bridge.value(fields.parts[1]!)).rejects.toThrow();
  expect((await part(page.next)).items).toMatchObject([{ name: "path", order: 3 }]);
});

test("the real content, lock and pin join one Pi writer and survive SQLite reopen with exact history", async () => {
  const f = await stock(true);
  const { bridge, write, t, pages } = f;
  const { window, parts } = await f.make();
  expect(bridge.identified(window, "former")).toBe(true);
  expect(bridge.identified(window, "other")).toBe(false);
  expect(await bridge.current(window)).toBe(true);
  expect(await bridge.current({ ...window, digest: "other" })).toBe(false);
  // A changed middle chunk must fail the complete part comparison in
  // the same transaction. Rolling back restores the original value.
  await expect(write(async tx => {
    const { host, user, chat, path } = trusted;
    const namespace = hash([host, user, chat, path.space, path.branch]);
    const { chunk } = f.options.limits(trusted);
    const middle = await tx.doc(chunks, hash([namespace, parts[0]!.digest, chunk, 1]), null);
    expect(typeof middle.value).toBe("string");
    middle.value = Buffer.from("abcd", "utf16le").toString("base64");
    expect(await bridge.valid(window, parts, undefined, tx)).toBe(false);
    throw new Error("rollback");
  })).rejects.toThrow("rollback");
  expect(await bridge.valid(window, parts, undefined)).toBe(true);
  const withdrawing = windowBridge({ ...f.options, async hold(s) {
    const held = await f.options.hold(s);
    return { ...held, release() { held.release(); f.state.current = false; } };
  } }, trusted, f.auth, code => new Error(code));
  expect(await withdrawing.current(window)).toBe(false);
  f.state.current = true;
  f.state.visible = false;
  expect(await bridge.current(window)).toBe(false);
  f.state.visible = true;
  await expect(write(async tx => {
    const staged = await bridge.write(tx, "work", window, [{ key: "part", value: "new", sources: [] }]);
    expect(await bridge.valid(window, parts, undefined, tx)).toBe(true);
    expect(await bridge.current(window, tx)).toBe(false);
    expect(await bridge.current(staged.window, tx)).toBe(true);
    throw new Error("rollback");
  })).rejects.toThrow("rollback");
  expect(await bridge.current(window)).toBe(true);
  const lock = ref("work", "attestation");
  lock.digest = hash([window, parts]);
  const proof: Attestation = { ref: lock, scope: trusted.path, by: trusted.principal, role: "maker",
    at: 40, op: "seal", index: 0, artifact: ref("work", "artifact"), definition: ref("guide"), kind: "lock", digest: lock.digest };
  await expect(write(tx => bridge.lock(tx, window, parts, { ...proof, kind: "approval" }))).rejects.toThrow();
  await expect(write(tx => bridge.lock(tx, window, [...parts].reverse(), proof))).rejects.toThrow();
  expect(await write(tx => bridge.lock(tx, window, parts, proof))).toBe(true);
  const locked = await f.head();
  expect(await bridge.current(window)).toBe(true);
  const { pin, pinOwner } = f.auth;
  let checks = 0;
  f.auth.pin = () => ++checks === 1;
  await expect(write(tx => bridge.pin(tx, window, "hold", true))).rejects.toThrow();
  expect(checks).toBe(2);
  f.auth.pin = pin;
  expect((await pages.page(trusted, t.name, window.rev, "locks", {})).items).toEqual([]);
  expect((await pages.page(trusted, "former", locked, "locks", {})).items).toHaveLength(1);
  expect(await write(tx => bridge.pin(tx, window, "hold", true))).toBe(true);
  await f.reopen();
  const revise = (v: string, reason?: Ref) => write(tx => bridge.write(tx, "work", window,
    [{ key: "title", value: v, sources: [] }], reason));
  expect(await bridge.valid(window, parts, proof)).toBe(true);
  expect(await bridge.valid(window, parts, { ...proof, by: "guest" })).toBe(false);
  expect(await bridge.valid(window, parts, { ...proof, kind: "approval" })).toBe(false);
  await expect(revise("held", ref("why"))).rejects.toThrow();
  await expect(write(tx => bridge.pin(tx, window, "wrong", false))).rejects.toThrow();
  f.auth.pinOwner = () => "different";
  await expect(write(tx => bridge.pin(tx, window, "hold", false))).rejects.toThrow();
  f.auth.pinOwner = pinOwner;
  checks = 0;
  f.auth.pin = () => ++checks === 1;
  await expect(write(tx => bridge.pin(tx, window, "hold", false))).rejects.toThrow();
  expect(checks).toBe(2);
  f.auth.pin = pin;
  await f.reopen();
  await expect(revise("held", ref("why"))).rejects.toThrow();
  expect(await write(tx => bridge.pin(tx, window, "hold", false))).toBe(true);
  await expect(revise("no reason")).rejects.toThrow();
  await expect(commitWindow(f.options, trusted, f.say(locked, "line"))).rejects.toThrow();
  const race = await Promise.allSettled(["sun", "fog"].map(v => revise(v, ref("why"))));
  expect(race.filter(r => r.status === "fulfilled")).toHaveLength(1);
  const amended = await f.head();
  expect(amended).not.toBe(locked);
  expect(await bridge.current(window)).toBe(false);
  expect(await bridge.valid(window, parts, proof)).toBe(true);
  const history = await pages.page(trusted, t.name, amended, "history", {});
  expect(history.items.at(-1)).toMatchObject({ version: 2, reasonRef: ref("why") });
  expect((await pages.page(trusted, t.name, locked, "history", {})).items).toHaveLength(2);
  expect(await bridge.value(parts[0]!)).toBe("abc🌗xyz");
  expect(await bridge.slice(parts[1]!, 0, 16)).toBe('{"a":true,"z":2}');
  await expect(bridge.value({ ...parts[0]!, digest: "changed" })).rejects.toThrow();
  f.state.visible = false;
  expect((await pages.page(trusted, t.name, locked, "history", {})).items).toHaveLength(1);
  await expect(bridge.value(parts[0]!)).rejects.toThrow();
  expect(await pages.range(trusted, parts[0]!, "text", { from: 0, to: 4 })).toMatchObject({ unavailable: "forbidden" });
});

test("aborted Pi writes publish nothing and torn immutable publication resumes without repeating files", async () => {
  const f = await stock(true);
  await expect(f.write(async tx => {
    await f.bridge.write(tx, "work", undefined, [{ key: "title", value: "lost", sources: [] }]);
    throw new Error("rollback");
  })).rejects.toThrow("rollback");
  expect(await f.pages.head(trusted, "former")).toMatchObject({ unavailable: "unknown" });
  await f.make();
  let writes = 0;
  const dest = { ...f.files, write: async (...args: Parameters<typeof f.files.write>) => {
    writes++;
    const result = await f.files.write(...args);
    if (writes === 1 || writes === 3) throw new Error("lost");
    return result;
  } };
  const publish = () => projectWindow(f.options, trusted, "former", dest);
  await expect(publish()).rejects.toThrow("lost");
  await f.reopen();
  await expect(publish()).rejects.toThrow("lost");
  expect((await publish()).revision.rev).toBe(await f.head());
  await publish();
  expect(writes).toBe(3);
});

test("memory seat seeks sparse rows and authenticates range, revision, reader, scope and cancellation", async () => {
  const f = await stock(false);
  const { window, parts } = await f.make();
  const { pages, t } = f;
  const first = await pages.page(trusted, "former", window.rev, "members", { limit: 1 });
  expect(first.items).toEqual([{ section: "members", who: "@gm", as: "owner" }]);
  expect(first.more).toBe(true);
  const next = { limit: 1, cursor: first.next };
  expect((await pages.page(trusted, "former", window.rev, "members", next)).items).toHaveLength(1);
  for (const s of [{ ...trusted, grant: ref("new") }, { ...trusted, generation: "later" }, { ...trusted, principal: "other" }]) {
    expect((await pages.page(s, "former", window.rev, "members", next)).unavailable).toBe("stale");
  }
  expect((await pages.page(trusted, "former", window.rev, "parts", next)).unavailable).toBe("stale");
  expect((await pages.page(trusted, "former", window.rev, "members", { ...next, cursor: first.next + "x" })).unavailable).toBe("stale");
  expect((await pages.page(trusted, "former", window.rev, "members", { ...next, at: "other" })).unavailable).toBe("stale");
  const part = parts[0]!;
  const range = { from: 0, to: 8, scan: 1 };
  const one = await pages.range(trusted, part, "text", range);
  expect(one).toMatchObject({ text: "abc🌗", next: 5 });
  const two = { ...range, from: one.next!, cursor: one.cursor };
  expect((await pages.range(trusted, part, "text", two)).text).toBe("xyz");
  expect((await pages.range(trusted, part, "text", { ...two, from: 2 })).unavailable).toBe("stale");
  expect(await pages.head({ ...trusted, path: { ...trusted.path, branch: "fork" } }, t.name)).toMatchObject({ unavailable: "unknown" });
  const controller = new AbortController();
  controller.abort();
  expect((await pages.page(trusted, t.name, window.rev, "parts", { signal: controller.signal })).unavailable).toBe("cancelled");
  let rev = window.rev;
  for (let i = 0; i < 128; i++) {
    const cmd = f.say(rev, "entry" + i);
    const saved = await commitWindow(f.options, trusted, cmd);
    if (i === 0) {
      expect(await commitWindow(f.options, trusted, cmd)).toMatchObject({ line: "l1", replay: true });
      await expect(commitWindow(f.options, trusted, { ...cmd, action: { ...cmd.action, name: "hall/map" } })).rejects.toThrow();
    }
    rev = saved.cut.ref.rev;
  }
  expect(f.state.settles).toBe(128);
  f.state.rows = 0;
  const page = await pages.page(trusted, t.name, rev, "speech", { agent: "other", scan: 3, after: "118" });
  expect(page).toMatchObject({ items: [], high: "128", through: "121", more: true });
  expect(f.state.rows).toBe(0);
  expect((await pages.page(trusted, t.name, rev, "speech", { scan: 3, after: "125" })).items).toHaveLength(3);
  expect(f.state.rows).toBe(6);
  expect((await pages.page(trusted, t.name, rev, "parts", { bytes: 1 })).unavailable).toBe("overloaded");
  f.state.writable = false;
  await expect(commitWindow(f.options, trusted, f.say(rev, "denied"))).rejects.toThrow();
  expect(await f.head()).toBe(rev);
});


test("a live window, aliases, nested calls and a bare edit all reach the same Pi head", async () => {
  const f = await stock(false);
  const { window, parts } = await f.make();
  const { trace } = windows(folder(), "t1", () => ["t1"]);
  const work = { assignment: "batch", attempt: "start" };
  const basis = { scope: trusted.path, reads: [], sources: [], contracts: [] };
  const admission: ToolAdmission = {
    scope: trusted, work, basis, invocation: "child", parent: "parent", op: "set", approvals: [], fences: [],
    intents: [{ op: "set", index: 0, actor: trusted.principal, target: f.t.id, kind: "write",
      argsDigest: hash("new"), origin: work, basis }],
  };
  f.options.authorize = async (_, __, cmd) => cmd.admission?.parent === "parent" && cmd.action.kind === "write" &&
    cmd.action.part === "title" && "text" in cmd.action.change && cmd.action.change.text === "new";
  f.options.artifact = async ({ tx }, t, cmd) => {
    if (cmd.action.kind !== "write" || !("text" in cmd.action.change)) throw new Error("invalid");
    const result = await f.bridge.write(tx, t.artifact!, window, [{ key: cmd.action.part, value: cmd.action.change.text, sources: [] }]);
    return result.window;
  };
  const shared = openWindows({ files: f.files, scope: base, places: async () => PLACES("t1"), trace, line: lineOf(() => ["t1"]),
    log: QUIET, track: () => {}, stock: {
      writer: f.options, reader: () => trusted, role: () => "owner", writes: async () => [f.t.name],
      ownsMember: async () => false, reply() { throw new Error("draft"); }, settled: async () => {},
      legacy: async () => { throw new Error("legacy"); },
      checkpoint: async (_, a) => a ? { scope: trusted, command: { op: a.op, index: 0, expected: window.rev, sources: [] } } : undefined,
    } });
  expect(ok(await shared.read(GM, "former")).parts[0]!.versions[0]!.text).toBe("abc🌗xyz");
  expect(await shared.write(GM, "former", "title", { text: "new" })).toMatchObject({ refused: "not_writer" });
  const words = async () => (key: string) => key;
  const writer = windowWriteTool({ words, notices: key => key, shared, text: undefined });
  const controls = windowTool({ words, shared, of: () => undefined, weights: () => ({ cached: 1, write: 1 }), text: undefined });
  const ctx: ToolCtx = { scope: base, admission, agent: GM, signal: new AbortController().signal,
    callId: "call", run: "run", onUpdate() {} };
  for (const key of ["make", "members", "lock"]) {
    expect((await controls.run({ [key]: { name: "former" } }, ctx)).error).toBe(true);
  }
  const request = { window: "former", part: "title", text: "new" };
  expect((await writer.run(request, { ...ctx, admission: undefined })).error).toBe(true);
  expect((await writer.run(request, { ...ctx, admission: { ...admission, parent: "other" } })).error).toBe(true);
  expect(await f.head()).toBe(window.rev);
  const limits = f.options.limits;
  let limited = false;
  f.options.limits = s => limited ? { ...limits(s), nodes: 1 } : limits(s);
  f.options.withAuthority = async (_, mode, run) => {
    limited = mode === "read";
    return run(f.auth);
  };
  const result = await writer.run(request, ctx);
  expect(result.error).not.toBe(true);
  expect(result.content).toEqual([{ type: "text", text: "shared_committed_unavailable" }]);
  expect(result.receipts?.[0]).toMatchObject({ state: "committed", op: "set" });
  limited = false;
  f.options.withAuthority = (_, mode, run) => run(mode === "read" ? { ...f.auth, allows: (t, right, row) =>
    !(row && "section" in row && row.section === "parts") && f.auth.allows(t, right, row) } : f.auth);
  expect(await writer.run(request, ctx)).toEqual(result);
  f.options.withAuthority = (_, __, run) => run(f.auth);
  expect((await writer.run(request, ctx)).receipts).toEqual(result.receipts);
  expect(f.state.settles).toBe(1);
  expect(await f.bridge.value(parts[0]!)).toBe("abc🌗xyz");
  expect(ok(await shared.read(GM, f.t.name)).parts[0]!.versions.map(v => v.text)).toEqual(["abc🌗xyz", "new"]);
  expect(await shared.since("former", 1)).toMatchObject([{ part: "title", text: "new" }]);
  expect(await shared.say(GM, "former", "hi")).toHaveProperty("refused");
  expect(await shared.reopen!(GM, "former")).toHaveProperty("refused");
  f.t.opening = "inspect";
  expect(ok(await shared.reopen!(GM, "former")).name).toBe(f.t.name);
  expect(f.state.settles).toBe(1);
  f.t.state = "legacy";
  delete f.t.artifact;
  expect(await shared.read(GM, "former")).toHaveProperty("refused");
});

test("a complete release carries the exact branch prefix with fresh membership and no later speech", async () => {
  const f = await stock(true);
  const { options: o, t, auth } = f;
  t.name = "play/bay";
  delete t.artifact;
  const cmd: Command = { index: 0, expected: null, op: "start", sources: [], action: { kind: "make", by: GM, name: t.name,
    made: { life: "turn", members: [{ who: "@guest", as: "reader" }], parts: [{ name: "tide", text: "high" }] } } };
  const first = await commitWindow(o, trusted, cmd);
  const saved = await commitWindow(o, trusted, f.say(first.cut.ref.rev, "early"));
  const mark = await access(o, trusted, "write", db =>
    windowCut(o, { scope: trusted, tx: db.tx!, seat: db.seat!, auth }, [t.name]));
  await commitWindow(o, trusted, f.say(saved.cut.ref.rev, "late"));
  const page = await f.pages.page(trusted, t.name, saved.cut.ref.rev, "parts", {});
  const parts = page.items.flatMap(row => row.section === "parts" ? [row.detail] : []);
  expect(mark).toEqual({ windows: [saved.cut.ref], parts });
  const fork = { ...trusted, turn: "t2", path: { ...trusted.path, branch: "fork", turn: "t2" } };
  const target: Target = { ...t, id: "new-room", membership: "other" };
  const branch: WindowAuthority = { ...auth, resolve: () => target,
    initial: () => ({ members: [{ who: "@gm", as: "owner" }], children: [] }) };
  const destination = { ...o, withAuthority: async <T>(_s: unknown, _m: unknown, run: (a: WindowAuthority) => Promise<T>) => run(branch) };
  const cut = { state: "complete" as const, completion: "done", scope: trusted.path, prepare: "one", lead: "gm",
    sessions: [], high: "2" as const, windows: [saved.cut.ref], parts };
  const carry = (selected: Ref[]) => access(destination, fork, "write", db =>
    carryShared(o, { seat: db.seat!, tx: db.tx!, scope: fork, auth: branch }, saved.cut.ref,
      { from: trusted, source: auth, options: { cut: { ...cut, parts: selected } }, op: "carry", index: 0,
        authorize: async () => true, settle: async () => true }));
  await expect(carry([])).rejects.toThrow();
  const result = await carry(parts);
  expect(await carry(parts)).toEqual(result);
  await f.reopen();
  const pages = windowPages(destination);
  expect((await pages.page(fork, t.name, result.rev, "speech", {})).items).toHaveLength(1);
  expect((await pages.page(fork, t.name, result.rev, "members", {})).items).toEqual([{ section: "members", who: "@gm", as: "owner" }]);
  expect((await pages.page(fork, t.name, saved.cut.ref.rev, "parts", {})).unavailable).toBe("stale");
  expect((await pages.range(fork, parts[0]!, "text", { from: 0, to: 4 })).unavailable).toBe("forbidden");
  expect(await carryTurnWindows(f.files, { ...base, turn: "t1" }, fork, { cut })).toMatchObject({ unavailable: "unknown" });
});

test("legacy whole reads survive without inventing a cut or widening a failed Pi read", async () => {
  const f = await stock(false);
  const files = folder();
  const { shared } = windows(files, "t1", () => ["t1"]);
  ok(await shared.make(GM, f.t.name, { life: "turn", parts: [{ name: "title", text: "past" }] }));
  f.t.state = "legacy";
  delete f.t.artifact;
  const read = windowReader({ stock: { options: f.options, scope: () => trusted },
    files: files.files, line: () => lineOf(() => ["t1"]), places: async () => PLACES("t1") });
  expect((await read(base, f.t.name))?.parts[0]?.versions[0]?.text).toBe("past");
  expect(await f.pages.head(trusted, f.t.name)).toEqual({ unavailable: "unknown" });
  f.t.state = "unknown";
  expect(await read(base, f.t.name)).toBeUndefined();
  expect(await read({ ...base, user: "other" }, f.t.name)).toBeUndefined();
});

test("membership, move, reopening and retirement cannot pass an independent pin or stale head", async () => {
  const f = await stock(false);
  const { window } = await f.make();
  const { options: o, bridge, t } = f;
  const members: Command = { op: "members", expected: window.rev, index: 0, sources: [],
    action: { kind: "members", by: GM, name: "former", change: { remove: ["@guest"] } } };
  const move: Command = { ...members, op: "rename", action: { kind: "move", by: GM, name: "former", to: "new" } };
  const reopen: Command = { ...members, op: "again", action: { kind: "reopen", by: GM, name: "former" } };
  const retire: Command = { ...members, op: "end", action: { kind: "retire", by: GM, name: "former" } };
  const cursor = (await f.pages.page(trusted, t.name, window.rev, "members", { limit: 1 })).next!;
  await f.write(tx => bridge.pin(tx, window, "hold", true));
  for (const cmd of [members, move, reopen, retire, f.say(window.rev, "say")]) {
    await expect(commitWindow(o, trusted, cmd)).rejects.toThrow();
  }
  await f.write(tx => bridge.pin(tx, window, "hold", false));
  const changed = await commitWindow(o, trusted, members);
  t.membership = changed.cut.membership;
  expect((await f.pages.page(trusted, t.name, window.rev, "members", { limit: 1, cursor })).unavailable).toBe("stale");
  await expect(commitWindow(o, trusted, reopen)).rejects.toThrow();
  const moved = await commitWindow(o, trusted, { ...move, expected: changed.cut.ref.rev });
  t.name = moved.cut.name;
  expect(await f.head()).toBe(moved.cut.ref.rev);
  const ended = await commitWindow(o, trusted, { ...retire, expected: moved.cut.ref.rev });
  await expect(commitWindow(o, trusted, { ...reopen, expected: ended.cut.ref.rev })).rejects.toThrow();
  expect(await f.pages.head(trusted, "former")).toMatchObject({ unavailable: "removed" });
});

test("a committed speech or lock keeps its private receipt when its view is unavailable", async () => {
  const f = await stock(true);
  const { options, t, state } = f;
  delete t.artifact;
  let expected: string | null = null;
  let speech = "say";
  const shared = sharedWindows({
    writer: options, reader: () => trusted, role: () => "owner", writes: async () => [t.name],
    legacy: async () => undefined, reply() { throw new Error("draft"); }, settled: async () => {},
    ownsMember: async () => false,
    checkpoint: async action => ({ scope: trusted,
      command: { op: action.kind === "say" ? speech : action.kind, index: 0, expected, sources: [] } }),
  });
  ok(await shared.make(GM, t.name, { life: "turn", members: [{ who: "@guest", as: "reader" }] }));
  expected = await f.head();
  const say = () => shared.say({ owner: true }, "former", "hello");
  state.admitted = false;
  expect(await say()).toEqual({ refused: "not_member", window: "former" });
  expect(await f.head()).toBe(expected);
  state.admitted = true;
  const active = options.withAuthority;
  options.withAuthority = (_, mode, run) => run(mode === "read" ? { ...f.auth, current: () => false } : f.auth);
  const withheld = await say();
  expect(withheld.receipt).toMatchObject({ op: "say", state: "committed" });
  expect(withheld).toEqual({ refused: "unavailable", window: "former", receipt: withheld.receipt, replay: false });
  options.withAuthority = active;
  await f.reopen();
  expect(await say()).toEqual({ ...withheld, replay: true });
  expected = await f.head();
  expect((await f.pages.page(trusted, t.name, expected, "speech", {})).items).toHaveLength(1);
  speech = "next";
  const delivered = await say();
  expect(delivered).toMatchObject({ line: "l2", replay: false, hear: ["gm"] });
  expect(await say()).toEqual({ refused: "unavailable", window: "former", receipt: delivered.receipt, replay: true });
  expected = await f.head();
  const controls = windowTool({ shared, of: () => undefined, weights: () => ({ cached: 1, write: 1 }),
    words: async () => key => key, text: undefined });
  const ctx: ToolCtx = { scope: base, agent: GM, signal: new AbortController().signal, callId: "call", run: "run", onUpdate() {} };
  options.withAuthority = async (_, mode, run) => {
    if (mode === "read") throw new Error("closed");
    return run(f.auth);
  };
  const result = await controls.run({ lock: { name: "former" } }, ctx);
  expect(result.error).toBeUndefined();
  expect(result.receipts?.[0]).toMatchObject({ state: "committed", op: "lock" });
  expect(result.data).toEqual({ lines: [{ line: "shared_committed_unavailable", fields: { window: "former" } }] });
  options.withAuthority = active;
  expect(await shared.lock(GM, "former")).toMatchObject({ replay: true, receipt: result.receipts![0] });
  expect(state.settles).toBe(4);
});

test("UTF-16 continuations fit a single pair and resume the immutable part across later boundaries", async () => {
  const f = await stock(true);
  const limits = f.options.limits;
  f.options.limits = s => ({ ...limits(s), chunk: 3 });
  const value = "🌗\nAB🌕CD🌘";
  const saved = await f.write(tx => f.bridge.write(tx, "work", undefined, [{ key: "title", value, sources: [] }]));
  const part = saved.parts[0]!;
  const q = { to: value.length, scan: 1 };
  const first = await f.pages.range(trusted, part, "text", { ...q, from: 0 });
  expect(first).toMatchObject({ next: 3, text: "🌗\n" });
  const budget = bytes({ ...first, next: 2, to: 2, text: "🌗" });
  const small = await f.pages.range(trusted, part, "text", { ...q, from: 0, bytes: budget });
  expect(small).toMatchObject({ next: 2, text: "🌗" });
  expect(bytes(small)).toBe(budget);
  expect((await f.pages.range(trusted, part, "text", { ...q, from: 2, bytes: budget, cursor: small.cursor })).text).toBe("\n");
  expect((await f.pages.range(trusted, part, "text", { ...q, from: 0, bytes: budget - 1 })).unavailable).toBe("overloaded");
  const later = await f.write(tx => f.bridge.write(tx, "work", saved.window, [{ key: "title", value: "new", sources: [] }]));
  await f.reopen();
  const resume = { ...q, from: first.next!, cursor: first.cursor };
  expect((await f.pages.range(trusted, later.parts[0]!, "text", resume)).unavailable).toBe("stale");
  const second = await f.pages.range(trusted, part, "text", resume);
  expect(second).toMatchObject({ next: 7, text: "AB🌕" });
  const third = await f.pages.range(trusted, part, "text", { ...q, from: second.next!, cursor: second.cursor });
  expect(third).toMatchObject({ next: 9, text: "CD" });
  const last = await f.pages.range(trusted, part, "text", { ...q, from: third.next!, cursor: third.cursor });
  expect(last.next).toBeUndefined();
  expect([first, second, third, last].map(p => p.text).join("")).toBe(value);
  expect((await f.pages.range(trusted, part, "text", { from: 0, to: 1 })).unavailable).toBe("stale");
  expect((await f.pages.range(trusted, part, "text", { from: 6, to: 9 })).unavailable).toBe("stale");
});
