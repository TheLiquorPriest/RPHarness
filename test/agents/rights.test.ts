// A folder's rights as its calls meet them (`4.01-definitions.md`, section 5): a helper whose
// `permissions.yml` names whom it may start and speak to is refused a start by `delegate` and words by
// `say` into a window outside them, each answered with whom it may, and starts the agent it may. The
// sessions are a fake, and every definition and word here is invented.
import { afterEach, expect, test } from "bun:test";
import type { StandingApi } from "../../src/standing/api";
import { definition, type Stage, stage, textOf } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

/** The chat's sessions, a fake that reaches none: every call starts an agent of its own. */
const NO_SESSIONS = { route: async () => undefined, resolve: async () => undefined } as unknown as StandingApi;

const LEAD = "---\nname: lead\ndescription: Fixture lead.\nmodel: lead-model\ntools: [delegate]\n---\nFixture lead: you run the turn.\n";

test("a folder's start and speak refuse a delegate and a say outside them, each answered with whom it may, and the start it allows goes on", async () => {
  const s = (open = await stage({
    files: {
      ".agents/lead.md": LEAD,
      ".agents/scout/agent.yml": 'description: "Fixture scout."\n',
      ".agents/scout/config.yml": 'connection: "scout-model"\n',
      ".agents/scout/tools.yml": 'tools:\n  say: "held"\n  delegate: "held"\n',
      ".agents/scout/permissions.yml": 'start:\n  leaf: "yes"\nspeak:\n  "@character:*": "yes"\n',
      ".agents/scout/system-prompt.md": "Fixture scout: look about.\n",
      ".agents/leaf.md": definition("leaf", { model: "leaf-model", tools: [] }, "Fixture leaf."),
      ".agents/gm.md": definition("gm", { model: "gm-model", tools: [] }, "Fixture GM."),
    },
    team: { standing: NO_SESSIONS },
    models: {
      "lead-model": [{ pieces: [{ call: "delegate", args: { agent: "scout", brief: "Look about." }, id: "d-1" }] }, { pieces: [{ text: "Done." }] }],
      "scout-model": [
        {
          pieces: [
            { call: "say", args: { to: "campfire", text: "Fixture words: I see smoke." }, id: "s-1" },
            { call: "delegate", args: { agent: "gm", brief: "Rule on the smoke." }, id: "d-2" },
            { call: "delegate", args: { agent: "leaf", brief: "Count the stairs." }, id: "d-3" },
          ],
        },
        { pieces: [{ text: "Reported." }] },
      ],
      "leaf-model": [{ pieces: [{ text: "Ninety-nine stairs." }] }],
      "gm-model": [],
    },
  }));
  expect((await (await s.play("We wait at the gate.")).done).status).toBe("done");
  const results = s.trace.of("tool_ended");
  const answered = (id: string) => textOf(results.find((record) => record.event.callId === id)!.event.result);
  expect(answered("s-1")).toBe("You do not speak to campfire: your definition lets you speak to @character:*.");
  expect(answered("d-2")).toBe("gm was not started: you may start leaf.");
  expect(answered("d-3")).toContain("Ninety-nine stairs.");
  expect(s.models["gm-model"]!.requests).toHaveLength(0);
});
