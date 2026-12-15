// RPH 4.47 — Speech: true delivery status (a), `hear` into shared windows + window line IDs (b),
// `hearsAtWork` + mid-piece answering without duplicate (c), failure reporting to non-waiting
// speaker & turn lead (d), `ask_author` routing + durable restart persistence (e), helper speech
// to sessions and answering askers (f), played-person attachment bounds + `NamesPort.canRead` (g),
// and `for` purpose + 4.43 weighty window wake + `ToolCtx.wakingWindow` (h).
// Everything here is invented.
import { expect, test } from "bun:test";
import type { NamesPort, ToolCtx } from "../../src/contract";
import { type Answer, gate, type RecordedRequest } from "../../src/testing/rig";
import { CHAT, type HostToolFixture, request, said, stage, USER } from "../harness/support";
import { all, ended, nobodyToAsk, until, whose } from "./support";

const call = (tool: string, args: Record<string, unknown>, id: string): Answer => ({ pieces: [{ call: tool, args: args as never, id }] });
const words = (text: string): Answer => ({ pieces: [{ text }] });
const reply = (text: string): Answer => words(`<reply>${text}</reply>`);

function standingDef(name: string, options: { tools?: string; body?: string; extra?: string } = {}): string {
  const tools = options.tools ?? "";
  const extra = options.extra ?? "";
  const body = options.body ?? `Fixture ${name}: you keep your post.`;
  return `---\nname: ${name}\ndescription: Fixture ${name}.\nmodel: default\nstanding: true\n${extra}tools: [${tools}]\n---\n${body}\n`;
}

function plainDef(name: string, options: { tools?: string; body?: string; extra?: string } = {}): string {
  const tools = options.tools ?? "";
  const extra = options.extra ?? "";
  const body = options.body ?? `Fixture ${name}: you run the work.`;
  return `---\nname: ${name}\ndescription: Fixture ${name}.\nmodel: default\n${extra}tools: [${tools}]\n---\n${body}\n`;
}

/** Cast for tests that play people: Mara (kc-1), Tam (kc-2), Pip (kc-3). */
function castNames(canRead?: NamesPort["canRead"]): NamesPort {
  return {
    agent: () => ({}),
    played: async (_scope, plays) => {
      if (plays === "Mara" || plays === "kc-1") return { id: "kc-1", name: "Mara" };
      if (plays === "Tam" || plays === "kc-2") return { id: "kc-2", name: "Tam" };
      if (plays === "Pip" || plays === "kc-3") return { id: "kc-3", name: "Pip" };
      return undefined;
    },
    ...(canRead !== undefined ? { canRead } : {}),
  };
}

function byTag<Tag extends string>(
  identify: (r: RecordedRequest) => Tag,
  scripts: Partial<Record<Tag, Answer[]>>,
  asked: Partial<Record<Tag, RecordedRequest[]>> = {},
): Answer[] {
  const next: Partial<Record<Tag, number>> = {};
  const answer: Answer = (r) => {
    const tag = identify(r);
    (asked[tag] ??= []).push(r);
    const at = next[tag] ?? 0;
    next[tag] = at + 1;
    const script = scripts[tag]?.[at];
    if (script === undefined) throw new Error(`Fixture ${tag} was asked more than its script holds (call ${at + 1}).`);
    return typeof script === "function" ? script(r) : script;
  };
  return Array(96).fill(answer);
}

// ---------------------------------------------------------------- (a) True delivery status on `say`

test("4.47 (a): say without wait reports true delivery status: woken, inbox (wake:false and busy non-urgent), and at-work (busy urgent)", async () => {
  const maraHold = gate();
  const asked: Partial<Record<"chief" | "mara" | "tam", RecordedRequest[]>> = {};

  const s = await stage({
    durable: true,
    files: {
      ".agents/chief.md": standingDef("chief", { tools: "say, listen" }),
      ".agents/mara.md": standingDef("mara", { tools: "pause_tool" }),
      ".agents/tam.md": standingDef("tam", { tools: "" }),
    },
    tools: {
      pause_tool: {
        tier: "read",
        description: "Fixture pause tool.",
        run: async () => {
          await maraHold.opened;
          return said("pause released");
        },
      },
    },
    answers: byTag(
      (r) => {
        const sys = whose(r);
        if (sys.includes("Fixture mara:")) return "mara";
        if (sys.includes("Fixture tam:")) return "tam";
        return "chief";
      },
      {
        chief: [
          // 1. Resting session -> woken
          call("say", { to: "@mara", text: "Wake on watch.", wait: false }, "s-1"),
          // Wait until Mara has started its pause_tool (so Mara is genuinely busy mid-piece), then send inbox + urgent!
          async () => {
            await until(s, () => s.trace.of("tool_started").some((r) => r.agent?.key === "mara" && r.event.tool === "pause_tool"));
            return { pieces: [{ call: "say", args: { to: "@mara", text: "Deferred note for next piece.", wait: false } as never, id: "s-2" }] };
          },
          call("say", { to: "@mara", text: "Urgent signal now!", wait: false, urgent: true }, "s-3"),
          call("say", { to: "@tam", text: "Quiet note without waking.", wait: false, wake: false }, "s-4"),
          () => {
            maraHold.open();
            return { pieces: [{ call: "listen", args: { until: ["@mara"] } as never, id: "l-1" }] };
          },
          reply("Status turn complete."),
        ],
        mara: [
          call("pause_tool", {}, "p-1"),
          // Next request inside piece 1 MUST see "Urgent signal now!" steered in, NOT "Deferred note for next piece."!
          words("Mara piece one done."),
          // Piece 2 wakes automatically for the queued follow-up "Deferred note for next piece."
          words("Mara piece two done."),
        ],
        tam: [words("Tam should never wake.")],
      },
      asked,
    ),
  });

  const { outcome } = await s.turn(request("t1", { lead: "chief" }));
  expect(outcome).toMatchObject({ status: "released", reply: "Status turn complete." });
  await s.trace.seen((r) => r.event.kind === "turn_settled" && r.event.turn === "t1");

  const says = ended(s, "say");
  expect(says).toHaveLength(4);
  expect(says[0]!.text).toContain("They woke it, and it has begun on them.");
  expect(says[1]!.text).toContain("They wait for it to work next.");
  expect(says[2]!.text).toContain("It is at work, and they are laid before it at its next request.");
  expect(says[3]!.text).toContain("They wait for it to work next.");

  // Tam was never woken.
  expect(asked.tam ?? []).toHaveLength(0);

  // Mara's second request in piece 1 received the urgent steering, NOT the deferred note.
  expect(asked.mara!.length).toBeGreaterThanOrEqual(3);
  expect(all(asked.mara![1]!)).toContain("Urgent signal now!");
  expect(all(asked.mara![1]!)).not.toContain("Deferred note for next piece.");
  // Mara's piece 2 received the deferred note.
  expect(all(asked.mara![2]!)).toContain("Deferred note for next piece.");
});

// ---------------------------------------------------------------- (b) `hear` into shared window + line IDs

test("4.47 (b): hear into shared windows, hear_nobody, and monotonic line IDs (l1, l2, ...) in say, windows.read, and window-kept.md", async () => {
  const asked: Partial<Record<"chief" | "gm" | "mara" | "tam" | "pip", RecordedRequest[]>> = {};

  const s = await stage({
    durable: true,
    names: castNames(),
    files: {
      ".agents/chief.md": standingDef("chief", { tools: "say" }),
      ".agents/gm.md": standingDef("gm", { tools: "say, window" }),
      ".agents/character.md": standingDef("character", { tools: "say, window", body: "Fixture person: you are {{plays}}." }),
    },
    answers: byTag(
      (r) => {
        const sys = whose(r);
        if (sys.includes("Fixture gm:")) return "gm";
        if (sys.includes("Fixture person:")) {
          if (sys.includes("Tam")) return "tam";
          if (sys.includes("Pip")) return "pip";
          return "mara";
        }
        return "chief";
      },
      {
        chief: [call("say", { to: "@gm", text: "Run the hearth.", wait: true }, "s-0"), reply("Hearth done.")],
        gm: [
          call(
            "window",
            {
              make: {
                name: "hearth",
                life: "chat",
                members: [
                  { who: "@character:Mara", as: "writer" },
                  { who: "@character:Tam", as: "writer" },
                  { who: "@character:Pip", as: "reader" },
                ],
              },
            },
            "w-make",
          ),
          // l1: hear omitted -> wakes Mara and Tam (NOT reader Pip)
          call("say", { to: "hearth", text: "Line one for both writers.", wait: true }, "s-l1"),
          // l2: hear: [] -> lands in window, wakes nobody
          call("say", { to: "hearth", text: "Line two silent log.", hear: [], wait: true }, "s-l2"),
          // l3: hear: ["Mara", "ghost", "@character:Pip"] -> wakes ONLY Mara, reports hear_nobody for ghost and Pip
          call("say", { to: "hearth", text: "Line three for Mara only.", hear: ["Mara", "ghost", "@character:Pip"], wait: true }, "s-l3"),
          // GM woken by Mara's line 4 (`hear: ["owner"]`)! Wait: GM is STILL inside its piece waiting on s-l3, OR Mara speaks during s-l3!
          // Let's have Mara call `say(to: "hearth", text: "Line four back to owner.", hear: ["owner"], wait: false)` inside Mara's l3 piece, then GM reads window:hearth!
          call("window", { open: "hearth" }, "w-open"),
          words("GM hearth complete."),
          // Piece 2 wakes because Mara posted l4 with `hear: ["owner"]`!
          words("GM heard l4 from owner wake."),
        ],
        mara: [
          words("Mara heard l1."),
          // Woken by l3: Mara posts l4 targeting owner only (`hear: ["owner"]`), then answers l3!
          call("say", { to: "hearth", text: "Line four back to owner.", hear: ["owner"], wait: false }, "s-l4"),
          words("Mara heard l3 and posted l4."),
        ],
        tam: [
          words("Tam heard l1."),
        ],
        pip: [words("Pip is a reader and should never wake.")],
      },
      asked,
    ),
  });

  const { outcome } = await s.turn(request("t1", { lead: "chief" }));
  expect(outcome).toMatchObject({ status: "released", reply: "Hearth done." });
  await s.trace.seen((r) => r.event.kind === "turn_settled" && r.event.turn === "t1");

  // Tam woke ONLY for l1 (not l2, not l3, not l4). Pip (reader) NEVER woke.
  expect(asked.tam ?? []).toHaveLength(1);
  expect(asked.pip ?? []).toHaveLength(0);

  // Check say tool results + details.line!
  const sayEvents = s.trace.of("tool_ended").filter((r) => r.event.tool === "say");
  const gmSays = sayEvents.filter((r) => r.agent?.key === "gm");
  expect(gmSays).toHaveLength(3);
  const textOfRes = (r: (typeof gmSays)[number]) => r.event.result.content.map((p) => (p.type === "text" ? p.text : "")).join("");
  const lineOfRes = (r: (typeof gmSays)[number]) => (r.event.result.details as Record<string, unknown> | undefined)?.["line"];

  // l1: woke both writers
  expect(lineOfRes(gmSays[0]!)).toBe("l1");
  expect(textOfRes(gmSays[0]!)).toContain("(l1)");
  expect(textOfRes(gmSays[0]!)).toContain("Mara heard l1.");
  expect(textOfRes(gmSays[0]!)).toContain("Tam heard l1.");

  // l2: hear: [] -> woke nobody
  expect(lineOfRes(gmSays[1]!)).toBe("l2");
  expect(textOfRes(gmSays[1]!)).toContain("(l2)");
  expect(textOfRes(gmSays[1]!)).toContain("no member was woken");

  // l3: hear: ["Mara", "ghost", "@character:Pip"] -> woke Mara + reported hear_nobody for ghost & Pip
  expect(lineOfRes(gmSays[2]!)).toBe("l3");
  expect(textOfRes(gmSays[2]!)).toContain("(l3)");
  expect(textOfRes(gmSays[2]!)).toContain("Mara heard l3 and posted l4.");
  expect(textOfRes(gmSays[2]!)).toContain("ghost is no member of hearth that a line wakes");
  expect(textOfRes(gmSays[2]!)).toContain("@character:Pip is no member of hearth that a line wakes");
  // `near` lists wakeable members
  expect(textOfRes(gmSays[2]!)).toContain("@character:kc-1");

  // l4 by Mara (`hear: ["owner"]`) got line id l4
  const maraSays = sayEvents.filter((r) => r.agent?.key === "character:kc-1");
  expect(maraSays).toHaveLength(1);
  expect(lineOfRes(maraSays[0]!)).toBe("l4");
  expect(textOfRes(maraSays[0]!)).toContain("(l4)");

  // Harness.windows.read exposes monotonic ids l1..l4
  const view = await s.harness.windows.read(request("t1").scope, "hearth");
  expect(view?.conversation.map((c) => c.id)).toEqual(["l1", "l2", "l3", "l4"]);

  // window-kept.md renders `[l1] ...`, `[l2] ...`, `[l3] ...`, `[l4] ...` when opened!
  const gmOpenReq = asked.gm!.find((r) => all(r).includes("# The shared window hearth"));
  expect(gmOpenReq).toBeDefined();
  expect(all(gmOpenReq!)).toContain("[l1]");
  expect(all(gmOpenReq!)).toContain("[l2]");
  expect(all(gmOpenReq!)).toContain("[l3]");
  expect(all(gmOpenReq!)).toContain("[l4]");
  // GM woke in piece 2 for Mara's `hear: ["owner"]` line!
  expect(asked.gm!.some((r) => all(r).includes("Line four back to owner."))).toBe(true);
});

// ---------------------------------------------------------------- (c) `hearsAtWork` & mid-piece answering

test("4.47 (c): hearsAtWork true steers say(wait:true) into busy session and mid-piece say answers asker without ending or duplicate; hearsAtWork false defers to next piece", async () => {
  const forgeHold = gate();
  const vaultHold = gate();
  const asked: Partial<Record<"chief" | "forge" | "vault" | "mara", RecordedRequest[]>> = {};

  const s = await stage({
    durable: true,
    names: castNames(),
    files: {
      ".agents/chief.md": standingDef("chief", { tools: "say, listen" }),
      ".agents/forge.md": standingDef("forge", { tools: "say, hold_forge" }),
      // Folder-format definition with `hearsAtWork: false` in `agent.yml`
      ".agents/vault/agent.yml": "name: vault\ndescription: Fixture vault.\nstanding: true\nhearsAtWork: false\n",
      ".agents/vault/config.yml": "model: default\n",
      ".agents/vault/tools.yml": "tools:\n  hold_vault: held\n",
      ".agents/vault/system-prompt.md": "Fixture vault: you keep the vault.\n",
      ".agents/character.md": standingDef("character", { tools: "say", body: "Fixture person: you are {{plays}}." }),
    },
    tools: {
      hold_forge: {
        tier: "read",
        description: "Holds forge mid-piece.",
        run: async () => {
          await forgeHold.opened;
          return said("forge resumed");
        },
      },
      hold_vault: {
        tier: "read",
        description: "Holds vault mid-piece.",
        run: async () => {
          await vaultHold.opened;
          return said("vault resumed");
        },
      },
    },
    answers: byTag(
      (r) => {
        const sys = whose(r);
        if (sys.includes("Fixture forge:")) return "forge";
        if (sys.includes("Fixture vault:")) return "vault";
        if (sys.includes("Fixture person:")) return "mara";
        return "chief";
      },
      {
        chief: [
          // Start forge (wait: false) so it enters piece 1 and blocks in hold_forge
          call("say", { to: "@forge", text: "Begin long forge work.", wait: false }, "s-f1"),
          async () => {
            await until(s, () => s.trace.of("tool_started").some((r) => r.agent?.key === "forge" && r.event.tool === "hold_forge"));
            // Wake Mara to ask forge with wait: true while forge is busy!
            return { pieces: [{ call: "say", args: { to: "@character:Mara", text: "Ask forge for the key.", wait: true } as never, id: "s-m1" }] };
          },
          // Wait for forge to finish its own piece 1 cleanly
          call("listen", { until: ["@forge"] }, "l-f1"),
          // Now test vault (hearsAtWork: false): start vault (wait: false), hold it, then say(wait: true) while busy!
          call("say", { to: "@vault", text: "Begin vault audit.", wait: false }, "s-v1"),
          async () => {
            await until(s, () => s.trace.of("tool_started").some((r) => r.agent?.key === "vault" && r.event.tool === "hold_vault"));
            // Open vaultHold right after admitting our say(wait: true) — we'll open it inside a short microtask after say starts?
            // Better: open vaultHold from a watcher once vault's inbox receives our say, or open it from a tiny delay after vault receives the say!
            setTimeout(() => vaultHold.open(), 25);
            return { pieces: [{ call: "say", args: { to: "@vault", text: "Vault follow-up question.", wait: true } as never, id: "s-v2" }] };
          },
          reply("Both hearsAtWork checks done."),
        ],
        mara: [
          () => {
            // Release forgeHold shortly after Mara calls say(wait: true) so forge's next request in piece 1 picks up Mara's steered question!
            setTimeout(() => forgeHold.open(), 25);
            return { pieces: [{ call: "say", args: { to: "@forge", text: "Where is the brass key?", wait: true } as never, id: "m-ask" }] };
          },
          // Mara finishes immediately after forge's mid-piece say!
          words("Mara got the key mid-piece."),
        ],
        forge: [
          call("hold_forge", {}, "hf-1"),
          // Call 2 inside piece 1 sees Mara's steered question -> answers Mara mid-piece WITHOUT ending piece 1!
          call("say", { to: "@character:Mara", text: "Brass key is under the anvil.", wait: false }, "f-ans"),
          // Call 3 finishes forge's own piece 1 with DIFFERENT final words!
          words("Forge piece one finished normally."),
        ],
        vault: [
          call("hold_vault", {}, "hv-1"),
          // Call 2 inside piece 1 MUST NOT have "Vault follow-up question." because hearsAtWork is false!
          words("Vault piece one finished."),
          // Call 3 is piece 2, which receives "Vault follow-up question."!
          words("Vault piece two answers follow-up."),
        ],
      },
      asked,
    ),
  });

  const { outcome } = await s.turn(request("t1", { lead: "chief" }));
  expect(outcome).toMatchObject({ status: "released", reply: "Both hearsAtWork checks done." });
  await s.trace.seen((r) => r.event.kind === "turn_settled" && r.event.turn === "t1");

  // Part 1: Forge received Mara's steered question inside piece 1!
  expect(asked.forge).toHaveLength(3);
  expect(all(asked.forge![1]!)).toContain("Where is the brass key?");

  // Mara's say(wait: true) received the mid-piece answer (NOT forge's later final words), and Mara did NOT wake a second time!
  const maraSays = ended(s, "say").filter((one) => one.key === "character:kc-1");
  expect(maraSays).toHaveLength(1);
  expect(maraSays[0]!.text).toContain("Brass key is under the anvil.");
  expect(maraSays[0]!.text).not.toContain("Forge piece one finished normally.");
  expect(asked.mara).toHaveLength(2);

  // Part 2: Vault (hearsAtWork: false) did NOT receive "Vault follow-up question." inside piece 1 (call 2),
  // and instead received it in piece 2 (call 3)!
  expect(asked.vault).toHaveLength(3);
  expect(all(asked.vault![1]!)).not.toContain("Vault follow-up question.");
  expect(all(asked.vault![2]!)).toContain("Vault follow-up question.");

  const chiefVaultAnswer = ended(s, "say").filter((one) => one.key === "chief").at(-1);
  expect(chiefVaultAnswer?.text).toContain("Vault piece two answers follow-up.");
});

// ---------------------------------------------------------------- (d) Failure reporting to waiting caller, non-waiting speaker & turn lead

test("4.47 (d): failure populates why on said_ended for waiting caller, and delivers said_failed (with why) to non-waiting speaker AND turn lead", async () => {
  const asked: Partial<Record<"chief" | "gm" | "broken", RecordedRequest[]>> = {};

  const s = await stage({
    durable: true,
    config: "calls:\n  retries: 0\n",
    files: {
      ".agents/chief.md": standingDef("chief", { tools: "say, listen" }),
      ".agents/gm.md": standingDef("gm", { tools: "say, listen" }),
      ".agents/broken.md": standingDef("broken", { tools: "" }),
    },
    answers: byTag(
      (r) => {
        const sys = whose(r);
        if (sys.includes("Fixture gm:")) return "gm";
        if (sys.includes("Fixture broken:")) return "broken";
        return "chief";
      },
      {
        chief: [
          // 1. Waiting caller -> said_ended with why
          call("say", { to: "@broken", text: "Check gauge directly.", wait: true }, "s-wait"),
          // 2. Ask GM to send non-waiting say to @broken -> both @gm and turn lead @chief receive said_failed!
          call("say", { to: "@gm", text: "Tell broken to run async.", wait: true }, "s-gm"),
          // Chief listens for the failure notice delivered to the turn lead
          call("listen", {}, "l-chief"),
          reply("Failure reporting verified."),
        ],
        gm: [
          call("say", { to: "@broken", text: "Run background check.", wait: false }, "gm-say"),
          call("listen", { until: ["@broken"] }, "gm-listen"),
          words("GM heard the failure."),
        ],
        broken: [
          { pieces: [], end: { error: "Fixture furnace outage 503" } },
          { pieces: [], end: { error: "Fixture boiler crack 502" } },
        ],
      },
      asked,
    ),
  });

  const { outcome } = await s.turn(request("t1", { lead: "chief" }));
  expect(outcome).toMatchObject({ status: "released", reply: "Failure reporting verified." });
  await s.trace.seen((r) => r.event.kind === "turn_settled" && r.event.turn === "t1");

  // Waiting caller got said_ended with the error reason (`why`)
  const chiefWaitSay = ended(s, "say").find((one) => one.key === "chief");
  expect(chiefWaitSay?.text).toContain("Fixture furnace outage 503");

  // Non-waiting speaker (@gm) received said_failed with `why`
  const gmListens = ended(s, "listen").filter((one) => one.key === "gm");
  expect(gmListens.some((l) => l.text.includes("The work your words to @broken began did not finish") && l.text.includes("Fixture boiler crack 502"))).toBe(true);

  // Turn lead (@chief) ALSO received said_failed in one line with `why`!
  const chiefListens = ended(s, "listen").filter((one) => one.key === "chief");
  const chiefSawFail =
    chiefListens.some((l) => l.text.includes("The work your words to @broken began did not finish") && l.text.includes("Fixture boiler crack 502")) ||
    asked.chief!.some((r) => all(r).includes("The work your words to @broken began did not finish") && all(r).includes("Fixture boiler crack 502"));
  expect(chiefSawFail).toBe(true);
});

// ---------------------------------------------------------------- (e) `ask_author` routing & restart persistence

test("4.47 (e): ask_author routes to waking speaker, wait:false helper's starter, and turn lead fallback — never nobody_to_ask", async () => {
  const asked: Partial<Record<"chief" | "gm" | "mara" | "aide" | "scout", RecordedRequest[]>> = {};

  const s = await stage({
    durable: true,
    names: castNames(),
    files: {
      ".agents/chief.md": standingDef("chief", { tools: "say, listen, ping_scout" }),
      ".agents/gm.md": standingDef("gm", { tools: "say, listen, delegate, agent_message" }),
      ".agents/character.md": standingDef("character", { tools: "ask_author", body: "Fixture person: you are {{plays}}." }),
      ".agents/aide.md": plainDef("aide", { tools: "ask_author" }),
      ".agents/scout.md": standingDef("scout", { tools: "ask_author" }),
    },
    tools: {
      ping_scout: {
        tier: "read",
        description: "Triggers host live.tell to @scout.",
        run: async () => {
          await s.harness.live.tell(USER, CHAT, "@scout", "Owner ping: check the beacon.", { session: "s1", turn: "t1", wake: true });
          return said("owner pinged scout");
        },
      },
    },
    answers: byTag(
      (r) => {
        const sys = whose(r);
        if (sys.includes("Fixture gm:")) return "gm";
        if (sys.includes("Fixture person:")) return "mara";
        if (sys.includes("Fixture aide:")) return "aide";
        if (sys.includes("Fixture scout:")) return "scout";
        return "chief";
      },
      {
        chief: [
          // Wake GM directly; GM wakes Mara directly & starts wait:false helper aide
          call("say", { to: "@gm", text: "Coordinate Mara and aide.", wait: true }, "c-1"),
          // Next, host live.tell wakes @scout during this open turn (so scout has owner waker -> falls back to turn lead @chief!)
          call("ping_scout", {}, "c-ping"),
          call("listen", { until: ["@scout"] }, "c-wait-scout"),
          // Chief receives scout's ask_author -> answers scout via say!
          call("say", { to: "@scout", text: "Beacon is lit, scout.", wait: true }, "c-ans-scout"),
          reply("All ask_author routes verified."),
        ],
        gm: [
          // 1. Direct wake of Mara -> Mara asks GM (waking speaker)
          call("say", { to: "@character:Mara", text: "Check the harbor.", wait: true }, "gm-m1"),
          // GM gets interrupted with Mara's question -> answers Mara
          call("say", { to: "@character:Mara", text: "Two sloops at anchor.", wait: true }, "gm-m2"),
          // 2. Start wait:false helper aide -> aide calls ask_author -> reaches starter GM!
          call("delegate", { agent: "aide", brief: "Count the ropes.", wait: false }, "gm-a1"),
          call("listen", {}, "gm-l1"),
          // GM answers its wait:false helper via agent_message!
          call("agent_message", { agent: "aide-1", message: "Count only hemp ropes." }, "gm-a2"),
          call("listen", {}, "gm-l2"),
          words("GM done with Mara and aide."),
        ],
        mara: [
          call("ask_author", { question: "How many boats are in harbor?", searched: "Checked log." }, "m-q"),
          words("Mara logged two sloops."),
        ],
        aide: [
          call("ask_author", { question: "Hemp ropes or wire ropes?", searched: "Checked dock." }, "a-q"),
          words("Aide counted twelve hemp ropes."),
        ],
        scout: [
          call("ask_author", { question: "Is the beacon lit?", searched: "Checked tower." }, "sc-q"),
          words("Scout notes beacon lit."),
        ],
      },
      asked,
    ),
  });

  const { outcome } = await s.turn(request("t1", { lead: "chief" }));
  expect(outcome).toMatchObject({ status: "released", reply: "All ask_author routes verified." });
  await s.trace.seen((r) => r.event.kind === "turn_settled" && r.event.turn === "t1");

  const nobody = await nobodyToAsk();
  const asks = ended(s, "ask_author");
  expect(asks).toHaveLength(3);
  if (nobody !== undefined) {
    for (const a of asks) expect(a.text).not.toContain(nobody);
  }
  // Mara asked GM (waking speaker), NOT chief
  expect(asked.gm!.some((r) => all(r).includes("How many boats are in harbor?"))).toBe(true);
  expect(asked.chief!.some((r) => all(r).includes("How many boats are in harbor?"))).toBe(false);
  expect(asks.find((a) => a.definition === "character")?.text).toContain("Two sloops at anchor.");

  // wait:false helper aide asked GM (its starter) and received GM's agent_message answer
  expect(asked.gm!.some((r) => all(r).includes("Hemp ropes or wire ropes?"))).toBe(true);
  expect(asks.find((a) => a.definition === "aide")?.text).toContain("Count only hemp ropes.");

  // Owner-woken scout fell back to turn lead (@chief) and received chief's answer
  expect(asked.chief!.some((r) => all(r).includes("Is the beacon lit?"))).toBe(true);
  expect(asks.find((a) => a.definition === "scout")?.text).toContain("Beacon is lit, scout.");
});

test("4.47 (e): parked window ask_author survives restart and resumes when window owner answers @character:Mara", async () => {
  const gmPause = gate();
  const asked: Partial<Record<"chief" | "gm" | "mara", RecordedRequest[]>> = {};

  const s = await stage({
    durable: true,
    names: castNames(),
    files: {
      ".agents/chief.md": standingDef("chief", { tools: "say" }),
      ".agents/gm.md": standingDef("gm", { tools: "say, window" }),
      ".agents/character.md": standingDef("character", { tools: "ask_author", body: "Fixture person: you are {{plays}}." }),
    },
    answers: byTag(
      (r) => {
        const sys = whose(r);
        if (sys.includes("Fixture gm:")) return "gm";
        if (sys.includes("Fixture person:")) return "mara";
        return "chief";
      },
      {
        chief: [
          call("say", { to: "@gm", text: "Open campfire and wake Mara.", wait: true }, "c-1"),
          reply("Turn one released."),
          // After restart (turn 2): tell GM to answer Mara's parked ask_author!
          call("say", { to: "@gm", text: "Answer Mara now.", wait: true }, "c-2"),
          reply("Turn two released."),
        ],
        gm: [
          call("window", { make: { name: "campfire", life: "chat", members: [{ who: "@character:Mara", as: "writer" }] } }, "w-1"),
          // Wake Mara in campfire without waiting so turn 1 can finish while Mara parks on ask_author!
          call("say", { to: "campfire", text: "The gate creaks.", wake: true, wait: false }, "gm-say-1"),
          words("GM turn one finished."),
          // GM wakes on Mara's ask_author before crash — hold here so we restart while Mara is parked!
          { pieces: [{ hold: gmPause }, { text: "GM interrupted before answering." }] },
          // After restart, turn 2 wakes GM -> GM answers Mara's parked ask_author via say!
          call("say", { to: "@character:Mara", text: "The smith is at the gate.", wait: true }, "gm-ans-after-restart"),
          words("GM got Mara's post-restart completion."),
        ],
        mara: [
          call("ask_author", { question: "Who is at the gate?", searched: "Listened." }, "m-ask"),
          // Runs AFTER restart when GM answers!
          words("Mara opens the gate for the smith."),
        ],
      },
      asked,
    ),
  });

  const t1 = await s.turn(request("t1", { lead: "chief" }));
  expect(t1.outcome).toMatchObject({ status: "released", reply: "Turn one released." });

  // Wait until Mara has called ask_author AND GM has started its held piece (proving Mara's ask_author is parked in SQLite).
  await until(s, () => (asked.gm?.length ?? 0) >= 4);
  expect(all(asked.gm![3]!)).toContain("Who is at the gate?");

  // Simulate process restart over the same durable SQLite database!
  await s.restart(true);

  const t2 = await s.turn(request("t2", { lead: "chief", parent: "t1" }));
  expect(t2.outcome).toMatchObject({ status: "released", reply: "Turn two released." });
  await s.trace.seen((r) => r.event.kind === "turn_settled" && r.event.turn === "t2");

  // Mara resumed after restart, received GM's answer, and finished its piece!
  expect(asked.mara).toHaveLength(2);
  expect(all(asked.mara![1]!)).toContain("The smith is at the gate.");
  const gmPostRestartSay = ended(s, "say").filter((one) => one.key === "gm").at(-1);
  expect(gmPostRestartSay?.text).toContain("Mara opens the gate for the smith.");
});

// ---------------------------------------------------------------- (f) Helper speech to sessions & answering askers

test("4.47 (f): helpers may say to standing sessions (wait:true and wait:false+listen), and a helper started for an asker answers the asker directly", async () => {
  const asked: Partial<Record<"chief" | "gm" | "mara" | "scribe" | "scout" | "clerk", RecordedRequest[]>> = {};

  const s = await stage({
    durable: true,
    names: castNames(),
    files: {
      ".agents/chief.md": standingDef("chief", { tools: "say" }),
      ".agents/gm.md": standingDef("gm", { tools: "say, delegate" }),
      ".agents/scribe.md": standingDef("scribe", { tools: "" }),
      ".agents/character.md": standingDef("character", { tools: "ask_author", body: "Fixture person: you are {{plays}}." }),
      ".agents/scout.md": plainDef("scout", { tools: "say, listen" }),
      ".agents/clerk.md": plainDef("clerk", { tools: "say" }),
    },
    answers: byTag(
      (r) => {
        const sys = whose(r);
        if (sys.includes("Fixture gm:")) return "gm";
        if (sys.includes("Fixture scribe:")) return "scribe";
        if (sys.includes("Fixture person:")) return "mara";
        if (sys.includes("Fixture scout:")) return "scout";
        if (sys.includes("Fixture clerk:")) return "clerk";
        return "chief";
      },
      {
        chief: [call("say", { to: "@gm", text: "Run helper tests.", wait: true }, "c-1"), reply("Helper speech done.")],
        gm: [
          // Part 1: GM delegates one-off helper `scout`, which calls `say` to standing `@scribe`
          call("delegate", { agent: "scout", brief: "Consult scribe twice." }, "d-scout"),
          // Part 2: GM wakes Mara; Mara asks GM; GM delegates `clerk` to answer Mara directly!
          call("say", { to: "@character:Mara", text: "Check the ledger.", wait: true }, "gm-m1"),
          call("delegate", { agent: "clerk", brief: "Answer Mara's question directly." }, "d-clerk"),
          // GM finishes its own piece with DIFFERENT words — Mara must NOT get a duplicate answer!
          words("GM finished after clerk answered Mara."),
        ],
        scout: [
          call("say", { to: "@scribe", text: "First query from helper.", wait: true }, "sc-1"),
          call("say", { to: "@scribe", text: "Second query from helper.", wait: false }, "sc-2"),
          call("listen", { until: ["@scribe"] }, "sc-l"),
          words("Scout got both scribe answers."),
        ],
        scribe: [words("Scribe answer one."), words("Scribe answer two.")],
        mara: [
          call("ask_author", { question: "What is the tariff?", searched: "Checked book." }, "m-ask"),
          words("Mara paid the tariff."),
        ],
        clerk: [
          call("say", { to: "@character:Mara", text: "Tariff is three coppers.", wait: false }, "cl-say"),
          words("Clerk answered Mara."),
        ],
      },
      asked,
    ),
  });

  const { outcome } = await s.turn(request("t1", { lead: "chief" }));
  expect(outcome).toMatchObject({ status: "released", reply: "Helper speech done." });
  await s.trace.seen((r) => r.event.kind === "turn_settled" && r.event.turn === "t1");

  // Scout's two say calls succeeded without `said_helper`!
  const scoutSays = ended(s, "say").filter((one) => one.definition === "scout");
  expect(scoutSays).toHaveLength(2);
  expect(scoutSays[0]!.text).toContain("Scribe answer one.");
  expect(scoutSays[0]!.text).not.toContain("speak only into the shared windows");
  const scoutListens = ended(s, "listen").filter((one) => one.definition === "scout");
  expect(scoutListens.some((l) => l.text.includes("Scribe answer two."))).toBe(true);

  // Mara's ask_author was answered directly by clerk (helper started by GM), with zero duplicate!
  const maraAsks = ended(s, "ask_author").filter((one) => one.definition === "character");
  expect(maraAsks).toHaveLength(1);
  expect(maraAsks[0]!.text).toContain("Tariff is three coppers.");
  expect(maraAsks[0]!.text).not.toContain("GM finished after clerk answered Mara.");
  expect(asked.mara).toHaveLength(2);
});

// ---------------------------------------------------------------- (g) Played-person attachments (`said_not_laid` & `NamesPort.canRead`)

test("4.47 (g): attachments handed to a played person obey bounds (own folder, member window, NamesPort.canRead), lay only ref names for disallowed items, report said_not_laid, and never withhold spoken text", async () => {
  const asked: Partial<Record<"chief" | "mara", RecordedRequest[]>> = {};

  const names = castNames(async (_scope, played, ref) => {
    if (played.id === "kc-1" && ref === "file:persistent-workspace/host-allowed.md") return true;
    if (played.id === "kc-1" && ref === "file:workspace/agents/character/host-blocked.md") return false;
    return undefined;
  });

  const s = await stage({
    durable: true,
    names,
    chat: [{ id: "m0", role: "assistant", name: "Narrator", text: "CHAT_HISTORY_SECRET_LINE" }],
    files: {
      ".agents/chief.md": standingDef("chief", { tools: "say, window" }),
      ".agents/character.md": standingDef("character", { tools: "", body: "Fixture person: you are {{plays}}." }),
      "chats/wren-hale/lighthouse/workspace/agents/character/diary.md": "OWN_FOLDER_SECRET_ALLOWED\n",
      "chats/wren-hale/lighthouse/workspace/agents/character/host-blocked.md": "HOST_BLOCKED_SECRET_CONTENT\n",
      "chats/wren-hale/lighthouse/persistent-workspace/host-allowed.md": "HOST_ALLOWED_CONTENT\n",
      "chats/wren-hale/lighthouse/persistent-workspace/gm-secret.md": "GM_ONLY_PLOT_SECRET\n",
    },
    answers: byTag(
      (r) => (whose(r).includes("Fixture person:") ? "mara" : "chief"),
      {
        chief: [
          call(
            "window",
            { make: { name: "public-room", life: "turn", members: [{ who: "@character:Mara", as: "writer" }], parts: [{ name: "board", text: "PUBLIC_BOARD_CONTENT" }] } },
            "w-pub",
          ),
          call("window", { make: { name: "gm-room", life: "turn", members: [], parts: [{ name: "plan", text: "GM_ROOM_SECRET_CONTENT" }] } }, "w-gm"),
          // Direct say with mix of allowed and disallowed attachments
          call(
            "say",
            {
              to: "@character:Mara",
              text: "Direct spoken words stay intact.",
              attach: [
                "file:workspace/agents/character/diary.md",
                "file:persistent-workspace/host-allowed.md",
                "window:public-room",
                "file:persistent-workspace/gm-secret.md",
                "file:workspace/agents/character/host-blocked.md",
                "window:gm-room",
                "chat:history[0..0]",
              ],
              wait: true,
            },
            "s-direct",
          ),
          // Window say with disallowed attachment
          call(
            "say",
            {
              to: "public-room",
              text: "Window spoken words stay intact.",
              attach: ["file:persistent-workspace/gm-secret.md"],
              wait: true,
            },
            "s-win",
          ),
          reply("Attachment bounds verified."),
        ],
        mara: [words("Mara read direct."), words("Mara read window.")],
      },
      asked,
    ),
  });

  const { outcome } = await s.turn(request("t1", { lead: "chief" }));
  expect(outcome).toMatchObject({ status: "released", reply: "Attachment bounds verified." });
  await s.trace.seen((r) => r.event.kind === "turn_settled" && r.event.turn === "t1");

  expect(asked.mara).toHaveLength(2);
  const maraDirect = all(asked.mara![0]!);
  // Spoken text + allowed attachments ARE laid!
  expect(maraDirect).toContain("Direct spoken words stay intact.");
  expect(maraDirect).toContain("OWN_FOLDER_SECRET_ALLOWED");
  expect(maraDirect).toContain("HOST_ALLOWED_CONTENT");
  expect(maraDirect).toContain("PUBLIC_BOARD_CONTENT");
  // Disallowed attachment CONTENTS are NOT laid, while their ref names ARE laid!
  expect(maraDirect).not.toContain("GM_ONLY_PLOT_SECRET");
  expect(maraDirect).not.toContain("HOST_BLOCKED_SECRET_CONTENT");
  expect(maraDirect).not.toContain("GM_ROOM_SECRET_CONTENT");
  expect(maraDirect).not.toContain("CHAT_HISTORY_SECRET_LINE");
  expect(maraDirect).toContain("file:persistent-workspace/gm-secret.md");
  expect(maraDirect).toContain("file:workspace/agents/character/host-blocked.md");
  expect(maraDirect).toContain("window:gm-room");

  // Window say also blocks GM_ONLY_PLOT_SECRET for Mara while preserving spoken text!
  const maraWin = all(asked.mara![1]!);
  expect(maraWin).toContain("Window spoken words stay intact.");
  expect(maraWin).not.toContain("GM_ONLY_PLOT_SECRET");

  // Speaker got `said_not_laid` on both calls!
  const chiefSays = ended(s, "say").filter((one) => one.key === "chief");
  expect(chiefSays).toHaveLength(2);
  expect(chiefSays[0]!.text).toContain("plays a person, and was not laid");
  expect(chiefSays[0]!.text).toContain("file:persistent-workspace/gm-secret.md");
  expect(chiefSays[0]!.text).toContain("file:workspace/agents/character/host-blocked.md");
  expect(chiefSays[0]!.text).toContain("window:gm-room");
  expect(chiefSays[0]!.text).toContain("chat:history[0..0]");

  expect(chiefSays[1]!.text).toContain("plays a person, and was not laid");
  expect(chiefSays[1]!.text).toContain("file:persistent-workspace/gm-secret.md");
});

// ---------------------------------------------------------------- (h) `for` purpose, 4.43 weighty window wake, & `ToolCtx.wakingWindow`

test("4.47 (h): for purpose on say, 4.43 weighty window wake selects weightyProfile, and ToolCtx.wakingWindow names the waking shared window", async () => {
  const seenCtx: { agent: string | undefined; wakingWindow: string | undefined }[] = [];
  const asked: Partial<Record<"chief" | "mara", RecordedRequest[]>> = {};

  const peekTool: HostToolFixture = {
    tier: "read",
    description: "Reports ToolCtx.wakingWindow.",
    run: async (_args, ctx: ToolCtx) => {
      seenCtx.push({ agent: ctx.agent.key, wakingWindow: ctx.wakingWindow });
      return said(`wakingWindow=${ctx.wakingWindow ?? "none"}`);
    },
  };

  const s = await stage({
    durable: true,
    names: castNames(),
    files: {
      ".profiles/quiet/profile.yml": "name: quiet\n",
      ".profiles/quiet/_all/config.yml": 'effort: "minimal"\n',
      ".profiles/night/profile.yml": "name: night\n",
      ".profiles/night/_all/config.yml": 'effort: "xhigh"\n',
      ".agents/chief.md": standingDef("chief", { tools: "say, window" }),
      ".agents/character/agent.yml": "name: character\ndescription: Fixture person.\nstanding: true\n",
      ".agents/character/config.yml": 'model: default\nfor:\n  duel:\n    profile: "quiet"\n    weightyProfile: "night"\n',
      ".agents/character/tools.yml": "tools:\n  peek_window: held\n",
      ".agents/character/system-prompt.md": "Fixture person: you are {{plays}}.\n",
    },
    tools: { peek_window: peekTool },
    answers: byTag(
      (r) => (whose(r).includes("Fixture person:") ? "mara" : "chief"),
      {
        chief: [
          call("window", { make: { name: "plain-ring", life: "turn", members: [{ who: "@character:Mara", as: "writer" }] } }, "w-plain"),
          call("window", { make: { name: "heavy-ring", life: "turn", weighty: true, members: [{ who: "@character:Mara", as: "writer" }] } }, "w-heavy"),
          call("say", { to: "plain-ring", text: "Practice bout.", for: "duel", wait: true }, "s-plain"),
          call("say", { to: "heavy-ring", text: "Fatal duel.", for: "duel", wait: true }, "s-heavy"),
          call("say", { to: "@character:Mara", text: "Direct check.", for: "duel", wait: true }, "s-direct"),
          reply("Weighty and wakingWindow verified."),
        ],
        mara: [
          call("peek_window", {}, "p-1"),
          words("Mara finished plain-ring."),
          call("peek_window", {}, "p-2"),
          words("Mara finished heavy-ring."),
          call("peek_window", {}, "p-3"),
          words("Mara finished direct."),
        ],
      },
      asked,
    ),
  });

  const { outcome } = await s.turn(request("t1", { lead: "chief" }));
  expect(outcome).toMatchObject({ status: "released", reply: "Weighty and wakingWindow verified." });
  await s.trace.seen((r) => r.event.kind === "turn_settled" && r.event.turn === "t1");

  // 3 pieces x 2 calls = 6 Mara requests:
  // Piece 1 (plain-ring, for: duel) -> profile: quiet (effort: minimal)
  // Piece 2 (heavy-ring, weighty: true, for: duel) -> weightyProfile: night (effort: xhigh)
  // Piece 3 (direct say, for: duel) -> profile: quiet (effort: minimal)
  expect(asked.mara).toHaveLength(6);
  expect(asked.mara![0]!.options.reasoning).toBe("minimal");
  expect(asked.mara![2]!.options.reasoning).toBe("xhigh");
  expect(asked.mara![4]!.options.reasoning).toBe("minimal");

  // ToolCtx.wakingWindow matches the waking window name on window wakes, and is undefined on direct wake!
  expect(seenCtx).toEqual([
    { agent: "character:kc-1", wakingWindow: "plain-ring" },
    { agent: "character:kc-1", wakingWindow: "heavy-ring" },
    { agent: "character:kc-1", wakingWindow: undefined },
  ]);
});

// ---------------------------------------------------------------- 4.08 failure-notice loop & credit/key wake suppression

test("4.08: standing failure-notice chain terminates after one hop without ping-pong when both sessions fail with 500", async () => {
  const clerkHold = gate();
  const asked: Partial<Record<"author" | "clerk", RecordedRequest[]>> = {};

  const s = await stage({
    durable: true,
    config: "calls:\n  retries: 0\n",
    files: {
      ".agents/author.md": standingDef("author", { tools: "say" }),
      ".agents/clerk.md": standingDef("clerk", { tools: "" }),
    },
    answers: byTag(
      (r) => (whose(r).includes("Fixture clerk:") ? "clerk" : "author"),
      {
        author: [
          call("say", { to: "@clerk", text: "Post the harbor tally.", wait: false }, "s-1"),
          reply("Harbor tally requested."),
          // Woken once by clerk's said_failed, then fails with 500 itself: must NOT send said_failed back to clerk.
          { pieces: [], end: { error: "500: Internal Server Error" } },
        ],
        clerk: [
          { pieces: [{ hold: clerkHold }], end: { error: "500: Internal Server Error" } },
        ],
      },
      asked,
    ),
  });

  const { outcome } = await s.turn(request("t1", { lead: "author" }));
  expect(outcome).toMatchObject({ status: "released", reply: "Harbor tally requested." });

  // Wait until author's turn piece has come to rest and clerk is in flight, then let clerk fail.
  await until(s, () => s.trace.of("agent_ended").filter((r) => r.agent?.key === "author").length >= 1);
  await until(s, () => s.trace.of("call_started").filter((r) => r.agent?.key === "clerk").length >= 1);
  clerkHold.open();

  // Wait for clerk to fail AND author to wake once on clerk's said_failed and fail too.
  await until(s, () => s.trace.of("agent_ended").filter((r) => r.agent?.key === "clerk").length >= 1);
  await until(s, () => s.trace.of("agent_ended").filter((r) => r.agent?.key === "author").length >= 2);
  await s.clock.idle();
  await new Promise((resolve) => setTimeout(resolve, 50));
  await s.clock.idle();

  // Clerk woke author once with said_failed; author failed and sent zero said_failed notices back to clerk.
  expect(asked.clerk ?? []).toHaveLength(1);
  expect(asked.author ?? []).toHaveLength(3);
  expect(all(asked.author![2]!)).toContain("The work your words to @clerk began did not finish");
  expect(all(asked.author![2]!)).toContain("500: Internal Server Error");

  const clerkEnds = s.trace.of("agent_ended").filter((r) => r.agent?.key === "clerk");
  const authorEnds = s.trace.of("agent_ended").filter((r) => r.agent?.key === "author");
  expect(clerkEnds.map((r) => r.event.status)).toEqual(["failed"]);
  expect(authorEnds.map((r) => r.event.status)).toEqual(["done", "failed"]);
});

test("4.08: credit (402) and key (401) failures deliver said_failed passively (wake: false) so resting sessions make zero doomed follow-up calls", async () => {
  const clerkHold = gate();
  const keeperHold = gate();
  const asked: Partial<Record<"author" | "clerk" | "keeper", RecordedRequest[]>> = {};

  const s = await stage({
    durable: true,
    config: "calls:\n  retries: 0\n",
    files: {
      ".agents/author.md": standingDef("author", { tools: "say" }),
      ".agents/clerk.md": standingDef("clerk", { tools: "" }),
      ".agents/keeper.md": standingDef("keeper", { tools: "" }),
    },
    answers: byTag(
      (r) => {
        const sys = whose(r);
        if (sys.includes("Fixture clerk:")) return "clerk";
        if (sys.includes("Fixture keeper:")) return "keeper";
        return "author";
      },
      {
        author: [
          call("say", { to: "@clerk", text: "Close the ledger.", wait: false }, "s-c"),
          call("say", { to: "@keeper", text: "Check the lamp.", wait: false }, "s-k"),
          reply("Both dispatched."),
          // Next turn sees both passive failure notices durably in its inbox.
          reply("Next turn saw both failure notices."),
        ],
        clerk: [{ pieces: [{ hold: clerkHold }], end: { error: "402: Insufficient Balance" } }],
        keeper: [{ pieces: [{ hold: keeperHold }], end: { error: "401: Unauthorized" } }],
      },
      asked,
    ),
  });

  const t1 = await s.turn(request("t1", { lead: "author" }));
  expect(t1.outcome).toMatchObject({ status: "released", reply: "Both dispatched." });

  await until(s, () => s.trace.of("agent_ended").filter((r) => r.agent?.key === "author").length >= 1);
  await until(s, () => s.trace.of("call_started").filter((r) => r.agent?.key === "clerk").length >= 1);
  await until(s, () => s.trace.of("call_started").filter((r) => r.agent?.key === "keeper").length >= 1);
  clerkHold.open();
  keeperHold.open();

  await s.trace.seen((r) => r.event.kind === "turn_settled" && r.event.turn === "t1");
  await until(s, () => s.trace.of("agent_ended").filter((r) => r.agent?.key === "clerk").length >= 1);
  await until(s, () => s.trace.of("agent_ended").filter((r) => r.agent?.key === "keeper").length >= 1);
  await new Promise((resolve) => setTimeout(resolve, 50));
  await s.clock.idle();

  // Resting author was NOT woken by either 402 (credit) or 401 (key) failure notice.
  expect(asked.clerk ?? []).toHaveLength(1);
  expect(asked.keeper ?? []).toHaveLength(1);
  expect(asked.author ?? []).toHaveLength(3);

  // On the next turn, author durably receives both failure notices in its inbox.
  const t2 = await s.turn(request("t2", { lead: "author", parent: "t1" }));
  expect(t2.outcome).toMatchObject({ status: "released", reply: "Next turn saw both failure notices." });
  await s.trace.seen((r) => r.event.kind === "turn_settled" && r.event.turn === "t2");

  expect(asked.author ?? []).toHaveLength(4);
  expect(all(asked.author![3]!)).toContain("The work your words to @clerk began did not finish");
  expect(all(asked.author![3]!)).toContain("402: Insufficient Balance");
  expect(all(asked.author![3]!)).toContain("The work your words to @keeper began did not finish");
  expect(all(asked.author![3]!)).toContain("401: Unauthorized");
});

test("a durable reverse wait on a shared window releases both callers without a second wake", async () => {
  const s = await stage({
    durable: true,
    names: castNames(),
    files: {
      ".agents/chief.md": standingDef("chief", { tools: "say" }),
      ".agents/gm.md": standingDef("gm", { tools: "say, window" }),
      ".agents/character.md": standingDef("character", { tools: "say" }),
    },
    answers: byTag(
      (r) => whose(r).includes("Fixture gm:") ? "gm" : whose(r).includes("Fixture character:") ? "mara" : "chief",
      {
        chief: [call("say", { to: "@gm", text: "start", wait: true }, "s"), reply("end")],
        gm: [
          call("window", { make: { name: "fire", life: "chat", members: [{ who: "@character:Mara", as: "writer" }] } }, "w"),
          call("say", { to: "fire", text: "one", wait: true }, "ask"),
          words("done"),
        ],
        mara: [call("say", { to: "fire", text: "two", hear: ["owner"], wait: true }, "back"), words("late")],
      },
    ),
  });
  const { outcome } = await s.turn(request("t1", { lead: "chief" }));
  expect(outcome).toMatchObject({ status: "released", reply: "end" });
  await s.trace.seen((r) => r.event.kind === "turn_settled" && r.event.turn === "t1");
  expect(ended(s, "say").find((r) => r.key === "gm")?.text).toContain("two");
  expect(s.trace.of("stretch_began").map((r) => r.event.stretch.key).filter((key) => key !== "chief")).toEqual(["gm", "character:kc-1"]);
});

test("a reopened window keeps the first answer, the missing name and only the unfinished producer", async () => {
  const pause = gate();
  const asked: Partial<Record<"chief" | "watch" | "keeper", RecordedRequest[]>> = {};
  let recast = false;
  const s = await stage({
    durable: true,
    names: {
      agent: () => ({}),
      async played(_scope, name) {
        if (name !== "Mara" && name !== "kc-1") return undefined;
        if (recast) return undefined;
        return { id: "kc-1", name: "Mara" };
      },
    },
    files: {
      ".agents/chief.md": plainDef("chief", { tools: "window, say" }),
      ".agents/watch.md": standingDef("watch"),
      ".agents/keeper.md": standingDef("keeper"),
      ".agents/character.md": standingDef("character"),
    },
    answers: byTag(
      (r) => whose(r).includes("Fixture watch:") ? "watch" : whose(r).includes("Fixture keeper:") ? "keeper" : "chief",
      {
        chief: [
          call("window", { make: { name: "fire", life: "chat", members: ["@watch", "@keeper", "@character:Mara"].map((who) => ({ who, as: "writer" })) } }, "w"),
          () => {
            recast = true;
            return { pieces: [{ call: "say", args: { to: "fire", text: "one", wait: true }, id: "ask" }] };
          },
          reply("end"),
        ],
        watch: [words("watch-done")],
        keeper: [{ pieces: [{ hold: pause }, { text: "cut" }] }, words("keeper-done")],
      },
      asked,
    ),
  });
  const first = s.turn(request("t1", { lead: "chief" }));
  await s.trace.seen((r) => r.agent?.key === "watch" && r.event.kind === "agent_ended");
  await until(s, () => asked.keeper?.length === 1);
  await s.restart(true);
  await first;
  await s.harness.live.tell(USER, CHAT, "@keeper", "resume", { session: "s1", turn: "t1" });
  const { outcome } = await s.turn(request("t1", { lead: "chief", resume: {} }));
  expect(outcome).toMatchObject({ status: "released", reply: "end" });
  expect(asked.watch).toHaveLength(1);
  const final = all(asked.chief!.at(-1)!);
  for (const line of ["watch-done", "keeper-done", "@character:kc-1"]) expect(final).toContain(line);
});
