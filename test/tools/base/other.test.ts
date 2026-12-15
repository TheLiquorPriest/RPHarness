// `skill_load` and `suggest` over the folder host's seed: a skill's text by its name, and a
// suggestion handed to the host for the user while nothing it names is changed.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { ctxOf } from "../search/support";
import type { AgentRef, Suggestion, TurnEvents } from "../../../src/contract";
import { type Bench, bench, type Extra, LEAD, SCOPE, textOf } from "./support";

const SKILL_BODY = "Fixture skill: the tide turns twice a day; count six hours from high water to low.";

/** An agent whose files say how the skill stands before it, run by run: off in its general run, when as a job's first agent, in brief as a helper. */
const WATCHER: AgentRef = { id: "tidewatcher-1", definition: "tidewatcher" };
const WATCHER_SKILLS = ["skills:", '  "*": "when"', '  tide-tables: "off"', "as:", "  job:", "    skills:", '      "*": "off"', '      tide-tables: "when"', "  helper:", "    skills:", '      tide-tables: "brief"', ""].join("\n");

let b: Bench;
beforeAll(async () => {
  b = await bench({
    ".skills/tide-tables/SKILL.md": `---\nname: tide-tables\ndescription: How the tides of Vell are reckoned.\n---\n${SKILL_BODY}\n`,
    ".agents/tidewatcher/agent.yml": 'description: "Watches the tides."\n',
    ".agents/tidewatcher/skills.yml": WATCHER_SKILLS,
  });
});
afterAll(() => b.close());

/** The host's environment with a record of the suggestions it is handed. */
function host(): { extra: Extra; handed: { agent: AgentRef; suggestion: Suggestion }[] } {
  const handed: { agent: AgentRef; suggestion: Suggestion }[] = [];
  const events: TurnEvents = {
    ...b.host.events,
    suggestion: async (scope, agent, suggestion) => {
      handed.push({ agent, suggestion });
      return b.host.events.suggestion(scope, agent, suggestion);
    },
  };
  return { extra: { env: { ...b.host, events } }, handed };
}

describe("skill_load", () => {
  test("gives a skill's whole text by its name", async () => {
    const result = await b.call("skill_load", { name: "tide-tables" });

    expect(result.error).toBeUndefined();
    expect(textOf(result).trim()).toBe(SKILL_BODY);
  });

  test("a name no skill has is said, not thrown", async () => {
    const result = await b.call("skill_load", { name: "star-charts" });

    expect(result.error).toBe(true);
    expect(textOf(result)).toContain("star-charts");
  });

  test("a skill that is off for the agent that asks, as its files say for the run it was made for, is not given it, in the tool answers' own line; one that is when is given it by its name", async () => {
    const off = await b.call("skill_load", { name: "tide-tables" }, { agent: WATCHER });
    expect(off.error).toBe(true);
    expect(textOf(off)).toBe("skill_load did nothing: the skill tide-tables is off for you, so its text is not given.");

    const when = await b.call("skill_load", { name: "tide-tables" }, { agent: WATCHER, extra: { runOf: () => ({ ways: ["job"] }) } });
    expect(textOf(when).trim()).toBe(SKILL_BODY);
    // Another agent's files are not this one's.
    const other = await b.call("skill_load", { name: "tide-tables" });
    expect(textOf(other).trim()).toBe(SKILL_BODY);
  });

  test("a skill in brief for the agent that asks is given whole, as a listed one is", async () => {
    const brief = await b.call("skill_load", { name: "tide-tables" }, { agent: WATCHER, extra: { runOf: () => ({ ways: ["helper"] }) } });

    expect(brief.error).toBeUndefined();
    expect(textOf(brief).trim()).toBe(SKILL_BODY);
  });
});

describe("suggest", () => {
  test("a suggestion for a file is handed to the host with its text, its reason and who made it, and the file is left as it was", async () => {
    const before = await b.host.files.read(SCOPE, "WORLD.md");
    const { extra, handed } = host();

    const result = await b.call("suggest", { file: "WORLD.md", text: "The harbor freezes solid in deep winter.", reason: "The story has moved into winter." }, { extra });

    expect(result.error).toBeUndefined();
    expect(handed).toEqual([{ agent: LEAD, suggestion: { target: { file: "WORLD.md" }, text: "The harbor freezes solid in deep winter.", reason: "The story has moved into winter." } }]);
    expect(await b.host.files.read(SCOPE, "WORLD.md")).toEqual(before);
  });

  test("a suggestion for a lore entry names the entry; one for an entry the lore does not have is said and not handed on", async () => {
    const { extra, handed } = host();

    await b.call("suggest", { lore: "e-101", text: "Its lamp now burns rapeseed oil.", reason: "The whale oil ran out." }, { extra });
    const missing = await b.call("suggest", { lore: "e-999", text: "A new bell.", reason: "Turn 3 named it." }, { extra });

    expect(handed.map((h) => h.suggestion.target)).toEqual([{ lore: "e-101" }]);
    expect(missing.error).toBe(true);
    expect(textOf(missing)).toContain("e-999");
  });

  test("a suggestion for new lore is handed on as such", async () => {
    const { extra, handed } = host();

    await b.call("suggest", { new_lore: true, text: "The Gannet Stair: steps cut in the cliff below the lighthouse.", reason: "Tamsin climbed them." }, { extra });

    expect(handed.map((h) => h.suggestion.target)).toEqual([{ newLore: true }]);
  });

  test("a suggestion that names no target, or more than one, is said and not handed on", async () => {
    const { extra, handed } = host();

    const none = await b.call("suggest", { text: "Something.", reason: "Because." }, { extra });
    const two = await b.call("suggest", { file: "WORLD.md", lore: "e-101", text: "Something.", reason: "Because." }, { extra });

    expect([none.error, two.error]).toEqual([true, true]);
    expect(handed).toEqual([]);
  });

  test("a file is named as the agents' view has it; a path that leaves the view is said, in the tool answers' words, and not handed on", async () => {
    const { extra, handed } = host();
    const notices = await b.guidance.part("tool-notices");

    const tidied = await b.call("suggest", { file: "notes/../WORLD.md", text: "The harbor freezes.", reason: "Winter." }, { extra });
    const outside = await b.call("suggest", { file: "../other-chat/WORLD.md", text: "The harbor freezes.", reason: "Winter." }, { extra });

    expect(tidied.error).toBeUndefined();
    expect(outside.error).toBe(true);
    const writable = (await b.host.files.places(SCOPE)).writable;
    expect(textOf(outside)).toBe(notices?.format === "lines" ? (notices.line("refused_outside", { path: "../other-chat/WORLD.md", writable }) ?? "") : "no tool answers' file");
    expect(handed.map((h) => h.suggestion.target)).toEqual([{ file: "WORLD.md" }]);
  });
});

test("a refused, mismatched or cancelled lore check never files a suggestion", async () => {
  const { extra, handed } = host();
  const stop = new AbortController();
  const ctx = { ...ctxOf(), signal: stop.signal };
  let calls = 0;
  const env = extra.env!;
  const tool = b.tools({ env: { ...env, lore: { ...env.lore, async read(scope, ids, reader, signal) {
    expect(signal).toBe(ctx.signal);
    calls++;
    if (calls === 1) throw Object.assign(new Error("private-detail"), { name: "ReadRefused", reason: "timeout" });
    if (calls === 2) return env.lore.read(scope, ["w-7"], reader);
    stop.abort();
    return env.lore.read(scope, ids, reader);
  } } } }).find((t) => t.name === "suggest")!;
  const args = { lore: "e-101", text: "Lamp", reason: "Oil" };
  expect(textOf(await tool.run(args, ctx))).toContain("timeout");
  expect(textOf(await tool.run(args, ctx))).toContain("unavailable");
  await expect(tool.run(args, ctx)).rejects.toMatchObject({ name: "AbortError" });
  expect(calls).toBe(3);
  expect(handed).toEqual([]);
});

test("a stale lore passage cannot file a suggestion or reveal the current passage", async () => {
  const { extra, handed } = host();
  const result = await b.call("suggest", { lore: "e-101", text: "Oil", was: "old-private-passage", reason: "Lamp" }, { extra });
  expect(result.error).toBe(true);
  expect(textOf(result)).toContain("stale");
  expect(handed).toEqual([]);
});

test("a failed filing is sanitized and never retried as a read", async () => {
  const { extra } = host();
  let attempts = 0;
  extra.env!.events.suggestion = async () => { attempts++; throw new Error("private-detail"); };
  const result = await b.call("suggest", { lore: "e-101", text: "Oil", reason: "Lamp" }, { extra });
  expect(attempts).toBe(1);
  expect(result.error).toBe(true);
  expect(textOf(result)).not.toContain("private-detail");
  expect(textOf(result)).not.toContain("unavailable");
});
