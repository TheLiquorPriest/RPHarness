// Snapshot the file-backed window on the selected line. Later pages seek the
// immutable Pi cut, including after the next version has replaced a part.
import type { Ref, WindowHead, WindowRow, WindowsApi } from "../contract";
import { charge, current, get, key, put, Read, size } from "../durable/read-index";
import { page, unavailable } from "../evidence/reads";
import { digest } from "../evidence/storage";
import type { localEvidence } from "./local-evidence";
import type { LocalHost } from "./local-host";
import type { windowPages } from "../windows/pages";

type Cut = WindowHead & { counts: Record<WindowRow["section"], number> };
export function localWindows(local: LocalHost, read: WindowsApi["read"], evidence: ReturnType<typeof localEvidence>,
  managed: ReturnType<typeof windowPages>):
  Required<Pick<WindowsApi, "head" | "page">> {
  const { limits, reads } = local;
  return {
    async head(s, name, q = {}) {
      if (s.turn && s.chat && local.current(s) && name !== "reply" && !name.startsWith("reply/")) {
        const head = await managed.head(s, name, q);
        if (!("unavailable" in head) || head.unavailable !== "unknown") return head;
      }
      return new Read(reads, s, q).run<Awaited<ReturnType<NonNullable<WindowsApi["head"]>>>>("summary",
        unavailable => ({ unavailable }), async seat => {
          if (!s.chat || q.cursor) return { unavailable: "forbidden" };
          const view = await read(s, name);
          if (!view) return { unavailable: "unknown" };
          if (charge(view, limits.documentBytes, q.signal) < 0) return { unavailable: "overloaded" };
          const revision = key(s.grant, view);
          const head = { name: view.name, scope: s.path, generation: s.generation, revision, life: view.life };
          const root = key("window", s.grant, view.name, revision);
          if (await get<Cut>(seat, root)) return head;
          if (seat.readOnly) return { unavailable: "indexing" };
          const count = view.parts.reduce((n, p) => n + p.versions.length, view.conversation.length);
          if (count + view.inside.length + view.members.writers.length + view.members.readers.length > limits.nodes)
            return { unavailable: "overloaded" };
          await seat.harness.commit(async tx => {
            if (await current(tx, root)) return;
            const writer = evidence.service.transaction(s, tx);
            const counts = { parts: 0, history: 0, members: 0, speech: 0, children: 0, locks: 0 };
            const add = (row: WindowRow) => {
              q.signal?.throwIfAborted();
              return put(tx, key(root, row.section, ++counts[row.section]), row);
            };
            async function detail(kind: string, text: string, n: number, part?: string) {
              const ref: Ref = { space: s.path.space, id: view!.name, kind, rev: key(revision, kind, part, n),
                ...(part && { part }), digest: digest(text) };
              await writer.field(ref, "text", text);
              return ref;
            }
            await add({ section: "members", who: view.members.owner, as: "owner" });
            for (const who of view.members.writers) await add({ section: "members", who, as: "writer" });
            for (const who of view.members.readers) await add({ section: "members", who, as: "reader" });
            if (view.lock) await add({ section: "locks", ...view.lock });
            for (const { name, order, versions, lock } of view.parts) {
              if (lock) await add({ section: "locks", part: name, ...lock });
              for (const v of versions) {
                const { text, reason, ...version } = v;
                const ref = await detail("window-part", text, v.version, name);
                const reasonRef = reason && await detail("window-reason", reason, v.version, name);
                await add({ section: "history", part: name, ...version, detail: ref, ...(reasonRef && { reasonRef }) });
                if (v === versions.at(-1)) await add({ section: "parts", name, order, version: v.version, detail: ref });
              }
            }
            for (const [n, { id, from, text, at, turn }] of view.conversation.entries())
              await add({ section: "speech", id: id ?? String(n + 1), from, at, turn,
                detail: await detail("window-speech", text, n) });
            for (const name of view.inside) await add({ section: "children", name });
            await put(tx, root, { ...head, counts });
          }, seat.own);
          return head;
        });
    },
    async page(s, name, revision, section, q) {
      const extra = { name, revision };
      const fail = (reason: Parameters<typeof unavailable>[1]) => ({ ...unavailable<WindowRow>(s, reason), ...extra });
      return new Read(reads, s, q).run("summary", fail, async seat => {
        const root = key("window", s.grant, name, revision);
        const cut = await get<Cut>(seat, root);
        if (!cut && s.turn && s.chat) return managed.page(s, name, revision, section, q);
        if (!cut || !Object.hasOwn(cut.counts, section) || q.at && q.at !== revision) return fail("stale");
        const { at, agent, seqs, fields, ...request } = q;
        if (seqs && seqs.length > limits.scan) return fail("overloaded");
        request.bytes = Math.min(limits.bytes, q.bytes ?? limits.bytes) - size(extra) - revision.length;
        if (request.bytes <= 0) return fail("overloaded");
        const rows = await page<WindowRow>(evidence.host, s, request, [root, section, agent, seqs, fields], cut.counts[section], async n => {
          if (seqs && !seqs.includes(n)) return null;
          const row = await get<WindowRow>(seat, key(root, section, n));
          if (!row || !agent) return row;
          return agent === ("who" in row ? row.who : "by" in row ? row.by : "from" in row ? row.from : undefined) ? row : null;
        });
        return { ...rows, ...extra, asOf: revision, life: cut.life };
      });
    },
  };
}
