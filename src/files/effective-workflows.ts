// §5.contracts. The host's file levels and switches determine provenance. Only
// ContractsApi resolves declarations against current Pi documents and host rights.
import { createHash } from "node:crypto";
import { isJsonValue } from "@earendil-works/chord/json";
import { equal } from "@earendil-works/pi-schema";
import type { ContractsApi, ContractWorkflowView, FilesPort, Ref, Resolution, Scope, TrustedRunScope, WorkflowView } from "../contract";
import type { WorkflowEntry } from "./api";
import { workflowFiles } from "./guidance";
import type { FileRef } from "./tree";
import { workflowView } from "./workflows";

export interface WorkflowAccess {
  files: FilesPort;
  limits: { scan: number; documentBytes: number };
  // Authenticate the full view (including any host header fields) before exposing it.
  visible(file: FileRef): boolean;
  workflowRef(space: string, entry: WorkflowEntry): Ref;
}

// Give the ordinary guidance reader a fresh, bounded view even while its watch
// has yet to notice an edit. A short listing can hide a nearer override.
function bounded({ files, limits: { scan, documentBytes } }: WorkflowAccess): FilesPort {
  if (![scan, documentBytes].every(n => Number.isSafeInteger(n) && n > 0)) throw new RangeError("limits");
  return {
    layers: files.layers.bind(files),
    places: files.places.bind(files),
    moved: files.moved?.bind(files),
    readBytes: files.readBytes.bind(files),
    async write() { throw new Error("forbidden"); },
    async find(scope, query) {
      const found = await files.find(scope, { ...query, limit: scan });
      if (found.status === "refused" || found.stopped || found.hits.length > scan) throw new Error("unresolved");
      return found;
    },
    async read(scope, path) {
      const file = await files.readBytes(scope, path, { offset: 0, length: documentBytes });
      if (file.status !== "bytes") return file;
      const { data, size, hash, ...meta } = file;
      if (size !== data.length || size > documentBytes || file.kind !== "yours" || file.path !== path ||
          createHash("sha256").update(data).digest("hex") !== hash) throw new Error("unresolved");
      const text = new TextDecoder("utf-8", { fatal: true }).decode(data);
      const lines = text === "" ? 0 : text.split("\n").length - Number(text.endsWith("\n"));
      return { ...meta, hash, status: "read", bytes: size, text, lines, start: 1, end: lines };
    },
  };
}

/** Build inside the host's grant and file read boundary. The two synchronous
 * lookups supply Authority. A broken winner stays unknown, never a lower file. */
export async function workflowOverlay(scope: TrustedRunScope, access: WorkflowAccess) {
  const { user, chat, session, turn } = scope;
  const view: Scope | { user: string } = chat === undefined ? { user } : { user, chat, session, turn };
  const found = await workflowFiles(bounded(access), view, access.limits.scan, file => access.visible(file));
  const entries = new Map<string, WorkflowEntry>();
  const views: WorkflowView[] = [];
  for (const { ref, replaces, item } of found) {
    if (!item || !item.source.hash || !isJsonValue(item.header)) {
      views.push({ ...ref, replaces, phases: [], header: {} });
      continue;
    }
    const { body: _, ...entry } = item;
    entries.set(entry.name, entry);
    views.push(workflowView(entry));
  }

  function source(name: string): Ref | undefined {
    const entry = entries.get(name);
    return entry && access.workflowRef(scope.path.space, entry);
  }

  async function resolve(name: string, api: Pick<ContractsApi, "resolve">): Promise<Resolution> {
    const ref = source(name);
    if (!ref) return { status: "unresolved" };
    const result = await api.resolve(scope, ref);
    return "source" in result && !equal(result.source, ref) ? { status: "unresolved" } : result;
  }

  return {
    workflow: (name: string) => entries.get(name),
    workflows: () => [...entries.values()],
    source,
    resolve,
    // DefinitionsApi.effectiveWorkflows has no work argument. Work-specific
    // checks belong to the service with an independently authorized WorkRef.
    async effectiveWorkflows(api: Pick<ContractsApi, "resolve">): Promise<ContractWorkflowView[]> {
      const out: ContractWorkflowView[] = [];
      for (const entry of views) {
        const resolution = await resolve(entry.name, api);
        if (resolution.status === "forbidden") continue;
        const { contracts, ...header } = entry.header;
        if (resolution.status === "resolved" && Object.hasOwn(entry.header, "contracts")) {
          if (!isJsonValue(resolution.effective)) throw new Error("unresolved");
          header.contracts = resolution.effective;
        }
        out.push({ ...entry, header, resolution, checks: [] });
      }
      return out;
    },
  };
}
