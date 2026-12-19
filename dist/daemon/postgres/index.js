// PLAN 2.1.1.10 (W1). Public entry for RPH's zero-DBA PostgreSQL lifecycle and pooling.
export { defaultPgCacheDir, PORTABLE_PG_VERSION, resolvePostgresBinaries, } from "./binaries.js";
export { createPostgresPool, ensurePostgresConnection, } from "./cluster.js";
export { PORTABLE_PGVECTOR_VERSION, probePgVector } from "./pgvector.js";
export { installPgVectorCompanion, pgVectorDirectorySha256, PGVECTOR_PLATFORMS, } from "./pgvector-bundle.js";
//# sourceMappingURL=index.js.map