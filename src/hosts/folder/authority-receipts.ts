// §5.contracts, §5.recovery. Read Pi Durable's existing artifact documents
// through the assembly's authenticated hold. Pi's DirReader bounds each
// startup batch without materializing the folder's whole key space.
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { getOrThrow } from "@earendil-works/pi-durable/env";
import { negatives, reservations, type Options, type Reservation } from "../../artifacts/store";
import { hash } from "../../artifacts/declarations";
import { check, type FolderAuthorityOptions } from "./authority-scope";
import type { Site } from "./site";

// Only a proof digest crosses into the controller. No seat or writer escapes.
export function folderReceipt(hold: Options["hold"]): NonNullable<FolderAuthorityOptions["receipt"]> {
  return async (scope, op, index) => {
    const { host, user, chat, path } = scope;
    const namespace = hash([host, user, chat, path.space, path.branch]);
    const key = (...suffix: string[]) => hash([namespace, op, index, ...suffix]);
    const held = await hold(scope);
    try {
      const { harness, own } = held.seat;
      const saved = (await harness.snapshot(reservations, key(), own))?.data as Reservation | null | undefined;
      if (saved != null) {
        if (saved.confirmed !== true) return;
        check(saved.local === true && saved.identity === hash(scope) && saved.intent.op === op &&
          saved.intent.index === index && saved.decision.state !== "unresolved" &&
          saved.decision.fence === saved.fence.id &&
          saved.fence.id === hash([scope, saved.intent, saved.fence.action, saved.fence.bindingRev]));
        return { identity: saved.identity, confirmed: hash(saved.decision) };
      }
      const identity = (await harness.snapshot(negatives, key(), own))?.data;
      if (identity == null) return;
      const denied = (await harness.snapshot(negatives, key("fence"), own))?.data;
      check(typeof identity === "string" && typeof denied === "string" &&
        (await harness.snapshot(negatives, key("abort"), own))?.data == null);
      return { identity, denied };
    } finally { await held.letGo(); }
  };
}

export async function* receiptKeys(site: Site, user: string, scan: number) {
  check(Number.isSafeInteger(scan) && scan > 0);
  const base = await site.userFolder({ user });
  for (const family of ["pins", "effects"]) {
    const parts = ["store", "authority", family];
    const folder = await site.disk.look(base, parts);
    if (folder.is === "none") continue;
    check(folder.is === "folder");
    const reader = getOrThrow(await site.disk.env.openDirReader(join(base, ...parts), BACKGROUND_CONTEXT));
    try {
      for (;;) {
        const { entries, done } = getOrThrow(await reader.next(scan, BACKGROUND_CONTEXT));
        const keys: string[] = [];
        for (const entry of entries) {
          check(entry.kind === "file");
          if (/^\.[a-f0-9-]+\.tmp$/.test(entry.name)) continue;
          check(/^[a-f0-9]{64}\.json$/.test(entry.name));
          keys.push("authority/" + family + "/" + entry.name.slice(0, -5));
        }
        if (keys.length) yield keys;
        if (done) break;
      }
    } finally { await reader.close(BACKGROUND_CONTEXT); }
  }
}
