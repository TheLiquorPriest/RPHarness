// CONTRACT §10.5. A Pi Durable session has one writer. PostgreSQL releases
// its advisory lock on disconnect, including process death. A replacement
// fences the old pool's queued commits under the metadata row lock.
import type { Sql } from "postgres";

export class WorkerLeaseBusy extends Error {
  constructor() { super("session_worker_busy"); }
}

export async function acquireWorkerLease(pool: Sql, sessionId: string) {
  const connection = await pool.reserve();
  let acquired = false;
  const release = async () => {
    try {
      if (acquired) await connection`SELECT pg_advisory_unlock(hashtextextended(${sessionId}, 7241093))`;
    } finally {
      connection.release();
    }
  };
  try {
    const [row] = await connection<{ acquired: boolean; pid: number }[]>`
      SELECT pg_try_advisory_lock(hashtextextended(${sessionId}, 7241093)) AS acquired,
        pg_backend_pid() AS pid
    `;
    if (!row?.acquired) throw new WorkerLeaseBusy();
    acquired = true;
    const pid = row.pid;
    await connection`
      WITH claimed AS (
        UPDATE rph_durable_metadata SET worker_pid = ${pid} WHERE session_id = ${sessionId}
        RETURNING session_id
      )
      UPDATE rph_tasks SET worker_lease = ${pid} WHERE session_id IN (SELECT session_id FROM claimed)
        AND status NOT IN ('terminal', 'cancelled')
    `;
    return {
      pid,
      async close() {
        try {
          await connection`
            WITH released AS (
              UPDATE rph_durable_metadata SET worker_pid = NULL
              WHERE session_id = ${sessionId} AND worker_pid = ${pid} RETURNING session_id
            )
            UPDATE rph_tasks SET worker_lease = NULL WHERE session_id IN (SELECT session_id FROM released)
              AND status NOT IN ('terminal', 'cancelled')
          `;
        } finally {
          await release();
        }
      },
    };
  } catch (error) {
    await release();
    throw error;
  }
}
