// PLAN §3. Invented guidance includes an editor replacing an ancestor folder.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { mkdir, mkdtemp, writeFile, rm, rename } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { createGuidanceResolver, renderTemplate, parseFrontmatter } from "../../src/guidance/index.ts";

async function put(path: string, text: string) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}
test("four layers, keywise YAML, profile rows, whole markdown, disabled and nested sections", async () => {
  const dir = await mkdtemp(join(tmpdir(), "layers-"));
  const [shipped, global, workspace, session] = ["shipped", "global", "workspace", "session"].map(layer => join(dir, layer));
  const resolver = createGuidanceResolver({ shipped, global, workspace, session });
  try {
    await put(join(shipped, ".agents/_all/config.yml"), "sizes: {tiny: 2, large: 8}\neffort: medium\n");
    await put(join(global, ".agents/_tier.head/config.yml"), "sizes:\n  large: 12\neffort: high");
    await put(join(workspace, "agents/_lane.story/config.yml"), "sizes: {tiny: ~}\ncolors: [tan, red]");
    await put(join(session, "agents/poet/config.yml"), "colors:\n  - blue\n  - green");
    await put(join(session, ".profiles/late/poet/config.yml"), "effort: max");
    const selector = { agent: "poet", tier: "head", lane: "story", profile: "late" };
    assert.deepEqual((await resolver.resolve("config.yml", selector))?.header,
      { sizes: { large: 12 }, effort: "max", colors: ["blue", "green"] });
    for (const layer of [shipped, global, workspace, session]) {
      await put(join(layer, "CAST.md"), "---\nname: writer\n---\n" + layer);
      assert.equal((await resolver.resolve("CAST.md"))?.body, layer);
    }
    await put(join(session, "CAST.md.disabled"), "");
    assert.equal((await resolver.resolve("CAST.md"))?.disabled, true);
    assert.equal(parseFrontmatter("---\r\nenabled: false\r\n---\r\nbody").disabled, true);
    await assert.rejects(resolver.resolve("../outside"));
    assert.equal(renderTemplate("{{#rows}}\n{{name}} {{#v}}{{.}}{{/v}}{{^v}}?{{/v}}\n{{/rows}}\n",
      { rows: [{ name: "one", v: [1, 2] }, { name: "{{two}}" }] }), "one 12\n{{two}} ?\n");
  } finally { resolver.close(); await rm(dir, { recursive: true, force: true }); }
});

test("sparse layers retain their folder layout and host roots overlay in declaration order", async () => {
  const dir = await mkdtemp(join(tmpdir(), "overlays-"));
  const session = join(dir, "session");
  const roots = { review: join(dir, "review"), release: join(dir, "release") };
  const resolver = createGuidanceResolver({ session, roots });
  try {
    for (const [name, path] of Object.entries({ session, ...roots })) {
      await put(join(path, "agents/editor/config.yml"), `source: ${name}\n${name}: true`);
      const file = await resolver.resolve("config.yml", { agent: "editor" });
      assert.equal(file?.header.source, name);
      assert.equal(file?.header.session, true);
    }
  } finally { resolver.close(); await rm(dir, { recursive: true, force: true }); }
});

test("watch settles rewrites, reattaches after an ancestor moves and stops cleanly", async () => {
  const dir = await mkdtemp(join(tmpdir(), "watch-"));
  const shipped = join(dir, "home", "rules");
  const resolver = createGuidanceResolver({ shipped });
  const path = join(shipped, "one.md");
  let changes = 0;
  let notify: (text?: string) => void = () => {};
  async function changed(expected: string, edit: () => Promise<void>) {
    const observed = Promise.withResolvers<void>();
    notify = text => { if (text === expected) observed.resolve(); };
    const timeout = setTimeout(() => observed.reject(new Error("watch_timeout_" + expected)), 10000);
    try {
      await edit();
      await observed.promise;
    } finally { clearTimeout(timeout); }
  }
  try {
    await put(path, "first");
    await changed("first", async () => {
      resolver.watch(async () => {
        changes++;
        notify((await resolver.resolve("one.md"))?.body);
      });
    });
    await changed("second", async () => {
      await rename(join(dir, "home"), join(dir, "old"));
      await put(path, "second");
    });
    await changed("third", () => put(path, "third"));
    resolver.close();
    changes = 0;
    await put(path, "fourth");
    await delay(325);
    assert.equal(changes, 0);
  } finally { resolver.close(); await rm(dir, { recursive: true, force: true }); }
});
