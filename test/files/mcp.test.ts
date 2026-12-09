// His servers' file in Pi's shape (`mcpServers`) beside the older one (`servers`), read by Pi's schema
// of an entry: what each server comes to, and the sentence each mistake is said in. Every server, name
// and value is invented.
import { expect, test } from "bun:test";
import { createFacts, loadGuidance } from "../../src/files/index";
import { parseMcp, toolMovesOf } from "../../src/files/mcp";
import { toolTextOf } from "../../src/tools/kit";
import { author, bench, scope } from "./support";

const read = (body: unknown) => {
  const text = JSON.stringify(body);
  return parseMcp({ status: "read", path: ".tools/mcp.json", level: "global", kind: "yours", text, start: 1, end: 1, lines: 1, bytes: Buffer.byteLength(text), hash: "0".repeat(64), modified: 0 });
};
/** The problems of one server of Pi's shape, as the Files page says them. */
const problemsOf = (entry: unknown, name = "harbor") => read({ mcpServers: { [name]: entry } }).problems.map((problem) => problem.message);

test("a server of Pi's shape started by a command: its line quoted, its folder, its variables naming their secrets with text around them, and its own time and protocol", () => {
  const { servers, problems } = read({ mcpServers: { harbor: { command: "harbor server", args: ["--port", "0"], cwd: "tools", env: { TOKEN: "Bearer ${harbor-key}" }, description: " The harbor. ", timeout: 2.5, protocol: "2026-07-28" } } });
  expect(problems).toEqual([]);
  expect(servers[0]?.server).toEqual({
    name: "harbor",
    runs: { command: "'harbor server' --port 0", cwd: "tools" },
    env: { TOKEN: [{ text: "Bearer " }, { secret: "harbor-key" }] },
    description: "The harbor.",
    timeout: 2.5,
    protocol: "2026-07-28",
    path: ".tools/mcp.json",
    level: "global",
  });
});

test("a server of Pi's shape reached at a url: its headers and its sign-in's own fields, its client secret named; `auto` protocol is the default", () => {
  const { servers, problems } = read({ mcpServers: { beacon: { url: "https://beacon.example/mcp", type: "http", protocol: "auto", headers: { "x-key": "${beacon-key}" }, oauth: { clientId: "harbor-client", clientSecret: "${beacon-client}", callbackPort: 33418, scope: "read", clientRegistration: "dcr" } } } });
  expect(problems).toEqual([]);
  expect(servers[0]?.server?.runs).toEqual({ address: "https://beacon.example/mcp", headers: { "x-key": [{ secret: "beacon-key" }] }, oauth: { clientId: "harbor-client", clientSecret: [{ secret: "beacon-client" }], callbackPort: 33418, scope: "read", clientRegistration: "dcr" } });
  expect(servers[0]?.server?.protocol).toBeUndefined();
});

test("the line a server's switch allows holds the folder it starts in, after its command line", () => {
  expect(read({ mcpServers: { harbor: { command: "node", args: ["./server.js"], cwd: "tools" } } }).servers[0]?.written).toBe("node ./server.js (in tools)");
  expect(read({ mcpServers: { harbor: { command: "node", args: ["./server.js"] } } }).servers[0]?.written).toBe("node ./server.js");
});

test("a server its file switches off is read, and marked off", () => {
  expect(read({ mcpServers: { harbor: { command: "harbor", enabled: false } } }).servers[0]?.server?.off).toBe(true);
});

test("both shapes are read from one file; a server named under both is read under neither, said once", () => {
  const { servers, problems } = read({ servers: { tide: { command: "tide" }, harbor: { command: "harbor" } }, mcpServers: { beacon: { url: "https://beacon.example/mcp" }, harbor: { command: "harbor" } } });
  expect(servers.map((one) => [one.name, one.server !== undefined])).toEqual([
    ["harbor", false],
    ["tide", true],
    ["beacon", true],
  ]);
  expect(problems.map((problem) => problem.message)).toEqual(["Server harbor: It is named under both `servers` and `mcpServers`, and is read under neither: keep one."]);
});

test("a file of neither shape, and an `mcpServers` that is no object, are each said", () => {
  expect(read({ tools: {} }).problems.map((problem) => problem.message)).toEqual(['mcp.json is one JSON object whose `servers` or `mcpServers` names each server: `{ "servers": { "search": { "command": "uvx", "args": ["search-server"] } } }`.']);
  expect(read({ mcpServers: [] }).problems.map((problem) => problem.message)).toEqual(['`mcpServers` names each server: `{ "mcpServers": { "search": { "command": "uvx", "args": ["search-server"] } } }`.']);
});

test("each mistake in a server of Pi's shape is said in its own sentence, and the server is left out", () => {
  const cases: [unknown, string[]][] = [
    [[], ["A server is an object: a `command` it is started by, or a `url` it is reached at."]],
    [{}, ["A server is started by a `command` or reached at a `url`: one of the two."]],
    [{ command: "harbor", url: "https://beacon.example/mcp" }, ["A server is started by a `command` or reached at a `url`: one of the two."]],
    [{ url: "https://beacon.example/sse", type: "sse" }, ["`type` is `sse`, the older way of reaching a server, which is not spoken: a server reached at a `url` speaks streamable HTTP."]],
    [{ command: 3 }, ["`command` is text."]],
    [{ command: "harbor", args: ["a", 2] }, ["`args` is a list of texts."]],
    [{ command: "harbor", env: { KEY: 2 } }, ["`env.KEY` is text."]],
    [{ command: "harbor", env: [] }, ["`env` is names with a text each."]],
    [{ command: "harbor", enabled: "no" }, ["`enabled` is true or false."]],
    [{ command: "harbor", timeout: "1" }, ["`timeout` is a number."]],
    [{ command: "harbor", timeout: 0 }, ["`timeout` is a number above 0."]],
    [{ command: "harbor", protocol: "1999" }, ["`protocol` is one of `auto` or `2026-07-28`."]],
    [{ command: "harbor", headers: {} }, ["`headers` goes with `url`, and is not read for a command."]],
    [{ url: "https://beacon.example/mcp", cwd: "tools" }, ["`cwd` goes with `command`, and is not read for a url."]],
    [{ command: "harbor", colour: "red" }, ["`colour` is no field of a server, and is not read. A server takes `type`, `command`, `args`, `env`, `cwd`, `description`, `enabled`, `timeout` or `protocol`."]],
    [{ url: "ftp://beacon.example/mcp" }, ["`url` is a whole http or https address."]],
    [{ command: "harbor", env: { KEY: "harbor-secret-value" } }, ['`env.KEY` holds its value written out. No value is written in this file: keep it as a secret, and name the secret here as `"${search-key}"`.']],
    [{ command: "harbor", env: { KEY: "${harbor key}" } }, ["`env.KEY` names `${harbor key}`, which cannot be a secret's name: a name is letters, digits, `_`, `-` and `.`."]],
    [{ url: "https://beacon.example/mcp", oauth: "yes" }, ['`oauth` is an object of the sign-in\'s own fields: `{ "clientName": "Harbor tools" }`.']],
    [{ url: "https://beacon.example/mcp", oauth: { callbackPort: 70000 } }, ["`oauth.callbackPort` is a port, a whole number from 1 to 65535."]],
    [{ url: "https://beacon.example/mcp", oauth: { callbackPort: 1.5 } }, ["`oauth.callbackPort` is a whole number."]],
    [{ url: "https://beacon.example/mcp", oauth: { clientName: " " } }, ["`oauth.clientName` is the name the server shows for this application, and may not be empty."]],
    [{ url: "https://beacon.example/mcp", oauth: { callbackUrl: "http://beacon.example/callback" } }, ["`oauth.callbackUrl` is an http address on this machine, with no query and no fragment: `http://127.0.0.1:33418/callback`."]],
    [{ url: "https://beacon.example/mcp", oauth: { callbackUrl: "http://127.0.0.1:4000/callback", callbackPort: 5000 } }, ["`oauth.callbackUrl` and `oauth.callbackPort` name different ports."]],
    [{ url: "https://beacon.example/mcp", oauth: { clientRegistration: "cimd" } }, ["`oauth.clientRegistration` is `auto` or `dcr`: a client's own document (`cimd`) is not offered here."]],
    [{ url: "https://beacon.example/mcp", oauth: { clientRegistration: "own" } }, ["`oauth.clientRegistration` is one of `auto` or `dcr`."]],
    [{ url: "https://beacon.example/mcp", oauth: { authServerMetadataUrl: "http://auth.example/meta" } }, ["`oauth.authServerMetadataUrl` is a whole https address, or an http one on this machine."]],
    [{ url: "https://beacon.example/mcp", oauth: { clientSecret: "harbor-secret-value" } }, ['`oauth.clientSecret` holds its value written out. No value is written in this file: keep it as a secret, and name the secret here as `"${search-key}"`.']],
    [{ url: "https://beacon.example/mcp", headers: { Authorization: "${beacon-key}" }, oauth: {} }, ["`oauth` stands beside an `Authorization` header: a server is signed in to or sent that header, not both."]],
  ];
  for (const [entry, said] of cases) expect({ entry, said: problemsOf(entry) }).toEqual({ entry, said: said.map((one) => `Server harbor: ${one}`) });
  expect(read({ mcpServers: { harbor: { command: 3 } } }).servers[0]?.server).toBeUndefined();
});

test("an unknown field of a sign-in names the fields a sign-in takes", () => {
  const said = problemsOf({ url: "https://beacon.example/mcp", oauth: { colour: "red" } });
  expect(said).toEqual(["Server harbor: `oauth.colour` is no field of a server, and is not read. A server takes `oauth.clientId`, `oauth.clientSecret`, `oauth.callbackPort`, `oauth.callbackUrl`, `oauth.scope`, `oauth.clientName`, `oauth.clientRegistration` or `oauth.authServerMetadataUrl`."]);
});

test("a server's tool named in the former form is Pi's name now, by the longest server's name it begins with; and back", () => {
  const moves = toolMovesOf(["harbor", "harbor-east"]);
  expect(moves.tool("harbor_tide")).toBe("mcp__harbor__tide");
  expect(moves.tool("harbor-east_bell-rope")).toBe("mcp__harbor_east__bell_rope");
  expect(moves.tool("file_read")).toBe("file_read");
  expect(moves.tool("mcp__harbor__tide")).toBe("mcp__harbor__tide");
  expect(moves.formerly("mcp__harbor__tide")).toEqual(["harbor_tide"]);
  expect(moves.formerly("file_read")).toEqual([]);
  expect(toolMovesOf([]).none).toBe(true);
});

test("a name of the former form in an agent's tools.yml, in a rule's glob and in the name of a tool's file reaches the tool by its name now", async () => {
  const b = await bench({
    global: {
      ".tools/mcp.json": JSON.stringify({ mcpServers: { harbor: { command: "harbor" } } }),
      ".tools/harbor_tide.md": "The harbor's tide table, as the keeper reads it.\n",
      ".agents/keeper/agent.yml": 'description: "Keeps the lamp of the point."\n',
      ".agents/keeper/tools.yml": 'tools:\n  harbor_tide: "held"\n',
    },
    chat: { "rules/tide-watch.md": "---\ndescription: Fixture.\nagents: all\nscope: [arguments:harbor_*]\ncondition: 'spring'\n---\nA spring tide was asked of {{tool}}.\n" },
  });
  try {
    const guidance = loadGuidance(b.host.files, scope);
    expect((await guidance.definition("keeper"))?.tools).toEqual(["mcp__harbor__tide"]);
    expect(toolTextOf(await guidance.tool("mcp__harbor__tide"))?.description).toBe("The harbor's tide table, as the keeper reads it.");
    const run = await guidance.ruleRun({ facts: createFacts(b.host.facts, () => ({})), patternTime: 50 });
    const fired = await run.toolCall(author, { id: "c1", tool: "mcp__harbor__tide", args: { tide: "spring" } });
    expect(fired.remind.map((one) => one.text)).toEqual(["A spring tide was asked of mcp__harbor__tide.\n"]);
  } finally {
    await b.close();
  }
});
