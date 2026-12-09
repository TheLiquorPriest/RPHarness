// `job_list`, `job_read` and `job_cancel` (§13.5, §6.8): the rest of the jobs family beside
// `job_start`, held by no definition's list and found with `tool_search`, called with `tool_use`. An
// agent sees the jobs of its own chat: lists them, reads one whole (its brief and its report), and
// cancels one an agent started. What each does and says is the harness's jobs' (`JobsWork`), in the
// words of `.prompts/jobs.md`.
import { argumentsOf, DATA, fieldsOf, type OwnTool, text, type ToolText, touchedBy } from "../tools/kit";
import type { JobsWork } from "./tool";

export const JOB_LIST = "job_list";
export const JOB_READ = "job_read";
export const JOB_CANCEL = "job_cancel";

/** A job as its line in `job_list` names it. */
const LISTED = { id: DATA.string, agent: DATA.string, state: DATA.string, brief: DATA.string, repeats: DATA.string };

/** What `job_list` gives a program: the jobs it lists, and whether there are more. */
const LIST_DATA = DATA.object({ jobs: DATA.list(DATA.object(LISTED, ["id", "agent", "state", "brief"])), more: DATA.boolean }, ["jobs", "more"]);

/** What `job_read` gives a program: the job as its answer reads it, its brief and report whole (none where it has none). */
const READ_DATA = DATA.object({ ...LISTED, limit: DATA.string, missing: DATA.strings, report: { type: ["string", "null"] } }, ["id", "agent", "state", "brief", "missing", "report"]);

/** The jobs family's tools beside `job_start`, whose files the harness reads with its other tools'. */
export const JOB_SEARCHED = [JOB_LIST, JOB_READ, JOB_CANCEL] as const;

/** The three tools for one run: `most` is the most jobs `job_list` gives, from the user's `tools.perCall`. */
export function jobTools(work: JobsWork, texts: ReadonlyMap<string, ToolText>, most: number): OwnTool[] {
  return [
    {
      name: JOB_LIST,
      // It lists every job of the chat: calls of one answer that start, cancel or read a job take effect in the answer's order around it.
      touches: () => ["job:"],
      family: "jobs",
      tier: "read",
      // It lists the jobs: run again after a crash cut it off, it does so again and changes nothing anyone keeps.
      replay: "safe",
      description: texts.get(JOB_LIST)?.description ?? "",
      parameters: argumentsOf({}, [], texts.get(JOB_LIST)),
      dataSchema: LIST_DATA,
      run: (_args, ctx) => work.listFor(ctx, most),
    },
    {
      name: JOB_READ,
      family: "jobs",
      tier: "read",
      // It reads a job: run again after a crash cut it off, it does so again and changes nothing anyone keeps.
      replay: "safe",
      reading: true,
      description: texts.get(JOB_READ)?.description ?? "",
      parameters: argumentsOf({ job: { type: "string" } }, ["job"], texts.get(JOB_READ)),
      dataSchema: READ_DATA,
      // It reads the job it names: a call of one answer after a cancel of that job reads it cancelled.
      touches: (args) => touchedBy("job", args, "job"),
      run: (args, ctx) => work.readFor(ctx, text(fieldsOf(args), "job") ?? ""),
    },
    {
      name: JOB_CANCEL,
      // It cancels the job it names: calls of one answer that name that job take effect in the answer's order.
      touches: (args) => touchedBy("job", args, "job"),
      family: "jobs",
      tier: "read",
      description: texts.get(JOB_CANCEL)?.description ?? "",
      parameters: argumentsOf({ job: { type: "string" } }, ["job"], texts.get(JOB_CANCEL)),
      run: (args, ctx) => work.cancelFor(ctx, text(fieldsOf(args), "job") ?? ""),
    },
  ];
}
