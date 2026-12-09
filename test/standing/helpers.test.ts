// A standing session's piece of work starts helpers whoever woke it, and whether or not the one who
// woke it waits (the patch's design, 4.01 section 2.2; its means, section 1.3): the lead says to the
// GM, which stands, and the GM's piece calls `delegate`, or `task` with two pieces; each helper starts
// and its answer reaches the GM. Where the lead waits on the GM this works today. Where it does not
// wait, the piece is begun inside the durable invocation of the lead's `say`, which ends with that
// call, so what the piece starts after is refused. Every name and text is invented.
import { expect, test } from "bun:test";
import type { RecordedRequest } from "../../src/testing/rig";
import { request, stage } from "../harness/support";
import { all, ended, whose } from "./support";

const CHIEF = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [say, listen]\n---\nFixture chief: you run the turn.\n";
const GM = "---\nname: gm\ndescription: Fixture ruler of tables.\nmodel: default\nstanding: true\ntools: [delegate, task]\n---\nFixture GM: rule on what you are asked.\n";
const SCRIBE = "---\nname: scribe\ndescription: Fixture reader of tables.\nmodel: default\ntools: []\n---\nFixture scribe: read what you are handed.\n";

/**
 * A turn whose lead says to the GM, waiting on it or not (and then listening for it), and whose GM
 * starts helpers by `helper`: one scribe, or two by `task`, each reading one thing. The GM's requests
 * are kept, in order.
 */
async function played(helper: "delegate" | "task", waits: boolean) {
  const gm: RecordedRequest[] = [];
  let chief = 0;
  const s = await stage({
    durable: true,
    files: { ".agents/chief.md": CHIEF, ".agents/gm.md": GM, ".agents/scribe.md": SCRIBE },
    answers: Array(16).fill((r: RecordedRequest) => {
      const system = whose(r);
      if (system.includes("Fixture scribe")) return { pieces: [{ text: all(r).includes("the door") ? "Fixture scribe: the door is oak." : "Fixture scribe: the table is set." }] };
      if (system.includes("Fixture GM")) {
        gm.push(r);
        if (gm.length > 1) return { pieces: [{ text: "Fixture ruling: done." }] };
        if (helper === "delegate") return { pieces: [{ call: "delegate", args: { agent: "scribe", brief: "Fixture brief: read the table." }, id: "h-1" }] };
        return { pieces: [{ call: "task", args: { agent: "scribe", pieces: [{ brief: "Fixture brief: read the table." }, { brief: "Fixture brief: read the door." }] }, id: "h-1" }] };
      }
      chief += 1;
      if (chief === 1) return { pieces: [{ call: "say", args: { to: "@gm", text: "Fixture words: rule on the jump.", ...(waits ? { wait: true } : {}) }, id: "s-1" }] };
      if (chief === 2 && !waits) return { pieces: [{ call: "listen", args: { until: ["@gm"] }, id: "l-1" }] };
      return { pieces: [{ text: "<reply>Fixture reply.</reply>" }] };
    }),
  });
  await s.turn(request("t1", { lead: "chief" }));
  return { s, gm };
}

/** The GM's delegate started its scribe, which answered, and the GM was given the answer. */
async function delegated(waits: boolean) {
  const { s, gm } = await played("delegate", waits);
  const [call] = ended(s, "delegate");
  expect(call?.error).toBeUndefined();
  expect(call?.text).toContain("Fixture scribe: the table is set.");
  expect(s.trace.of("agent_started").filter((record) => record.event.definition === "scribe")).toHaveLength(1);
  expect(gm).toHaveLength(2);
  expect(all(gm[1]!)).toContain("Fixture scribe: the table is set.");
}

/** The GM's task made both its pieces (a piece that could not be made is logged with its cause), each answered, and the GM was given both answers. */
async function tasked(waits: boolean) {
  const { s, gm } = await played("task", waits);
  expect(s.logged.flatMap((line) => (line.level === "warn" ? [line.fields?.["error"]] : []))).toEqual([]);
  expect(s.trace.of("agent_started").filter((record) => record.event.definition === "scribe")).toHaveLength(2);
  const [call] = ended(s, "task");
  expect(call?.error).toBeUndefined();
  expect(call?.text).toContain("Fixture scribe: the table is set.");
  expect(call?.text).toContain("Fixture scribe: the door is oak.");
  expect(gm).toHaveLength(2);
  expect(all(gm[1]!)).toContain("Fixture scribe: the table is set.");
  expect(all(gm[1]!)).toContain("Fixture scribe: the door is oak.");
}

test("a standing session's piece woken by a say that waits starts its helper by delegate, and the helper's answer reaches the session", () => delegated(true));

test("a standing session's piece woken by a say that waits starts both its helpers by task, and their answers reach the session", () => tasked(true));

test("a standing session's piece woken by a say that did not wait starts its helper by delegate, and the helper's answer reaches the session", () => delegated(false));

test("a standing session's piece woken by a say that did not wait starts both its helpers by task, and their answers reach the session", () => tasked(false));

// A fork of the GM at work: it holds the GM's work up to the call that asked for it, makes its own
// call, and its answer reaches the GM. A fork that took its caller's own loop waited on the call
// that started it, and the turn never ended.
test("a standing session's piece that asks for a fork by task gets a fork that makes its call, and its answer reaches the session", async () => {
  const gm: RecordedRequest[] = [];
  const fork: RecordedRequest[] = [];
  let chief = 0;
  const s = await stage({
    durable: true,
    files: { ".agents/chief.md": CHIEF, ".agents/gm.md": GM },
    answers: Array(8).fill((r: RecordedRequest) => {
      if (whose(r).includes("Fixture GM")) {
        // The fork's own requests carry its brief; the GM's do not.
        if (all(r).includes("Fixture brief: weigh the jump.") && !all(r).includes("Fixture fork: the jump is short.")) {
          fork.push(r);
          return { pieces: [{ text: "Fixture fork: the jump is short." }] };
        }
        gm.push(r);
        if (gm.length === 1) return { pieces: [{ call: "task", args: { pieces: [{ brief: "Fixture brief: weigh the jump.", fork: true }] }, id: "h-1" }] };
        return { pieces: [{ text: "Fixture ruling: done." }] };
      }
      chief += 1;
      if (chief === 1) return { pieces: [{ call: "say", args: { to: "@gm", text: "Fixture words: rule on the jump.", wait: true }, id: "s-1" }] };
      return { pieces: [{ text: "<reply>Fixture reply.</reply>" }] };
    }),
  });
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  expect(fork).toHaveLength(1);
  const [call] = ended(s, "task");
  expect(call?.error).toBeUndefined();
  expect(call?.text).toContain("Fixture fork: the jump is short.");
  expect(gm).toHaveLength(2);
  expect(all(gm[1]!)).toContain("Fixture fork: the jump is short.");
});
