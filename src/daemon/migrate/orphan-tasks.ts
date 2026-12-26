// CONTRACT §10.5. Use the Pi Durable Session kernel without opening a
// scheduler. It retires task documents and settles the exact placed inputs
// alongside each terminal task, without restarting a model or tool.
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createSession, LiveDoc, type SubmissionId, type Tx } from "@earendil-works/pi-durable";
import type { Sql } from "postgres";
import { markCancelled } from "../../core/actors/cancellation.ts";
import { reconcileRoomDeliveries } from "../../core/rooms/engine.ts";
import { clearWaitEdge, Waiters } from "../../core/rooms/wait-graph.ts";
import { Parked, releaseSubmissionEpoch } from "../../core/actors/holds.ts";
import { openPostgresStorage } from "../../storage/postgres/index.ts";
import { WorkerLeaseBusy } from "../../storage/postgres/lease.ts";
import { PendingApprovals, PendingQuestions } from "../../tools/room/gates.ts";
import { createPostgresPool, type PostgresHandle } from "../postgres/index.ts";
import { MAX_ROWS } from "./pg-pages.ts";

type Task = NonNullable<Awaited<ReturnType<Tx["task"]>>>;

async function retire(tx: Tx, tasks: Task[]) {
  const ids = new Set<number>(tasks.map(t => t.id));
  const approvals = await tx.doc(PendingApprovals);
  const questions = await tx.doc(PendingQuestions);
  const parked = await tx.doc(Parked);
  await reconcileRoomDeliveries(tx, tasks.map(task => task.id));
  for (const id of ids) {
    delete approvals.byTask[id];
    delete questions.byTask[id];
    delete parked.byTask[id];
  }
  const settling: SubmissionId[] = [];
  for (const conversation of new Set(tasks.map(t => t.conversationId))) {
    const live = await tx.doc(LiveDoc, conversation);
    const run = live.run;
    if (run && ids.has(run.taskId)) {
      if (run.afterRun === undefined) {
        const inputs = [...run.inputs];
        settling.push(...inputs);
        live.runFailure = { inputs, taskId: run.taskId, reason: "aborted",
          ...(run.first !== undefined && { first: run.first }) };
      }
      delete live.run;
      delete live.generation;
      delete live.tools;
      delete live.nestedTools;
    }
    if (live.compactions) {
      live.compactions = live.compactions.filter(c => !ids.has(c.taskId));
      if (!live.compactions.length) delete live.compactions;
    }
  }
  const { byNode } = await tx.doc(Waiters);
  for (const [node, waiter] of Object.entries(byNode)) {
    if (waiter.taskId !== undefined && ids.has(waiter.taskId)) await clearWaitEdge(tx, node);
  }
  if (settling.length) await releaseSubmissionEpoch(tx, ...settling);
  await markCancelled(tx, tasks, "startup_orphan_sweep", true);
  for (const id of settling) tx.settleSubmission(id, { status: "unanswered", reason: "aborted" });
}

async function sweepSession(sql: Sql, workerLeasePool: Sql, sessionId: string) {
  const storage = await openPostgresStorage(sql, sessionId, { workerLeasePool });
  const session = createSession(storage);
  let count = 0;
  try {
    // Check again under exclusive ownership. A crash between the durable
    // stop and the abort hook leaves only draining_status to finish, and
    // retains the caller's original cancellation reason and timestamp.
    for (;;) {
      const rows = await sql<{ record: string; status: string }[]>`
        SELECT record, status FROM rph_tasks WHERE session_id = ${sessionId}
          AND (status NOT IN ('terminal', 'cancelled') OR draining_status IS NOT NULL)
        ORDER BY id LIMIT ${MAX_ROWS}
      `;
      if (!rows.length) return count;
      const tasks = rows.map(row => JSON.parse(row.record) as Task);
      await session.commit(tx => retire(tx, tasks), BACKGROUND_CONTEXT);
      count += rows.filter(row => row.status !== "cancelled").length;
      if (rows.length < MAX_ROWS) return count;
    }
  } finally {
    await session.close(BACKGROUND_CONTEXT);
  }
}

export async function sweepOrphanTasks(pg: PostgresHandle) {
  // The caller may supply a pool with max=1. Reserve the lock independently
  // so a storage commit never queues behind its own lease.
  const locks = createPostgresPool(pg.connectionUrl, { max: 1 });
  let count = 0, after = "";
  try {
    for (;;) {
      const sessions = await pg.sql<{ session_id: string }[]>`
        SELECT DISTINCT session_id FROM rph_tasks WHERE session_id > ${after}
          AND (status NOT IN ('terminal', 'cancelled') OR draining_status IS NOT NULL)
        ORDER BY session_id LIMIT ${MAX_ROWS}
      `;
      for (const { session_id } of sessions) {
        after = session_id;
        try {
          count += await sweepSession(pg.sql, locks, session_id);
        } catch (error) {
          if (!(error instanceof WorkerLeaseBusy)) throw error;
        }
      }
      if (sessions.length < MAX_ROWS) return count;
    }
  } finally {
    await locks.end({ timeout: 5 });
  }
}
