import type { AssistantMessage } from "@earendil-works/pi-ai";
import { describe, expect, test } from "bun:test";
import { MessageReply, ReplyDesk, TagReply } from "../../src/reply";

const anyMessage = { content: [] } as unknown as AssistantMessage;

describe("the reply as a message's text", () => {
  test("streamed, the reply is taken only as its first text goes out: one cut before anything of it showed leaves it free for another way", () => {
    const desk = new ReplyDesk();
    const sent: string[] = [];
    const begun: string[] = [];
    const channel = new MessageReply({ sink: { content: (text) => sent.push(text) }, stream: true, heldSentences: 1, tailSentences: 2, claim: () => desk.claim("narrator-live"), onBegin: () => begun.push(sent.join("")) });
    const write = (pieces: string[]): void => {
      for (const piece of pieces) {
        channel.write(piece);
        channel.release();
      }
    };
    channel.begin();
    write(["Something moves, and a shiv"]);
    channel.cut();
    expect(sent).toEqual([]);
    expect(desk.taken).toBe(false);
    expect(begun).toEqual([]);
    // Written again, it is this form's from its first sentence out, and begins as that sentence shows.
    channel.begin();
    write(["The cold reaches her first. ", "She runs."]);
    channel.end(anyMessage);
    expect(sent.join("")).toBe("The cold reaches her first. She runs.");
    expect(begun).toEqual([""]);
    expect(desk.form).toBe("narrator-live");
    expect(channel.released).toBe(true);
  });

  test("after release, a message of plain text with no calls is working text, as text after a reply's closing tag is: nothing reaches the sink, and nothing answers it", () => {
    const desk = new ReplyDesk();
    const sent: string[] = [];
    const released: string[] = [];
    const channel = new MessageReply({ sink: { content: (text) => sent.push(text) }, stream: false, heldSentences: 0, tailSentences: 2, claim: () => desk.claim("message"), onReleased: (text) => released.push(text) });
    const message = (text: string): void => {
      channel.begin();
      channel.write(text);
      channel.release();
      channel.end(anyMessage);
    };
    message("Wren shakes her head.");
    expect(sent).toEqual(["Wren shakes her head."]);
    expect(channel.answers()).toEqual([]);
    desk.out();
    for (const text of ["The tide turned; nothing else changed.", "A boat after all."]) {
      message(text);
      expect({ sent, released, answers: channel.answers() }).toEqual({ sent: ["Wren shakes her head."], released: ["Wren shakes her head."], answers: [] });
    }
  });
});

for (const form of ["message", "live", "tags"]) test("protected " + form + " waits for one exact placement", async () => {
  for (const outcome of ["blocked", "failed", "stopped", "uncertain", "placed"]) {
    const placed: string[] = [];
    const sent: string[] = [];
    const finished: string[] = [];
    const options = {
      sink: { content: (text: string) => sent.push(text) },
      heldSentences: 0, tailSentences: 2, onReleased: (text: string) => finished.push(text),
      beforeRelease: {
        waits() {},
        async check() {
          if (outcome === "failed") throw new Error("failed");
          return outcome === "blocked" ? "blocked" : undefined;
        },
        async place(text: string, current: () => boolean) {
          expect(current()).toBe(true);
          placed.push(text);
          if (outcome === "uncertain") throw new Error("uncertain");
        },
      },
    };
    const channel = form === "tags" ? new TagReply({ ...options, tags: { reply: "reply", intent: "intent" } }) :
      new MessageReply({ ...options, stream: form === "live" });
    expect(() => channel.goOn("prior")).toThrow();
    channel.begin();
    channel.write(form === "tags" ? "<reply>Harbor.</reply>" : "Harbor.");
    channel.release();
    expect(placed).toEqual([]);
    channel.end(anyMessage);
    if (outcome === "stopped") channel.cut();
    if (outcome === "uncertain" || outcome === "failed") await expect(channel.settled()).rejects.toThrow(outcome);
    else await channel.settled();
    expect(sent).toEqual([]);
    expect(placed).toEqual(outcome === "placed" || outcome === "uncertain" ? ["Harbor."] : []);
    expect(finished).toEqual(outcome === "placed" ? ["Harbor."] : []);
    expect(channel.released).toBe(outcome === "placed");
  }
});
