import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { parseFrontmatter } from "@earendil-works/pi-coding-agent";
import { expandAlias, loadConfig as loadCommands } from "../packages/command-aliases/src/extension.ts";
import { parseConfig as parseFooter } from "../packages/footer/src/config.ts";
import { findGaps, findTarget, loadConfig as loadModels } from "../packages/model-aliases/src/config.ts";
import { loadConfig as loadRecap } from "../packages/session-recap/src/config.ts";
import { loadConfig as loadUsage } from "../packages/usage/src/config/config.ts";

const packages = join(import.meta.dirname, "../packages");

test("the example settings load without warnings", async () => {
  assert.deepEqual(loadCommands(join(packages, "command-aliases/examples/command-aliases.json")).warnings, []);
  assert.deepEqual(loadRecap(join(packages, "session-recap/examples/session-recap.json")).warnings, []);
  assert.deepEqual((await loadUsage(join(packages, "usage/examples/usage.json"))).warnings, []);
  for (const file of readdirSync(join(packages, "footer/examples")).filter((name) => name.endsWith(".json"))) {
    const layout = JSON.parse(readFileSync(join(packages, "footer/examples", file), "utf8"));
    assert.deepEqual(parseFooter(layout).warnings, [], file);
  }
});

test("example shortcuts select explicit modes and target installed extension commands", () => {
  const { aliases } = loadCommands(join(packages, "command-aliases/examples/command-aliases.json")).config;
  assert.equal(expandAlias("/plan", aliases), "/mode plan");
  assert.equal(expandAlias("/build", aliases), "/mode build");
  assert.equal(expandAlias("/limits", aliases), "/usage");
  for (const role of ["fast", "strong"]) {
    assert.equal(expandAlias(`/${role}`, aliases), `/model alias/${role}`);
  }
});

test("delegation and advisor examples forward the task and keep the executor fixed", () => {
  const shortcuts = readFileSync(join(packages, "command-aliases/examples/shortcuts.md"), "utf8");
  const advisor = readFileSync(join(packages, "model-aliases/examples/advisor.md"), "utf8");
  const aliases = new Map<string, { target: string }>();
  for (const [, name, target] of `${shortcuts}\n${advisor}`.matchAll(/^\/command-aliases set (\S+) (.+)$/gm)) {
    aliases.set(name, { target });
  }
  for (const [command, agent] of [
    ["audit", "reviewer"],
    ["explore", "scout"],
    ["opinion", "oracle"],
  ]) {
    assert.equal(expandAlias(`/${command} Check retries`, aliases), `/run ${agent} Check retries`);
  }
  assert.equal(expandAlias("/pair", aliases), "/advisor executor=anthropic/claude-haiku-4-5 advisor=alias/strong");
  const footer = advisor.match(/```json\n([\s\S]+?)\n```/);
  assert.ok(footer);
  const layout = JSON.parse(footer[1]);
  assert.deepEqual(parseFooter(layout).warnings, []);
  assert.ok(layout.lines.flat(2).includes("status:advisor-usage"));
});

test("the review preset keeps the search model and switches the reviewer", () => {
  const { config, warnings } = loadModels(join(packages, "model-aliases/examples/model-aliases.json"));
  assert.deepEqual(warnings, []);
  assert.deepEqual(findGaps(config), []);
  for (const [agent, role] of [
    ["trace-order", "fast"],
    ["review-retry", "strong"],
  ]) {
    const file = readFileSync(join(packages, "model-aliases/examples/agents", `${agent}.md`), "utf8");
    const { frontmatter } = parseFrontmatter(file);
    assert.equal(frontmatter.alias, role);
    assert.equal(frontmatter.model, undefined);
    assert.ok(findTarget(config, "daily", role));
  }
  assert.deepEqual(findTarget(config, "daily", "fast"), findTarget(config, "review", "fast"));
  assert.notDeepEqual(findTarget(config, "daily", "strong"), findTarget(config, "review", "strong"));
});
