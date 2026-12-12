// What is handed by name with the reply written a part at a time (RPH 1.2.1.3.05): `write_reply`
// takes `attach` as `delegate` does, a thing of the caller's own window whole though it let it go,
// each item a thing of the writer's window that it can let go, an item it was handed before not
// handed again, and a name nobody could give said in the answer; and a part of the draft is a thing
// with a name, `reply:<part>` and the whole draft `reply:*`, that `delegate`, `task` and `write_reply`
// hand on as it stands. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import type { Message } from "@earendil-works/pi-ai";
import { type HostToolFixture, request, said, type Stage, stage, textOf } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const TIDES = `Fixture tide table: ${"high water at six, low water at noon; ".repeat(12)}`.trim();
const TOOLS: Record<string, HostToolFixture> = { tide_table: { tier: "read", description: "Fixture: gives the tide table.", run: async () => said(TIDES) } };
const CHIEF = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [tide_table, window, write_reply, reply_edit, reply_release, delegate, task]\ngiven: [prompt:*]\nwriter: scribe\n---\nFixture chief: you run the turn.\n";
const SCRIBE = "---\nname: scribe\ndescription: Fixture writer.\nmodel: default\ntools: [window]\ngiven: [prompt:*, brief]\n---\nFixture scribe: you write the reply.\n";
const READER = "---\nname: proofreader\ndescription: Fixture reader of drafts.\nmodel: default\ntools: []\n---\nFixture proofreader: read what you are given.\n";
const FILES = { ".agents/chief.md": CHIEF, ".agents/scribe.md": SCRIBE, ".agents/proofreader.md": READER };

const call = (tool: string, id: string, args: Record<string, unknown> = {}) => ({ pieces: [{ call: tool, args: args as never, id }] });
const says = (text: string) => ({ pieces: [{ text }] });
const texts = (messages: readonly Message[]): string => messages.map((message) => textOf(message)).join("\n");

function answerTo(s: Stage, id: string): string {
  for (const req of s.model.requests) {
    const found = req.messages.find((message) => message.role === "toolResult" && message.toolCallId === id);
    if (found !== undefined) return textOf(found);
  }
  return "";
}

test("write_reply hands the writer what it attaches, a result of the caller's that it let go among it, as things the writer can let go; an item handed before is not handed again; a name nobody could give is said in the answer", async () => {
  const s = (open = await stage({
    files: FILES,
    tools: TOOLS,
    answers: [
      call("tide_table", "c1"),
      call("window", "w0", { let_go: [{ name: "call:c1", note: "Fixture: high water at six." }] }),
      call("write_reply", "w1", { part: "arrival", brief: "Fixture brief: Wren reaches the quay at high water.", attach: ["call:c1", "file:nowhere.md"] }),
      call("window", "s1"),
      call("window", "s2", { let_go: [{ name: "given:call:c1" }] }),
      says("Wren reaches the quay at high water."),
      call("write_reply", "w2", { part: "turn", brief: "Fixture brief: the boat is gone.", attach: ["call:c1", "reply:arrival"] }),
      says("The boat is gone."),
      call("reply_release", "r1"),
      says("Done."),
    ],
  }));

  const { outcome } = await s.turn(request("t1", { lead: "chief" }));

  expect(outcome).toMatchObject({ status: "released", reply: "Wren reaches the quay at high water.\n\nThe boat is gone." });
  const writer = s.model.requests[3]!;
  // The table whole after the brief, though the lead had let it go.
  expect(textOf(writer.messages.at(-1)!)).toBe(`## The part arrival\n\nFixture brief: Wren reaches the quay at high water.\n\n## What you have been given\n\n### call:c1\n\n${TIDES}`);
  // The writer's window holds the item it was handed, and lets it go.
  expect(answerTo(s, "s1")).toContain("given:call:c1: an item given by name");
  expect(answerTo(s, "s2")).toContain("given:call:c1 is let go from your next call");
  expect(texts(s.model.requests[5]!.messages)).not.toContain(TIDES);
  // What nobody could give is said to the lead with the part, as delegate says it, by the writer's handle.
  const id = s.trace.of("agent_started").find((record) => record.agent?.definition === "scribe")?.agent?.id;
  expect(answerTo(s, "w1")).toEndWith(`${id} was not given file:nowhere.md: it could not be found.`);
  // Asked again, the writer is handed the part it was not handed before, and not the table again.
  const again = textOf(s.model.requests[7]!.messages.at(-1)!);
  expect(again).toContain("### reply:arrival\n\nWren reaches the quay at high water.");
  expect(again).not.toContain("### call:c1");
  expect(s.trace.of("agent_started").filter((record) => record.agent?.definition === "scribe").map((record) => record.event.given)).toEqual([
    ["prompt:*", "call:c1", "brief"],
    ["reply:arrival", "brief"],
  ]);
});

test("delegate and task hand on a part of the draft (reply:<part>) and the whole draft (reply:*) as they stand, after an edit too; a part the draft does not hold is missing", async () => {
  const s = (open = await stage({
    files: FILES,
    answers: [
      call("write_reply", "w1", { part: "arrival", brief: "Fixture brief: Wren reaches the quay." }),
      says("Wren reaches the quay."),
      call("write_reply", "w2", { part: "turn", brief: "Fixture brief: the boat is gone." }),
      says("The boat is gone."),
      call("reply_edit", "e1", { part: "arrival", old: "quay", new: "pier" }),
      call("delegate", "d1", { agent: "proofreader", brief: "Fixture: read the arrival.", attach: ["reply:arrival", "reply:landing"] }),
      says("Read."),
      call("task", "t1", { pieces: [{ agent: "proofreader", brief: "Fixture: read it all.", attach: ["reply:*"] }] }),
      says("Read it all."),
      call("reply_release", "r1"),
      says("Done."),
    ],
  }));

  const { outcome } = await s.turn(request("t1", { lead: "chief" }));

  expect(outcome).toMatchObject({ status: "released", reply: "Wren reaches the pier.\n\nThe boat is gone." });
  const delegated = texts(s.model.requests[6]!.messages);
  expect(delegated).toContain("Wren reaches the pier.");
  expect(delegated).not.toContain("Wren reaches the quay.");
  expect(answerTo(s, "d1")).toContain("was not given reply:landing: it could not be found.");
  expect(texts(s.model.requests[8]!.messages)).toContain("Wren reaches the pier.\n\nThe boat is gone.");
});

test("a delegated editor with given: [reply:part] resolves reply:part and reply:part(<part>) through the host context port even when moment.reply is absent", async () => {
  const EDITOR = "---\nname: editor\ndescription: Fixture editor.\nmodel: default\ntools: []\ngiven: [reply:part]\n---\nFixture editor: polish the reply part.\n";
  const seen: { ref: string; own: boolean; hasReplyMoment: boolean }[] = [];
  const s = (open = await stage({
    files: { ...FILES, ".agents/editor.md": EDITOR },
    answers: [
      call("delegate", "d1", { agent: "editor", brief: "Fixture: polish the current part.", attach: ["reply:part(opening)"] }),
      says("Polished."),
      call("write_reply", "w1", { part: "opening", brief: "Fixture brief: Wren lights the beacon." }),
      says("Wren lights the beacon."),
      call("reply_release", "r1"),
      says("Done."),
    ],
  }));
  const origAttachments = s.env.events.attachments.bind(s.env.events);
  s.env.events.attachments = async (scope, agent, refs, moment) => {
    const blocks = await origAttachments(scope, agent, refs, moment);
    for (const item of refs) {
      if (item.ref === "reply:part" || item.ref === "reply:part(opening)") {
        seen.push({ ref: item.ref, own: item.own, hasReplyMoment: moment.reply !== undefined });
        if (!item.own) {
          blocks.push({ name: item.ref, text: item.ref === "reply:part" ? "Host view for reply:part: beacon scene draft." : "Host view for reply:part(opening): lantern beats." });
        }
      }
    }
    return blocks;
  };

  const { outcome } = await s.turn(request("t1", { lead: "chief" }));
  expect(outcome).toMatchObject({ status: "released", reply: "Wren lights the beacon." });

  expect(seen).toEqual([
    { ref: "reply:part", own: false, hasReplyMoment: false },
    { ref: "reply:part(opening)", own: false, hasReplyMoment: false },
  ]);
  const editorPrompt = texts(s.model.requests[1]!.messages);
  expect(editorPrompt).toContain("Host view for reply:part: beacon scene draft.");
  expect(editorPrompt).toContain("Host view for reply:part(opening): lantern beats.");
  expect(answerTo(s, "d1")).not.toContain("was not given reply:part");
});
