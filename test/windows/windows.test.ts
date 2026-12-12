// Shared windows (release 1.2.2's design, section 6), over a folder in memory: a turn's window with
// its parts and their versions, a lock and the owner's amendment of it, members added and removed, and
// its conversation, whose words go to its owner and writers and never to a reader; a scene's window
// read as two lines stand; a window laid out for a member and for nobody else; a window read whole by
// a host, every version whole; the turn's reply draft as the window `reply`; a window a call or a host
// names by a name that moved; and a window kept before a name moved, whose members written by the old
// name are the new one. Every text is invented.
import { expect, test } from "bun:test";
import type { AgentRef, SharedWindowView } from "../../src/contract";
import { movesOf } from "../../src/files/moved";
import { ReplyDraft } from "../../src/reply/draft";
import { carryTurnWindows, openWindows, windowReader } from "../../src/windows";
import { RunTrace } from "../../src/loop";
import { FakeClock, TraceRecorder } from "../loop/support";
import type { WindowAnswer } from "../../src/windows/api";
import { AUTHOR, folder, GM, lineOf, MARA, PLACES, ROOK, SCOUT, SESSION, windows } from "./support";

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
