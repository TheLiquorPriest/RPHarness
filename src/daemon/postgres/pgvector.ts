// CONTRACT-SPEC §7.2. Pi Durable has no PostgreSQL extension discovery.
// Keep optional DDL and type discovery inside postgres.js's rollback boundary.
import type { Sql, TransactionSql } from "postgres";

export interface PgVectorProbeResult {
  readonly available: boolean;
  readonly enabled: boolean;
  readonly version?: string;
  readonly halfvecSupported: boolean;
  readonly reason?: string;
}

export const PORTABLE_PGVECTOR_VERSION = "0.8.0";

export function meetsPgVectorMinimum(version: string): boolean {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[\w.-]+)?(?:\+[\w.-]+)?$/.exec(version);
  if (!match) return false;
  const minimum = PORTABLE_PGVECTOR_VERSION.split(".");
  for (let i = 0; i < minimum.length; i++) {
    const difference = Number(match[i + 1]) - Number(minimum[i]);
    if (difference) return difference > 0;
  }
  return !match[4];
}

export function enabledPgVector(version: string, halfvec: boolean): PgVectorProbeResult {
  return { available: true, enabled: true, version, halfvecSupported: halfvec && meetsPgVectorMinimum(version) };
}

type Extension = { default_version: string | null; installed_version: string | null };
const extension = (sql: TransactionSql) => sql<Extension[]>`
  SELECT default_version, installed_version FROM pg_catalog.pg_available_extensions WHERE name = 'vector'
`;

export async function probePgVector(sql: Sql | TransactionSql, managed = false): Promise<PgVectorProbeResult> {
  let available = false;
  let version: string | undefined;
  try {
    const probe = async (tx: TransactionSql): Promise<PgVectorProbeResult> => {
      const [row] = await extension(tx);
      if (!row) {
        return { available: false, enabled: false, halfvecSupported: false, reason: "extension_not_installed" };
      }
      available = true;
      version = row.installed_version ?? row.default_version ?? undefined;
      let installed = row.installed_version;
      const upgrade = managed && installed && !meetsPgVectorMinimum(installed) &&
        row.default_version && meetsPgVectorMinimum(row.default_version);
      if ((!installed && row.default_version) || upgrade) {
        const [prior] = await tx`SHOW statement_timeout`;
        await tx`SET LOCAL statement_timeout = '30s'`;
        if (upgrade) await tx`ALTER EXTENSION vector UPDATE`;
        else await tx`CREATE EXTENSION IF NOT EXISTS vector`;
        await tx`SELECT set_config('statement_timeout', ${prior.statement_timeout}, true)`;
        installed = (await extension(tx))[0]?.installed_version;
      }
      if (!installed) {
        return { available, enabled: false, version, halfvecSupported: false, reason: "extension_not_enabled" };
      }
      // A namesake type in another schema must not advertise vector support.
      const [type] = await tx<{ halfvec: boolean }[]>`
        SELECT EXISTS (
          SELECT 1 FROM pg_catalog.pg_type t
          JOIN pg_catalog.pg_depend d ON d.classid = 'pg_catalog.pg_type'::regclass AND d.objid = t.oid
          JOIN pg_catalog.pg_extension e ON d.refclassid = 'pg_catalog.pg_extension'::regclass AND d.refobjid = e.oid
          WHERE t.typname = 'halfvec' AND d.deptype = 'e' AND e.extname = 'vector'
        ) AS halfvec
      `;
      return enabledPgVector(installed, type.halfvec);
    };
    // Catch outside the callback so postgres.js has already rolled back on
    // failure, including when the caller owns the surrounding transaction.
    return await ("savepoint" in sql ? sql.savepoint(probe) : sql.begin(tx => tx.savepoint(probe)));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    return {
      available, enabled: false, ...(version && { version }), halfvecSupported: false,
      reason: code || (error instanceof Error && error.message) || "extension_probe_failed",
    };
  }
}
