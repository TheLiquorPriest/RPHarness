// The kit's part `start` (task 4.92): the cached start of a turn's requests over a host's own ports.
// A provider reads from its cache the longest start of a request it was asked to keep from an earlier
// one, so the requests an agent's model receives must keep their start: every call of a turn is the
// call before it whole with what came after it, and the next turn's first call is the turn before's
// through its tools, its opening and the host's history up to the front the run names. The harness's
// own tests hold that on what a provider receives; here it is held on what the kit's model receives
// (its messages, its tools, the run's `cache.front`) over the host's files, tools, names and clock,
// which a host can make answer differently from one turn to the next. Every text is invented.

import { expect, test } from "bun:test";
import type { RecordedRequest } from "../rig/index";
import type { KitFactory } from "./context";
import { played } from "./play";
import { calls, reply } from "./standing";

/** A message as a provider is sent it: without the time the harness keeps beside it. */
function sent(message: RecordedRequest["messages"][number]): string {
  const { timestamp: _timestamp, ...rest } = message;
  return JSON.stringify(rest);
}

/** The text a message ends with, as the front's texts are written. */
function endsWith(message: RecordedRequest["messages"][number], texts: readonly string[]): boolean {
  const text = typeof message.content === "string" ? message.content : message.content.map((part) => (part.type === "text" ? part.text : "")).join("");
  return texts.some((one) => text.trimEnd().endsWith(one.trimEnd()));
}

/** How many of `request`'s messages are those of `before`, from the first. */
function shared(before: RecordedRequest, request: RecordedRequest): number {
  let n = 0;
  while (n < before.messages.length && n < request.messages.length && sent(before.messages[n]!) === sent(request.messages[n]!)) n += 1;
  return n;
}

/**
 * What breaks the cached start of `requests`, an agent's calls in order, `turns[i]` the turn of the
 * i-th: a call of a turn that is not the call before it whole, a turn's first call that does not keep
 * the turn before's tools and its history through the front, tools that change from call to call.
 */
export function startProblems(requests: readonly RecordedRequest[], turns: readonly number[]): string[] {
  const problems: string[] = [];
  const firsts = new Map<number, RecordedRequest>();
  for (const [at, request] of requests.entries()) {
    const turn = turns[at]!;
    const before = requests[at - 1];
    if (before !== undefined && JSON.stringify(before.tools) !== JSON.stringify(request.tools)) problems.push(`call ${at + 1} was given other tools than call ${at}: ${request.tools.map((tool) => tool.name).join(", ")} where it had ${before.tools.map((tool) => tool.name).join(", ")}`);
    if (before !== undefined && before.options.sessionId !== request.options.sessionId) problems.push(`call ${at + 1} names the session ${String(request.options.sessionId)}, where call ${at} named ${String(before.options.sessionId)}`);
    if (before !== undefined && turns[at - 1] === turn) {
      const kept = shared(before, request);
      if (kept < before.messages.length) problems.push(`call ${at + 1} of turn ${turn + 1} keeps ${kept} of the ${before.messages.length} messages of the call before it`);
      else if (request.messages.slice(before.messages.length).some((message) => message.role === "system")) problems.push(`call ${at + 1} of turn ${turn + 1} carries an opening update after call ${at}, though no file was changed`);
      continue;
    }
    const last = firsts.get(turn - 1);
    firsts.set(turn, request);
    if (last === undefined) continue;
    const front = request.options.cache?.front ?? [];
    if (front.length === 0) {
      problems.push(`turn ${turn + 1}'s first call is given no front, after turn ${turn}`);
      continue;
    }
    const through = request.messages.findLastIndex((message) => endsWith(message, front));
    if (through < 0) problems.push(`turn ${turn + 1}'s first call holds no message that ends with its front`);
    else if (shared(last, request) <= through) problems.push(`turn ${turn + 1}'s first call keeps ${shared(last, request)} messages of turn ${turn}'s, where its history through the front is ${through + 1}`);
    else if (request.messages.slice(through + 1).some((message) => message.role === "system")) problems.push(`turn ${turn + 1}'s first call carries an opening update after its front, though no file was changed`);
  }
  return problems;
}

/** How many turns the teller plays. */
const TURNS = 3;
/** One turn of the teller's answers: a call of `listen`, then the reply. */
const told = () => [calls("listen", {}, "kit-l-1"), reply("Kit reply: the harbor is still.")];

export function startCases(make: KitFactory): void {
  test("three turns of a lead given the chat's prompt keep their cached start: each call extends the call before it, each turn's first call keeps the turn before's tools and its history through the front, and the tools come in the same order every turn", () =>
    played(make, { "kit-teller": Array.from({ length: TURNS }, told).flat() }, async (play) => {
      for (let n = 1; n <= TURNS; n += 1) expect((await play.turn(`kit-start-${n}`, "kit-teller", n > 1 ? `kit-start-${n - 1}` : undefined)).status).toBe("released");
      const requests = play.models["kit-teller"]!.requests;
      expect(requests).toHaveLength(TURNS * 2);
      expect(startProblems(requests, requests.map((_request, at) => Math.floor(at / 2)))).toEqual([]);
    }));
}
