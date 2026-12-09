// The turn the fixture databases of `pi-schema-<version>/` were written by (`make-pi-schema.ts`),
// and the words of it a test that opens one finds again. Every text is invented.
import type { Answer } from "../../../src/testing/rig";

const CHIEF = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [delegate, agent_message]\ngiven: [prompt:*]\n---\nFixture chief: you run the turn.\n";
const GM = "---\nname: gm\ndescription: Fixture GM.\nmodel: default\ntools: [ask_author]\n---\nFixture GM: rule on what you are asked.\n";

/** The definitions the turn ran with, by their path under the agents' tree. */
export const FIXTURE_FILES: Record<string, string> = { ".agents/chief.md": CHIEF, ".agents/gm.md": GM };

/** What the sub-agent said in the fixture's turn. */
export const FIXTURE_RULING = "At twenty feet the jump fails.";

/** The fixture turn's reply. */
export const FIXTURE_REPLY = "She falls short of the far ledge.";

/** Every model call's answer of the fixture's turn, in order. */
export const FIXTURE_ANSWERS: Answer[] = [
  { pieces: [{ call: "delegate", args: { agent: "gm", brief: "Rule on the jump to the far ledge." }, id: "d-1" }] },
  { pieces: [{ text: "Measuring." }, { call: "ask_author", args: { question: "How wide is the gap?", searched: "the scene notes" }, id: "a-1" }] },
  { pieces: [{ call: "agent_message", args: { agent: "gm-1", message: "Twenty feet." }, id: "m-1" }] },
  { pieces: [{ text: FIXTURE_RULING }] },
  { pieces: [{ text: `<reply>${FIXTURE_REPLY}</reply>` }] },
];
