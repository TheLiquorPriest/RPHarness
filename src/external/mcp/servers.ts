// His MCP servers as the harness keeps them (§5.4, P15, §16): each started, or reached, when it is
// first needed once the host's switches have it on for the user, its tools listed then; kept while
// it lives; one that died is said and started again at the next need; all stopped when the harness
// closes. A server is kept by its user, its name and exactly what it runs, so a changed command line
// or address is a new server, and waits for its own switch. Its tools are of the external tier,
// under the server's family, found by search and pinnable; their answers are data, and every
// secret the server was given is taken out of what reaches the model, a trace, a log or a page.
//
// On Pi: the client is pi-mcp's `McpClient`, which speaks every protocol revision from 2024-11-05 to
// the stateless 2026-07-28, answers a server's ping, refuses every other request of the server's
// (roots, sampling, elicitation: the harness offers none), re-arms a call's time at each progress
// notification and cancels a call given up. A server started by a command runs on pi-mcp's
// `StdioTransport`: `/bin/sh -c` over the line exactly as his file writes it, with the nine names a
// shell needs and its own secrets alone, in a process group of its own that ends with it (on
// `close`, and, by the patch of pi-mcp this repository carries, when it ends by itself). A server
// reached at an address runs on `StreamableHttpTransport`, its session, its stream from the server
// and their resumption Pi's, with a fetch that never follows a redirect, so the switched-on address
// is the one called. A message past `tools.maxAnswerBytes` is dropped by pi-mcp and reported as
// `McpMessageTooLargeError` (the same patch), on which the server is stopped. What stays the
// harness's own: the switches, the secrets and their redaction, the tool files, the stand-in of a
// server that waits, the words of every answer (pi-mcp's `toLlmContent`, `toMcpModelContent` and
// `limitMcpContent` write words of their own and cut at a size of their own, so none is used).

import { type CallToolResult, createMcpToolName, McpAuthRequiredError, McpClient, McpConnectionClosedError, McpMessageTooLargeError, McpTimeoutError, isMcpInputSchemaDeclarable, mcpNamespace, normalizeMcpInputSchema, STATELESS_PROTOCOL_VERSION, StdioTransport, StreamableHttpTransport, type Tool } from "@earendil-works/pi-mcp";
import { McpOAuthAuthorizationRequiredError } from "@earendil-works/pi-mcp/oauth";
import type { HostTool, JsonObject, JsonValue, Log, SwitchesPort, ToolContent, ToolCtx, ToolResult } from "../../contract";
import type { Guidance, PromptPart } from "../../files/api";
import { formerToolName, type McpServer } from "../../files/mcp";
import { DEFAULT_SETTINGS } from "../../harness/settings";
import type { ServerSignIns } from "../../model";
import { redact, type SecretTerms } from "../../model/words";
import { answer, toolTextOf, type Words } from "../../tools/kit";
import type { OwnerTool } from "../../tools/registry";
import { LONGEST_TIMER_MS } from "../run";
import type { ExternalTerms } from "../tools";
import { ServerNotOn, SignIns, SignInWaits, signsIn } from "./signin";

/** What a server is started with: the user's secrets, by name, and his settings in milliseconds. */
export interface McpTerms extends ExternalTerms {
  startMs: number;
  callMs: number;
}

/** The characters of a server's stderr kept in the words of why it ended. */
const STDERR_KEPT = 600;

/** The names of the environment a server started by a command runs with besides its own secrets: enough for a shell to find programs and a home. */
const PASSED = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "TMPDIR", "TZ"] as const;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The longest whole second a timer can wait, in milliseconds: so a time told in seconds is whole. */
const LONGEST_WHOLE_SECONDS_MS = Math.floor(LONGEST_TIMER_MS / 1000) * 1000;

/** A value as JSON with every text in it, keys and values, cleaned: what a server says of a tool's arguments. */
export function cleanedJson(value: unknown, clean: (text: string) => string): unknown {
  if (typeof value === "string") return clean(value);
  if (Array.isArray(value)) return value.map((one) => cleanedJson(one, clean));
  if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([key, one]) => [clean(key), cleanedJson(one, clean)]));
  return value;
}

/** A fetch that refuses every redirect: an address is reached as it is switched on, never where it sends the request on to. */
const refusingRedirects: typeof fetch = Object.assign((input: RequestInfo | URL, init?: RequestInit) => fetch(input, { ...init, redirect: "error" }), { preconnect: fetch.preconnect });

/** A server running: its client, the tools it listed last, and why it ended once it has. */
interface Running {
  client: McpClient;
  tools: Tool[];
  /** The end of what it wrote to its errors (a server started by a command), for the words of why it ended. */
  stderr(): string;
}

/** A server running for a user, or starting, with the secrets it was given and those its sign-in holds now. */
interface Kept {
  running: Promise<Running>;
  secrets(): string[];
}

/** A server that asks for a sign-in it does not have, or whose sign-in waits for an origin to be switched on. */
class NeedsSignIn extends Error {
  constructor(readonly origin?: string) {
    super(origin === undefined ? "it waits for a sign-in" : `its sign-in waits for ${origin}`);
  }
}

/** Whether an error says a server that signs in needs its sign-in: none kept, or one refused, or one waiting for an origin's switch. */
function needsSignIn(error: unknown): error is McpOAuthAuthorizationRequiredError | McpAuthRequiredError | SignInWaits {
  return error instanceof McpOAuthAuthorizationRequiredError || error instanceof McpAuthRequiredError || error instanceof SignInWaits;
}

export class McpServers {
  readonly #switches: SwitchesPort | undefined;
  readonly #secret: (user: string, name: string) => Promise<string | undefined>;
  readonly #log: Log;
  readonly #kept = new Map<string, Kept>();
  /** Why a server could not be started or reached, by its key, as last tried: what the list shows as its problem. */
  readonly #failed = new Map<string, string>();
  /** The servers that asked for a sign-in when last reached, by key. */
  readonly #needed = new Set<string>();
  /** The terms secrets were last taken out by: the user's, as the last run read them. */
  #terms: SecretTerms = DEFAULT_SETTINGS.model;
  #closed = false;
  /** His servers' sign-ins. */
  readonly signIns: SignIns;

  constructor(deps: { switches: SwitchesPort | undefined; secret: (user: string, name: string) => Promise<string | undefined>; log: Log; kept?: (user: string) => ServerSignIns }) {
    this.#switches = deps.switches;
    this.#secret = deps.secret;
    this.#log = deps.log;
    const kept = deps.kept ?? ((): ServerSignIns => ({ load: async () => undefined, save: async () => {} }));
    this.signIns = new SignIns({
      switches: deps.switches,
      kept,
      secret: deps.secret,
      log: deps.log,
      letGo: (user, server) => this.letGo(user, server),
      needs: (user, server) => this.#needed.has(McpServers.key(user, server)),
      clean: (text, secrets) => redact(text, secrets, this.#terms),
    });
  }

  /** Lets a server's running client go, so its next start is made afresh (after a sign-in, or a sign-out). */
  async letGo(user: string, server: McpServer): Promise<void> {
    const key = McpServers.key(user, server);
    this.#needed.delete(key);
    const kept = this.#kept.get(key);
    if (kept === undefined) return;
    this.#kept.delete(key);
    await kept.running.then((running) => running.client.close()).catch(() => undefined);
  }

  /** A running server is kept by exactly what its switch allows: the same line in another folder is another server. */
  static key(user: string, server: McpServer): string {
    return JSON.stringify([user, server.name, McpServers.target(server)]);
  }

  /** What exactly the server runs or calls: what its switch is for. */
  static target(server: McpServer): string {
    if (!("command" in server.runs)) return server.runs.address;
    // The folder it starts in is part of what it runs: `./server.js` is another program elsewhere.
    return server.runs.cwd !== undefined ? `${server.runs.command} (in ${server.runs.cwd})` : server.runs.command;
  }

  /**
   * How long a request of the server may go without a word from it: its file's own `timeout`, else
   * `mcp.callTimeoutSeconds`; held to the longest a timer can wait, as every time handed to pi-mcp is.
   */
  static callMs(server: McpServer, terms: McpTerms): number {
    return Math.min(server.timeout !== undefined ? server.timeout * 1000 : terms.callMs, LONGEST_WHOLE_SECONDS_MS);
  }

  /** How long a server may take to start and list its tools (`mcp.startTimeoutSeconds`), held to the longest whole second a timer can wait. */
  static startMs(terms: McpTerms): number {
    return Math.min(terms.startMs, LONGEST_WHOLE_SECONDS_MS);
  }

  /**
   * A request of a server that signs in, refused on the way (`error`), as the agent is answered: where its
   * own switch is not on, that it is not switched on (`waiting` as the switch says), and it is let go,
   * no sign-in owed; where its sign-in no longer holds or waits for an origin, that it waits for the
   * player's sign-in, and it is let go to be reached afresh after. Undefined for any other failure.
   */
  async refused(user: string, server: McpServer, error: unknown, tool: string, words: Words): Promise<ToolResult | undefined> {
    if (!signsIn(server) || !(error instanceof ServerNotOn || needsSignIn(error))) return undefined;
    const state = this.#switches === undefined ? "off" : await this.#switches.state(user, { kind: "mcp-server", name: server.name, target: McpServers.target(server) });
    await this.letGo(user, server);
    if (state !== "on") return answer(words("not_switched_on", { tool, name: server.name, kind: "mcp-server", ...(state === "waiting" ? { waiting: true } : {}) }), true);
    this.#needed.add(McpServers.key(user, server));
    const origin = error instanceof SignInWaits ? error.origin : this.signIns.takeRefused(user, server);
    return answer(words("server_sign_in", { tool, server: server.name, ...(origin !== undefined ? { origin } : {}) }), true);
  }

  /** Why the server could not be started or reached when it was last tried, if it could not. */
  problem(user: string, server: McpServer): string | undefined {
    return this.#failed.get(McpServers.key(user, server));
  }

  /** Starts or reaches the server, opens its session and lists its tools, all within `mcp.startTimeoutSeconds`; stopped again where any of it fails. */
  async #start(user: string, server: McpServer, values: Record<string, string>, terms: McpTerms, clean: (text: string) => string): Promise<Running> {
    const runs = server.runs;
    let stderr = (): string => "";
    let transport: StdioTransport | StreamableHttpTransport;
    if ("command" in runs) {
      const passed: Record<string, string> = {};
      for (const name of PASSED) {
        const value = process.env[name];
        if (value !== undefined) passed[name] = value;
      }
      const stdio = new StdioTransport({ command: "/bin/sh", args: ["-c", runs.command], ...(runs.cwd !== undefined ? { cwd: runs.cwd } : {}), inheritEnv: false, env: { ...passed, ...values }, maxMessageBytes: terms.answerMax });
      stderr = () => stdio.stderr;
      transport = stdio;
    } else {
      // A server that signs in is reached through its sign-in's fetch, which refuses every origin not switched on, and sends its kept token.
      const auth = signsIn(server) ? { fetch: this.signIns.fetchFor(user, server), authProvider: await this.signIns.providerFor(user, server) } : { fetch: refusingRedirects };
      transport = new StreamableHttpTransport({ url: runs.address, headers: values, maxMessageBytes: terms.answerMax, ...auth });
    }
    const startMs = McpServers.startMs(terms);
    const client = new McpClient({ name: "rp-harness", version: "1", capabilities: {}, connectTimeoutMs: startMs, requestTimeoutMs: McpServers.callMs(server, terms), ...(server.protocol === STATELESS_PROTOCOL_VERSION ? { protocol: server.protocol } : {}) });
    const why = (error: unknown): string => {
      const said = stderr().trim();
      return error instanceof McpConnectionClosedError && said !== "" ? `it ended: ${said.slice(-STDERR_KEPT)}` : errorText(error);
    };
    const timeout = AbortSignal.timeout(startMs);
    const { promise: late, reject } = Promise.withResolvers<never>();
    timeout.addEventListener("abort", () => reject(new Error(`it did not start within ${startMs / 1000} seconds (the setting "mcp.startTimeoutSeconds")`)), { once: true });
    // An origin the sign-in refused before this start is not this start's.
    this.signIns.takeRefused(user, server);
    try {
      await Promise.race([client.connect(transport), late]);
      const tools = await Promise.race([client.listTools({ signal: timeout, timeoutMs: startMs }), late]);
      const running: Running = { client, tools, stderr };
      // A tool list it says changed is read again, for the next run's registry.
      client.onNotification("notifications/tools/list_changed", () => {
        void client.listTools().then(
          (listed) => {
            running.tools = listed;
          },
          (error: unknown) => this.#log.warn("An MCP server's changed tools could not be listed.", { server: server.name, why: clean(errorText(error)) }),
        );
      });
      client.onNotification("notifications/message", (params) => this.#log.debug("An MCP server logged.", { server: server.name, said: clean(JSON.stringify(params)) }));
      // An answer past the read limit is dropped unread, and the server is stopped as before: a call waiting on it is told so. Every other error is only logged.
      client.onError((error) => {
        if (error instanceof McpMessageTooLargeError) void client.close();
        else this.#log.debug("An MCP server's connection reported an error.", { server: server.name, why: clean(errorText(error)) });
      });
      return running;
    } catch (error) {
      await client.close().catch(() => undefined);
      if (signsIn(server) && needsSignIn(error)) throw new NeedsSignIn(error instanceof SignInWaits ? error.origin : this.signIns.takeRefused(user, server));
      throw new Error(timeout.aborted ? `it did not start within ${startMs / 1000} seconds (the setting "mcp.startTimeoutSeconds")` : why(error));
    } finally {
      late.catch(() => undefined);
    }
  }

  /** The server, started or reached once the switches have it on: its client, or why there is none (`waiting`, `off`, or words). */
  async #running(user: string, server: McpServer, terms: McpTerms): Promise<{ running: Running; secrets: string[] } | { not: "waiting" | "off" } | { failed: string } | { signIn: { origin?: string } }> {
    this.#terms = terms.secrets;
    const state = this.#switches === undefined ? "off" : await this.#switches.state(user, { kind: "mcp-server", name: server.name, target: McpServers.target(server) });
    if (state !== "on") return { not: state };
    if (this.#closed) return { failed: "the harness is closing" };
    const key = McpServers.key(user, server);
    let kept = this.#kept.get(key);
    if (kept === undefined) {
      const named = "command" in server.runs ? server.env : server.runs.headers;
      const values: Record<string, string> = {};
      const given: string[] = [];
      for (const [field, parts] of Object.entries(named)) {
        let value = "";
        for (const part of parts) {
          if ("text" in part) value += part.text;
          else {
            const secret = await this.#secret(user, part.secret);
            if (secret === undefined) return { failed: `the secret ${part.secret} it is given as ${field} is not set` };
            given.push(secret);
            value += secret;
          }
        }
        values[field] = value;
      }
      const secrets = (): string[] => [...given, ...this.signIns.secretsOf(user, server)];
      const clean = (text: string): string => redact(text, secrets(), terms.secrets);
      const running = this.#start(user, server, values, terms, clean);
      kept = { running, secrets };
      this.#kept.set(key, kept);
      const mine = kept;
      running.then(
        (started) => {
          this.#failed.delete(key);
          // A server that ends is let go, and started again at the next need.
          started.client.onClose(() => {
            if (this.#kept.get(key) !== mine) return;
            this.#kept.delete(key);
            const said = started.stderr().trim();
            if (!this.#closed) this.#log.warn("An MCP server stopped; it is started again when next needed.", { server: server.name, why: clean(said !== "" ? `it ended: ${said.slice(-STDERR_KEPT)}` : "it ended") });
          });
        },
        (error: unknown) => {
          if (this.#kept.get(key) === mine) this.#kept.delete(key);
          // A server waiting for its sign-in is no failure: the list shows its sign-in.
          if (error instanceof NeedsSignIn) {
            this.#needed.add(key);
            this.#failed.delete(key);
          } else this.#failed.set(key, clean(errorText(error)));
        },
      );
    }
    try {
      return { running: await kept.running, secrets: kept.secrets() };
    } catch (error) {
      if (error instanceof NeedsSignIn) return { signIn: error.origin !== undefined ? { origin: error.origin } : {} };
      return { failed: redact(errorText(error), kept.secrets(), terms.secrets) };
    }
  }

  /**
   * A server as a tool of the harness's own reaches it (the resource tools): its client once its switch
   * is on and it is running, with what takes its secrets out of anything it says, or why there is none.
   */
  async reach(user: string, server: McpServer, terms: McpTerms): Promise<{ client: McpClient; clean: (text: string) => string } | { not: "waiting" | "off" } | { failed: string } | { signIn: { origin?: string } }> {
    const running = await this.#running(user, server, terms);
    if (!("running" in running)) return running;
    return { client: running.running.client, clean: (text) => redact(text, running.secrets, { ...terms.secrets, wordsMost: Number.MAX_SAFE_INTEGER }) };
  }

  /**
   * The tools of the scope's servers that are switched on, each started or reached as it is first
   * needed: tools of the external tier under the server's family, named as Pi names them
   * (`mcp__<server>__<tool>`, Pi's hash after one whose name `taken` holds or another of theirs has),
   * their descriptions their guides' (`.tools/<tool's name>.md`, or under the name it bore before)
   * where there is one, else the server's own. A server that waits, is off, or could not start gives
   * none, and the last is logged.
   */
  async tools(user: string, servers: readonly McpServer[], guidance: Guidance, terms: McpTerms, words: Words, taken: (name: string) => boolean = () => false): Promise<OwnerTool[]> {
    const reached = await Promise.all(servers.map(async (server) => ({ server, running: await this.#running(user, server, terms) })));
    // Named one server after another, in his file's order, so a name Pi's naming makes twice (or one already held) is the later tool's with Pi's hash.
    const named = new Set<string>();
    const isTaken = (name: string): boolean => named.has(name) || taken(name);
    const out: OwnerTool[] = [];
    for (const { server, running } of reached) {
      if ("failed" in running) this.#log.warn("An MCP server could not be started or reached; its tools are not offered this time.", { server: server.name, why: running.failed });
      // A server that waits is never started, so its tools are not known: it stands in the registry as itself, under the namespace its tools will be named in, so a search finds it waiting, and a call of it is refused as one.
      const standIn = mcpNamespace(server.name);
      const thing = { kind: "mcp-server" as const, name: server.name, target: McpServers.target(server) };
      if ("not" in running && running.not === "waiting") {
        named.add(standIn);
        // Before Pi's naming it stood under the server's own name.
        out.push({ name: standIn, formerly: [server.name], family: server.name, tier: "external", description: server.description ?? "", parameters: { type: "object", properties: {} }, switchable: thing, run: async () => answer(words("not_switched_on", { tool: standIn, name: server.name, kind: "mcp-server", waiting: true }), true) });
        continue;
      }
      // A server that waits for the player to sign in to it lists no tools either: it stands as itself, and a call of it says so.
      if ("signIn" in running) {
        named.add(standIn);
        out.push({ name: standIn, formerly: [server.name], family: server.name, tier: "external", description: server.description ?? "", parameters: { type: "object", properties: {} }, switchable: thing, run: async () => answer(words("server_sign_in", { tool: standIn, server: server.name, ...running.signIn }), true) });
        continue;
      }
      if (!("running" in running)) continue;
      // What the server says of its tools is cleaned of its secrets as all it says is.
      const clean = (text: string): string => redact(text, running.secrets, { ...terms.secrets, wordsMost: Number.MAX_SAFE_INTEGER });
      // Reserve names before filtering so an undeclarable schema cannot redirect an existing name.
      const namedTools = running.running.tools.flatMap((tool) => {
        const name = createMcpToolName(server.name, tool.name, isTaken);
        named.add(name);
        if (!isMcpInputSchemaDeclarable(tool.inputSchema)) return [];
        const parameters = cleanedJson(normalizeMcpInputSchema(tool.inputSchema), clean) as JsonObject;
        return isMcpInputSchemaDeclarable(parameters) ? [{ name, tool, parameters }] : [];
      });
      // Its guide under its name, else under the name it bore before, where no tool bears that name: a name that is a tool's own stands for that tool alone.
      const guide = async (names: readonly string[]): Promise<PromptPart | undefined> => {
        for (const one of names) {
          const file = await guidance.tool(one);
          if (file !== undefined) return file;
        }
        return undefined;
      };
      out.push(
        ...(await Promise.all(
          namedTools.map(async ({ name, tool, parameters }): Promise<OwnerTool> => {
            // Its name before Pi's naming, made from its own name as the server gives it: exactly, cut and all.
            const was = formerToolName(server.name, tool.name);
            const formerly = was === name ? [] : [was];
            const text = toolTextOf(await guide([name, ...formerly.filter((one) => !isTaken(one))]));
            return {
              name,
              ...(formerly.length > 0 ? { formerly } : {}),
              family: server.name,
              tier: "external",
              description: text?.description ?? clean(tool.description ?? ""),
              parameters,
              switchable: { kind: "mcp-server", name: server.name, target: McpServers.target(server) },
              // One its server marks as reading only is a reading tool (the harness gives it `whole` and `into`), and touches nothing another call changes: it may run beside them. Any other runs alone.
              ...(tool.annotations?.readOnlyHint === true ? { reading: true as const, parallel: true as const } : {}),
              run: (args, ctx) => this.#call(server, tool.name, name, args, ctx, terms, words),
            };
          }),
        )),
      );
    }
    return out;
  }

  /** One call of a server's tool, within `mcp.callTimeoutSeconds` of the server's last word: its answer as data, or why there is none, in the file's words. */
  async #call(server: McpServer, own: string, tool: string, args: JsonValue, ctx: ToolCtx, terms: McpTerms, words: Words): Promise<ToolResult> {
    const running = await this.#running(ctx.scope.user, server, terms);
    if ("not" in running) return answer(words("not_switched_on", { tool, name: server.name, kind: "mcp-server", ...(running.not === "waiting" ? { waiting: true } : {}) }), true);
    if ("failed" in running) {
      this.#log.warn("An MCP server could not be started or reached for a call.", { server: server.name, why: running.failed });
      return answer(words("server_failed", { tool, server: server.name }), true);
    }
    if ("signIn" in running) return answer(words("server_sign_in", { tool, server: server.name, ...running.signIn }), true);
    const clean = (text: string): string => redact(text, running.secrets, { ...terms.secrets, wordsMost: Number.MAX_SAFE_INTEGER });
    const started = performance.now();
    // An origin the sign-in refused before this call is not this call's.
    this.signIns.takeRefused(ctx.scope.user, server);
    let result: CallToolResult;
    try {
      result = await running.running.client.callTool(own, isObject(args) ? args : {}, {
        signal: ctx.signal,
        timeoutMs: McpServers.callMs(server, terms),
        // What the server reports of its progress is shown in the live view, its words cleaned; no model reads it.
        onProgress: (progress) => ctx.onUpdate({ content: [], details: { server: server.name, progress: progress.progress, ...(progress.total !== undefined ? { total: progress.total } : {}), ...(progress.message !== undefined ? { message: clean(progress.message) } : {}) } }),
      });
    } catch (error) {
      if (ctx.signal.aborted) throw new Error("The call was stopped with its run.");
      // Its own switch went off on the way, or its sign-in no longer holds or waits for an origin's switch: said as it is.
      const refused = await this.refused(ctx.scope.user, server, error, tool, words);
      if (refused !== undefined) return refused;
      // Nothing from its server, neither an answer nor word of its progress, for the setting's time: given up.
      if (error instanceof McpTimeoutError) return answer(words("server_silent", { tool, seconds: McpServers.callMs(server, terms) / 1000 }), true);
      // A server that ended in the call, or was stopped for an answer past the read limit, is said; it is started again at the next call.
      if (error instanceof McpConnectionClosedError) return answer(words("server_stopped", { tool, server: server.name }), true);
      throw new Error(clean(`The MCP server ${server.name} failed the call: ${errorText(error)}`));
    }
    // Each part as the model can take it: text and pictures as they are, an embedded text or picture as itself; what is neither is said in the file's lines, the resource a server only names with the tool that reads it where its server offers resources.
    const reads = running.running.client.serverCapabilities?.resources !== undefined;
    const content: ToolContent[] = [];
    const said = (line: string | undefined): void => {
      if (line !== undefined) content.push({ type: "text", text: clean(line) });
    };
    for (const part of result.content) {
      if (part.type === "text") content.push({ type: "text", text: clean(part.text) });
      else if (part.type === "image") content.push({ type: "image", data: part.data, mimeType: part.mimeType });
      else if (part.type === "audio") said(words("mcp_audio", { tool, mime: part.mimeType }));
      else if (part.type === "resource_link") said(words("mcp_resource_link", { name: part.title ?? part.name, uri: part.uri, server: server.name, ...(reads ? { read: "read_mcp_resource" } : {}), ...(part.mimeType !== undefined ? { mime: part.mimeType } : {}), ...(part.size !== undefined ? { size: part.size } : {}), ...(part.description !== undefined ? { description: part.description } : {}) }));
      else if (part.type === "resource") {
        const resource = part.resource;
        if ("text" in resource) content.push({ type: "text", text: clean(resource.text) });
        else if (resource.mimeType?.startsWith("image/") === true) content.push({ type: "image", data: resource.blob, mimeType: resource.mimeType });
        else said(words("mcp_binary", { uri: resource.uri, bytes: Buffer.byteLength(resource.blob, "base64"), ...(resource.mimeType !== undefined ? { mime: resource.mimeType } : {}) }));
      } else content.push({ type: "text", text: clean(JSON.stringify(part)) });
    }
    if (content.length === 0 && result.structuredContent !== undefined) content.push({ type: "text", text: clean(JSON.stringify(result.structuredContent)) });
    const details: JsonValue = { server: server.name, ms: Math.round(performance.now() - started) };
    if (content.length === 0) return { ...answer(words("empty_answer", { tool }), result.isError === true), details };
    return { content, ...(result.isError === true ? { error: true as const } : {}), details };
  }

  /** Stops every server: the harness is closing. */
  async close(): Promise<void> {
    this.#closed = true;
    await this.signIns.close();
    const kept = [...this.#kept.values()];
    this.#kept.clear();
    await Promise.all(kept.map((k) => k.running.then((running) => running.client.close()).catch(() => undefined)));
  }
}
