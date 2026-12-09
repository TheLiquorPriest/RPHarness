// His MCP servers (§5.4 "Tools", P15): `<tools>/mcp.json` at any level, in either of two shapes, both
// read in one file. `{ "servers": { "<name>": … } }`, each started by a command (`command`, its `args`,
// and `env`: variables given the values of the secrets named) or reached at an address (`address`, and
// `headers`: each header given the value of the secret named). Or Pi's, `{ "mcpServers": { "<name>": … } }`,
// read by Pi's own schema of an entry (pi-mcp's `McpStdioServerSchema` and `McpHttpServerSchema`): a
// `command` and its `args`, `env` and `cwd`, or a `url`, its `headers` and its `oauth`; `description`,
// `enabled`, `timeout` and `protocol` with either. In Pi's shape a value names its secrets as
// `${name}`, and may hold text around them; a value written out is a problem. No value is ever written in
// the file: the secrets document keeps them (C4). `description`, his words for what the server is for,
// is what a search finds it by while it waits to be switched on, when its tools are not yet known. A
// nearer level's server replaces a farther one's of the same name; a server named under both shapes of
// one file is read under neither. A server that cannot be read whole is a problem on the Files page, and
// left out; nothing is guessed.

import { McpHttpServerSchema, McpStdioServerSchema } from "@earendil-works/pi-mcp/config-schema";
import { compile } from "@earendil-works/pi-schema";
import type { FileText, LayerLevel } from "../contract/index";
import type { Problem } from "./api";

/** A name a server goes by: the family its tools are found under, and the front of their names. */
const SERVER_NAME = /^[A-Za-z0-9_-]{1,32}$/;

/** A value his file gives a variable, a header or a client secret: its text and the secrets it names, in order. */
export type SecretValue = readonly ({ text: string } | { secret: string })[];

/** How a server reached at an address signs in, as Pi's shape's `oauth` says (pi-mcp's `McpOAuthSettings`, its secret named). */
export interface McpOAuth {
  clientId?: string;
  clientSecret?: SecretValue;
  callbackPort?: number;
  callbackUrl?: string;
  scope?: string;
  clientName?: string;
  clientRegistration?: "auto" | "dcr";
  authServerMetadataUrl?: string;
}

/** An MCP server as his file writes it. */
export interface McpServer {
  name: string;
  /**
   * Exactly what it runs, as one command line (its command, then each argument quoted), with the folder it
   * runs in where his file names one; or the address it is reached at, with its headers' values.
   */
  runs: { command: string; cwd?: string } | { address: string; headers: Record<string, SecretValue>; oauth?: McpOAuth };
  /** For a server started by a command: each environment variable, with its value. */
  env: Record<string, SecretValue>;
  /** His words for what it is for: what a search finds it by while it waits. */
  description?: string;
  /** Switched off in his own file (Pi's shape's `enabled: false`): listed, never started. */
  off?: true;
  /** The seconds a request may go without a word from it (Pi's shape's `timeout`), over `mcp.callTimeoutSeconds`. */
  timeout?: number;
  /** The stateless revision of the protocol alone (Pi's shape's `protocol`). */
  protocol?: string;
  path: string;
  level: LayerLevel;
}

/**
 * A server's tool's name as RPH named it before Pi's naming: its server's name, then its own, joined by
 * `_`, every character outside `[A-Za-z0-9_-]` made `_`, cut to 64.
 */
export function formerToolName(server: string, tool: string): string {
  return `${server}_${tool}`.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64);
}

/** A server of a file as read: the server where it reads whole, what it runs or calls as far as it says, and why it is left out. */
export interface McpRead {
  name: string;
  path: string;
  level: LayerLevel;
  server?: McpServer;
  /** What its switch allows, where the file gives it: its command line (and, after it, the folder it starts in) or its address. */
  written?: string;
  problems: string[];
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** An argument as a shell reads it back: bare where it is plain, else in single quotes. */
function quoted(arg: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`;
}

/** Each name with the secret's name it is given, or a problem for what is not one. */
function secretNames(value: unknown, field: string, problem: (message: string) => void): Record<string, SecretValue> {
  const out: Record<string, SecretValue> = {};
  if (value === undefined) return out;
  if (!isObject(value)) {
    problem(`\`${field}\` gives each its secret's name: \`{ "API_KEY": "search-key" }\`.`);
    return out;
  }
  for (const [name, secret] of Object.entries(value)) {
    if (typeof secret === "string" && secret.trim() !== "") out[name] = [{ secret: secret.trim() }];
    else problem(`\`${field}\` gives ${name} no secret's name.`);
  }
  return out;
}

/** The servers of one `mcp.json`, each read or with its problems; a file that is not one is a problem of its own. */
export function parseMcp(file: FileText): { servers: McpRead[]; problems: Problem[] } {
  const problems: Problem[] = [];
  const fileProblem = (message: string) => problems.push({ path: file.path, level: file.level, message });
  let raw: unknown;
  try {
    raw = JSON.parse(file.text);
  } catch (error) {
    fileProblem(`mcp.json is not JSON (${error instanceof Error ? error.message : String(error)}), so none of its servers is read.`);
    return { servers: [], problems };
  }
  const old = isObject(raw) && isObject(raw.servers) ? raw.servers : undefined;
  const pi = isObject(raw) && isObject(raw.mcpServers) ? raw.mcpServers : undefined;
  if (old === undefined && (!isObject(raw) || raw.servers !== undefined || raw.mcpServers === undefined)) {
    fileProblem('mcp.json is one JSON object whose `servers` or `mcpServers` names each server: `{ "servers": { "search": { "command": "uvx", "args": ["search-server"] } } }`.');
  }
  if (isObject(raw) && raw.mcpServers !== undefined && pi === undefined) {
    fileProblem('`mcpServers` names each server: `{ "mcpServers": { "search": { "command": "uvx", "args": ["search-server"] } } }`.');
  }
  const servers: McpRead[] = [];
  const read = (name: string, own: string[], found: Omit<McpRead, "name" | "path" | "level" | "problems">): void => {
    for (const message of own) problems.push({ path: file.path, level: file.level, message: `Server ${name}: ${message}` });
    servers.push({ name, path: file.path, level: file.level, ...found, problems: own });
  };
  const both = new Set(Object.keys(old ?? {}).filter((name) => pi !== undefined && Object.hasOwn(pi, name)));
  for (const name of both) read(name, ["It is named under both `servers` and `mcpServers`, and is read under neither: keep one."], {});
  // In the file's order, the shapes as it writes them: of two servers whose names differ only in `-` and `_`, the later is not read.
  const shapes = isObject(raw) ? Object.keys(raw).flatMap((key): [Record<string, unknown>, typeof readOld][] => (key === "servers" && old !== undefined ? [[old, readOld]] : key === "mcpServers" && pi !== undefined ? [[pi, readPi]] : [])) : [];
  const named = new Map<string, string>();
  for (const [entries, reader] of shapes) {
    for (const [name, given] of Object.entries(entries)) {
      if (both.has(name)) continue;
      const other = named.get(namespaceOf(name));
      if (other !== undefined) {
        read(name, [sameNamespace(other)], {});
        continue;
      }
      named.set(namespaceOf(name), name);
      reader(name, given, file, read);
    }
  }
  return { servers, problems };
}

/** The namespace a server's tools are named in (Pi's `mcpNamespace`, less its `mcp__`): its name with `-` as `_`. */
export function namespaceOf(server: string): string {
  return server.replace(/-/g, "_");
}

/** What is said of a server whose name differs from another's only in `-` and `_`, and is not read. */
export function sameNamespace(other: string): string {
  return `its name differs from ${other}'s only in \`-\` and \`_\`, so the two would bear the same tools' names. This one is not read.`;
}

type Read = (name: string, own: string[], found: Omit<McpRead, "name" | "path" | "level" | "problems">) => void;

/** A server of the `servers` shape. */
function readOld(name: string, given: unknown, file: FileText, read: Read): void {
  const own: string[] = [];
  const problem = (message: string) => own.push(message);
  if (!SERVER_NAME.test(name)) problem(BAD_NAME);
  let runs: McpServer["runs"] | undefined;
  let written: string | undefined;
  let env: Record<string, SecretValue> = {};
  let description: string | undefined;
  let off = false;
  if (!isObject(given)) problem("A server is an object: a `command` it is started by, or an `address` it is reached at.");
  else {
    if (typeof given.description === "string" && given.description.trim() !== "") description = given.description.trim();
    else if (given.description !== undefined) problem("`description` is one line of text: what the server is for.");
    // `enabled` is read as in Pi's shape: false keeps the server listed and never started.
    if (given.enabled === false) off = true;
    else if (given.enabled !== undefined && given.enabled !== true) problem("`enabled` is true or false.");
    const command = typeof given.command === "string" && given.command.trim() !== "" ? given.command.trim() : undefined;
    const address = typeof given.address === "string" && given.address.trim() !== "" ? given.address.trim() : undefined;
    if ((command === undefined) === (address === undefined)) problem("A server is started by a `command` or reached at an `address`: one of the two.");
    else if (command !== undefined) {
      const args = given.args ?? [];
      if (!Array.isArray(args) || !args.every((a) => typeof a === "string")) problem('`args` is a list of the command\'s arguments, each text: `["--port", "0"]`.');
      else written = [command, ...args.map(quoted)].join(" ");
      if (given.headers !== undefined) problem("`headers` goes with `address`, and is not read for a command.");
      env = secretNames(given.env, "env", problem);
      if (written !== undefined) runs = { command: written };
    } else if (address !== undefined) {
      written = address;
      if (!isAddress(address)) problem("`address` is a whole http or https address.");
      if (given.args !== undefined || given.env !== undefined) problem("`args` and `env` go with `command`, and are not read for an address.");
      runs = { address, headers: secretNames(given.headers, "headers", problem) };
    }
  }
  read(name, own, { ...(own.length === 0 && runs !== undefined ? { server: { name, runs, env, ...(description !== undefined ? { description } : {}), ...(off ? { off: true as const } : {}), path: file.path, level: file.level } } : {}), ...(written !== undefined ? { written } : {}) });
}

const BAD_NAME = "A server's name is letters, digits, `_` and `-`, at most 32 long.";

function isAddress(text: string): boolean {
  if (!URL.canParse(text)) return false;
  const { protocol } = new URL(text);
  return protocol === "https:" || protocol === "http:";
}

/** A JSON Schema as pi-schema builds one, as far as reading Pi's entries needs. */
interface Schema {
  type?: string;
  properties?: Record<string, Schema>;
  additionalProperties?: Schema | boolean;
  items?: Schema;
  anyOf?: Schema[];
  const?: unknown;
}

const STDIO = McpStdioServerSchema as unknown as Schema;
const HTTP = McpHttpServerSchema as unknown as Schema;
const OAUTH = HTTP.properties?.["oauth"] ?? {};
const checks = { stdio: compile(McpStdioServerSchema), http: compile(McpHttpServerSchema) };
/** What a secret's name is made of; `${…}` in a value of Pi's shape names one. */
const SECRET_NAME = /^[A-Za-z0-9_.-]+$/;
const REFERENCE = /\$\{([^}]*)\}/g;
/** Whether a text names a secret (`${…}`), as a value of Pi's shape names one. */
const NAMES_A_SECRET = /\$\{[^}]*\}/;

/** What is said of a secret named on a server's command line. */
function secretOnLine(field: string): string {
  return `\`${field}\` names a secret on the command line, where any program on this machine could read it. Give it to the server as a variable under \`env\`, which the server reads for itself.`;
}
/** Pi's shape's `clientRegistration` also takes `cimd`, a client's own document, which RPH does not publish. */
const NOT_OFFERED = new Set<unknown>(["cimd"]);

/** Fields as the list of what a server takes says them. */
function listed(names: readonly string[]): string {
  const marked = names.map((name) => `\`${name}\``);
  return marked.length < 2 ? (marked[0] ?? "") : `${marked.slice(0, -1).join(", ")} or ${marked.at(-1)}`;
}

/** What a field of Pi's schema is, in the words of `wrong_type`. */
function expected(schema: Schema): string | undefined {
  if (schema.type === "string") return "text";
  if (schema.type === "array") return "a list of texts";
  if (schema.type === "object" && typeof schema.additionalProperties === "object") return "names with a text each";
  if (schema.type === "number") return "a number";
  if (schema.type === "integer") return "a whole number";
  if (schema.type === "boolean") return "true or false";
  return undefined;
}

/** A value of Pi's shape that names its secrets, or a problem: one written out, or a name no secret can have. */
function secretValue(value: string, field: string, problem: (message: string) => void): SecretValue | undefined {
  const parts: ({ text: string } | { secret: string })[] = [];
  let at = 0;
  let bad = false;
  for (const found of value.matchAll(REFERENCE)) {
    const named = found[1] ?? "";
    if (!SECRET_NAME.test(named)) {
      problem(`\`${field}\` names \`${found[0]}\`, which cannot be a secret's name: a name is letters, digits, \`_\`, \`-\` and \`.\`.`);
      bad = true;
    }
    if (found.index > at) parts.push({ text: value.slice(at, found.index) });
    parts.push({ secret: named });
    at = found.index + found[0].length;
  }
  if (at < value.length) parts.push({ text: value.slice(at) });
  if (!parts.some((part) => "secret" in part)) {
    problem(`\`${field}\` holds its value written out. No value is written in this file: keep it as a secret, and name the secret here as \`"\${search-key}"\`.`);
    return undefined;
  }
  return bad ? undefined : parts;
}

/** Each name of a map of Pi's shape with its value, for those that are text; Pi's schema says what of the rest. */
function secretValues(value: unknown, field: string, problem: (message: string) => void): Record<string, SecretValue> {
  const out: Record<string, SecretValue> = {};
  if (!isObject(value)) return out;
  for (const [name, given] of Object.entries(value)) {
    if (typeof given !== "string") continue;
    const parts = secretValue(given, `${field}.${name}`, problem);
    if (parts !== undefined) out[name] = parts;
  }
  return out;
}

/** A server of Pi's shape, `mcpServers`, read by Pi's schema of an entry. */
function readPi(name: string, written: unknown, file: FileText, read: Read): void {
  const own: string[] = [];
  const problem = (message: string) => {
    if (!own.includes(message)) own.push(message);
  };
  if (!SERVER_NAME.test(name)) problem(BAD_NAME);
  if (!isObject(written)) {
    problem("A server is an object: a `command` it is started by, or a `url` it is reached at.");
    return read(name, own, {});
  }
  // A blank `command` or `url` is none.
  const given = Object.fromEntries(Object.entries(written).filter(([field, value]) => !((field === "command" || field === "url") && typeof value === "string" && value.trim() === "")));
  const line = typeof given.command === "string" ? [given.command, ...(Array.isArray(given.args) && given.args.every((a) => typeof a === "string") ? given.args : [])].map(quoted).join(" ") : typeof given.url === "string" ? given.url : undefined;
  if (given.type === "sse") problem("`type` is `sse`, the older way of reaching a server, which is not spoken: a server reached at a `url` speaks streamable HTTP.");
  if ((given.command === undefined) === (given.url === undefined)) {
    problem("A server is started by a `command` or reached at a `url`: one of the two.");
    return read(name, own, line !== undefined ? { written: line } : {});
  }
  const kind = given.command !== undefined ? "stdio" : "http";
  // A secret is never put on a command line, which any program on this machine can read, and which the switch shows.
  const onLine = (value: unknown): boolean => typeof value === "string" && NAMES_A_SECRET.test(value);
  if (kind === "stdio" && onLine(given.command)) problem(secretOnLine("command"));
  if (kind === "stdio" && Array.isArray(given.args) && given.args.some(onLine)) problem(secretOnLine("args"));
  const [mine, other] = kind === "stdio" ? [STDIO, HTTP] : [HTTP, STDIO];
  const fields = Object.keys(mine.properties ?? {});
  // What is no field of this kind of server is left out before the schema reads the rest, said once each.
  const entry: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(given)) {
    if (fields.includes(field)) entry[field] = value;
    else if (other.properties?.[field] !== undefined) problem(kind === "stdio" ? `\`${field}\` goes with \`url\`, and is not read for a command.` : `\`${field}\` goes with \`command\`, and is not read for a url.`);
    else problem(`\`${field}\` is no field of a server, and is not read. A server takes ${listed(fields)}.`);
  }
  if (isObject(entry.oauth)) {
    const oauthFields = Object.keys(OAUTH.properties ?? {});
    const oauth: Record<string, unknown> = {};
    for (const [field, value] of Object.entries(entry.oauth)) {
      if (oauthFields.includes(field)) oauth[field] = value;
      else problem(`\`oauth.${field}\` is no field of a server, and is not read. A server takes ${listed(oauthFields.map((one) => `oauth.${one}`))}.`);
    }
    if (oauth.clientRegistration === "cimd") problem("`oauth.clientRegistration` is `auto` or `dcr`: a client's own document (`cimd`) is not offered here.");
    if (isObject(entry.headers) && Object.keys(entry.headers).some((header) => header.toLowerCase() === "authorization")) problem("`oauth` stands beside an `Authorization` header: a server is signed in to or sent that header, not both.");
    entry.oauth = oauth;
  }
  for (const error of checks[kind].errors(entry)) {
    const path = error.path.split("/").slice(1);
    const field = path.join(".");
    const at = schemaAt(mine, path);
    const parent = schemaAt(mine, path.slice(0, -1));
    if (error.keyword === "type") {
      if (parent?.type === "array") problem(`\`${path.slice(0, -1).join(".")}\` is a list of texts.`);
      else if (parent?.type === "object" && typeof parent.additionalProperties === "object") problem(`\`${field}\` is text.`);
      else {
        const words = at === undefined ? undefined : expected(at);
        if (words !== undefined) problem(`\`${field}\` is ${words}.`);
        else if (field === "oauth") problem(OAUTH_NOT_OBJECT);
      }
    } else if (error.keyword === "exclusiveMinimum") problem(`\`${field}\` is a number above 0.`);
    else if ((error.keyword === "const" || error.keyword === "enum") && !(field === "type" && given.type === "sse")) {
      const choices = (at?.anyOf ?? (at !== undefined ? [at] : [])).map((one) => one.const).filter((one): one is string => typeof one === "string" && !NOT_OFFERED.has(one));
      if (!(field === "oauth.clientRegistration" && entry.oauth !== undefined && (entry.oauth as Record<string, unknown>).clientRegistration === "cimd")) problem(`\`${field}\` is one of ${listed(choices)}.`);
    } else if (error.keyword === "pattern") {
      if (field === "url") problem("`url` is a whole http or https address.");
      else if (field === "oauth.callbackUrl") problem(BAD_CALLBACK);
      else if (field === "oauth.authServerMetadataUrl") problem(BAD_METADATA);
      else if (field === "oauth.clientName") problem(EMPTY_CLIENT_NAME);
    } else if ((error.keyword === "minimum" || error.keyword === "maximum") && field === "oauth.callbackPort") problem(BAD_PORT);
  }
  // What the schema cannot say: a whole address, and the callback's port against `callbackPort`.
  if (typeof entry.url === "string" && /^https?:\/\/\S/.test(entry.url) && !isAddress(entry.url)) problem("`url` is a whole http or https address.");
  const oauth = isObject(entry.oauth) ? entry.oauth : undefined;
  if (oauth !== undefined) {
    const callback = typeof oauth.callbackUrl === "string" && URL.canParse(oauth.callbackUrl) ? new URL(oauth.callbackUrl) : undefined;
    if (typeof oauth.callbackUrl === "string" && (callback === undefined || callback.search !== "" || callback.hash !== "")) problem(BAD_CALLBACK);
    if (callback?.port && typeof oauth.callbackPort === "number" && Number(callback.port) !== oauth.callbackPort) problem("`oauth.callbackUrl` and `oauth.callbackPort` name different ports.");
    if (typeof oauth.authServerMetadataUrl === "string" && !URL.canParse(oauth.authServerMetadataUrl)) problem(BAD_METADATA);
  }
  // A value names its secrets; one written out is no secret.
  const env = kind === "stdio" ? secretValues(entry.env, "env", problem) : {};
  const headers = kind === "http" ? secretValues(entry.headers, "headers", problem) : {};
  const clientSecret = typeof oauth?.clientSecret === "string" ? secretValue(oauth.clientSecret, "oauth.clientSecret", problem) : undefined;
  if (own.length > 0 || line === undefined) return read(name, own, line !== undefined ? { written: line } : {});
  const runs: McpServer["runs"] =
    kind === "stdio"
      ? { command: line, ...(typeof entry.cwd === "string" ? { cwd: entry.cwd } : {}) }
      : {
          address: line,
          headers,
          ...(oauth !== undefined
            ? {
                oauth: {
                  ...(typeof oauth.clientId === "string" ? { clientId: oauth.clientId } : {}),
                  ...(clientSecret !== undefined ? { clientSecret } : {}),
                  ...(typeof oauth.callbackPort === "number" ? { callbackPort: oauth.callbackPort } : {}),
                  ...(typeof oauth.callbackUrl === "string" ? { callbackUrl: oauth.callbackUrl } : {}),
                  ...(typeof oauth.scope === "string" ? { scope: oauth.scope } : {}),
                  ...(typeof oauth.clientName === "string" ? { clientName: oauth.clientName } : {}),
                  ...(oauth.clientRegistration === "auto" || oauth.clientRegistration === "dcr" ? { clientRegistration: oauth.clientRegistration } : {}),
                  ...(typeof oauth.authServerMetadataUrl === "string" ? { authServerMetadataUrl: oauth.authServerMetadataUrl } : {}),
                },
              }
            : {}),
        };
  const description = typeof entry.description === "string" && entry.description.trim() !== "" ? entry.description.trim() : undefined;
  const server: McpServer = {
    name,
    runs,
    env,
    ...(description !== undefined ? { description } : {}),
    ...(entry.enabled === false ? { off: true as const } : {}),
    ...(typeof entry.timeout === "number" ? { timeout: entry.timeout } : {}),
    ...(typeof entry.protocol === "string" && entry.protocol !== "auto" ? { protocol: entry.protocol } : {}),
    path: file.path,
    level: file.level,
  };
  // The switch's target holds the folder a command starts in, after its line (`McpServers.target`).
  read(name, own, { server, written: "command" in runs && runs.cwd !== undefined ? `${line} (in ${runs.cwd})` : line });
}

/** The part of a schema at a path of an entry: a property, a map's value, or a list's item. */
function schemaAt(schema: Schema, path: readonly string[]): Schema | undefined {
  let at: Schema | undefined = schema;
  for (const step of path) {
    if (at === undefined) return undefined;
    at = at.type === "array" ? at.items : (at.properties?.[step] ?? (typeof at.additionalProperties === "object" ? at.additionalProperties : undefined));
  }
  return at;
}

const BAD_CALLBACK = "`oauth.callbackUrl` is an http address on this machine, with no query and no fragment: `http://127.0.0.1:33418/callback`.";
const BAD_METADATA = "`oauth.authServerMetadataUrl` is a whole https address, or an http one on this machine.";
const OAUTH_NOT_OBJECT = '`oauth` is an object of the sign-in\'s own fields: `{ "clientName": "Harbor tools" }`.';
const BAD_PORT = "`oauth.callbackPort` is a port, a whole number from 1 to 65535.";
const EMPTY_CLIENT_NAME = "`oauth.clientName` is the name the server shows for this application, and may not be empty.";
