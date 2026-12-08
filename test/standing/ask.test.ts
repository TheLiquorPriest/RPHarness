// `ask_author` from a standing session is carried out by the asker's own piece of work, which knows
// who is in charge of it (the patch's design, 4.01 section 2.1; its means, section 1.4): a person woken
// at a table through a window by the GM's piece asks the window's owner, the GM, and no other member
// hears it; a person the lead woke directly and waits on asks the lead. The one asked hears the
// question as its wait on the asker ends early, answers with `say` to the asker's own session, and
// that answer is what `ask_author` answers. It is never answered that there is nobody to ask. Today
// the call is carried out by the turn's own team, which finds the asker none of its agents and gives
// it the answer meant for a run's first agent. Every name and text is invented.
import { expect, test } from "bun:test";
import type { NamesPort } from "../../src/contract";
import type { RecordedRequest } from "../../src/testing/rig";
import { request, stage } from "../harness/support";
import { all, ended, nobodyToAsk, whose } from "./support";

const CHIEF = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [say, listen]\n---\nFixture chief: you run the turn.\n";
const GM = "---\nname: gm\ndescription: Fixture ruler of tables.\nmodel: default\nstanding: true\ntools: [say, window]\n---\nFixture GM: rule on what you are asked.\n";
const PERSON = "---\nname: character\ndescription: Fixture person.\nmodel: default\nstanding: true\ntools: [ask_author]\n---\nFixture person: you are {{plays}}.\n";

/** The host's cast: Mara (kc-1) and Tam (kc-2), found by id or name; anyone else is nobody. */
const NAMES: NamesPort = {
  agent: () => ({}),
  played: async (_scope, plays) => {
    if (plays === "Mara" || plays === "kc-1") return { id: "kc-1", name: "Mara" };
    if (plays === "Tam" || plays === "kc-2") return { id: "kc-2", name: "Tam" };
    return undefined;
  },
};

const QUESTION = "Fixture question: who is at the gate?";
const ANSWER = "Fixture answer: the smith is at the gate.";

/** Whose request each is, by its definition's words: the lead's, the GM's, Mara's or Tam's. */
type Whom = "chief" | "gm" | "mara" | "tam";

function who(r: RecordedRequest): Whom {
  const system = whose(r);
  if (system.includes("Fixture GM")) return "gm";
  if (system.includes("Fixture person")) return system.includes("Tam") ? "tam" : "mara";
  return "chief";
}

test.failing("a person woken at a table through a window by the GM's piece asks the window's owner alone, and the owner's answer, said to the person's own session, is what ask_author answers (fails today: the asker is told there is no one above it to ask)", async () => {
  const asked: Record<Whom, RecordedRequest[]> = { chief: [], gm: [], mara: [], tam: [] };
  const s = await stage({
    files: { ".agents/chief.md": CHIEF, ".agents/gm.md": GM, ".agents/character.md": PERSON },
    names: NAMES,
    answers: Array(24).fill((r: RecordedRequest) => {
      const whom = who(r);
      asked[whom].push(r);
      const n = asked[whom].length;
      if (whom === "mara") return n === 1 ? { pieces: [{ call: "ask_author", args: { question: QUESTION, searched: "Fixture: nothing yet." }, id: "q-1" }] } : { pieces: [{ text: "Fixture Mara: I open the gate." }] };
      if (whom === "tam") return { pieces: [{ text: "Fixture Tam: I keep watch." }] };
      if (whom === "gm") {
        if (n === 1) return { pieces: [{ call: "window", args: { make: { name: "campfire", life: "turn", members: [{ who: "@character:Mara", as: "writer" }, { who: "@character:Tam", as: "writer" }] } }, id: "w-1" }] };
        if (n === 2) return { pieces: [{ call: "say", args: { to: "campfire", text: "Fixture round: the gate creaks.", wait: true, wake: true }, id: "s-2" }] };
        if (n === 3) return { pieces: [{ call: "say", args: { to: "@character:Mara", text: ANSWER, wait: true }, id: "s-3" }] };
        return { pieces: [{ text: "Fixture ruling: done." }] };
      }
      return asked.chief.length === 1 ? { pieces: [{ call: "say", args: { to: "@gm", text: "Fixture words: run the table.", wait: true }, id: "s-1" }] } : { pieces: [{ text: "<reply>Fixture reply.</reply>" }] };
    }),
  });

  await s.turn(request("t1", { lead: "chief" }));

  const asks = ended(s, "ask_author");
  const nobody = await nobodyToAsk();
  if (nobody !== undefined) expect(asks.map((one) => one.text)).not.toContain(nobody);
  expect(asked.gm.some((r) => all(r).includes(QUESTION))).toBe(true);
  expect(asked.tam.some((r) => all(r).includes(QUESTION))).toBe(false);
  expect(asks).toHaveLength(1);
  expect(asks[0]).toMatchObject({ definition: "character", error: undefined });
  expect(asks[0]!.text).toContain(ANSWER);
  expect(asked.tam.some((r) => all(r).includes(ANSWER))).toBe(false);
});

test.failing("a person the lead woke directly and waits on asks the lead, and the lead's answer, said to the person's own session, is what ask_author answers (fails today: the asker is told there is no one above it to ask)", async () => {
  const asked: Record<Whom, RecordedRequest[]> = { chief: [], gm: [], mara: [], tam: [] };
  const s = await stage({
    files: { ".agents/chief.md": CHIEF, ".agents/character.md": PERSON },
    names: NAMES,
    answers: Array(16).fill((r: RecordedRequest) => {
      const whom = who(r);
      asked[whom].push(r);
      const n = asked[whom].length;
      if (whom === "mara") return n === 1 ? { pieces: [{ call: "ask_author", args: { question: QUESTION, searched: "Fixture: nothing yet." }, id: "q-1" }] } : { pieces: [{ text: "Fixture Mara: I open the gate." }] };
      if (n === 1) return { pieces: [{ call: "say", args: { to: "@character:Mara", text: "Fixture words: the gate creaks.", wait: true }, id: "s-1" }] };
      if (n === 2) return { pieces: [{ call: "say", args: { to: "@character:Mara", text: ANSWER, wait: true }, id: "s-2" }] };
      return { pieces: [{ text: "<reply>Fixture reply.</reply>" }] };
    }),
  });

  await s.turn(request("t1", { lead: "chief" }));

  const asks = ended(s, "ask_author");
  const nobody = await nobodyToAsk();
  if (nobody !== undefined) expect(asks.map((one) => one.text)).not.toContain(nobody);
  expect(asked.chief.some((r) => all(r).includes(QUESTION))).toBe(true);
  expect(asks).toHaveLength(1);
  expect(asks[0]).toMatchObject({ definition: "character", error: undefined });
  expect(asks[0]!.text).toContain(ANSWER);
});
