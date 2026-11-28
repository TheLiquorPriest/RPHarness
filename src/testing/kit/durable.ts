// The kit's cases for the place of each root session's database (build 2, `DurablePort`): where a
// host gives one, the path is the host's own and absolute, one for each root session and the same
// every time it is asked, and a seat opened there keeps what it was given across a close. A host that
// gives no such place runs every agent in memory, and these cases ask nothing of it.

import { isAbsolute } from "node:path";
import { expect, test } from "bun:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { Seat } from "../../durable/seat";
import type { KitContext } from "./context";

function seatAt(file: string): Promise<Seat> {
  return Seat.open({ file, restartLimit: 5, progressMs: 100, persistWithinMs: 1000, report: () => undefined });
}

export function durableCases(ctx: KitContext<"durable">): void {
  test("where the host gives a place for root sessions' databases, each root session has its own absolute path, the same each time it is asked", async () => {
    const port = ctx.env.durable;
    if (port === undefined) return;
    const owner = { user: ctx.scope.user, chat: ctx.scope.chat, session: ctx.scope.session };
    const path = await port.file(owner);
    expect(isAbsolute(path)).toBe(true);
    expect(await port.file(owner)).toBe(path);
    expect(path).toContain(ctx.scope.session);
    const other = await port.file({ ...owner, session: "kit-session-other" });
    expect(other).not.toBe(path);
    expect(other).toContain("kit-session-other");
  });

  test("where the host gives that place, a talk thread of no chat (the user's own, as a job of no chat is) has an absolute path of its own, apart from a chat's session of the same id, and a seat opened there keeps what it was given", async () => {
    const port = ctx.env.durable;
    if (port === undefined) return;
    const thread = { user: ctx.scope.user, session: "kit-talk-world" };
    const path = await port.file(thread);
    expect(isAbsolute(path)).toBe(true);
    expect(await port.file(thread)).toBe(path);
    expect(path).toContain("kit-talk-world");
    expect(await port.file({ ...thread, chat: ctx.scope.chat })).not.toBe(path);
    const seat = await seatAt(path);
    try {
      const made = await seat.conversation("talk:kit-agent");
      const handle = (await seat.harness.conversation(made, BACKGROUND_CONTEXT))!;
      await handle.submit({ type: "write", entry: { kind: "kit.note", data: { note: "A world begins with its places." } } }, BACKGROUND_CONTEXT);
      const entries = await handle.entries({}, 10, undefined, BACKGROUND_CONTEXT);
      expect(entries.items.map((entry) => entry.data)).toContainEqual({ note: "A world begins with its places." });
    } finally {
      await seat.close();
    }
  });

  test("where the host gives that place, a seat opened there keeps what it was given, and a seat opened again over it finds it", async () => {
    const port = ctx.env.durable;
    if (port === undefined) return;
    const file = await port.file({ user: ctx.scope.user, chat: ctx.scope.chat, session: "kit-session-seat" });
    const first = await seatAt(file);
    const made = await first.conversation("kit-lead");
    const handle = (await first.harness.conversation(made, BACKGROUND_CONTEXT))!;
    await handle.submit({ type: "write", entry: { kind: "kit.note", data: { note: "The lamp was lit at dusk." } } }, BACKGROUND_CONTEXT);
    await first.close();
    const again = await seatAt(file);
    try {
      expect(await again.conversation("kit-lead")).toBe(made);
      const entries = await (await again.harness.conversation(made, BACKGROUND_CONTEXT))!.entries({}, 10, undefined, BACKGROUND_CONTEXT);
      expect(entries.items.map((entry) => entry.data)).toContainEqual({ note: "The lamp was lit at dusk." });
    } finally {
      await again.close();
    }
  });
}
