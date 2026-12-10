// A session forgotten with `sessions.forget` is begun anew by the next turn, carrying nothing from
// what was pruned. Without a `durable` port, a harness keeps sessions in memory for its own life
// and writes no `.jsonl` file; once closed, a new harness starts fresh.
import { afterEach, expect, test } from "bun:test";
import type { Scope, TurnRequest } from "../../src/contract";
import { CHAT, PROMPT, request, type Stage, stage, textOf, USER } from "../harness/support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const S1: Scope = { user: USER, chat: CHAT, session: "s1" };
const FILE = "sessions/s1/s1.jsonl";
const said = (text: string) => ({ pieces: [{ text }] });

function turn(id: string, extra: Partial<TurnRequest> = {}): TurnRequest {
  return request(id, { lead: "lead", carry: "continuing", ...extra });
}

test("a session forgotten between turns is begun anew by the next turn, which carries nothing from it", async () => {
  const s = (open = await stage({ answers: [1, 2, 3].map((n) => said(`<intent>Intent ${n}.</intent><reply>Reply ${n}.</reply>`)) }));
  for (const req of [turn("t1"), turn("t2", { parent: "t1" })]) expect((await s.turn(req)).outcome.status).toBe("released");
  expect((await s.harness.sessions!.list(USER, CHAT)).sessions.map((view) => view.id)).toEqual(["s1"]);

  // The host forgets the session.
  expect(await s.harness.sessions!.forget(S1)).toMatchObject({ session: "s1", done: true });
  expect((await s.turn(turn("t3", { parent: "t2" }))).outcome.status).toBe("released");

  const texts = s.model.requests[2]!.messages.map((message) => textOf(message));
  expect(texts.slice(texts.lastIndexOf(String(PROMPT.at(-1)!.content)) + 1, -1)).toEqual([]);
  expect((await s.harness.sessions!.get(S1))?.turns).toBe(1);
  expect((await s.env.files.read(S1, FILE)).status).toBe("missing");
});

test("without a durable port, sessions stay in memory across turns of one harness and are dropped once the harness closes", async () => {
  const s = (open = await stage({ durable: false, answers: [1, 2, 3].map((n) => said(`<intent>Intent ${n}.</intent><reply>Reply ${n}.</reply>`)) }));
  expect((await s.turn(turn("t1"))).outcome.status).toBe("released");
  expect((await s.turn(turn("t2", { parent: "t1" }))).outcome.status).toBe("released");
  // Turn 2 carried Turn 1 from the in-memory seat, with zero `.jsonl` file written.
  const second = s.model.requests[1]!.messages.map((message) => textOf(message));
  expect(second.slice(second.lastIndexOf(String(PROMPT.at(-1)!.content)) + 1, -1).join("\n")).toContain("Intent 1.");
  expect((await s.env.files.read(S1, FILE)).status).toBe("missing");

  // Once closed, a new harness without `durable` keeps nothing from the closed instance.
  await s.restart(false);
  expect(await s.harness.sessions!.get(S1)).toBeUndefined();
  expect((await s.turn(turn("t3", { parent: "t2" }))).outcome.status).toBe("released");
  const third = s.model.requests[2]!.messages.map((message) => textOf(message));
  expect(third.slice(third.lastIndexOf(String(PROMPT.at(-1)!.content)) + 1, -1)).toEqual([]);
});
