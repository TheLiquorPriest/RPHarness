// A definition kept as a folder (`4.01-definitions.md`, sections 2, 2.1, 3.1, 3.3, 7 and 8.2): found
// two deep at each level, its YAML files read with the keys of section 2.1, each key resolved for one
// run by the one order (the section, the closest entry, the level, the folder), `~` as section 3.1's
// table has it, its prompt in parts that each stand alone in the stack, a whole file of its name read
// in the place of every folder of ours, and names that moved read as the new ones. The agents, the
// skills, the connections and every line of the files here are invented.

import { afterEach, describe, expect, test } from "bun:test";
import type { DefinitionKeySource, Moved } from "../../src/contract/index";
import type { RunAs } from "../../src/files/api";
import { changes, loadGuidance, mayStart, maySpeak, permittedNames } from "../../src/files/index";
import { openingOf } from "../../src/harness/opening";
import { readSettings } from "../../src/harness/settings/index";
import { namedToolsProblems } from "../../src/tools/registry";
import { toolState } from "../../src/tools/search/index";
import type { Bench } from "./support";
import { bench, scope } from "./support";

const AGENT = 'description: "Keeps the lamp of the point."\n';
const skill = (name: string, description: string) => `---\nname: ${name}\ndescription: ${description}\n---\nWhat the skill says.\n`;
const quiet = (): void => {};
const LOG = { debug: quiet, info: quiet, warn: quiet, error: quiet };

let b: Bench | undefined;
afterEach(async () => {
  await b?.close();
  b = undefined;
});

/** The folder host's files with the host's table of names that moved. */
function moving(b: Bench, table: Moved) {
  return { ...b.host.files, moved: async () => table };
}

/** A problem as a test reads it: its file, its line and its words. */
function said(problems: readonly { path: string; line?: number; message: string }[], under: string): [string, number | undefined, string][] {
  return problems.filter((one) => one.path.startsWith(under)).map((one): [string, number | undefined, string] => [one.path, one.line, one.message]);
}

describe("found", () => {
  test("an agent is its agent.yml, its identity.md or its system-prompt.md at some level, or a whole file; other markdown alone makes none and is passed over, keys alone are said, and a folder for many agents holds YAML alone", async () => {
    b = await bench({
      shipped: { ".agents/keeper/agent.yml": AGENT, ".agents/lamp/system-prompt.md": "Keep the lamp lit.\n", ".agents/ferryman.md": "---\nname: ferryman\ndescription: Rows the ferry across.\ntools: []\nreads: []\n---\nThe ferryman.\n" },
      global: { ".agents/pilot/identity.md": "The pilot of the point.\n", ".agents/_all/note.md": "Read me.\n", ".agents/old-copies/ferryman.md": "An old copy of the ferryman, kept by hand.\n" },
      chat: { "agents/drifter/config.yml": 'effort: "low"\n' },
    });
    const g = loadGuidance(b.host.files, scope);
    expect((await g.definitions()).map((one) => one.name)).toEqual(["ferryman", "keeper", "lamp", "pilot"]);
    expect(await g.definition("drifter")).toBeUndefined();
    expect(await g.definition("old-copies")).toBeUndefined();
    // A whole file with no folder of its name beside it reads as its header does.
    expect((await g.definition("ferryman"))?.form).toBe("file");
    const problems = await g.problems();
    expect([...said(problems, "@global/.agents/"), ...said(problems, "agents/")].sort()).toEqual([
      ["@global/.agents/_all/note.md", undefined, "`_all` is a folder for many agents and holds YAML alone. `note.md` is not read."],
      // A folder with no agent.yml has no description: it is said where its agent.yml would be.
      ["@global/.agents/pilot/agent.yml", undefined, "It needs a description: one line on what the agent is for, which is what a lead reads when it chooses whom to hand a task."],
      ["agents/drifter/", undefined, "`drifter` holds keys and belongs to no agent: no level has an `agent.yml`, an `identity.md`, a `system-prompt.md` or a whole file of that name. None of it is read."],
    ]);
  });

  test("a YAML file of an agent's folder, or of one for many agents, that is none of the six is said at its file and not read", async () => {
    b = await bench({
      shipped: { ".agents/keeper/agent.yml": AGENT },
      global: { ".agents/keeper/config.yaml": 'effort: "low"\n', ".agents/_all/permission.yml": 'start:\n  "*": "yes"\n' },
    });
    const g = loadGuidance(b.host.files, scope);
    const keeper = await g.definition("keeper");
    expect(keeper?.effort).toBeUndefined();
    expect(keeper !== undefined && mayStart(keeper, "keeper")).toBe(false);
    expect(said(await g.problems(), "@global/.agents/").sort()).toEqual([
      ["@global/.agents/_all/permission.yml", undefined, "`permission.yml` is no file of an agent's folder: its YAML files are `agent.yml`, `config.yml`, `tools.yml`, `skills.yml`, `permissions.yml` and `context.yml`. It is not read."],
      ["@global/.agents/keeper/config.yaml", undefined, "`config.yaml` is no file of an agent's folder: its YAML files are `agent.yml`, `config.yml`, `tools.yml`, `skills.yml`, `permissions.yml` and `context.yml`. It is not read."],
    ]);
  });
});

describe("the one order", () => {
  test("a section of a farther level stands over a nearer level's general key, for the run it is of", async () => {
    b = await bench({
      shipped: { ".agents/keeper/agent.yml": AGENT },
      global: { ".agents/keeper/config.yml": 'effort: "medium"\nas:\n  job:\n    effort: "low"\n' },
      chat: { "agents/keeper/config.yml": 'effort: "high"\n' },
    });
    const g = loadGuidance(b.host.files, scope);
    expect((await g.definition("keeper"))?.effort).toBe("high");
    const job = await g.definition("keeper", { ways: ["job"] });
    expect(job?.effort).toBe("low");
    expect(job?.keys.key("config", "effort")?.source).toEqual({ key: "as.job.effort", path: "@global/.agents/keeper/config.yml", level: "global", line: 4, value: "low" });
  });

  test('an entry named outright stands over `"*"`, whatever level and folder each is in', async () => {
    b = await bench({
      shipped: { ".agents/keeper/agent.yml": AGENT, ".agents/_all/skills.yml": 'skills:\n  tides: "when"\n' },
      global: { ".skills/tides/SKILL.md": skill("tides", "How the tides of the point are reckoned."), ".skills/charts/SKILL.md": skill("charts", "How the charts of the point are read.") },
      chat: { "agents/keeper/skills.yml": 'skills:\n  "*": "off"\n' },
    });
    const keeper = await loadGuidance(b.host.files, scope).definition("keeper");
    expect(keeper?.keys.entry("skills", "skills", ["tides"])).toMatchObject({ name: "tides", state: "when", ours: true, source: { path: "@shipped/.agents/_all/skills.yml", level: "shipped", line: 2 } });
    expect(keeper?.keys.entry("skills", "skills", ["charts"])).toMatchObject({ name: "*", state: "off", ours: false, source: { path: "agents/keeper/skills.yml", level: "chat", line: 2 } });
    expect(keeper?.skills).toEqual({ tides: "when", "*": "off" });
  });

  test("of the levels that set a key, the nearest decides; a key only a farther level sets is read from there", async () => {
    b = await bench({
      shipped: { ".agents/keeper/agent.yml": AGENT, ".agents/keeper/config.yml": 'effort: "high"\nlimits:\n  calls: 9\n' },
      global: { ".agents/keeper/config.yml": 'effort: "medium"\nlimits:\n  calls: 7\n' },
      character: { "agents/keeper/config.yml": 'effort: "low"\n' },
    });
    const keeper = await loadGuidance(b.host.files, scope).definition("keeper");
    expect(keeper?.effort).toBe("low");
    expect(keeper?.keys.key("config", "effort")?.source).toEqual({ key: "effort", path: "@character/agents/keeper/config.yml", level: "character", line: 1, value: "low" });
    expect(keeper?.limits.calls).toBe(7);
    expect(keeper?.keys.key("config", "limits.calls")).toEqual({ value: 7, ours: false, section: "", source: { key: "limits.calls", path: "@global/.agents/keeper/config.yml", level: "global", line: 3, value: 7 } });
  });

  test("at one level the agent's own folder decides over its lane's, its lane's over its tier's, and its tier's over every agent's", async () => {
    b = await bench({
      shipped: { ".agents/keeper/agent.yml": 'description: "Keeps the lamp of the point."\ntier: "staff"\nlane: "light"\n' },
      global: {
        ".agents/_all/config.yml": 'effort: "minimal"\ncacheRetention: "short"\nlimits:\n  calls: 3\n  messages: 2\n',
        ".agents/_tier.staff/config.yml": 'effort: "low"\ncacheRetention: "long"\nlimits:\n  calls: 4\n',
        ".agents/_lane.light/config.yml": 'effort: "medium"\nlimits:\n  calls: 5\n',
        ".agents/keeper/config.yml": 'effort: "high"\n',
      },
    });
    const keeper = await loadGuidance(b.host.files, scope).definition("keeper");
    const from = (path: string) => keeper?.keys.key("config", path)?.source.path;
    expect(from("effort")).toBe("@global/.agents/keeper/config.yml");
    expect(from("limits.calls")).toBe("@global/.agents/_lane.light/config.yml");
    expect(from("cacheRetention")).toBe("@global/.agents/_tier.staff/config.yml");
    expect(from("limits.messages")).toBe("@global/.agents/_all/config.yml");
    expect(keeper?.limits).toEqual({ calls: 5, messages: 2 });
  });

  test("the level comes before the folder: a nearer level's folder for every agent stands over a farther level's own folder", async () => {
    b = await bench({
      shipped: { ".agents/keeper/agent.yml": AGENT },
      global: { ".agents/keeper/config.yml": 'effort: "low"\n' },
      chat: { "agents/_all/config.yml": 'effort: "high"\n' },
    });
    const keeper = await loadGuidance(b.host.files, scope).definition("keeper");
    expect(keeper?.effort).toBe("high");
    expect(keeper?.keys.key("config", "effort")?.source).toEqual({ key: "effort", path: "agents/_all/config.yml", level: "chat", line: 1, value: "high" });
  });

  test('the sections in their order, session.<key>, playing.user, for.<purpose>, as.<way>, then the general keys; and a section whose "*" is set takes nothing from those below it', async () => {
    b = await bench({
      shipped: { ".agents/keeper/agent.yml": AGENT },
      global: { ".skills/tides/SKILL.md": skill("tides", "How the tides of the point are reckoned."), ".skills/charts/SKILL.md": skill("charts", "How the charts of the point are read.") },
      chat: {
        "agents/keeper/config.yml": ['effort: "minimal"', "as:", "  job:", '    effort: "low"', "for:", "  take-in:", '    effort: "medium"', "playing:", "  user:", '    effort: "high"', "session:", '  "keeper:wren":', '    effort: "max"', ""].join("\n"),
        "agents/keeper/context.yml": ["given:", '  "story:brief": "on"', '  "world:since": "on"', "for:", "  take-in:", "    given:", '      "*": "off"', '      "cast:self": "on"', ""].join("\n"),
        "agents/keeper/skills.yml": ["skills:", '  charts: "always"', "as:", "  job:", "    skills:", '      "*": "off"', '      tides: "when"', ""].join("\n"),
      },
    });
    const g = loadGuidance(b.host.files, scope);
    const effort = async (run: RunAs) => (await g.definition("keeper", run))?.effort;
    expect(await effort({})).toBe("minimal");
    expect(await effort({ ways: ["job"] })).toBe("low");
    expect(await effort({ ways: ["job"], purpose: "take-in" })).toBe("medium");
    expect(await effort({ ways: ["job"], purpose: "take-in", playsUser: true })).toBe("high");
    expect(await effort({ ways: ["job"], purpose: "take-in", playsUser: true, session: "keeper:wren" })).toBe("max");
    // A purpose's section sets "*": nothing of the general keys' given reaches a run for it.
    expect((await g.definition("keeper"))?.given).toEqual(["story:brief", "world:since"]);
    expect((await g.definition("keeper", { purpose: "take-in" }))?.given).toEqual(["cast:self"]);
    expect((await g.definition("keeper"))?.skills).toEqual({ charts: "always" });
    const job = await g.definition("keeper", { ways: ["job"] });
    expect(job?.skills).toEqual({ tides: "when", "*": "off" });
    expect(job?.keys.entry("skills", "skills", ["charts"])).toMatchObject({ name: "*", state: "off", source: { key: 'as.job.skills."*"', path: "agents/keeper/skills.yml", line: 6 } });
  });

  test("its tier and its lane are read from its own folder alone", async () => {
    b = await bench({
      shipped: { ".agents/keeper/agent.yml": AGENT, ".agents/_all/agent.yml": 'tier: "deck"\n', ".agents/_tier.deck/config.yml": 'effort: "low"\n' },
    });
    const g = loadGuidance(b.host.files, scope);
    const keeper = await g.definition("keeper");
    expect(keeper?.tier).toBeUndefined();
    expect(keeper?.effort).toBeUndefined();
    expect((await g.problems()).filter((one) => one.path === "@shipped/.agents/_all/agent.yml")).toEqual([
      { path: "@shipped/.agents/_all/agent.yml", level: "shipped", line: 1, message: "`tier` is read from an agent's own folder alone, since it says which shared folders are that agent's. Here it is left out." },
    ]);
  });
});

describe("`~`", () => {
  test("for `connection` takes back what the user's farther levels set, so ours decides", async () => {
    b = await bench({
      shipped: { ".agents/keeper/agent.yml": AGENT, ".agents/keeper/config.yml": 'connection: "coast"\n' },
      global: { ".agents/keeper/config.yml": 'connection: "harbor"\n' },
      chat: { "agents/keeper/config.yml": "connection: ~\n" },
    });
    const keeper = await loadGuidance(b.host.files, scope).definition("keeper");
    expect(keeper?.model).toBe("coast");
    expect(keeper?.keys.key("config", "connection")).toMatchObject({ value: "coast", ours: true, source: { level: "shipped" } });
  });

  test("for `model`, `effort` and a limit, `toolsAtOnce` among them, is a value of none, which decides", async () => {
    b = await bench({
      shipped: { ".agents/keeper/agent.yml": AGENT, ".agents/keeper/config.yml": 'model: "lamp-large"\neffort: "high"\nlimits:\n  calls: 9\n  toolsAtOnce: 2\n' },
      chat: { "agents/keeper/config.yml": "model: ~\neffort: ~\nlimits:\n  calls: ~\n  toolsAtOnce: ~\n" },
    });
    const keeper = await loadGuidance(b.host.files, scope).definition("keeper");
    for (const path of ["model", "effort", "limits.calls", "limits.toolsAtOnce"]) {
      expect({ path, set: keeper?.keys.key("config", path) }).toMatchObject({ path, set: { value: null, ours: false, source: { path: "agents/keeper/config.yml", level: "chat" } } });
    }
    expect(keeper?.effort).toBeUndefined();
    expect(keeper?.limits).toEqual({});
  });

  test("for `cacheRetention`, a sampling value, `jobs.atOnce` and a section's `profile` takes back what the user's farther levels set", async () => {
    b = await bench({
      shipped: { ".agents/keeper/agent.yml": AGENT, ".agents/keeper/config.yml": 'cacheRetention: "long"\nsampling:\n  temperature: 0.4\njobs:\n  atOnce: 2\nas:\n  job:\n    profile: "night"\n' },
      global: { ".agents/keeper/config.yml": 'cacheRetention: "short"\nsampling:\n  temperature: 0.9\njobs:\n  atOnce: 5\nas:\n  job:\n    profile: "day"\n' },
      chat: { "agents/keeper/config.yml": "cacheRetention: ~\nsampling:\n  temperature: ~\njobs:\n  atOnce: ~\nas:\n  job:\n    profile: ~\n" },
    });
    const keeper = await loadGuidance(b.host.files, scope).definition("keeper", { ways: ["job"] });
    expect(keeper?.keys.key("config", "cacheRetention")).toMatchObject({ value: "long", ours: true });
    expect(keeper?.keys.key("config", "sampling.temperature")).toMatchObject({ value: 0.4, ours: true });
    expect(keeper?.keys.key("config", "jobs.atOnce")).toMatchObject({ value: 2, ours: true });
    expect(keeper?.keys.key("config", "profile")).toMatchObject({ value: "night", ours: true, source: { key: "as.job.profile", level: "shipped" } });
  });

  test("for a whole mapping takes back every entry the user's farther levels set, and ours decide", async () => {
    b = await bench({
      shipped: { ".agents/keeper/agent.yml": AGENT, ".agents/keeper/skills.yml": 'skills:\n  tides: "when"\n' },
      global: { ".skills/tides/SKILL.md": skill("tides", "How the tides of the point are reckoned."), ".skills/charts/SKILL.md": skill("charts", "How the charts of the point are read."), ".agents/keeper/skills.yml": 'skills:\n  tides: "off"\n  charts: "always"\n' },
      chat: { "agents/keeper/skills.yml": "skills: ~\n" },
    });
    const keeper = await loadGuidance(b.host.files, scope).definition("keeper");
    expect(keeper?.skills).toEqual({ tides: "when" });
    expect(keeper?.keys.entry("skills", "skills", ["charts"])).toBeUndefined();
  });

  test("for a whole mapping of limits and of tools takes back what the user's farther levels set of it, and ours holds", async () => {
    b = await bench({
      shipped: { ".agents/keeper/agent.yml": AGENT, ".agents/keeper/config.yml": "limits:\n  calls: 9\n", ".agents/keeper/tools.yml": 'tools:\n  file_read: "held"\n' },
      global: { ".agents/keeper/config.yml": "limits:\n  calls: 5\n  messages: 3\n", ".agents/keeper/tools.yml": 'tools:\n  file_read: "off"\n  file_find: "held"\n' },
      chat: { "agents/keeper/config.yml": "limits: ~\n", "agents/keeper/tools.yml": "tools: ~\n" },
    });
    const keeper = await loadGuidance(b.host.files, scope).definition("keeper");
    expect(keeper?.limits).toEqual({ calls: 9 });
    expect(keeper?.tools).toEqual(["file_read"]);
  });
});

describe("read", () => {
  test("a mapping's entries are laid farthest first, and one that says `before` is laid before the entry it names; one that names none stays in its place, said", async () => {
    b = await bench({
      shipped: {
        ".agents/keeper/agent.yml": AGENT,
        ".agents/keeper/context.yml": 'prompt:\n  identity: "on"\n  system-prompt: "on"\n',
        ".agents/keeper/identity.md": "The keeper of the point.\n",
        ".agents/keeper/system-prompt.md": "Keep the lamp lit.\n",
      },
      chat: {
        "agents/keeper/context.yml": 'prompt:\n  watch: { state: "on", before: "system-prompt" }\n  log: { state: "on", before: "ledger" }\n',
        "agents/keeper/watch.md": "Watch the harbor.\n",
        "agents/keeper/log.md": "Write the log at dawn.\n",
      },
    });
    const g = loadGuidance(b.host.files, scope);
    expect((await g.definition("keeper"))?.parts.map((part) => part.part)).toEqual(["agents/keeper/identity", "agents/keeper/watch", "agents/keeper/system-prompt", "agents/keeper/log"]);
    expect((await g.problems()).filter((one) => one.path === "agents/keeper/context.yml")).toEqual([
      { path: "agents/keeper/context.yml", level: "chat", line: 3, message: "`before: ledger` names no entry of `prompt`, so this entry is laid in its own place." },
    ]);
  });

  test("a truth value is true or false and a state a quoted word: one written as the other is said at its line and left out", async () => {
    b = await bench({
      chat: {
        "agents/keeper/agent.yml": 'description: "Keeps the lamp of the point."\nstanding: "yes"\nhearsAtWork: true\n',
        "agents/keeper/config.yml": 'effort: "low"\ntoolsAs: true\n',
        "agents/keeper/permissions.yml": 'reply:\n  mend: "lent"\n  release: false\n',
        "agents/keeper/identity.md": "The keeper of the point.\n",
      },
    });
    const g = loadGuidance(b.host.files, scope);
    const keeper = await g.definition("keeper");
    expect(keeper?.standing).toBeUndefined();
    expect(keeper?.toolsAs).toBeUndefined();
    expect(keeper?.keys.key("agent", "hearsAtWork")?.value).toBe(true);
    expect(keeper?.keys.key("permissions", "reply.mend")?.value).toBe("lent");
    expect(keeper?.keys.key("permissions", "reply.release")).toBeUndefined();
    const said = (await g.problems()).filter((one) => one.path.startsWith("agents/keeper/")).map((one) => [one.path, one.line, one.message]);
    expect(said.sort()).toEqual([
      ["agents/keeper/agent.yml", 2, '`standing` is true or false; "yes" is neither, so it is left out.'],
      ["agents/keeper/config.yml", 2, '`toolsAs` is one of "auto", "native" or "text", as a quoted word; true is not, so it is left out.'],
      ["agents/keeper/permissions.yml", 3, '`reply.release` is one of "yes" or "no", as a quoted word; false is not, so it is left out.'],
    ]);
  });

  test("a key its file does not take is said at the file and the line, and the rest of the file is read", async () => {
    b = await bench({
      shipped: { ".agents/keeper/agent.yml": AGENT },
      chat: { "agents/keeper/config.yml": 'effort: "low"\nlimits:\n  calls: 4\n  rounds: 2\ntemper: "calm"\n' },
    });
    const g = loadGuidance(b.host.files, scope);
    const keeper = await g.definition("keeper");
    expect(keeper?.effort).toBe("low");
    expect(keeper?.limits).toEqual({ calls: 4 });
    expect((await g.problems()).filter((one) => one.path === "agents/keeper/config.yml").map((one) => [one.line, one.message])).toEqual([
      [4, "`limits.rounds` is no key of `config.yml`: under `limits` it takes `calls`, `tokensIn`, `tokensOut`, `seconds`, `callTokensIn`, `callTokensOut`, `callSeconds`, `toolRounds`, `toolsPerAnswer`, `toolsAtOnce` and `messages`. It is left out."],
      [5, "`temper` is no key of `config.yml`: at its top it takes `connection`, `model`, `effort`, `sampling`, `cacheRetention`, `deferred`, `toolsAs`, `limits` and `jobs`. It is left out."],
    ]);
  });

  test("prompt has identity, system-prompt and own before any file sets one: an entry a level adds is laid after them, one turned off drops that part alone, and beside a whole file its body stays", async () => {
    b = await bench({
      shipped: { ".agents/keeper/agent.yml": AGENT, ".agents/keeper/identity.md": "The keeper of the point.\n", ".agents/keeper/system-prompt.md": "Keep the lamp lit.\n" },
      character: { "agents/pilot.md": "---\nname: pilot\ndescription: Brings the boats in.\ntools: []\nreads: []\n---\nThe pilot's own words.\n" },
      chat: {
        "agents/keeper/context.yml": 'prompt:\n  notes: "on"\n',
        "agents/keeper/notes.md": "The user's notes for the keeper.\n",
        "agents/keeper/keeper.md": "In this chat the lamp is failing.\n",
        "agents/pilot/context.yml": 'prompt:\n  notes: "on"\n',
        "agents/pilot/notes.md": "The user's notes for the pilot.\n",
      },
    });
    const parts = async (name: string) => (await loadGuidance((b as Bench).host.files, scope).definition(name))?.parts.map((part) => part.part);
    expect(await parts("keeper")).toEqual(["agents/keeper/identity", "agents/keeper/system-prompt", "agents/keeper/keeper", "agents/keeper/notes"]);
    expect(await parts("pilot")).toEqual(["agents/pilot", "agents/pilot/notes"]);
    await b.put("chat", "agents/keeper/context.yml", 'prompt:\n  identity: "off"\n');
    expect(await parts("keeper")).toEqual(["agents/keeper/system-prompt", "agents/keeper/keeper"]);
    // None of the three is said where no file of it stands: no file wrote them.
    const problems = await loadGuidance(b.host.files, scope).problems();
    expect([...said(problems, "agents/"), ...said(problems, "@character/agents/")]).toEqual([]);
  });

  test("a key that holds keys of its own, or a section, written as anything but a mapping is said at its line and left out", async () => {
    b = await bench({
      shipped: { ".agents/keeper/agent.yml": AGENT, ".agents/scribe/agent.yml": AGENT },
      chat: {
        "agents/keeper/config.yml": 'limits: 5\nsampling: "warm"\njobs: 3\nas:\n  job: 5\neffort: "low"\n',
        "agents/keeper/tools.yml": "settings:\n  say: 5\nfor:\n  table: ~\n",
        "agents/keeper/context.yml": "sizes: 7\n",
        "agents/keeper/skills.yml": "as: 5\n",
        "agents/keeper/permissions.yml": 'reply: "yes"\n',
        "agents/scribe/tools.yml": "settings: 4\n",
      },
    });
    const g = loadGuidance(b.host.files, scope);
    expect((await g.definition("keeper"))?.effort).toBe("low");
    await g.definition("scribe");
    const holds = (path: string) => `\`${path}\` holds keys of its own, each on a line under it. As written it is left out.`;
    expect(said(await g.problems(), "agents/").sort()).toEqual([
      ["agents/keeper/config.yml", 1, holds("limits")],
      ["agents/keeper/config.yml", 2, holds("sampling")],
      ["agents/keeper/config.yml", 3, holds("jobs")],
      ["agents/keeper/config.yml", 5, holds("as.job")],
      ["agents/keeper/context.yml", 1, holds("sizes")],
      ["agents/keeper/permissions.yml", 1, holds("reply")],
      ["agents/keeper/skills.yml", 1, holds("as")],
      ["agents/keeper/tools.yml", 2, holds("settings.say")],
      ["agents/keeper/tools.yml", 4, holds("for.table")],
      ["agents/scribe/tools.yml", 1, holds("settings")],
    ]);
  });

  test('a tool stands by its own entry, then its family\'s, then tools."*", and families takes no "*"; a tool named under settings is checked as one under tools is', async () => {
    b = await bench({
      shipped: { ".agents/keeper/agent.yml": AGENT },
      chat: {
        "agents/keeper/tools.yml": ["tools:", '  lantern: "off"', '  wick: "reach"', '  "*": "reach"', "families:", '  beacons: "out"', '  "*": "out"', "settings:", "  lantern:", "    depth: 2", "  flare:", "    depth: 3", ""].join("\n"),
      },
    });
    const g = loadGuidance(b.host.files, scope);
    const keeper = await g.definition("keeper");
    if (keeper?.toolStates === undefined) throw new Error("The folder's tools.yml says where its tools stand.");
    // Before what its files say, the right to draw it was not given: `picture_draw` is off, whatever they say.
    expect(keeper.toolStates).toEqual({ sections: [{ tools: { picture_draw: "off" }, families: {} }, { tools: { lantern: "off", wick: "reach" }, families: { beacons: "out" }, every: "reach" }] });
    const stands = (name: string, family: string) => [toolState(keeper.toolStates!, { name, family }), keeper.keys.entry("tools", "tools", [name], family)?.state];
    expect(stands("lantern", "beacons")).toEqual(["off", "off"]);
    expect(stands("wick", "beacons")).toEqual(["reach", "reach"]);
    expect(stands("beam", "beacons")).toEqual(["off", "out"]);
    // The "*" of families is no entry: a tool of another family stands by tools."*".
    expect(stands("chart", "maps")).toEqual(["reach", "reach"]);
    expect(keeper.keys.own("flare").get("depth")?.value).toBe(3);
    expect(said(await g.problems(), "agents/")).toEqual([["agents/keeper/tools.yml", 7, '`families` names "*", and there is no family of tools of that name. It is left out.']]);
    const tools = [
      { name: "lantern", family: "beacons" },
      { name: "wick", family: "beacons" },
    ];
    expect(namedToolsProblems(await g.toolsNamed(), tools).map((one) => [one.path, one.line, one.message])).toEqual([["agents/keeper/tools.yml", 11, "`settings` names flare, and there is no tool of that name. It is left out."]]);
  });

  test("each sentence of a problem in an agent's folder is said once, at its file and its line", async () => {
    b = await bench({
      global: { ".skills/tides/SKILL.md": skill("tides", "How the tides of the point are reckoned.") },
      chat: {
        "agents/k1/agent.yml": 'tier: 5\nas:\n  job:\n    lane: "deck"\n',
        "agents/k1/config.yml": ["limits:", "  calls: -1", "sampling:", "  temperature: -1", "  topP: 3", '  frequencyPenalty: "warm"', "playing:", "  others:", '    effort: "low"', ""].join("\n"),
        "agents/k1/tools.yml": ["tools:", "  - say", "as:", "  wizard:", "    tools:", '      say: "held"', ""].join("\n"),
        "agents/k1/skills.yml": ["skills:", "  tides:", '    mode: "when"', '  nosuch: "when"', ""].join("\n"),
        "agents/k1/permissions.yml": 'start:\n  ghost: "yes"\n',
        "agents/k1/context.yml": 'prompt:\n  notes: "on"\n',
        "agents/k1/identity.md": "---\ntitle: The keeper\n---\nThe keeper of the point.\n",
        "agents/k2/agent.yml": 'description: "The second keeper."\n',
        "agents/k2/config.yml": "- one\n- two\n",
        "agents/k2/tools.yml": 'tools:\n  no_such: "reach"\nfamilies:\n  nowhere: "out"\n',
        "agents/k2/skills.yml": 'skills:\n  "": "when"\n',
      },
    });
    const g = loadGuidance(b.host.files, scope);
    await Promise.all([g.definition("k1"), g.definition("k2")]);
    const named = namedToolsProblems(await g.toolsNamed(), [{ name: "say", family: "agents" }]).map((one): [string, number | undefined, string] => [one.path, one.line, one.message]);
    expect([...said(await g.problems(), "agents/"), ...named].sort()).toEqual([
      ["agents/k1/agent.yml", 1, "It needs a description: one line on what the agent is for, which is what a lead reads when it chooses whom to hand a task."],
      ["agents/k1/agent.yml", 1, "`tier` is one name, as a quoted word, or `~`; 5 is not, so it is left out."],
      ["agents/k1/agent.yml", 3, "`agent.yml` takes no sections: what kind of agent this is does not change with how it is run. `as.job` is left out."],
      ["agents/k1/config.yml", 2, "`limits.calls` is a whole number of 0 or more, or `~` for none; -1 is not, so it is left out."],
      ["agents/k1/config.yml", 4, "`sampling.temperature` is a number of 0 or more, or `~` for none; -1 is not, so it is left out."],
      ["agents/k1/config.yml", 5, "`sampling.topP` is a number from 0 to 1, or `~` for none; 3 is not, so it is left out."],
      ["agents/k1/config.yml", 6, '`sampling.frequencyPenalty` is a number, or `~` for none; "warm" is not, so it is left out.'],
      ["agents/k1/config.yml", 8, "`playing.others` is no section of `config.yml`. Its sections are `as.<way>` (session, helper, fork, job, job-helper, reader or talk), `for.<purpose>` and `playing.user`, and `session.<key>` in `config.yml` alone. It is left out."],
      ["agents/k1/context.yml", 2, "`prompt` names notes, and no level has a `notes.md` in this agent's folder. It is left out."],
      ["agents/k1/identity.md", 1, "`identity.md` opens with a header between two `---` lines. A part of an agent's folder is prose alone, and what a header set is a key of the folder's YAML files. The header is not read."],
      ["agents/k1/permissions.yml", 2, "`start` names ghost, and there is no agent of that name. It is left out."],
      ["agents/k1/skills.yml", 2, '`skills.tides` is a state as a quoted word, or `{ state: "on", before: <name> }`. As written it is left out.'],
      ["agents/k1/skills.yml", 4, "`skills` names nosuch, and there is no skill of that name. It is left out."],
      ["agents/k1/tools.yml", 1, '`tools` maps each name to its state, one `name: "state"` line each. As written it is left out.'],
      ["agents/k1/tools.yml", 4, "`as.wizard` is no section of `tools.yml`. Its sections are `as.<way>` (session, helper, fork, job, job-helper, reader or talk), `for.<purpose>` and `playing.user`. It is left out."],
      ["agents/k2/config.yml", 1, "`config.yml` holds keys, each `name: value` on a line of its own or nested under one. As written, none of it is read."],
      ["agents/k2/skills.yml", 2, "`skills` has an entry with no name. It is left out."],
      ["agents/k2/tools.yml", 2, "`tools` names no_such, and there is no tool of that name. It is left out."],
      ["agents/k2/tools.yml", 4, "`families` names nowhere, and there is no family of tools of that name. It is left out."],
    ]);
  });
});

describe("a whole file of its name", () => {
  test("is read in ours' place: a user's key that is a setting today stands over it from every level, a field with none only from its level or nearer, and one kept from standing is listed as held by it", async () => {
    b = await bench({
      // Ours, as a folder: the whole file stands in its place, and none of it is read.
      shipped: { ".agents/keeper/agent.yml": 'description: "Ours."\n', ".agents/keeper/config.yml": "limits:\n  calls: 3\n" },
      global: { ".agents/keeper/agent.yml": 'description: "Farther than the copy."\n', ".agents/keeper/config.yml": 'effort: "low"\n' },
      character: { "agents/keeper.md": "---\nname: keeper\ndescription: Keeps the lamp, as the user wrote it.\neffort: high\ntools: [file_read]\n---\nThe user's own keeper.\n" },
      chat: { "agents/keeper/agent.yml": 'tier: "deck"\n' },
    });
    const keeper = await loadGuidance(b.host.files, scope).definition("keeper");
    expect(keeper).toMatchObject({ form: "file", description: "Keeps the lamp, as the user wrote it.", effort: "low", tier: "deck", tools: ["file_read"], limits: {} });
    expect(keeper?.source.path).toBe("@character/agents/keeper.md");
    expect(keeper?.parts.map((part) => [part.part, part.source.path])).toEqual([["agents/keeper", "@character/agents/keeper.md"]]);
    expect(keeper?.keys.key("config", "effort")).toMatchObject({ value: "low", ours: false, source: { path: "@global/.agents/keeper/config.yml", level: "global" } });
    expect(keeper?.sources).toContainEqual({ key: "description", path: "@global/.agents/keeper/agent.yml", level: "global", line: 1, value: "Farther than the copy.", heldBy: "@character/agents/keeper.md" });
  });

  test("beside it the user's rights, standing, writer and given do not stand, nor a part of his farther than it, each listed as held; what the host added is out of its reach unless its own tools: or a tools.yml of the user's at its level or nearer names it", async () => {
    const whole = (name: string, more: string) => `---\nname: ${name}\ndescription: The ${name} of the point.\ntools: [file_read${more}]\nreads: []\n---\nThe ${name}'s own words.\n`;
    b = await bench({
      shipped: { ".agents/scribe.md": whole("scribe", ""), ".agents/lamp.md": whole("lamp", "") },
      global: {
        ".agents/keeper/identity.md": "The user's farther identity.\n",
        ".agents/keeper/keeper.md": "The user's farther part of his own.\n",
        ".agents/keeper/tools.yml": 'tools:\n  kit_lantern: "reach"\n',
      },
      character: {
        "agents/keeper.md": "---\nname: keeper\ndescription: Keeps the lamp.\ntools: [file_read]\nreads: []\nwriter: scribe\ngiven: [story:brief]\nstarts: [scribe]\n---\nThe keeper's own words.\n",
        "agents/pilot.md": whole("pilot", ", kit_lantern"),
        "agents/warden.md": whole("warden", ""),
      },
      chat: {
        "agents/keeper/permissions.yml": 'start:\n  "*": "yes"\n',
        "agents/keeper/agent.yml": 'standing: true\nwriter: "lamp"\n',
        "agents/keeper/context.yml": 'given:\n  "world:since": "on"\n',
        "agents/warden/tools.yml": 'tools:\n  kit_lantern: "reach"\nfamilies:\n  beacons: "reach"\n',
      },
    });
    const g = loadGuidance(moving(b, { added: { tools: ["kit_lantern"], families: ["beacons"] } }), scope);
    const [keeper, pilot, warden] = await Promise.all([g.definition("keeper"), g.definition("pilot"), g.definition("warden")]);
    if (keeper === undefined || pilot === undefined || warden === undefined) throw new Error("The three whole files are read.");
    const heldBy = "@character/agents/keeper.md";
    expect(keeper).toMatchObject({ form: "file", starts: ["scribe"], writer: "scribe", given: ["story:brief"] });
    expect(keeper.standing).toBeUndefined();
    expect(mayStart(keeper, "lamp")).toBe(false);
    for (const key of [
      { key: 'start."*"', path: "agents/keeper/permissions.yml", level: "chat", line: 2, value: "yes" },
      { key: "standing", path: "agents/keeper/agent.yml", level: "chat", line: 1, value: true },
      { key: "writer", path: "agents/keeper/agent.yml", level: "chat", line: 2, value: "lamp" },
      { key: 'given."world:since"', path: "agents/keeper/context.yml", level: "chat", line: 2, value: "on" },
      // A tools.yml of the user's farther than the file is held too: tools.yml stands over it from its level or nearer.
      { key: "tools.kit_lantern", path: "@global/.agents/keeper/tools.yml", level: "global", line: 2, value: "reach" },
    ] satisfies DefinitionKeySource[])
      expect(keeper.sources).toContainEqual({ ...key, heldBy });
    expect(keeper.parts.map((part) => part.part)).toEqual(["agents/keeper"]);
    const view = (await g.definitions()).find((one) => one.name === "keeper");
    expect(view?.parts?.map((part) => [part.part, part.path, part.heldBy])).toEqual([
      ["agents/keeper", heldBy, undefined],
      ["agents/keeper/identity", "@global/.agents/keeper/identity.md", heldBy],
      ["agents/keeper/keeper", "@global/.agents/keeper/keeper.md", heldBy],
    ]);
    // What the host added: out of the reach of a whole file that does not name it, held by one whose tools: does, reached where a nearer tools.yml of the user's says so.
    const lantern = { name: "kit_lantern", family: "kit" };
    const beam = { name: "beam", family: "beacons" };
    const states = (one: typeof keeper) => [toolState(one.toolStates ?? { sections: [] }, lantern), toolState(one.toolStates ?? { sections: [] }, beam)];
    expect(states(keeper)).toEqual(["off", "off"]);
    expect(states(pilot)).toEqual(["held", "off"]);
    expect(pilot.tools).toEqual(["file_read", "kit_lantern"]);
    expect(states(warden)).toEqual(["reach", "reach"]);
  });
});

describe("its parts", () => {
  test("each is its own entry of the stack, and one that changes reaches the session as that part alone", async () => {
    b = await bench({
      shipped: { ".agents/keeper/agent.yml": AGENT, ".agents/keeper/identity.md": "The keeper of the point.\n", ".agents/keeper/system-prompt.md": "Keep the lamp lit.\n" },
      chat: { "agents/keeper/keeper.md": "In this chat the lamp is failing.\n" },
    });
    const opening = async () => {
      const g = loadGuidance((b as Bench).host.files, scope);
      return openingOf({ guidance: g, agent: "keeper", definition: await g.definition("keeper"), tools: [], ratio: 4, isTool: () => false, skills: undefined });
    };
    const opened = await opening();
    expect(opened.parts.filter((part) => part.kind === "definition").map((part) => [part.part, part.path, part.text])).toEqual([
      ["agents/keeper/identity", "@shipped/.agents/keeper/identity.md", "The keeper of the point."],
      ["agents/keeper/system-prompt", "@shipped/.agents/keeper/system-prompt.md", "Keep the lamp lit."],
      ["agents/keeper/keeper", "agents/keeper/keeper.md", "In this chat the lamp is failing."],
    ]);
    await b.put("shipped", ".agents/keeper/system-prompt.md", "Keep the lamp lit until dawn.\n");
    expect(changes(opened.snapshot, (await opening()).front)).toEqual([{ part: "agents/keeper/system-prompt", change: "changed", path: "@shipped/.agents/keeper/system-prompt.md", level: "shipped", text: "Keep the lamp lit until dawn." }]);
  });
});

describe("rights", () => {
  test("start and speak: the matching pattern with the longest part that is not *, an entry named outright over a pattern, and closed where nothing is set; a folder's fields that list them are left out", async () => {
    b = await bench({
      global: {
        ".agents/scout/agent.yml": AGENT,
        ".agents/scout/permissions.yml": ["start:", '  "l*": "yes"', '  "leaf-*": "no"', '  "g*": "yes"', '  gm: "no"', "speak:", '  "@character:*": "yes"', '  "@character:wren": "no"', ""].join("\n"),
        ".agents/plain/agent.yml": AGENT,
        ".agents/leaf/agent.yml": AGENT,
        ".agents/leaf-two/agent.yml": AGENT,
        ".agents/gate/agent.yml": AGENT,
        ".agents/gm/agent.yml": AGENT,
      },
    });
    const g = loadGuidance(b.host.files, scope);
    const [scout, plain] = await Promise.all([g.definition("scout"), g.definition("plain")]);
    if (scout === undefined || plain === undefined) throw new Error("Both agents are read.");
    expect([mayStart(scout, "leaf"), mayStart(scout, "leaf-two"), mayStart(scout, "gate"), mayStart(scout, "gm")]).toEqual([true, false, true, false]);
    expect([await maySpeak(scout, ["@character:kc-1"]), await maySpeak(scout, ["@character:wren"]), await maySpeak(scout, ["@gm"])]).toEqual([true, false, false]);
    expect([mayStart(plain, "leaf"), await maySpeak(plain, ["@gm"]), await maySpeak(plain, ["campfire"])]).toEqual([false, false, false]);
    // A folder's rights are its keys: the fields that list them stand for a whole file alone.
    expect([scout.starts, scout.speaks]).toEqual([undefined, undefined]);
    const view = (await g.definitions()).find((one) => one.name === "scout");
    expect(view !== undefined && ("starts" in view || "speaks" in view)).toBe(false);
    // What a refusal's words list: the entries that say yes.
    expect([permittedNames(scout, "start"), permittedNames(scout, "speak")]).toEqual([["l*", "g*"], ["@character:*"]]);
  });
});

describe("reads", () => {
  test("an entry of reads in a folder for many agents adds to an agent's instruction files only where its own files read one", async () => {
    b = await bench({
      shipped: {
        ".agents/keeper/agent.yml": AGENT,
        ".agents/keeper/context.yml": 'reads:\n  ALL-AGENTS: "on"\n',
        ".agents/scribe/agent.yml": AGENT,
        ".agents/_all/context.yml": 'reads:\n  WORLD: "on"\n',
      },
    });
    const g = loadGuidance(b.host.files, scope);
    expect((await g.definition("keeper"))?.reads).toEqual(["WORLD", "ALL-AGENTS"]);
    expect((await g.definition("scribe"))?.reads).toEqual([]);
  });
});

describe("a name that moved", () => {
  test("is read as the new one: the user's folder kept under the old name, a key of another agent's and a setting that name it, and a skill", async () => {
    b = await bench({
      shipped: { ".agents/warden/agent.yml": AGENT, ".agents/warden/system-prompt.md": "Keep the lamp lit.\n", ".skills/tide-tables/SKILL.md": skill("tide-tables", "How the tides of the point are reckoned.") },
      global: {
        "config.yml": 'turn:\n  lead: "keeper"\n',
        ".agents/keeper/config.yml": 'effort: "low"\n',
        ".agents/keeper/skills.yml": 'skills:\n  tides: "when"\n',
        ".agents/scribe/agent.yml": 'description: "Writes the log of the point."\n',
        ".agents/scribe/permissions.yml": 'start:\n  keeper: "yes"\n',
      },
    });
    const table: Moved = { definitions: { keeper: "warden" }, skills: { tides: "tide-tables" } };
    const files = { ...b.host.files, moved: async () => table };
    const g = loadGuidance(files, scope);
    const warden = await g.definition("keeper");
    expect(warden).toMatchObject({ name: "warden", effort: "low", skills: { "tide-tables": "when" } });
    expect(warden?.keys.key("config", "effort")?.source.path).toBe("@global/.agents/keeper/config.yml");
    expect((await g.definitions()).map((one) => one.name)).toEqual(["scribe", "warden"]);
    const scribe = await g.definition("scribe");
    expect(scribe !== undefined && mayStart(scribe, "warden")).toBe(true);
    expect((await readSettings(g, { files, log: LOG }, scope)).lead).toBe("warden");
    expect((await g.problems()).filter((one) => one.path.includes(".agents/"))).toEqual([]);
  });

  test("at one level, a file kept under the old name beside one of the new name is said and not read: the new one's YAML and parts are", async () => {
    b = await bench({
      shipped: { ".agents/keeper/identity.md": "The keeper of the point.\n" },
      global: {
        ".agents/warden/agent.yml": AGENT,
        ".agents/keeper/config.yml": 'effort: "low"\n',
        ".agents/warden/config.yml": 'effort: "high"\n',
        ".agents/keeper/system-prompt.md": "Keep the old lamp lit.\n",
        ".agents/warden/system-prompt.md": "Keep the new lamp lit.\n",
      },
    });
    const g = loadGuidance(moving(b, { definitions: { keeper: "warden" } }), scope);
    const warden = await g.definition("warden");
    expect(warden?.effort).toBe("high");
    // The shipped part kept under the old name alone, at a level with none of the new name, is the new one's.
    expect(warden?.parts.map((part) => [part.part, part.source.path])).toEqual([
      ["agents/warden/identity", "@shipped/.agents/keeper/identity.md"],
      ["agents/warden/system-prompt", "@global/.agents/warden/system-prompt.md"],
    ]);
    expect(said(await g.problems(), "@global/.agents/keeper/")).toEqual([
      ["@global/.agents/keeper/config.yml", undefined, "`@global/.agents/keeper/config.yml` is kept under keeper, which is warden now, and `@global/.agents/warden/config.yml` stands at the same level. This one is not read."],
      ["@global/.agents/keeper/system-prompt.md", undefined, "`@global/.agents/keeper/system-prompt.md` is kept under keeper, which is warden now, and `@global/.agents/warden/system-prompt.md` stands at the same level. This one is not read."],
    ]);
  });

  test("a whole file kept under the old name, its header naming the old name, is read as the new one with nothing said of its name", async () => {
    b = await bench({ global: { ".agents/keeper.md": "---\nname: keeper\ndescription: Keeps the lamp of the point.\ntools: []\nreads: []\n---\nThe keeper.\n" } });
    const g = loadGuidance(moving(b, { definitions: { keeper: "warden" } }), scope);
    const warden = await g.definition("warden");
    expect(warden).toMatchObject({ name: "warden", form: "file", description: "Keeps the lamp of the point." });
    expect(warden?.parts.map((part) => part.part)).toEqual(["agents/warden"]);
    expect(await g.definition("keeper")).toBe(warden);
    expect(said(await g.problems(), "@global/.agents/")).toEqual([]);
  });

  test("in a whole file's speaks:, in a folder's speak by a window's pattern, and in a rule's agents:", async () => {
    b = await bench({
      global: {
        ".agents/warden/agent.yml": AGENT,
        ".agents/warden/permissions.yml": 'speak:\n  "campfire/*": "yes"\n  "@keeper": "yes"\n',
        ".agents/scribe.md": '---\nname: scribe\ndescription: Writes the log of the point.\ntools: []\nreads: []\nspeaks: ["campfire/*", "@keeper", tent]\n---\nThe scribe.\n',
        ".rules/tide.md": "---\ndescription: The tide before the keeper's runs.\nagents: [keeper]\n---\nThe tide is high tonight.\n",
      },
    });
    const g = loadGuidance(moving(b, { definitions: { keeper: "warden" }, windows: { "campfire/*": "play/*", tent: "hut" } }), scope);
    const [warden, scribe] = await Promise.all([g.definition("warden"), g.definition("scribe")]);
    if (warden === undefined || scribe === undefined) throw new Error("Both agents are read.");
    expect([await maySpeak(warden, ["play/north"]), await maySpeak(warden, ["campfire/north"]), await maySpeak(warden, ["@warden"])]).toEqual([true, false, true]);
    expect(scribe.speaks).toEqual(["play/*", "@warden", "hut"]);
    expect([await maySpeak(scribe, ["play/east"]), await maySpeak(scribe, ["hut"]), await maySpeak(scribe, ["tent"])]).toEqual([true, true, false]);
    expect((await g.rules()).find((rule) => rule.name === "tide")?.agents).toEqual(["warden"]);
  });

  test("its three wording folders kept under the old name are the new name's: his own rule reaches the agent in ours' place, as the Rules view says, and his own part and tool text are what it reads", async () => {
    const always = (text: string) => `---\ndescription: The tide at the lock.\nagents: all\n---\n${text}\n`;
    const whole = (name: string) => `---\nname: ${name}\ndescription: Keeps the lock of the point.\ntools: []\nreads: [rules]\n---\nThe ${name}.\n`;
    b = await bench({
      shipped: {
        ".agents/lockkeeper.md": whole("lockkeeper"),
        ".agents/ferryman.md": whole("ferryman"),
        ".rules/tide.md": always("Ours: the tide is high tonight."),
        ".prompts/tool-notices.md": "---\nformat: lines\n---\nfailed: {{tool}} failed.\n",
        ".tools/task.md": "Our task.\n",
      },
      global: {
        ".rules/sluicer/tide.md": always("His: the sluice stands open tonight."),
        ".prompts/sluicer/tool-notices.md": "---\nformat: lines\n---\nfailed: The sluice jammed on {{tool}}.\n",
        ".tools/sluicer/task.md": "His task, at the sluice.\n",
      },
    });
    const g = loadGuidance(moving(b, { definitions: { sluicer: "lockkeeper" } }), scope);
    const rules = async (agent: string) => (await g.stack(agent)).entries.flatMap((entry) => (entry.kind === "rule" ? [entry.text?.trim()] : []));
    expect(await rules("lockkeeper")).toEqual(["His: the sluice stands open tonight."]);
    expect(await rules("ferryman")).toEqual(["Ours: the tide is high tonight."]);
    expect((await g.rules()).find((rule) => rule.path === "@global/.rules/sluicer/tide.md")).toMatchObject({ name: "lockkeeper/tide", inForce: true });
    const as = g.as("lockkeeper");
    const notices = await as.part("tool-notices");
    expect(notices?.format === "lines" ? notices.line("failed", { tool: "task" }) : undefined).toBe("The sluice jammed on task.");
    const task = await as.tool("task");
    expect(task?.format === "template" ? task.render().text.trim() : undefined).toBe("His task, at the sluice.");
    expect(said(await g.problems(), "@global/")).toEqual([]);
  });

  test("a wording file kept under the old name beside one of the new name at its level is said and not read: the new one's is", async () => {
    b = await bench({
      shipped: { ".prompts/tool-notices.md": "---\nformat: lines\n---\nfailed: {{tool}} failed.\n" },
      global: {
        ".prompts/sluicer/tool-notices.md": "---\nformat: lines\n---\nfailed: The old sluice jammed on {{tool}}.\n",
        ".prompts/lockkeeper/tool-notices.md": "---\nformat: lines\n---\nfailed: The new lock jammed on {{tool}}.\n",
      },
    });
    const g = loadGuidance(moving(b, { definitions: { sluicer: "lockkeeper" } }), scope);
    const notices = await g.as("lockkeeper").part("tool-notices");
    expect(notices?.format === "lines" ? notices.line("failed", { tool: "task" }) : undefined).toBe("The new lock jammed on task.");
    expect(said(await g.problems(), "@global/")).toEqual([
      ["@global/.prompts/sluicer/tool-notices.md", undefined, "`@global/.prompts/sluicer/tool-notices.md` is kept under sluicer, which is lockkeeper now, and `@global/.prompts/lockkeeper/tool-notices.md` stands at the same level. This one is not read."],
    ]);
  });

  test("that moved twice is followed to its end: the user's folder kept under the first name is the last name's, listed once, with no name between beside it", async () => {
    b = await bench({
      shipped: { ".agents/beacon.md": "---\nname: beacon\ndescription: Keeps the beacon of the point.\ntools: []\nreads: []\n---\nThe beacon.\n" },
      global: { ".agents/keeper/config.yml": 'effort: "low"\n', ".agents/warden/skills.yml": 'skills:\n  tides: "when"\n', ".skills/tide-tables/SKILL.md": skill("tide-tables", "How the tides of the point are reckoned.") },
    });
    const g = loadGuidance(moving(b, { definitions: { keeper: "warden", warden: "beacon" }, skills: { tides: "neaps", neaps: "tide-tables" } }), scope);
    expect((await g.definitions()).map((one) => one.name)).toEqual(["beacon"]);
    const beacon = await g.definition("keeper");
    expect(beacon).toMatchObject({ name: "beacon", effort: "low", skills: { "tide-tables": "when" } });
    expect([await g.definition("warden"), await g.definition("beacon")]).toEqual([beacon, beacon]);
    expect(beacon?.keys.key("config", "effort")?.source.path).toBe("@global/.agents/keeper/config.yml");
  });

  test("that name each other in a circle are said once where the tree says its problems, in the table's order, and none of them is read as moved", async () => {
    const whole = (name: string) => `---\nname: ${name}\ndescription: Keeps the ${name} of the point.\ntools: []\nreads: []\n---\nThe ${name}.\n`;
    b = await bench({ global: { ".agents/keeper.md": whole("keeper"), ".agents/warden.md": whole("warden"), ".agents/beacon.md": whole("beacon"), ".agents/lamp.md": whole("lamp") } });
    const g = loadGuidance(moving(b, { definitions: { lamp: "warden", warden: "beacon", keeper: "warden", beacon: "keeper" } }), scope);
    expect((await g.definitions()).map((one) => one.name)).toEqual(["beacon", "keeper", "warden"]);
    expect([(await g.definition("keeper"))?.name, (await g.definition("warden"))?.name, (await g.definition("beacon"))?.name, (await g.definition("lamp"))?.name]).toEqual(["keeper", "warden", "beacon", "warden"]);
    expect((await g.problems()).filter((one) => one.path === "")).toEqual([{ path: "", message: "The names that moved name each other in a circle (warden, keeper, beacon). None of them is read as moved." }]);
  });

  test("kept at one level under more than one name it bore, with none under the name it bears, is read from the name it bore last, whichever the listing gives first; each other is said and not read; and so for a skill", async () => {
    b = await bench({
      shipped: { ".agents/beacon/agent.yml": 'description: "Keeps the beacon."\n', ".agents/oak/agent.yml": 'description: "Keeps the oak of the point."\n' },
      global: {
        ".agents/keeper/config.yml": 'effort: "low"\n',
        ".agents/warden/config.yml": 'effort: "high"\n',
        ".agents/yew/config.yml": 'effort: "low"\n',
        ".agents/ash/config.yml": 'effort: "high"\n',
        ".skills/tides/SKILL.md": skill("tides", "The old reckoning of the tides."),
        ".skills/neaps/SKILL.md": skill("neaps", "The newer reckoning of the tides."),
      },
    });
    const g = loadGuidance(moving(b, { definitions: { keeper: "warden", warden: "beacon", yew: "ash", ash: "oak" }, skills: { tides: "neaps", neaps: "tide-tables" } }), scope);
    const [beacon, oak] = await Promise.all([g.definition("beacon"), g.definition("oak")]);
    expect([beacon?.effort, beacon?.keys.key("config", "effort")?.source.path, oak?.effort, oak?.keys.key("config", "effort")?.source.path]).toEqual(["high", "@global/.agents/warden/config.yml", "high", "@global/.agents/ash/config.yml"]);
    expect((await g.skill("tide-tables"))?.description).toBe("The newer reckoning of the tides.");
    expect(said(await g.problems(), "@global/").sort()).toEqual([
      ["@global/.agents/keeper/config.yml", undefined, "`@global/.agents/keeper/config.yml` is kept under keeper, which is beacon now, and `@global/.agents/warden/config.yml` stands at the same level. This one is not read."],
      ["@global/.agents/yew/config.yml", undefined, "`@global/.agents/yew/config.yml` is kept under yew, which is oak now, and `@global/.agents/ash/config.yml` stands at the same level. This one is not read."],
      ["@global/.skills/tides/SKILL.md", undefined, "`@global/.skills/tides/SKILL.md` is kept under tides, which is tide-tables now, and `@global/.skills/neaps/SKILL.md` stands at the same level. This one is not read."],
    ]);
  });

  test("kept at one level under names it bore as many steps from the name it bears, is read from the one whose entry stands later in the table, in either order of it, and through a name between; the other is said and not read; and so for a skill", async () => {
    b = await bench({
      shipped: { ".agents/oak/agent.yml": 'description: "Keeps the oak of the point."\n' },
      global: {
        ".agents/elm/config.yml": 'effort: "low"\n',
        ".agents/yew/config.yml": 'effort: "high"\n',
        ".skills/tides/SKILL.md": skill("tides", "The reckoning of the tides kept as tides."),
        ".skills/neaps/SKILL.md": skill("neaps", "The reckoning of the tides kept as neaps."),
      },
    });
    /** Where oak's effort is read from, the skill read as tide-tables, and the files said under the user's global level. */
    const read = async (table: Moved) => {
      const g = loadGuidance(moving(b!, table), scope);
      return [(await g.definition("oak"))?.keys.key("config", "effort")?.source.path, (await g.skill("tide-tables"))?.description, said(await g.problems(), "@global/").sort()];
    };
    /** The problem of a file kept under `was`, which is `now` now, beside `read`, the one read. */
    const keptBeside = (path: string, was: string, now: string, read: string): [string, number | undefined, string] => [path, undefined, `\`${path}\` is kept under ${was}, which is ${now} now, and \`${read}\` stands at the same level. This one is not read.`];
    const ELM = "@global/.agents/elm/config.yml";
    const YEW = "@global/.agents/yew/config.yml";
    const TIDES = "@global/.skills/tides/SKILL.md";
    const NEAPS = "@global/.skills/neaps/SKILL.md";
    // Both straight to one name: the entry that stands later was borne last.
    expect(await read({ definitions: { elm: "oak", yew: "oak" }, skills: { tides: "tide-tables", neaps: "tide-tables" } })).toEqual([YEW, "The reckoning of the tides kept as neaps.", [keptBeside(ELM, "elm", "oak", YEW), keptBeside(TIDES, "tides", "tide-tables", NEAPS)]]);
    expect(await read({ definitions: { yew: "oak", elm: "oak" }, skills: { neaps: "tide-tables", tides: "tide-tables" } })).toEqual([ELM, "The reckoning of the tides kept as tides.", [keptBeside(YEW, "yew", "oak", ELM), keptBeside(NEAPS, "neaps", "tide-tables", TIDES)]]);
    // Both two steps away, through a name between: yew's and neaps' entries stand later.
    expect(await read({ definitions: { elm: "ash", ash: "oak", yew: "ash" }, skills: { tides: "almanac", almanac: "tide-tables", neaps: "almanac" } })).toEqual([YEW, "The reckoning of the tides kept as neaps.", [keptBeside(ELM, "elm", "oak", YEW), keptBeside(TIDES, "tides", "tide-tables", NEAPS)]]);
  });
});
