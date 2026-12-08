// A definition kept as a folder (`4.01-definitions.md`, sections 2, 2.1, 3.1, 3.3, 7 and 8.2): found
// two deep at each level, its YAML files read with the keys of section 2.1, each key resolved for one
// run by the one order (the section, the closest entry, the level, the folder), `~` as section 3.1's
// table has it, its prompt in parts that each stand alone in the stack, a whole file of its name read
// in the place of every folder of ours, and names that moved read as the new ones. The agents, the
// skills, the connections and every line of the files here are invented.

import { afterEach, describe, expect, test } from "bun:test";
import type { Moved } from "../../src/contract/index";
import { changes, loadGuidance, mayStart } from "../../src/files/index";
import { openingOf } from "../../src/harness/opening";
import { readSettings } from "../../src/harness/settings/index";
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

describe("found", () => {
  test("an agent is its agent.yml or a part of its prompt at some level; a folder of keys alone is nobody's, and a folder for many agents holds YAML alone", async () => {
    b = await bench({
      shipped: { ".agents/keeper/agent.yml": AGENT },
      global: { ".agents/pilot/identity.md": "The pilot of the point.\n", ".agents/_all/note.md": "Read me.\n" },
      chat: { "agents/drifter/config.yml": 'effort: "low"\n' },
    });
    const g = loadGuidance(b.host.files, scope);
    expect((await g.definitions()).map((one) => one.name)).toEqual(["keeper", "pilot"]);
    expect(await g.definition("drifter")).toBeUndefined();
    const said = (await g.problems()).filter((one) => one.path.includes("drifter") || one.path.includes("_all"));
    expect(said.map((one) => [one.path, one.message])).toEqual([
      ["@global/.agents/_all/note.md", "`_all` is a folder for many agents and holds YAML alone. `note.md` is not read."],
      ["agents/drifter/", "`drifter` holds keys and belongs to no agent: no level has an `agent.yml`, a prompt part or a whole file of that name. None of it is read."],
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
    expect(job?.keys.key("config", "effort")?.source).toEqual({ key: "as.job.effort", path: "@global/.agents/keeper/config.yml", level: "global", line: 4 });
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
    expect(keeper?.keys.key("config", "effort")?.source).toEqual({ key: "effort", path: "@character/agents/keeper/config.yml", level: "character", line: 1 });
    expect(keeper?.limits.calls).toBe(7);
    expect(keeper?.keys.key("config", "limits.calls")).toEqual({ value: 7, ours: false, source: { key: "limits.calls", path: "@global/.agents/keeper/config.yml", level: "global", line: 3 } });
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
      [5, "`temper` is no key of `config.yml`: at its top it takes `connection`, `model`, `effort`, `sampling`, `cacheRetention`, `toolsAs`, `limits` and `jobs`. It is left out."],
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
    expect(keeper?.sources).toContainEqual({ key: "description", path: "@global/.agents/keeper/agent.yml", level: "global", line: 1, heldBy: "@character/agents/keeper.md" });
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
      return openingOf({ guidance: g, agent: "keeper", definition: await g.definition("keeper"), tools: [], isTool: () => false, skills: undefined });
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
});
