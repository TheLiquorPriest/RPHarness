// The contract between RPH and its host (Appendix A): what a host implements, and what RPH offers
// it. Types and the packaging identity. A host imports this; `createHarness` from `rp-harness`; the one module of pure
// helpers, `rp-harness/helpers` (`src/helpers.ts`), which holds the list of settings RPH reads, the
// merge of levels it reads them by, the one check of a setting's value, and the reader of a
// definition's header with its list of fields; and nothing else.

export type * from "./approvals";
export type * from "./chat";
export type * from "./common";
export type * from "./contract-tools";
export type * from "./contracts";
export type * from "./controls";
export type * from "./evidence";
export type * from "./reads";
export type * from "./work";
export type * from "./environment";
export type * from "./events";
export type * from "./facts";
export type * from "./files";
export type * from "./harness";
export type * from "./json";
export type * from "./lore";
export type * from "./models";
export type * from "./producer";
export type * from "./prompt";
export type * from "./settings";
export type * from "./store";
export type * from "./stores";
export type * from "./switches";
export type * from "./tools";
export type * from "./trace";
export type * from "./turn";
export type * from "./watches";
export { buildIdentity, type BuildIdentity, type BuildProvenance } from "./identity";
