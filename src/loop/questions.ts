// A question a call waits on for the user's word (`ApprovalsPort.asked`): the key it waits on in the
// call's own task, what the task keeps of it between passes, and its id, which names where the
// question is (the seat that holds the call, the call's conversation and task in it, the key) so that
// his answer reaches it from whichever client he gave it in (`ApprovalsApi.answer`), after a restart
// too. Nothing of it turns on which session opened the seat, so it is the same at every open.

/** The key a call's question waits on: one per call, and one per lane of a tool that gives its lanes (`approval:<lane>`). */
export const QUESTION = "approval";
/** The memo of a call's task that keeps a question asked of it, by its key (`rph.ask:<key>`): the ask the host was told, and the scope it was asked in. */
export const ASKED = "rph.ask";
/** The memo of a call's task that says a question of it no longer waits, by its key (`rph.settled:<key>`): answered, or taken down. */
export const SETTLED = "rph.settled";
/** The memo of a call's task that keeps the lanes its tool gave for it (`HostTool.lanes`). */
export const LANES = "rph.lanes";
/** The memo of a call's task that keeps the user's setting of a lane as the call first came to the gate (`rph.setting:<lane>`). */
export const SETTING = "rph.setting";

/**
 * Where a question is: the seat that holds the call (a chat's database: its chat, `session` none; a
 * root session's database of no chat, or a seat in memory, which is a session's own: its session,
 * and its chat where it has one), the call's conversation and task in it, and the key.
 */
export interface QuestionAt {
  chat?: string;
  session?: string;
  conversation: number;
  task: number;
  key: string;
}

/** A question's id: where it is, written in URL-safe characters. */
export function questionId(at: QuestionAt): string {
  return Buffer.from(JSON.stringify([at.chat ?? null, at.session ?? null, at.conversation, at.task, at.key])).toString("base64url");
}

/** Where the question of an id is; none for an id no question was ever given. */
export function questionOf(id: string): QuestionAt | undefined {
  let read: unknown;
  try {
    read = JSON.parse(Buffer.from(id, "base64url").toString("utf8"));
  } catch {
    return undefined;
  }
  if (!Array.isArray(read) || read.length !== 5) return undefined;
  const [chat, session, conversation, task, key] = read;
  if ((chat !== null && typeof chat !== "string") || (session !== null && typeof session !== "string") || (chat === null && session === null) || typeof conversation !== "number" || typeof task !== "number" || typeof key !== "string") return undefined;
  return { ...(chat !== null ? { chat } : {}), ...(session !== null ? { session } : {}), conversation, task, key };
}
