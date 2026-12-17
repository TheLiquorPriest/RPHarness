// PLAN §§2,6. A discovery child reads legacy Pi key documents with Chord SQLite.
// Each seat has one writer and one route, including a chat with many conversation keys.
import { createHash } from "node:crypto";
import { opendir, readFile, stat } from "node:fs/promises";
import { basename, dirname, join, relative, sep } from "node:path";
import type { LegacySessionCandidate } from "rp-harness/contracts";
import { migrationReceipt, openLegacyReader, readLegacyDoc, recordMigration } from "./sqlite-migrator.ts";

type Metadata = { first?: string; title?: string; state?: string; agent?: string;
  opened?: number; started?: number; last?: number; session?: string; id?: string; chat?: string };
const segment = (key: string) => key.startsWith("x--") ? Buffer.from(key.slice(3), "hex").toString() : key;

async function* files(dir: string, depth = 0): AsyncGenerator<string> {
  const contents = await opendir(dir).catch(error => {
    // A native session may have been deleted while this scan was running.
    if (error.code !== "ENOENT") throw error;
  });
  if (!contents) return;
  for await (const entry of contents) {
    const file = join(dir, entry.name);
    if (entry.isFile()) yield file;
    else if (entry.isDirectory() && depth < 6 && !entry.name.startsWith(".") &&
      (depth === 0 || /^(host|files|chats|sessions|jobs|user|talks|store|st-.+)$/.test(entry.name)
        || /^(sessions|jobs|chats|user|talks)$/.test(basename(dir)))) yield* files(file, depth + 1);
  }
}

async function inspect(root: string, dbPath: string, metadata: Map<string, Metadata>) {
  const db = await openLegacyReader(dbPath);
  try {
    const keys: Record<string, number> = Object.create(null);
    for (const row of await db.all<{ id: number; key_value: string }>(`SELECT id,key_value FROM documents
      WHERE scope_kind='session' AND owner_id=0 AND kind='rph.key' AND retired_at IS NULL ORDER BY id`)) {
      const { value } = await readLegacyDoc(db, row.id);
      if (typeof value.id === "number") keys[row.key_value] = value.id;
    }
    const dir = dirname(dbPath);
    const name = segment(basename(dir));
    const key = Object.keys(keys).find(k => k.startsWith("standing:") || k.startsWith("talk:"))
      ?? Object.keys(keys)[0];
    const [prefix, scope, agent] = key?.split(":") ?? [];
    const session = agent && (prefix === "talk" || prefix === "agent") ? scope : name;
    const chatDir = basename(dirname(dir)) === "sessions" || name.startsWith("st-") ? undefined : name;
    const talk = metadata.get("talks/" + chatDir + "/" + session) ?? metadata.get("talks/" + session);
    const job = metadata.get("jobs/" + session);
    const record = talk ?? job;
    const kind = key?.startsWith("standing:") || name.startsWith("st-") ? "standing"
      : talk || key?.startsWith("talk:") ? "assistant" : job || key?.startsWith("job:") ? "job" : "chat";
    const info = await stat(dbPath);
    const id = "legacy-" + createHash("sha256").update(relative(root, dbPath)).digest("hex").slice(0, 32);
    const chat = record?.chat ?? chatDir;
    const receipt = await migrationReceipt(db);
    const result = receipt && (await readLegacyDoc(db, receipt.id)).value;
    const conversationId = (talk?.agent && keys["talk:" + session + ":" + talk.agent]) || keys[key];
    const item = { id, kind, title: record?.first ?? record?.title ?? name, scope: chat ? { chat } : {},
      dbPath, createdAt: record?.opened ?? record?.started ?? Math.floor(info.birthtimeMs),
      updatedAt: record?.last ?? Math.floor(info.mtimeMs), archived: record?.state === "closed",
      conversationId, meta: { legacy: true, keys, session, agent: record?.agent } } satisfies LegacySessionCandidate;
    return { item, ledger: { id, kind, ...(result ? { result, backupPath: result.backupPath } : {}) } };
  } finally { await db.close(); }
}

export async function discoverChild(root: string) {
  let cancelled = false;
  process.once("message", () => { cancelled = true; });
  const ledger: Record<string, unknown> = {};
  const metadata = new Map<string, Metadata>();
  const databases: string[] = [];
  const send = (item: unknown) => new Promise<void>((done, reject) => {
    process.send!(item, (error: Error | null) => error ? reject(error) : done());
  });
  for await (const file of files(root)) {
    if (cancelled) return;
    if (basename(file) === "rph.sqlite") { databases.push(file); continue; }
    const parts = relative(root, file).split(sep);
    const type = parts.includes("talks") ? "talks" : parts.at(-2) === "jobs" ? "jobs" : undefined;
    if (!type || (!file.endsWith(".json") && type !== "talks")) continue;
    try {
      const value: Metadata = JSON.parse(await readFile(file, "utf8"));
      const id = value.session ?? value.id ?? segment(basename(file, ".json").split("~").at(-1)!);
      if (type === "talks" && parts.at(-2) !== "talks" && parts.at(-2) !== "_") {
        value.chat ??= segment(parts.at(-2)!);
        metadata.set("talks/" + value.chat + "/" + id, value);
      }
      metadata.set(type + "/" + id, value);
      ledger[file] = { type, id };
    } catch { await send({ path: file, code: "metadata_unreadable" }); }
  }
  for (const dbPath of databases) {
    if (cancelled) return;
    try {
      const candidate = await inspect(root, dbPath, metadata);
      ledger[dbPath] = candidate.ledger;
      await send(candidate.item);
    } catch { await send({ path: dbPath, code: "seat_unreadable" }); }
  }
  if (cancelled) return;
  if (Object.keys(ledger).length) await recordMigration(root, ledger);
  await send({ done: true });
}
