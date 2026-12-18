// PLAN 2.1.1.10 (W1). Public entry for RPH's zero-DBA PostgreSQL lifecycle and pooling.
export {
  defaultPgCacheDir,
  PORTABLE_PG_VERSION,
  resolvePostgresBinaries,
  type PostgresProgress,
  type ResolvedPgBinaries,
} from "./binaries.ts";
export {
  createPostgresPool,
  ensurePostgresConnection,
  type PostgresConnectionOptions,
  type PostgresHandle,
  type PostgresStorageStatus,
} from "./cluster.ts";
