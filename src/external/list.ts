// One list of everything a scope's files name that runs a command or calls out (§16, C3): rule
// commands, command tools, HTTP tools' addresses, MCP servers, the origins their sign-ins call, and hooks,
// each with where it is written, exactly what it runs or calls, where it stands as the host's
// switches say as it is listed, and what keeps it from working. A thing just written in a file, or
// added from the UI, or changed, is listed waiting; the switch itself stays on the server's command
// line (R-46).

import type { ExternalEntry, SwitchableKind, SwitchesPort } from "../contract";
import type { Guidance } from "../files/api";
import type { McpServers } from "./mcp/servers";
import { signsIn } from "./mcp/signin";
import { CODEMODE, CODEMODE_SWITCH } from "../tools/codemode";

export async function externalList(guidance: Guidance, switches: SwitchesPort | undefined, servers: McpServers): Promise<ExternalEntry[]> {
  const user = guidance.scope.user;
  // A file that writes neither a command nor an address has nothing to switch on.
  const stateOf = async (kind: SwitchableKind, name: string, runs: string) => (runs === "" || switches === undefined ? "off" : await switches.state(user, { kind, name, target: runs }));
  const [rules, manifests, mcp, hooks, named] = await Promise.all([guidance.rules(switches), guidance.manifestFiles(), guidance.mcpServers(), guidance.hooks(), guidance.toolsNamed(new Set([CODEMODE]))]);
  // The examples are never in force, so nothing of theirs runs.
  const commands = rules.flatMap((rule): ExternalEntry[] => (rule.command !== undefined && rule.why !== "example" ? [{ kind: "rule-command", name: rule.name, runs: rule.command.runs, path: rule.path, level: rule.level, state: rule.command.state }] : []));
  const tools = await Promise.all(
    manifests.map(async (read): Promise<ExternalEntry> => {
      const kind = read.written?.kind ?? "command-tool";
      const runs = read.written?.runs ?? "";
      return { kind, name: read.name, runs, path: read.path, level: read.level, state: await stateOf(kind, read.name, runs), ...(read.problems.length > 0 ? { problem: read.problems.join(" ") } : {}) };
    }),
  );
  const mcpServers = await Promise.all(
    mcp.map(async (read): Promise<ExternalEntry[]> => {
      const runs = read.written ?? "";
      // Besides what its file lacks, a server that could not be started or reached when last needed says why.
      const problems = [...read.problems, ...(read.server?.off === true ? ["switched off in its file (`enabled: false`)"] : []), ...(read.server !== undefined ? [servers.problem(user, read.server)].filter((p): p is string => p !== undefined) : [])];
      const entry: ExternalEntry = { kind: "mcp-server", name: read.name, runs, path: read.path, level: read.level, state: await stateOf("mcp-server", read.name, runs), ...(problems.length > 0 ? { problem: problems.join(" ") } : {}) };
      if (read.server === undefined || !signsIn(read.server)) return [entry];
      // A server that signs in: where its sign-in stands, and each origin it calls besides its own, a thing to switch on of its own.
      const signIn = await servers.signIns.state(user, read.server);
      return [{ ...entry, signIn }, ...signIn.calls.map((call): ExternalEntry => ({ kind: "mcp-sign-in", name: read.name, runs: call.origin, path: read.path, level: read.level, state: call.state }))];
    }),
  );
  // Every hook in force is asked as its file is read, so one just written is listed waiting at once.
  const hookEntries = await Promise.all(hooks.map(async (hook): Promise<ExternalEntry> => ({ kind: "hook", name: hook.name, runs: hook.command, path: hook.path, level: hook.level, state: await stateOf("hook", hook.name, hook.command) })));
  // Code mode, once for each file that names it for an agent: it runs scripts, one switch for the user whichever agent asks.
  const asking = [...new Map(named.filter((one) => one.what === "tool" && one.name === CODEMODE).map((one) => [one.path, one] as const)).values()];
  const scripts = asking.length === 0 ? "off" : await stateOf("code-mode", CODEMODE_SWITCH.name, CODEMODE_SWITCH.target);
  const codemode = asking.map((one): ExternalEntry => ({ kind: "code-mode", name: CODEMODE_SWITCH.name, runs: CODEMODE_SWITCH.target, path: one.path, level: one.level, state: scripts }));
  return [...commands, ...tools, ...mcpServers.flat(), ...hookEntries, ...codemode];
}
