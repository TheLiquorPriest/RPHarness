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
export { PORTABLE_PGVECTOR_VERSION, probePgVector, type PgVectorProbeResult } from "./pgvector.ts";
export {
  installPgVectorCompanion,
  pgVectorDirectorySha256,
  PGVECTOR_PLATFORMS,
  type PgVectorCompanionSpec,
  type PgVectorInstallOptions,
  type PgVectorInstallResult,
} from "./pgvector-bundle.ts";
