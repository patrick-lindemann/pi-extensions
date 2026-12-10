import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { isEnabled, loadConfig, resolveDisplay } from "../src/config/config.ts";

test("inherits each display field through the exact ID, family, root, and defaults", async (t) => {
  const path = await _writeConfig(t, {
    windows: ["weekly", 3, ""],
    barColor: "lightgray",
    format: "{remaining}% left",
    quotaColors: { warning: { at: 75, color: "orange" } },
    providers: {
      "openai-codex": {
        windows: ["monthly"],
        groups: ["gpt"],
        barColor: "#3b82f6",
        quotaColors: { warning: { color: "#ffaa00" } },
      },
      "openai-codex-2": { format: "{percent}%", quotaColors: { critical: { at: 95 } } },
      "openai-codex-3": { windows: [], groups: [], barColor: " teal ", quotaColors: false },
    },
  });
  const config = await loadConfig(path);
  assert.deepEqual(resolveDisplay(config, "openai-codex-2", "openai-codex"), {
    windows: ["monthly"],
    groups: ["gpt"],
    barColor: "#3b82f6",
    format: "{percent}%",
    quotaColors: { normal: "dim", warning: { at: 75, color: "#ffaa00" }, critical: { at: 95, color: "error" } },
  });
  assert.deepEqual(resolveDisplay(config, "openai-codex-3", "openai-codex"), {
    windows: [],
    groups: [],
    barColor: "teal",
    format: "{remaining}% left",
    quotaColors: false,
  });
  assert.deepEqual(resolveDisplay(config, "copilot", "copilot").windows, ["weekly"]);
  assert.equal(resolveDisplay(config, "copilot", "copilot").barColor, "lightgray");
  assert.equal(resolveDisplay(await loadConfig(`${path}.missing`), "zai", "zai").barColor, "success");
});

test("only reads HTTPS endpoints without credentials from provider settings", async (t) => {
  const path = await _writeConfig(t, {
    providers: {
      custom: { endpoints: "https://quota.example/windows" },
      zai: { endpoints: ["http://quota.example/invalid", "https://quota.example/valid"] },
      kimi: { endpoints: "https://user:password@quota.example/windows" },
      copilot: { endpoints: ["not a URL"] },
    },
  });
  assert.equal((await loadConfig(`${path}.missing`)).windows, undefined);
  const { providers } = await loadConfig(path);
  const readSettings = (id: string) => {
    const settings = providers.get(id);
    assert.ok(settings, id);
    return settings;
  };
  assert.deepEqual(readSettings("custom").endpoints, ["https://quota.example/windows"]);
  assert.deepEqual(readSettings("zai").endpoints, ["https://quota.example/valid"]);
  assert.equal(readSettings("kimi").endpoints, undefined);
  assert.equal(readSettings("copilot").endpoints, undefined);
});

test("reads the provider order and turns providers off by exact ID before family", async (t) => {
  const path = await _writeConfig(t, {
    providerOrder: ["claude-code", 3, "", "antigravity"],
    providers: {
      copilot: { enabled: false },
      "openai-codex": { enabled: false },
      "openai-codex-2": { enabled: true },
      zai: { enabled: "no" },
    },
  });
  const config = await loadConfig(path);
  assert.deepEqual(config.providerOrder, ["claude-code", "antigravity"]);
  assert.equal(isEnabled(config, "github-copilot", "copilot"), false);
  assert.equal(isEnabled(config, "openai-codex", "openai-codex"), false);
  assert.equal(isEnabled(config, "openai-codex-3", "openai-codex"), false);
  assert.equal(isEnabled(config, "openai-codex-2", "openai-codex"), true);
  assert.equal(isEnabled(config, "zai", "zai"), true);
  assert.deepEqual((await loadConfig(`${path}.missing`)).providerOrder, []);
});

test("falls back to the next file only when a file is missing", async (t) => {
  const legacy = await _writeConfig(t, { windows: ["weekly"] });
  assert.deepEqual((await loadConfig([`${legacy}.missing`, legacy])).windows, ["weekly"]);
  const invalid = `${legacy}.invalid`;
  await writeFile(invalid, "{");
  assert.equal((await loadConfig([invalid, legacy])).windows, undefined);
});

async function _writeConfig(t: TestContext, config: unknown) {
  const dir = await mkdtemp(join(tmpdir(), "pi-usage-config-"));
  t.after(() => rm(dir, { recursive: true }));
  const path = join(dir, "usage.json");
  await writeFile(path, JSON.stringify(config));
  return path;
}
