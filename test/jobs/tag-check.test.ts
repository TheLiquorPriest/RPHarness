// A tag check keeps nothing (the owner's ruling on 4.82): a one-off whose answer is its record, its
// turns run on a seat in memory of its own, so no database is made for it, even on a host that gives
// each root session one. Every text and key is invented.
import { expect, test } from "bun:test";
import { anthropicStream, anthropicTurn, eventStream } from "../model/support";
import { stage, USER } from "../harness/support";

const TURNS = "---\ndescription: Fixture turns of a tag check.\nformat: lines\n---\nask: Fixture ask: keep the tags.\nfirst: Fixture turn: the boat is late.\n";

test("a tag check on a host that gives each root session a database makes none, and keeps its record", async () => {
  const fetch = Object.assign(async (): Promise<Response> => eventStream(anthropicStream(anthropicTurn({ text: "<reply>The boat is late.</reply>" }))), { preconnect: (): void => undefined });
  const s = await stage({ durable: true, fetch, answers: [], files: { ".prompts/tag-check.md": TURNS }, config: "reply:\n  check:\n    turns: 1\n" });
  const saved = await s.harness.models.save(USER, { name: "Anthropic", provider: "anthropic", auth: "key", model: "claude-sonnet-4-6" }, "sk-ant-api03-fixture-0123456789abcdef");
  const view = await s.harness.jobs.tagCheck(USER, saved.id);
  if (!("id" in view)) throw new Error(`The tag check was refused: ${JSON.stringify(view)}`);
  await s.trace.seen(() => s.trace.of("job").some((record) => record.event.job.id === view.id && record.event.job.state === "done"));
  expect((await s.harness.jobs.tagChecks(USER)).map((check) => [check.name, check.tried])).toEqual([["Anthropic", 1]]);
  expect([...new Bun.Glob("**/rph.sqlite*").scanSync({ cwd: s.dir })]).toEqual([]);
});
