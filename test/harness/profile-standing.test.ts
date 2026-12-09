// A standing session's own profile and a job's first agent's (release 1.2.2's design, sections 4
// and 7): `standing.<key>.profile` and `agents.<definition>.jobs.profile` stand before build 1's
// order, field by field, each at its nearest row; a field they leave open goes on as every agent's;
// with neither set, everything is as it was. Then the same through a whole turn and a job on the
// folder host: the stretch, and the job's first agent, run on the connection their profile names.
// The config files are a host's; every name and text is invented.
import { afterEach, expect, test } from "bun:test";
import type { ConnectionList, ConnectionView, FilesPort, JsonObject, Layer, ModelsApi, Scope } from "../../src/contract";
import { loadGuidance } from "../../src/files";
import { connectionOf } from "../../src/harness/means";
import { GROUPS, readSettingsOf, type RunAt, type RunOf, type Settings } from "../../src/harness/settings";
import { request, type Stage, stage } from "./support";

const SCOPE: Scope = { user: "user-wren", chat: "chat-harbour", session: "s1" };
const GLOBAL_FILE = "@global/config.yml";
const CHAT_FILE = "config.yml";
const LAYERS: Layer[] = [
  { level: "shipped", mount: "@shipped/", folders: {} },
  { level: "global", mount: "@global/", folders: {}, config: "config.yml" },
  { level: "chat", mount: "", folders: {}, config: "config.yml" },
];
const QUIET = (): void => {};
const LOG = { debug: QUIET, info: QUIET, warn: QUIET, error: QUIET };

/** The settings a global and a chat config file set, as JSON, which is YAML. */
async function settingsOf(configs: { global?: JsonObject; chat?: JsonObject }): Promise<Settings> {
  const texts: Record<string, string> = {};
  if (configs.global !== undefined) texts[GLOBAL_FILE] = JSON.stringify(configs.global);
  if (configs.chat !== undefined) texts[CHAT_FILE] = JSON.stringify(configs.chat);
  const elsewhere = (): never => {
    throw new Error("Reading settings asks for the layers and the config files alone.");
  };
  const files: FilesPort = {
    layers: async () => LAYERS,
    read: async (_scope, path) => {
      const text = texts[path];
      if (text === undefined) return { status: "missing", path };
      return { status: "read", path, level: path === CHAT_FILE ? "chat" : "global", kind: "yours", text, start: 1, end: 1, lines: 1, bytes: text.length, hash: "", modified: 0 };
    },
    readBytes: elsewhere,
    places: elsewhere,
    find: elsewhere,
    write: elsewhere,
  };
  return readSettingsOf(GROUPS, loadGuidance(files, SCOPE), files, SCOPE, LOG);
}

function connection(id: string, name: string, model: string): ConnectionView {
  return { id, name, provider: "deepseek", auth: "key", model, default: false, key: { set: true, waiting: false } };
}

/** Three connections, Harbour the default. */
const LIST: ConnectionList = { default: "c-harbour", providers: [], connections: [connection("c-harbour", "Harbour", "harbour-model"), connection("c-lantern", "Lantern", "lantern-model"), connection("c-tide", "Tide", "tide-model")] };
const CONNECTIONS = { list: async () => LIST } as unknown as ModelsApi;

/** What an agent of `definition` runs on, at `at`: its connection's name, the model and the effort its choice names (null: the connection's own). */
async function runsOn(configs: { global?: JsonObject; chat?: JsonObject }, definition: RunOf, at?: RunAt): Promise<{ connection: string; model: string | null; effort: string | null }> {
  const found = await connectionOf(CONNECTIONS, SCOPE, definition, LOG, await settingsOf(configs), at);
  return { connection: found.label, model: found.choice.model ?? null, effort: found.choice.effort ?? null };
}

const GM: RunOf = { name: "gm", model: "Harbour", effort: "low", lane: "world", tier: "head" };

/** A profile in force, a session's and a job's, each with rows of its own. */
const PROFILES: JsonObject = {
  everyday: { "*": { connection: "Harbour", model: "everyday-model", effort: "medium" } },
  // Sets the connection by the lane's row and the effort by every agent's; leaves the model open.
  tide: { "lane:world": { connection: "Tide" }, "*": { effort: "high" } },
  night: { gm: { connection: "Lantern", model: "night-model" } },
};

test("a standing session's profile stands over the agent's own settings and the profile in force, field by field at its nearest row; what it leaves open goes on as every agent's", async () => {
  const global = { profile: "everyday", profiles: PROFILES, agents: { gm: { connection: "Lantern", model: "own-model" } }, standing: { gm: { profile: "tide" } } };

  // The session's profile gives the connection (its lane's row) and the effort (its `*` row); the model, which it leaves open, is the agent's own.
  expect(await runsOn({ global }, GM, { key: "gm" })).toEqual({ connection: "Tide", model: "own-model", effort: "high" });
  // Another session's key, or none, is as today: the agent's own connection and model, the effort of the profile in force.
  expect(await runsOn({ global }, GM, { key: "character:c-12" })).toEqual({ connection: "Lantern", model: "own-model", effort: "medium" });
  expect(await runsOn({ global }, GM)).toEqual({ connection: "Lantern", model: "own-model", effort: "medium" });
});

test("a chat sets a session's profile for itself, `~` lifts the global one, and a name no profile has is no profile", async () => {
  const global = { profiles: PROFILES, standing: { gm: { profile: "tide" }, "ensemble:harlow": { profile: "night" } } };

  expect(await runsOn({ global, chat: { standing: { gm: { profile: "night" } } } }, GM, { key: "gm" })).toEqual({ connection: "Lantern", model: "night-model", effort: "low" });
  expect(await runsOn({ global, chat: { standing: { gm: { profile: null } } } }, GM, { key: "gm" })).toEqual({ connection: "Harbour", model: null, effort: "low" });
  expect(await runsOn({ global: { ...global, standing: { gm: { profile: "nowhere" } } } }, GM, { key: "gm" })).toEqual({ connection: "Harbour", model: null, effort: "low" });
  // A key that holds a colon is a key like any other.
  expect(await runsOn({ global }, GM, { key: "ensemble:harlow" })).toEqual({ connection: "Lantern", model: "night-model", effort: "low" });
});

test("a job's first agent runs on its definition's profile for jobs, after its session's where it stands; no other agent does", async () => {
  const global = { profile: "everyday", profiles: PROFILES, agents: { gm: { jobs: { profile: "night" } } }, standing: { gm: { profile: "tide" } } };

  expect(await runsOn({ global }, GM, { job: true })).toEqual({ connection: "Lantern", model: "night-model", effort: "medium" });
  // A job whose agent stands: the session's profile first, field by field, then the job's, then the profile in force.
  expect(await runsOn({ global }, GM, { key: "gm", job: true })).toEqual({ connection: "Tide", model: "night-model", effort: "high" });
  // The same agent as no job's first agent, or another definition as one: the profile in force.
  expect(await runsOn({ global }, GM)).toEqual({ connection: "Harbour", model: "everyday-model", effort: "medium" });
  expect(await runsOn({ global }, { name: "scribe" }, { job: true })).toEqual({ connection: "Harbour", model: "everyday-model", effort: "medium" });
});

// ---------------------------------------------------------------- through the folder host

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const CHIEF = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [say]\n---\nFixture chief: you run the turn.\n";
const SEER = "---\nname: seer\ndescription: Fixture seer.\nmodel: default\nstanding: true\ntools: []\n---\nFixture seer: answer what you are asked.\n";
const COUNTER = "---\nname: counter\ndescription: Fixture counter.\nmodel: default\ntools: []\n---\nFixture counter: count what you are asked to.\n";
const FILES = { ".agents/chief.md": CHIEF, ".agents/seer.md": SEER, ".agents/counter.md": COUNTER };
const PROFILE_TABLES = ["profiles:", "  lamplight:", '    "*": { connection: lamp-line }', "  ledger:", "    counter: { connection: ledger-line }"];

/** The connection each agent of a definition started on, as the trace names it, in order. */
function startedOn(s: Stage, definition: string): string[] {
  return s.trace.of("agent_started").flatMap((record) => (record.event.definition === definition ? [record.event.connection] : []));
}

test("a standing session's stretch runs on the connection its session's profile names, over the agent's own; the lead, of no session, as before", async () => {
  const s = (open = await stage({
    config: [...PROFILE_TABLES, "agents:", "  seer: { connection: own-line }", "standing:", "  seer: { profile: lamplight }", ""].join("\n"),
    files: FILES,
    answers: [{ pieces: [{ call: "say", args: { to: "@seer", text: "Fixture words: what does the lamp show?", wait: true }, id: "s-1" }] }, { pieces: [{ text: "The lamp shows the harbour." }] }, { pieces: [{ text: "<reply>The lamp shows the harbour.</reply>" }] }],
  }));

  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  expect(startedOn(s, "seer")).toEqual(["lamp-line"]);
  expect(startedOn(s, "chief")).toEqual(["default"]);
});

test("a job's first agent runs on its definition's profile for jobs, and the job is counted on that connection", async () => {
  const s = (open = await stage({
    config: [...PROFILE_TABLES, "agents:", "  counter:", "    jobs: { profile: ledger }", "connections:", "  ledger-line:", "    jobs: { perDay: 5 }", ""].join("\n"),
    files: FILES,
    answers: [{ pieces: [{ text: "Seven bells." }] }],
  }));

  const started = await s.harness.jobs.start(request("t1").scope, { agent: "counter", brief: "Fixture brief: count the bells." });
  if ("refused" in started) throw new Error(`The job was refused: ${started.refused}`);
  await s.trace.seen((record) => record.event.kind === "job" && record.event.job.state === "done");

  expect(startedOn(s, "counter")).toEqual(["ledger-line"]);
  expect(await s.harness.jobs.dayCount({ user: started.scope.user }, "ledger-line")).toMatchObject({ count: 1, max: 5 });
});

test("a stream rule that interrupts a stretch reads the connection of its session's profile: set there to remind, it reminds", async () => {
  const rule = "---\ndescription: Fixture lamp-talk.\nagents: [seer]\nscope: [text]\ncondition: 'lamp shows'\n---\nFixture: say what the lamp lights.\n";
  const s = (open = await stage({
    config: [...PROFILE_TABLES, "agents:", "  seer: { connection: own-line }", "standing:", "  seer: { profile: lamplight }", "connections:", "  lamp-line:", "    rules: { interrupt: remind }", ""].join("\n"),
    files: { ...FILES, ".rules/lamp-talk.md": rule },
    answers: [{ pieces: [{ call: "say", args: { to: "@seer", text: "Fixture words: what does the lamp show?", wait: true }, id: "s-1" }] }, { pieces: [{ text: "The lamp shows the harbour." }] }, { pieces: [{ text: "It lights the quay." }] }, { pieces: [{ text: "<reply>The lamp shows the harbour.</reply>" }] }],
  }));

  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  expect(startedOn(s, "seer")).toEqual(["lamp-line"]);
  expect(s.trace.of("rule_fired").map((record) => `${record.event.firing.rule} ${record.event.firing.action}`)).toEqual(["lamp-talk remind"]);
});

test("the lead, whose key is its definition's name, runs on no session's profile, and a rule's stop check reads the connection it runs on", async () => {
  const rule = "---\ndescription: Fixture chief-talk.\nagents: [chief]\nscope: [text]\ncondition: 'harbour lies'\n---\nFixture: say where the harbour lies.\n";
  const s = (open = await stage({
    config: [...PROFILE_TABLES, "standing:", "  chief: { profile: lamplight }", "connections:", "  lamp-line:", "    rules: { interrupt: remind }", ""].join("\n"),
    files: { ...FILES, ".rules/chief-talk.md": rule },
    answers: [{ pieces: [{ text: "The harbour lies east." }] }, { pieces: [{ text: "<reply>East of the point.</reply>" }] }],
  }));

  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  expect(startedOn(s, "chief")).toEqual(["default"]);
  // On its own connection a rule that interrupts stops the call; the session's profile, which it does not run on, would remind.
  expect(s.trace.of("rule_fired").map((record) => `${record.event.firing.rule} ${record.event.firing.action}`)).toEqual(["chief-talk cut"]);
});
