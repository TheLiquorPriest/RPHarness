// CONTRACT §§3.3, 8.2. Pi Durable takes rendered sections and tool results.
// Its single-root file tools have no layered Markdown or YAML composition.
import type { HostGuidanceOverlayFile } from "../../contracts/host-types.ts";
import { mapping, parseFrontmatter, parseYaml, type Fields } from "../templates/render.ts";

export type GuidanceFile = { body: string; header: Fields; disabled: boolean };
export type OverlayFiles = Readonly<Record<string, HostGuidanceOverlayFile>>;
export type OverlayIndex = ReadonlyMap<string, HostGuidanceOverlayFile>;

export function spellings(path: string): string[] {
  if (!/^\.?(agents|rules|tools|skills|workflows)\//.test(path)) return [path];
  const plain = path.replace(/^\./, "");
  return [plain, "." + plain];
}

// A revision returns an immutable map. Index its keys once, even when the
// resolver and the file tools share that revision.
const indexes = new WeakMap<OverlayFiles, OverlayIndex>();
export function indexOverlay(files: OverlayFiles): OverlayIndex {
  const cached = indexes.get(files);
  if (cached) return cached;
  const index = new Map<string, HostGuidanceOverlayFile>();
  for (const path of Object.keys(files)) index.set(path.replace(/^(?:\.?\/)+/, ""), files[path]);
  indexes.set(files, index);
  return index;
}

function merge(base: Fields, overlay: Fields): Fields {
  const merged = { ...base };
  for (const [name, value] of Object.entries(overlay)) {
    if (value === null) delete merged[name];
    else Object.defineProperty(merged, name, { enumerable: true, configurable: true, writable: true,
      value: mapping(value) ? merge(mapping(base[name]) ? base[name] : {}, value) : value });
  }
  return merged;
}

export const suppressed: GuidanceFile = Object.freeze({ disabled: true, body: "", header: Object.freeze({}) });

export function parseEntry(path: string, entry: HostGuidanceOverlayFile, disk = false) {
  const yaml = /\.ya?ml$/.test(path);
  const parsed = entry.off ? suppressed : yaml ? { header: parseYaml(entry.content), body: "", disabled: false }
    : parseFrontmatter(entry.content);
  const { header, body } = parsed;
  const disabled = parsed.disabled || header.off === true || header.disabled === true || header.enabled === false;
  const enable = entry.off === false || header.off === false || header.disabled === false || header.enabled === true;
  const mode = entry.mode ?? header.mode;
  // Existing disk config mappings inherit keys across ranks. Explicit replace
  // clears that inheritance, and unspecified host entries replace by default.
  const append = mode === "append" || (mode === undefined && disk && /(^|\/)config\.ya?ml$/.test(path));
  if (header.mode === "append" || header.mode === "replace") delete header.mode;
  for (const key of ["off", "enabled", "disabled"]) if (typeof header[key] === "boolean") delete header[key];
  return { header, body, disabled, enable, append, yaml };
}

export function compose(base: GuidanceFile | undefined, next: ReturnType<typeof parseEntry>): GuidanceFile {
  if (next.disabled || (base?.disabled && !next.enable)) return base ? { ...base, disabled: true } : suppressed;
  const inherited = next.append ? base : undefined;
  const previous = inherited?.body ?? "";
  const body = previous && next.body
    ? previous.replace(/\n+$/, "") + "\n\n" + next.body.replace(/^\n+/, "")
    : previous || next.body;
  const header = next.yaml || inherited ? merge(inherited?.header ?? {}, next.header) : next.header;
  return { header, body, disabled: false };
}

// JSON flow mappings are also YAML. Keep the colon separator and nested
// arrays unambiguous for both the guidance parser and external YAML readers.
export function serialize(file: GuidanceFile, yaml: boolean): string {
  if (!yaml && !Object.keys(file.header).length) return file.body;
  const mapping = JSON.stringify(file.header, null, 2);
  return yaml ? mapping : "---\n" + mapping + "\n---\n" + file.body;
}
