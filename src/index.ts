// PLAN §§1–4. Public RPH 2.1.1 package entry re-exporting the daemon, frozen
// Chord contracts, headless client/SDK, core session engine, zoomable context,
// layered guidance, calibrated models, tools, and MCP/ACP protocol bridges.
export * from "./contracts/index.ts";
export { formatShortDate, isRawMachineTitle } from "./contracts/index.ts";
export * from "./storage/postgres/index.ts";
export * from "./daemon/index.ts";
export { probePgVector, installPgVectorCompanion, type PgVectorProbeResult } from "./daemon/postgres/index.ts";
export * from "./multiplex/adapter/index.ts";
export * from "./prompts/index.ts";
export * from "./telemetry/index.ts";
export {
  connectRphDaemon,
  createCatalogClient,
  createReadPlaneSessionClient,
  createRphClient,
  createTranscriptHandle,
  openRoomClient,
  openSessionClient,
  type CatalogClient,
  type ConnectionStatus,
  type ReadPlaneSessionClient,
  type RoomClient,
  type RphConnectOptions,
  type SessionClient,
} from "./client/index.ts";
export * from "./core/index.ts";
export * from "./context/index.ts";
export * from "./guidance/index.ts";
export * from "./models/index.ts";
export {
  approvalDigest,
  Artifacts,
  catalogOf,
  createApprovalGateExtension,
  createAskUserTool,
  createBundledPiImages,
  createCodemodeExtension,
  createDelegateExtension,
  createLayeredFileTools,
  createRoomTools,
  createRphFitImagesExtension,
  createRphToolsExtensions,
  createToolAllowlistGuardExtension,
  createToolSearchTool,
  createWindowTool,
  createWorkflowObligationsExtension,
  DelegateTask,
  failure,
  fill,
  guidanceText,
  PendingApprovals,
  PendingQuestions,
  pendingViews,
  result,
  type ApprovalOptions,
  type BundledImagesOptions,
  type CodemodeOptions,
  type DelegateOptions,
  type FileOptions,
  type ImageRequest,
  type RoomRouter,
  type RphToolsOptions,
  type TextProvider,
  type WorkflowOptions,
} from "./tools/index.ts";
export * from "./protocols/index.ts";
