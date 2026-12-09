// The scenes the fixtures of `context-earlier/` were written by (`make-context-earlier.ts`), on the
// line before an agent's context moved onto Pi's (4.88), and the words of them a test that goes on
// from one finds again. Each leaves what that line kept of an agent's context: the record of its
// work (`rph.view`), a message given and no request took (`rph.queued`), a kept window's file and its
// point's copy, and a standing session's kept window (`rph.stretch-window`, `rph.window-text`).
// Every text is invented.
import type { RunScope } from "../../../src/contract";
import type { Answer } from "../../../src/testing/rig";
import { CHAT, USER } from "../../harness/support";

/** What a scene's folder is named by. */
export type Scene = "job" | "talk" | "standing" | "halted";

export const SCENES: readonly Scene[] = ["job", "talk", "standing", "halted"];

const PLACE = "chats/wren-hale/lighthouse/persistent-workspace/";

/** What the agents read and let go of. */
export const LOG = `Fixture log: ${"the lamp was lit at dusk and trimmed at midnight; ".repeat(30)}`.trim();

const KEEPER = "---\nname: keeper\ndescription: Fixture keeper of the light.\nmodel: default\ntools: [window, file_read]\n---\nFixture keeper: you keep the lighthouse's log and answer between <reply> and </reply>.\n";
const TALKER = "---\nname: talker\ndescription: Fixture keeper the user talks with.\nmodel: default\ntools: [lamp_check]\n---\nFixture talker: you look after the lamp.\n";
const CHIEF = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [say]\n---\nFixture chief: you run the turn.\n";
const GM = "---\nname: gm\ndescription: Fixture keeper of the harbour's log.\nmodel: default\nstanding: true\ntools: [window, file_read]\n---\nFixture GM: rule on what you are asked.\n";

/** Every scene's files, by their path under the agents' tree. */
export const SCENE_FILES: Record<string, string> = {
  ".agents/keeper.md": KEEPER,
  ".agents/talker.md": TALKER,
  ".agents/chief.md": CHIEF,
  ".agents/gm.md": GM,
  [`${PLACE}log.md`]: `${LOG}\n`,
};

/** No wait between tries, and no plain try again of a refusal, so one refusal ends a run. */
export const SCENE_CONFIG = "calls:\n  retryWaitSeconds: 0\n  refusalRetries: 0\n";

/** The thread of the talk scene. */
export const THREAD: RunScope = { user: USER, chat: CHAT, session: "talk-1" };

/** The talk scene's messages: the first, which its run was cut in; the second, given while it worked and taken by no request; the one this build sends next. */
export const TALK = { first: "Fixture: is the lamp lit?", given: "Fixture: and ring the fog bell too.", next: "Fixture: and now?" };

/** The job scene's brief. */
export const JOB_BRIEF = "Fixture: read the log and say when the lamp was lit.";

const read = (id: string): Answer => ({ pieces: [{ call: "file_read", args: { path: "persistent-workspace/log.md" }, id }] });
const letGo = (id: string, name: string): Answer => ({ pieces: [{ call: "window", args: { let_go: [{ name }] }, id }] });

/** A refusal under the provider's policy, in invented words. */
export const REFUSED: Answer = { pieces: [], end: { error: "This request was blocked as it seems to violate the provider's Terms of Service. Fixture words.", stop: "refusal" } };

/** The answers each scene was written with, up to where it was left (the last of a killed scene's is held for good by the maker). */
export const SCENE_ANSWERS: Record<Scene, Answer[]> = {
  // A job's agent reads, lets the answer go, and is cut off in its next request.
  job: [read("j-1"), letGo("j-2", "call:j-1")],
  // A talk's run is cut off in a tool call, after a second message was given to it.
  talk: [{ pieces: [{ call: "lamp_check", args: {}, id: "l-1" }] }],
  // Two turns: the chief says to the GM, which stands; its first stretch reads and lets the answer go, its second answers.
  standing: [
    { pieces: [{ call: "say", args: { to: "@gm", text: "Fixture words 1: is the log kept?", wait: true }, id: "s-1" }] },
    read("g-1"),
    letGo("g-2", "call:g-1"),
    { pieces: [{ text: "Fixture ruling 1: the log is kept." }] },
    { pieces: [{ text: "<reply>Fixture reply 1.</reply>" }] },
    { pieces: [{ call: "say", args: { to: "@gm", text: "Fixture words 2: and the bell?", wait: true }, id: "s-2" }] },
    { pieces: [{ text: "Fixture ruling 2: the bell is rung." }] },
    { pieces: [{ text: "<reply>Fixture reply 2.</reply>" }] },
  ],
  // A lead reads, lets the answer go, and is refused: the turn ends failed, to be gone on with.
  halted: [read("h-1"), letGo("h-2", "call:h-1"), REFUSED],
};
