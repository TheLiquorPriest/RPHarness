// PLAN §4.4, 2.1.1.2. Pure JSON-RPC 2.0 MCP protocol helpers re-exported from Pi MCP
// without pulling daemon, client, or transport runtimes into host CLI bundles.
export { toLlmContent, isJsonRpcNotification, isJsonRpcRequest, isJsonRpcResponse, JSON_RPC_ERROR_CODES, McpAbortError, McpConnectionClosedError, McpError, McpMessageTooLargeError, McpTimeoutError, parseJsonRpcMessage, LATEST_PROTOCOL_VERSION, STATELESS_PROTOCOL_VERSION, SUPPORTED_PROTOCOL_VERSIONS, } from "@earendil-works/pi-mcp";
//# sourceMappingURL=index.js.map