import { normalizeModelProviders } from "../../models/provider.js";
import { materializeDocById } from "../read-plane/index.js";
import { MAX_ROWS } from "./pg-pages.js";
export async function repairAgentProviders(sql) {
    let repaired = 0;
    let after;
    for (;;) {
        // Only the current base and its tail can affect today's provider. Keep
        // older bases for Pi's as-of reads without revisiting them every boot.
        const page = await sql `
      SELECT * FROM (
        SELECT DISTINCT r.session_id, r.document_id AS id, false AS task
        FROM rph_document_revisions r
        WHERE r.content LIKE '%"connection:%'
          AND NOT EXISTS (
            SELECT 1 FROM rph_document_revisions b WHERE b.session_id = r.session_id
            AND b.document_id = r.document_id AND b.kind = 'base' AND b.seq > r.seq
          )
          AND EXISTS (
            SELECT 1 FROM rph_documents d WHERE d.session_id = r.session_id
            AND d.id = r.document_id AND d.retired_at IS NULL
          )
        UNION ALL
        SELECT session_id, id, true FROM rph_tasks WHERE status NOT IN ('terminal', 'cancelled') AND record LIKE '%"connection:%'
      ) candidates
      ${after ? sql `WHERE (session_id, id) > (${after.session_id}, ${after.id})` : sql ``}
      ORDER BY session_id, id LIMIT ${MAX_ROWS}
    `;
        for (const { session_id, id, task } of page) {
            const changed = await sql.begin(async (tx) => {
                const [meta] = await tx `
          SELECT next_seq FROM rph_durable_metadata WHERE session_id = ${session_id} FOR UPDATE
        `;
                if (!meta)
                    return false;
                if (task) {
                    const [row] = await tx `
            SELECT record FROM rph_tasks WHERE session_id = ${session_id} AND id = ${id} AND status NOT IN ('terminal', 'cancelled') FOR UPDATE
          `;
                    if (!row)
                        return false;
                    const record = JSON.parse(row.record);
                    if (!normalizeModelProviders(record.state?.checkpoint))
                        return false;
                    await tx `UPDATE rph_tasks SET record = ${JSON.stringify(record)} WHERE session_id = ${session_id} AND id = ${id}`;
                    return true;
                }
                const [active] = await tx `
          SELECT 1 FROM rph_documents WHERE session_id = ${session_id} AND id = ${id}
            AND retired_at IS NULL
        `;
                if (!active)
                    return false;
                const doc = await materializeDocById(tx, session_id, id);
                if (!doc || !normalizeModelProviders(doc.value))
                    return false;
                await tx `UPDATE rph_durable_metadata SET next_seq = next_seq + 1 WHERE session_id = ${session_id}`;
                await tx `
          INSERT INTO rph_document_revisions (session_id, document_id, seq, kind, version, content)
          VALUES (${session_id}, ${id}, ${meta.next_seq}, 'base', ${doc.version}, ${JSON.stringify(doc.value)})
        `;
                return true;
            });
            if (changed)
                repaired++;
        }
        if (page.length < MAX_ROWS)
            return repaired;
        after = page.at(-1);
    }
}
//# sourceMappingURL=pg-providers.js.map