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

const examples = join(import.meta.dirname, "../examples");

test("the example settings load without warnings", async () => {
  assert.deepEqual(loadCommands(join(examples, "command-aliases.json")).warnings, []);
  assert.deepEqual(loadRecap(join(examples, "session-recap.json")).warnings, []);
  assert.deepEqual((await loadUsage(join(examples, "usage.json"))).warnings, []);
  for (const file of readdirSync(join(examples, "footer")).filter((name) => name.endsWith(".json"))) {
    const layout = JSON.parse(readFileSync(join(examples, "footer", file), "utf8"));
    assert.deepEqual(parseFooter(layout).warnings, [], file);
  }
});

test("example shortcuts select explicit modes and target installed extension commands", () => {
  const { aliases } = loadCommands(join(examples, "command-aliases.json")).config;
  assert.equal(expandAlias("/plan", aliases), "/mode plan");
  assert.equal(expandAlias("/build", aliases), "/mode build");
  assert.equal(expandAlias("/limits", aliases), "/usage");
  for (const role of ["fast", "strong"]) {
    assert.equal(expandAlias(`/${role}`, aliases), `/model alias/${role}`);
  }
});

test("the review preset keeps the search model and switches the reviewer", () => {
  const { config, warnings } = loadModels(join(examples, "model-aliases.json"));
  assert.deepEqual(warnings, []);
  assert.deepEqual(findGaps(config), []);
  for (const [agent, role] of [
    ["trace-order", "fast"],
    ["review-retry", "strong"],
  ]) {
    const file = readFileSync(join(examples, "agents", `${agent}.md`), "utf8");
    const { frontmatter } = parseFrontmatter(file);
    assert.equal(frontmatter.alias, role);
    assert.equal(frontmatter.model, undefined);
    assert.ok(findTarget(config, "daily", role));
  }
  assert.deepEqual(findTarget(config, "daily", "fast"), findTarget(config, "review", "fast"));
  assert.notDeepEqual(findTarget(config, "daily", "strong"), findTarget(config, "review", "strong"));
});
