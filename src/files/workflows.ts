// Workflows: a kind of guidance beside skills, one file `<workflows>/<name>.md` going by its name.
// Its header holds what RPH reads (WORKFLOW_FIELDS): `when:`, when it fits, which lists it in an
// agent's index to choose; `situations:`, which hand it to the briefing whole when one holds;
// `phases:`, its phases in order, each a name and one line, or `{ line, skills }` where entering the
// phase gives skills whole. §5.contracts checks an effective declaration through Pi Schema.
// Any other field is a host's (the swipe control's `modes:`): kept in
// `header`, never reported, never sent. The body is what an agent is sent. An agent chooses a
// workflow and follows it; code runs no step of one. A malformed `when`, `situations` or `phases` is
// a problem at its line, and what of it does not read is left out; a header that does not parse
// leaves the file out.

import type { Check, ContractWorkflowView, FileText, JsonObject, Ref, WorkflowPhase, WorkflowView } from "../contract/index";
import { hash, resolveHeader, type Library, type Limits, type Registry } from "../artifacts/declarations";
import type { Problem, Replaced, Workflow, WorkflowEntry } from "./api";
import { NAME, WORKFLOW_FIELDS } from "./api";
import { fieldLine, isMapping, nameList, problemAt, splitHeader, WrittenItems } from "./header";

/** What a phase written as a mapping holds. */
const PHASE_KEYS = ["line", "skills"] as const;

/** One line of text: a phase's, or `when:`. */
function oneLine(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

/** A workflow's file read as RPH reads it: the workflow, absent when its header does not parse; and what is wrong with it. */
export function parseWorkflow(file: FileText, name: string, replaces: Replaced[]): { workflow?: Workflow; problems: Problem[] } {
  const at = { path: file.path, level: file.level };
  const split = splitHeader(file.text, at);
  const problems: Problem[] = [...split.problems];
  // A file with no header is a workflow with none of the three: listed nowhere and handed for nothing, loaded by name alone.
  const h = split.has ? split.header : {};
  if (h === undefined) return { problems };
  if (Object.hasOwn(h, "contracts") && ambiguousKeys(split.lines, h.contracts)) {
    return { problems: [...problems, problemAt(at, fieldLine(split.lines, "contracts"), "contracts.duplicate")] };
  }
  const line = (key: (typeof WORKFLOW_FIELDS)[number]): number | undefined => fieldLine(split.lines, key);

  let when: string | undefined;
  if (h.when !== undefined && h.when !== null) {
    when = oneLine(h.when);
    if (when === undefined) problems.push(problemAt(at, line("when"), "`when:` is one line that says when the workflow fits, which its index shows; as written it is left out, and the workflow is not listed."));
  }

  let situations: string[] | undefined;
  const named = nameList(h.situations);
  if (named === undefined) problems.push(problemAt(at, line("situations"), "`situations:` is a list of the situations that hand the workflow to the briefing whole, `[edit, saved-differs]`; as written it is left out, and it is handed for none."));
  else if (named.length > 0) situations = [...new Set(named)];

  const phases: WorkflowPhase[] = [];
  if (h.phases !== undefined && h.phases !== null) {
    if (!isMapping(h.phases)) problems.push(problemAt(at, line("phases"), "`phases:` maps each phase, by its name, to its one line, `get: <one line>`, or to its line and the skills it gives whole, `moment: { line: <one line>, skills: [sandbox] }`; as written it is left out."));
    else {
      const written = new WrittenItems(split.lines, "phases");
      for (const [phase, value] of Object.entries(h.phases)) {
        const phaseLine = written.find(phase, true) ?? written.field;
        if (!NAME.test(phase)) {
          problems.push(problemAt(at, phaseLine, `The phase ${JSON.stringify(phase)} needs a name of lower-case words joined by "-" (\`settle\`, \`write-up\`); it is left out.`));
          continue;
        }
        const plain = oneLine(value);
        if (plain !== undefined) {
          phases.push({ name: phase, line: plain });
          continue;
        }
        const mapped = isMapping(value) ? oneLine(value.line) : undefined;
        if (!isMapping(value) || mapped === undefined) {
          problems.push(problemAt(at, phaseLine, `The phase ${phase} needs its one line, \`${phase}: <one line>\`, or \`${phase}: { line: <one line>, skills: [a, b] }\`; it is left out.`));
          continue;
        }
        for (const key of Object.keys(value)) {
          if (!(PHASE_KEYS as readonly string[]).includes(key)) problems.push(problemAt(at, phaseLine, `The phase ${phase} holds \`${key}\`, which is not read: a phase holds ${PHASE_KEYS.join(" and ")}.`));
        }
        const skills = nameList(value.skills);
        if (skills === undefined) problems.push(problemAt(at, phaseLine, `The phase ${phase}'s \`skills:\` is a list of skills by name, \`[a, b]\`; as written it is left out, and the phase gives none.`));
        phases.push({ name: phase, line: mapped, ...(skills !== undefined && skills.length > 0 ? { skills: [...new Set(skills)] } : {}) });
      }
    }
  }

  return {
    workflow: {
      name,
      ...(when !== undefined ? { when } : {}),
      ...(situations !== undefined ? { situations } : {}),
      phases,
      header: h as JsonObject,
      body: split.body,
      source: { path: file.path, level: file.level, hash: file.hash },
      replaces,
    },
    problems,
  };
}

/** What a workflow is sent as: its body, with the blank lines after its header and at its end taken off. */
export function workflowText(workflow: Pick<Workflow, "body">): string {
  return workflow.body.replace(/^\n+/, "").trimEnd();
}

/** A workflow in force as a page shows it (`definitions.workflows`). */
export function workflowView(workflow: WorkflowEntry): WorkflowView {
  return {
    name: workflow.name,
    path: workflow.source.path,
    level: workflow.source.level,
    replaces: workflow.replaces.map((r) => ({ level: r.level, path: r.path })),
    ...(workflow.when !== undefined ? { when: workflow.when } : {}),
    ...(workflow.situations !== undefined ? { situations: [...workflow.situations] } : {}),
    phases: workflow.phases.map((p) => ({ name: p.name, line: p.line, ...(p.skills !== undefined ? { skills: [...p.skills] } : {}) })),
    header: workflow.header,
  };
}

// Bun YAML retains only the last occurrence of a mapping key. Number the keys before a
// second parse and require a lossless projection back to the original contracts subtree.
function ambiguousKeys(lines: string[], original: unknown): boolean {
  const keys = new Map<string, string>();
  const seen = new Set<object>();
  function restore(value: unknown): unknown {
    if (!value || typeof value !== "object") return value;
    if (seen.has(value)) throw new Error("cycle");
    seen.add(value);
    if (Array.isArray(value)) return value.map(restore);
    const fields = new Map<string, unknown>();
    for (const [token, item] of Object.entries(value)) {
      const key = keys.get(token);
      if (!key || fields.has(key)) throw new Error("duplicate");
      fields.set(key, restore(item));
    }
    return Object.fromEntries(fields);
  }
  try {
    // Quotes in ordinary descriptions can be apostrophes. Only a key in
    // mapping position can be numbered, and a quote cannot eat the next line.
    const marked = lines.map(line => line.replace(/"(?:\\.|[^"\\])*"|'(?:''|[^'])*'|#.*|[\w.-]+/g, (word, at) => {
      if (word.startsWith("#") || !/^[ \t]*:/.test(line.slice(at + word.length))) return word;
      let i = at - 1;
      while (i >= 0 && (line[i] === " " || line[i] === "\t")) i--;
      if (i >= 0 && !"{,-".includes(line[i]!)) return word;
      const token = "key" + keys.size;
      keys.set(token, /^["']/.test(word) ? String(Bun.YAML.parse(word)) : word);
      return JSON.stringify(token);
    })).join("\n");
    const parsed = Bun.YAML.parse(marked);
    if (!isMapping(parsed)) return true;
    const matches = Object.keys(parsed).filter(k => keys.get(k) === "contracts");
    return matches.length !== 1 || hash(restore(parsed[matches[0]!])) !== hash(original);
  } catch {
    return true;
  }
}

export function workflowRef(space: string, entry: WorkflowEntry): Ref {
  return { space, kind: "workflow", id: entry.name, rev: entry.source.hash, digest: hash(entry.source) };
}

/** §5.contracts. Call on the nearest enabled entry, including on save/import previews. */
export function effectiveWorkflow(space: string, entry: WorkflowEntry, registry: Registry, library: Library,
  limits: Limits, checks: Check[] = []): ContractWorkflowView {
  const view = workflowView(entry);
  const resolution = resolveHeader(workflowRef(space, entry), view.header.contracts, registry, library, limits);
  const { contracts: _, ...header } = view.header;
  if (resolution.status === "resolved" && Object.hasOwn(view.header, "contracts")) {
    header.contracts = resolution.effective as unknown as JsonObject;
  }
  return { ...view, header, resolution, checks };
}
