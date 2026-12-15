// What of Pi a host takes through the harness, as `rp-harness/pi`: Pi's own code, re-exported whole
// and unchanged, at the version the harness pins, so that a host stands on the same Pi the harness
// runs on and never pins a second one. Nothing here is the harness's own; `rp-harness/helpers` holds
// the harness's own means of agreeing with a host. A thing of Pi's is added here only when a host's
// task names it.
//
// - `pi-mcp`'s protocol layer, for a host's own MCP server: the content a tool's result holds
//   (`protocol/content`), JSON-RPC's messages with their parsing, their guards, their error codes
//   and the errors of the protocol (`protocol/jsonrpc`), and the protocol's types and versions
//   (`protocol/types`). No client and no transport: those are the harness's to run.
// - Pi's ranker, `rankDocuments` (`@earendil-works/pi-codemode/discovery`, the BM25 the harness's
//   `tool_search` ranks by), with the `SearchDocument` it ranks, for a host's own search of its
//   documents.

export {
  type AudioContent,
  type BlobResourceContents,
  type CallToolResult,
  type ContentAnnotations,
  type ContentBlock,
  type EmbeddedResourceContent,
  type ImageContent,
  type LlmContent,
  type ResourceLinkContent,
  type TextContent,
  type TextResourceContents,
  toLlmContent,
  isJsonRpcNotification,
  isJsonRpcRequest,
  isJsonRpcResponse,
  JSON_RPC_ERROR_CODES,
  type JsonRpcErrorObject,
  type JsonRpcErrorResponse,
  type JsonRpcId,
  type JsonRpcMessage,
  type JsonRpcNotification,
  type JsonRpcRequest,
  type JsonRpcResponse,
  type JsonRpcSuccessResponse,
  McpAbortError,
  McpConnectionClosedError,
  McpError,
  McpMessageTooLargeError,
  McpTimeoutError,
  parseJsonRpcMessage,
  type CancelledNotification,
  type ClientCapabilities,
  type Implementation,
  type InitializeParams,
  type InitializeResult,
  LATEST_PROTOCOL_VERSION,
  type ListResourcesResult,
  type ListResourceTemplatesResult,
  type ListToolsResult,
  type LoggingLevel,
  type McpProtocolMode,
  type ProgressNotification,
  type ReadResourceResult,
  type Resource,
  type ResourceTemplate,
  type Root,
  type ServerCapabilities,
  STATELESS_PROTOCOL_VERSION,
  SUPPORTED_PROTOCOL_VERSIONS,
  type SubscriptionFilter,
  type SupportedProtocolVersion,
  type Tool,
  type ToolAnnotations,
  type ToolExecution,
} from "@earendil-works/pi-mcp";
export { rankDocuments, type SearchDocument } from "@earendil-works/pi-codemode/discovery";
