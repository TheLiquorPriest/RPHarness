export const MCP_WORDS = {
  "mcp.startTimeoutSeconds": { name: "Time an MCP server may take to start", about: "Seconds one of your MCP servers may take to start, or to answer at its address, and list its tools; past them it is stopped and its tools are not offered this time." },
  "mcp.callTimeoutSeconds": { name: "Time an MCP tool may stay silent", about: "Seconds one call of an MCP server's tool may go without a word from its server, an answer or word of its progress; past them the call is given up and the agent is told. A call whose server keeps telling of its progress is not given up. The same time holds for listing and reading a server's resources." },
};
