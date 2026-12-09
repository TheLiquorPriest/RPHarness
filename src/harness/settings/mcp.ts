// The settings of his MCP servers (§5.4 "Tools", P15), under `mcp` in a config file.

import { worded } from "./entry";
import { MCP_WORDS } from "./mcp-words";

export const MCP = worded(
  {
    // A server started by a command loads its runtime first (npx, uvx): half a minute covers a cold start.
    startTimeout: { key: "mcp.startTimeoutSeconds", takes: { type: "whole", least: 1 }, default: 30, perConnection: false, at: "mcpStartTimeout", ms: true },
    // A server's tool may do real work (a search, a build) and say nothing of its progress: a minute of silence, twice a command tool's whole time. pi-mcp re-arms it at each word of progress.
    callTimeout: { key: "mcp.callTimeoutSeconds", takes: { type: "whole", least: 1 }, default: 60, perConnection: false, at: "mcpCallTimeout", ms: true },
  },
  MCP_WORDS,
);
