// Makes the process it is called in the build before the seat ran on the real model (task 4.83): every
// conversation is configured to the seat's own model (`rph/seat`), which the seat's models listed, and
// every request still goes to its agent's loop. For a test that leaves a database as that build left
// it, in a process of its own, before this build opens it. Not a test the gate runs.
import { constants, Database } from "bun:sqlite";
import { rmSync } from "node:fs";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels, createProvider } from "@earendil-works/pi-ai/models";
import { AgentDoc, type Cursor } from "@earendil-works/pi-durable";
import { Seat } from "../../src/durable/seat";

export function asEarlierBuild(): void {
  const earlier = createModels();
  const unused = (): never => {
    throw new Error("The seat hands every request to its loop.");
  };
  earlier.setProvider(createProvider({ id: "rph", name: "RPH", auth: { apiKey: { name: "RPH", resolve: async () => ({ auth: {} }) } }, models: [{ id: "seat", name: "RPH seat", api: "rph", provider: "rph", baseUrl: "", reasoning: true, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 0, maxTokens: 0 }], api: { stream: unused, streamSimple: unused } }));
  const open = Seat.open.bind(Seat);
  Seat.open = (options) => open({ ...options, models: () => earlier });
  const configure = Seat.prototype.configure;
  Seat.prototype.configure = function (loop, change) {
    return configure.call(this, loop, { ...change, model: { provider: "rph", modelId: "seat" } });
  };
}

/** Pi durable's tables whose rows a later build reads as kept. */
const TABLES = ["conversations", "entries", "tasks", "submissions", "documents", "document_revisions"] as const;
type Table = (typeof TABLES)[number];

/** Every row of pi durable's tables in a database nothing holds, each as its text, by table, and each document's kind by its id: what a test compares before and after a later build worked on it. */
export interface Rows {
  rows: Record<Table, Set<string>>;
  documents: Map<number, string>;
}

export function rowsOf(file: string): Rows {
  const db = new Database(file);
  // Its `-wal` and `-shm` go at the close, as the harness's own connections leave them.
  db.fileControl(constants.SQLITE_FCNTL_PERSIST_WAL, 0);
  try {
    const rows = {} as Record<Table, Set<string>>;
    for (const table of TABLES) rows[table] = new Set(db.query(`SELECT * FROM ${table} ORDER BY rowid`).all().map((row) => JSON.stringify(row)));
    const documents = new Map(db.query<{ id: number; kind: string }, []>("SELECT id, kind FROM documents").all().map((row) => [row.id, row.kind] as const));
    return { rows, documents };
  } finally {
    db.close();
  }
}

/**
 * The rows of `before` that `after` no longer holds as they were, by table, each named by its kind: a
 * document and its revision by the document's kind, a task by its kind, a submission by its type, any
 * other row by its table. What was rewritten or deleted.
 */
export function rewritten(before: Rows, after: Rows): Record<Table, string[]> {
  const out = {} as Record<Table, string[]>;
  for (const table of TABLES) {
    out[table] = [...before.rows[table]]
      .filter((row) => !after.rows[table].has(row))
      .map((text) => {
        const row = JSON.parse(text) as { document_id?: number; kind?: string; record?: string };
        if (table === "document_revisions") return before.documents.get(row.document_id ?? -1) ?? "?";
        if (table === "tasks" || table === "documents") return row.kind ?? "?";
        if (table === "submissions") return (JSON.parse(row.record ?? "{}") as { type?: string }).type ?? "?";
        return table;
      });
  }
  return out;
}

/** The models every conversation of a database names (`provider/modelId`), read once nothing holds it. */
export async function modelsNamed(file: string): Promise<string[]> {
  const seat = await Seat.open({ file, restartLimit: 5, progressMs: 100, persistWithinMs: 1000, readOnly: true, report: () => undefined });
  try {
    const named: string[] = [];
    let cursor: Cursor | undefined;
    for (;;) {
      const page = await seat.harness.commit((tx) => tx.scanConversations({}, 500, cursor), BACKGROUND_CONTEXT);
      for (const record of page.items) {
        const model = (await seat.harness.snapshot(AgentDoc, record.id, BACKGROUND_CONTEXT))?.model;
        if (model !== undefined) named.push(`${model.provider}/${model.modelId}`);
      }
      if (page.next === undefined) break;
      cursor = page.next;
    }
    return named;
  } finally {
    await seat.close();
  }
}

/**
 * Leaves a folder this build left as the build before task 4.89 leaves it, whose conversations name
 * their real model (the line since 4.83): no conversation's record of what its run is (`rph.about`),
 * no mark of a run apart from any call (`rph.side`), and no list of runs in the host's store. Every
 * session database of the folder, nothing holding it.
 */
export function asLineBefore(dir: string): void {
  for (const file of new Bun.Glob("files/**/rph.sqlite").scanSync({ cwd: dir, absolute: true })) {
    const db = new Database(file);
    db.fileControl(constants.SQLITE_FCNTL_PERSIST_WAL, 0);
    try {
      db.transaction(() => {
        const ids = db.query<{ id: number }, []>("SELECT id FROM documents WHERE kind IN ('rph.about', 'rph.side')").all().map((row) => row.id);
        for (const id of ids) {
          db.run("DELETE FROM document_revisions WHERE document_id = ?", [id]);
          db.run("DELETE FROM documents WHERE id = ?", [id]);
          db.run("DELETE FROM record_ids WHERE id = ?", [id]);
        }
      })();
    } finally {
      db.close();
    }
  }
  forgetRunRecords(dir);
}

/** Takes out of the host's store every root session's list of what is at work or waits on its database, as a write that never landed leaves it. */
export function forgetRunRecords(dir: string): void {
  for (const runs of new Bun.Glob("host/user/*/store/durable/runs").scanSync({ cwd: dir, absolute: true, onlyFiles: false })) rmSync(runs, { recursive: true, force: true });
}

/** The runs a session database holds under way (each `pi.generation` not ended), read once nothing holds it. */
export function runsUnderWay(file: string): number {
  const db = new Database(file);
  // Its `-wal` and `-shm` go at the close, as the harness's own connections leave them.
  db.fileControl(constants.SQLITE_FCNTL_PERSIST_WAL, 0);
  try {
    return db.query<{ n: number }, []>("SELECT count(*) AS n FROM tasks WHERE kind = 'pi.generation' AND status != 'terminal'").get()?.n ?? 0;
  } finally {
    db.close();
  }
}
