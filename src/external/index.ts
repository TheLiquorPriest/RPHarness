// The owner's own commands and calls out (§5.4, §16; P15), as the harness uses them: his tools for a
// run's registry (its third source, after RPH's own and the host's): command tools, HTTP tools and
// his MCP servers' tools; a rule's command asked yes or no; and the list of everything that runs a
// command or calls out with where each stands (C3). All of it waits on the host's switches: without
// them, nothing here runs. His MCP servers are kept running between runs, and stopped at `close`.
// His commands run through the environment of this machine (Pi Durable's `NodeExecutionEnv`, made once
// by the harness at its start), and whatever of them still runs is ended at `close`.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Shell } from "@earendil-works/pi-durable/env";
import type { ExternalApi, ExternalEntry, FilesPort, HostTool, Log, Scope, ServerSignInApi, SwitchesPort } from "../contract";
import { loadGuidance } from "../files";
import type { Guidance, RuleRunOptions } from "../files/api";
import type { McpServer } from "../files/mcp";
import type { Settings } from "../harness/settings";
import type { OwnerTool } from "../tools/registry";
import type { ServerSignIns } from "../model";
import type { Words } from "../tools/kit";
import { askRuleCommand } from "./command";
import { externalList } from "./list";
import { resourceTools } from "./mcp/resources";
import { McpServers } from "./mcp/servers";
import { ownerTools } from "./tools";

export interface ExternalDeps {
  files: FilesPort;
  switches: SwitchesPort | undefined;
  /** A secret's value for the user's tools and servers, by its name (the model layer's `toolSecret`, C4). */
  secret(user: string, name: string): Promise<string | undefined>;
  log: Log;
  /** The environment of this machine, which runs his commands, hooks and rules' commands. */
  shell: Shell;
  /** His servers' sign-ins as the secrets document keeps them (the model layer's `serverSignIns`). */
  kept(user: string): ServerSignIns;
}

/** The settings his tools, servers and rule commands run under. */
export type ExternalSettings = Pick<Settings, "commandTimeout" | "httpTimeout" | "answerMax" | "ruleCommandTimeout" | "mcpStartTimeout" | "mcpCallTimeout" | "model">;

export class External implements ExternalApi {
  readonly #d: ExternalDeps;
  readonly #servers: McpServers;
  /** The environment of this machine his commands run through: for the hooks of a run, which run them too. */
  readonly shell: Shell;

  constructor(deps: ExternalDeps) {
    this.#d = deps;
    this.shell = deps.shell;
    this.#servers = new McpServers({ switches: deps.switches, secret: deps.secret, log: deps.log, kept: deps.kept });
  }

  list(scope: Scope): Promise<ExternalEntry[]> {
    return externalList(loadGuidance(this.#d.files, scope), this.#d.switches, this.#servers);
  }

  /**
   * His tools as the run's files write them, for its registry: his manifests' and those of his MCP
   * servers that are switched on, each server started when first needed. `taken` are the names the
   * registry holds before them (RPH's own tools', the host's): a server's tool Pi's naming would give
   * one of them, or one of his manifests', is named with Pi's hash.
   */
  async tools(guidance: Guidance, settings: ExternalSettings, words: Words, taken: readonly string[] = []): Promise<OwnerTool[]> {
    const terms = { commandTimeout: settings.commandTimeout, httpTimeout: settings.httpTimeout, answerMax: settings.answerMax, secrets: { wordsMost: settings.model.wordsMost, secretFloor: settings.model.secretFloor } };
    // A server his file switches off (`enabled: false`) is listed, and neither started nor offered.
    const servers = (await guidance.mcpServers()).flatMap((read) => (read.server !== undefined && read.server.off !== true ? [read.server] : []));
    const mcpTerms = { ...terms, startMs: settings.mcpStartTimeout, callMs: settings.mcpCallTimeout };
    const own = await ownerTools({ guidance, switches: this.#d.switches, shell: this.#d.shell, words, terms, secret: this.#d.secret });
    const held = new Set([...taken, ...own.map((tool) => tool.name)]);
    const mcp = await this.#servers.tools(guidance.scope.user, servers, guidance, mcpTerms, words, (name) => held.has(name));
    // His servers' resources, read through three tools of the harness's own while some server offers them.
    const resources = await resourceTools({ servers: this.#servers, user: guidance.scope.user, list: servers, guidance, terms: mcpTerms, words });
    return [...own, ...mcp, ...resources];
  }

  /** How a run's rules ask a rule's command (`RuleRunOptions.command`), under the user's `rules.commandTimeoutSeconds`. */
  ruleCommands(user: string, settings: ExternalSettings): NonNullable<RuleRunOptions["command"]> {
    return (_agent, rule, input) => askRuleCommand({ rule: rule.rule, command: rule.command, user, input, timeoutMs: settings.ruleCommandTimeout, readMost: settings.answerMax, switches: this.#d.switches, shell: this.#d.shell });
  }

  /**
   * His servers' sign-ins (`ExternalApi.signIn`): the owner's own presses. A server is named as his files
   * at his own levels name it; one they do not name, one they switch off, or one that asks for no sign-in,
   * is refused as such.
   */
  signIn(user: string): ServerSignInApi {
    const serverOf = async (name: string): Promise<McpServer> => {
      const read = (await loadGuidance(this.#d.files, { user }).mcpServers()).find((one) => one.name === name);
      if (read?.server === undefined) throw new Error(`There is no server named "${name}".`);
      return read.server;
    };
    const signIns = this.#servers.signIns;
    return {
      start: async (name, options) => signIns.start(user, await serverOf(name), options),
      // A flow whose server his files no longer name, or now switch off, ends unfinished: nothing more is sent for it.
      finish: async (flow, answer) => {
        const name = signIns.flowOf(user, flow);
        if (name !== undefined) {
          const server = await serverOf(name).catch(async (error: unknown) => {
            await signIns.cancel(user, flow);
            throw error;
          });
          if (server.off === true) {
            await signIns.cancel(user, flow);
            throw new Error(`The server "${name}" is switched off in its file, so nothing signs in to it.`);
          }
        }
        return signIns.finish(user, flow, answer);
      },
      cancel: (flow) => signIns.cancel(user, flow),
      out: async (name) => signIns.out(user, await serverOf(name)),
      state: async (name) => signIns.state(user, await serverOf(name)),
    };
  }

  /** Stops every MCP server, and ends every command still running: the harness is closing. */
  async close(): Promise<void> {
    await Promise.all([this.#servers.close(), this.#d.shell.cleanup(BACKGROUND_CONTEXT)]);
  }
}
