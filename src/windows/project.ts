// §5.recovery. Only a committed Pi cut may be materialized. Immutable destination
// keys let recovery verify a lost acknowledgement and complete a torn publication.
// The manifest is written last. Neither these files nor legacy JSONL authorize a read.
import { createHash } from "node:crypto";
import type { FilesPort, TrustedChatScope } from "../contract";
import { isWindowName, REPLY } from "./kept";
import { access, bytes, check, encode, hash, published, same, Store, type WindowOptions } from "./storage";

export async function projectWindow(o: WindowOptions, scope: TrustedChatScope, name: string,
  files: Pick<FilesPort, "places" | "readBytes" | "write">, revision?: string) {
  const s = structuredClone(scope);
  check(s.chat && s.session && s.path.turn === s.turn && isWindowName(name), "forbidden");
  return access(o, s, "project", async db => {
    const t = db.target({ name });
    check(t.name !== REPLY && !t.name.startsWith(REPLY + "/"), "forbidden");
    const h = await db.head(t);
    check(h, "unknown");
    const { cut } = h;
    check(revision === undefined || cut.ref.rev === revision);
    db.require(t, "project", cut.ref);
    const places = await files.places(s);
    const base = t.life === "turn" ? places.turn : t.life === "chat" ? places.windows ?? places.session : places.session;
    check(base, "unknown");
    const prefix = base + "window-views/" + hash([db.namespace, t.id]) + "/";
    const verify = async (path: string, size: number, digest: string) => {
      const found = await files.readBytes(s, path, { offset: 0, length: 0 });
      if (found.status === "missing" && !found.folder) return false;
      check(found.status === "bytes" && found.hash === digest && found.size === size, "unreadable");
      return true;
    };
    const place = async (path: string, text: string) => {
      const digest = createHash("sha256").update(text).digest("hex");
      const size = Buffer.byteLength(text);
      if (!await verify(path, size, digest)) {
        db.require(t, "project", cut.ref);
        const result = await files.write(s, path, { op: "write", text }, "harness");
        check(result.status === "written" && result.hash === digest && await verify(path, size, digest), "unreadable");
      }
      return digest;
    };
    const parts = [];
    for (const row of await db.all(cut, "parts")) {
      db.require(t, "project", row);
      db.require(t, "read", row);
      const b = await db.body(t, row.detail);
      const v = await db.value(b);
      const path = "parts/" + hash(row.detail) + ".md";
      const digest = await place(prefix + path, typeof v === "string" ? v : encode(v));
      parts.push({ ...row, path, digest });
    }
    const manifest = { ref: cut.ref, content: cut.content, parts };
    check(bytes(manifest) <= db.limits.documentBytes, "overloaded");
    const path = prefix + hash(cut.ref) + ".json";
    await place(path, encode(manifest));
    // No file I/O in this transaction. The host holds destination and grant ownership
    // through this acknowledgement. A newer cut remains pending under its own key.
    const seat = db.seat!;
    if (!same(await db.get(published, t.id), cut.ref)) {
      await seat.harness.commit(async tx => {
        const writer = new Store(o, s, db.auth, seat, tx);
        writer.require(t, "project", cut.ref);
        check(same((await writer.head(t))?.cut.ref, cut.ref));
        await writer.put(published, cut.ref, t.id);
      }, seat.own);
    }
    return { path, revision: cut.ref };
  });
}
