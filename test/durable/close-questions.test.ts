// A question a turn's call waits on, when RPH closes in order (task 4.89 with 4.84): the close
// leaves the turn's run parked and takes nothing down; the owner's word given to the harness that
// closed is refused as closed, and the question waits for the next open, where it is told again by
// the same id once the turn is gone on with, and his word then runs the call once. The turn leaving
// the path stops its parked run, and the question is taken down as stopped. Every name and text is
// invented.
import { expect, test } from "bun:test";
import type { ApprovalAsk, ApprovalSettled, ApprovalsPort } from "../../src/contract";
import { CHAT, type HostToolFixture, request, stage, USER } from "../harness/support";
import { until } from "../standing/support";

const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [lamp_light]\n---\nFixture keeper: you keep the lamp.\n";
const LIT = "Fixture: the lamp is lit.";

function approvals(): ApprovalsPort & { told: ApprovalAsk[]; settledWith: [string, ApprovalSettled][] } {
  const told: ApprovalAsk[] = [];
  const settledWith: [string, ApprovalSettled][] = [];
  return {
    told,
    settledWith,
    permission: async () => "confirm",
    asked: async (_scope, ask) => void told.push(ask),
    settled: async (_scope, id, how) => void settledWith.push([id, how]),
  };
}

async function asking() {
  const port = approvals();
  const ran = { times: 0 };
  const lamp_light: HostToolFixture = {
    tier: "write",
    lane: "lamp",
    description: "Fixture: lights the lamp.",
    run: async () => {
      ran.times += 1;
      return { content: [{ type: "text", text: LIT }] };
    },
  };
  const s = await stage({
    durable: true,
    approvals: port,
    files: { ".agents/keeper.md": KEEPER },
    tools: { lamp_light },
    answers: [{ pieces: [{ call: "lamp_light", args: {}, id: "w-1" }] }, { pieces: [{ text: "<reply>Fixture: done.</reply>" }] }],
  });
  const turn = s.turn(request("t1", { lead: "keeper" }));
  await until(s, () => port.told.length > 0);
  const closed = s.harness;
  await s.restart(true);
  await turn;
  return { s, port, ran, closed };
}

test("a turn's question waiting at a close is kept: nothing is taken down, his word to the harness that closed is refused as closed, and the question is told again by the same id once the turn is gone on with after the open; his word then runs the call once", async () => {
  const { s, port, ran, closed } = await asking();
  try {
    const [first] = port.told as [ApprovalAsk];
    expect(port.settledWith).toEqual([]);
    expect(await closed.approvals.answer(USER, first.id, { go: true })).toEqual({ answered: false, why: "closed" });
    expect(ran.times).toBe(0);
    expect(await s.harness.live.waiting(USER, CHAT)).toEqual([expect.objectContaining({ what: "turn", wait: { on: "taken-up" } })]);

    const going = s.turn(request("t1", { lead: "keeper", resume: {} }));
    await until(s, () => port.told.length > 1);
    expect(port.told[1]!.id).toBe(first.id);
    expect(await s.harness.approvals.answer(USER, first.id, { go: true })).toEqual({ answered: true });
    expect((await going).outcome.status).toBe("released");
    expect(ran.times).toBe(1);
    expect(port.settledWith).toEqual([[first.id, { answered: { go: true } }]]);
  } finally {
    await s.close();
  }
});

test("a turn's question waiting at a close is taken down as stopped when the turn leaves the path, which stops its parked run; his word then finds it settled, and the tool never runs", async () => {
  const { s, port, ran } = await asking();
  try {
    const [first] = port.told as [ApprovalAsk];
    await s.harness.turnLeft(request("t1").scope);
    expect(port.settledWith).toEqual([[first.id, { takenDown: "stopped" }]]);
    expect(await s.harness.approvals.answer(USER, first.id, { go: true })).toEqual({ answered: false, why: "settled" });
    expect(ran.times).toBe(0);
    expect(await s.harness.live.waiting(USER, CHAT)).toEqual([]);
  } finally {
    await s.close();
  }
});
