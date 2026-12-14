import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { isEnabled, type LoadedConfig, loadConfig, resolveDisplay } from "../src/config/config.ts";

test("uses the defaults for a missing file without a warning", async (t) => {
  const { dir } = await _tempDir(t);
  const loaded = await loadConfig(join(dir, "missing.json"));
  assert.deepEqual(loaded.warnings, []);
  assert.deepEqual(loaded.config, { ..._defaults(), providers: new Map() });
});

test("inherits each display field through the exact ID, family, root, and defaults", async (t) => {
  const { config } = await _load(t, {
    windows: ["weekly"],
    groups: ["all"],
    display: {
      format: "{remaining}% left",
      staleMarker: "cached",
      notify: true,
      separator: " | ",
      resetFormat: "both",
      barColor: "lightgray",
      colors: { warning: { at: 75, color: "orange" } },
    },
    providers: {
      "openai-codex": {
        windows: ["monthly"],
        groups: ["gpt"],
        display: {
          format: "{percent}%",
          barColor: "#3b82f6",
          colors: { warning: { color: "#ffaa00" } },
        },
      },
      "openai-codex-2": {
        display: { format: "{percent}%", notify: "critical", staleMarker: false, colors: { critical: { at: 95 } } },
      },
      "openai-codex-3": { windows: [], groups: [], display: { barColor: " teal ", colors: false } },
    },
  });
  assert.deepEqual(resolveDisplay(config, "openai-codex-2", "openai-codex"), {
    windows: ["monthly"],
    groups: ["gpt"],
    notify: "critical",
    staleMarker: false,
    format: "{percent}%",
    separator: " | ",
    resetFormat: "both",
    barColor: "#3b82f6",
    barWidth: 30,
    colors: { normal: "dim", warning: { at: 75, color: "#ffaa00" }, critical: { at: 95, color: "error" } },
  });
  assert.deepEqual(resolveDisplay(config, "openai-codex-3", "openai-codex"), {
    windows: [],
    groups: [],
    notify: true,
    staleMarker: "cached",
    format: "{percent}%",
    separator: " | ",
    resetFormat: "both",
    barColor: "teal",
    barWidth: 30,
    colors: false,
  });
  assert.deepEqual(resolveDisplay(config, "copilot", "copilot"), {
    windows: ["weekly"],
    groups: ["all"],
    notify: true,
    staleMarker: "cached",
    format: "{remaining}% left",
    separator: " | ",
    resetFormat: "both",
    barWidth: 30,
    barColor: "lightgray",
    colors: { normal: "dim", warning: { at: 75, color: "orange" }, critical: { at: 90, color: "error" } },
  });
});

test("reads the speed shorthand and the speed object", async (t) => {
  assert.deepEqual((await _load(t, { speed: true })).config.speed, {
    enabled: true,
    format: "TPS{value}",
    color: "dim",
  });
  assert.deepEqual((await _load(t, { speed: false })).config.speed, _defaults().speed);
  assert.deepEqual(
    (
      await _load(t, {
        speed: { enabled: true, format: "{value} tok/s", color: "#ffaa00" },
      })
    ).config.speed,
    { enabled: true, format: "{value} tok/s", color: "#ffaa00" },
  );
  // Without `enabled`, the object keeps the speed off like the shorthand `false`.
  assert.equal((await _load(t, { speed: { format: "{value}" } })).config.speed.enabled, false);
});

test("reads the status entry settings of display", async (t) => {
  const display = (await _load(t, { display: { status: false, barWidth: 12, pinActiveProvider: false } })).config
    .display;
  assert.equal(display.status, false);
  assert.equal(display.barWidth, 12);
  assert.equal(display.pinActiveProvider, false);
  const overrides = (await _load(t, { display: { separator: " · ", resetFormat: "clock" } })).config.display;
  assert.equal(overrides.separator, " · ");
  assert.equal(overrides.resetFormat, "clock");
  assert.equal((await _load(t, { display: { separator: "" } })).config.display.separator, "");
});

test("only reads HTTPS endpoints without credentials from provider settings", async (t) => {
  const {
    config: { providers },
    warnings,
  } = await _load(t, {
    providers: {
      custom: { endpoints: "https://quota.example/windows" },
      zai: { endpoints: ["http://quota.example/invalid", "https://quota.example/valid"] },
      kimi: { endpoints: "https://user:password@quota.example/windows" },
      copilot: { endpoints: ["not a URL"] },
    },
  });
  const readSettings = (id: string) => {
    const settings = providers.get(id);
    assert.ok(settings, id);
    return settings;
  };
  assert.deepEqual(readSettings("custom").endpoints, ["https://quota.example/windows"]);
  assert.deepEqual(readSettings("zai").endpoints, ["https://quota.example/valid"]);
  assert.equal(readSettings("kimi").endpoints, undefined);
  assert.equal(readSettings("copilot").endpoints, undefined);
  assert.equal(warnings.length, 3);
  assert.ok(warnings.every((warning) => warning.includes('Invalid value for "providers.')));
});

test("reads the provider order and turns providers off by exact ID before family", async (t) => {
  const { config } = await _load(t, {
    providerOrder: ["claude-code", "antigravity"],
    providers: {
      copilot: { enabled: false },
      "openai-codex": { enabled: false },
      "openai-codex-2": { enabled: true },
      zai: { enabled: "no" },
    },
  });
  assert.deepEqual(config.providerOrder, ["claude-code", "antigravity"]);
  assert.equal(isEnabled(config, "github-copilot", "copilot"), false);
  assert.equal(isEnabled(config, "openai-codex", "openai-codex"), false);
  assert.equal(isEnabled(config, "openai-codex-3", "openai-codex"), false);
  assert.equal(isEnabled(config, "openai-codex-2", "openai-codex"), true);
  assert.equal(isEnabled(config, "zai", "zai"), true);
  assert.deepEqual(_defaults().providerOrder, []);
});

test("warns about unknown keys at every level, except $schema", async (t) => {
  const { warnings } = await _load(t, {
    $schema: "https://example.com/usage.schema.json",
    tokenSpeed: true,
    speed: { colour: "red" },
    display: { colours: false },
    providers: { zai: { colour: "red", display: { status: false } } },
  });
  assert.deepEqual(warnings, [
    'Unknown key "tokenSpeed".',
    'Unknown key "speed.colour".',
    'Unknown key "display.colours".',
    'Unknown key "providers.zai.colour".',
    'Unknown key "providers.zai.display.status".',
  ]);
});

test("warns about invalid values and uses the default instead", async (t) => {
  const { config, warnings } = await _load(t, {
    refreshIntervalSeconds: 1.5,
    providerOrder: "claude-code",
    windows: ["weekly", 3],
    speed: "fast",
    display: {
      status: "no",
      format: "",
      separator: 1,
      resetFormat: "timer",
      barWidth: 0,
      barColor: "",
      pinActiveProvider: "yes",
      colors: { normal: "", warning: "soon", critical: { at: 150, color: 5 } },
    },
    providers: { zai: { enabled: "yes", display: "blue" } },
  });
  const { providers, ...settings } = config;
  assert.deepEqual(settings, { ..._defaults(), display: { ..._defaults().display, windows: ["weekly"] } });
  assert.deepEqual([...providers.keys()], ["zai"]);
  const { status, pinActiveProvider, ...defaultDisplay } = _defaults().display;
  assert.deepEqual(resolveDisplay(config, "zai", "zai"), { ...defaultDisplay, windows: ["weekly"] });
  assert.deepEqual(warnings, [
    'Invalid value for "refreshIntervalSeconds": 1.5. Use an integer from 0 to 2147483.',
    'Invalid value for "providerOrder": "claude-code". Use a list of provider IDs.',
    'Invalid value for "windows": [3]. Use a list of window IDs.',
    'Invalid value for "speed": "fast". Use true, false or an object with enabled, format and color.',
    'Invalid value for "display.status": "no". Use true or false.',
    'Invalid value for "display.format": "". Use a template.',
    'Invalid value for "display.separator": 1. Use a string.',
    'Invalid value for "display.resetFormat": "timer". Use compact, clock or both.',
    'Invalid value for "display.barColor": "". Use a color.',
    'Invalid value for "display.colors.normal": "". Use a color.',
    'Invalid value for "display.colors.warning": "soon". Use an object with at and color.',
    'Invalid value for "display.colors.critical.at": 150. Use a number from 0 to 100.',
    'Invalid value for "display.colors.critical.color": 5. Use a color.',
    'Invalid value for "display.barWidth": 0. Use a positive integer.',
    'Invalid value for "display.pinActiveProvider": "yes". Use true or false.',
    'Invalid value for "providers.zai.display": "blue". Use an object.',
    'Invalid value for "providers.zai.enabled": "yes". Use true or false.',
  ]);
});

test("warns about a file with invalid JSON or a value that is not an object", async (t) => {
  const { dir } = await _tempDir(t);
  const invalid = join(dir, "invalid.json");
  await writeFile(invalid, "{");
  const broken = await loadConfig(invalid);
  assert.deepEqual(broken.config, { ..._defaults(), providers: new Map() });
  assert.equal(broken.warnings.length, 1);
  assert.match(broken.warnings[0] ?? "", /^Invalid JSON in .*invalid\.json: /u);

  const list = join(dir, "list.json");
  await writeFile(list, "[]");
  assert.deepEqual(await loadConfig(list), {
    config: { ..._defaults(), providers: new Map() },
    warnings: ['Invalid value for "the configuration": []. Use a JSON object.'],
  });

  // A directory cannot be read as a file.
  const unreadable = await loadConfig(dir);
  assert.deepEqual(unreadable.config, { ..._defaults(), providers: new Map() });
  assert.equal(unreadable.warnings.length, 1);
  assert.match(unreadable.warnings[0] ?? "", /^Cannot read .*: EISDIR/u);
});

function _defaults(): Omit<LoadedConfig["config"], "providers"> {
  return {
    refreshIntervalSeconds: 60,
    providerOrder: [],
    speed: { enabled: false, format: "TPS{value}", color: "dim" },
    display: {
      status: true,
      format: "{percent}%/{label} ↺{reset}",
      staleMarker: "(stale)",
      notify: false,
      separator: " ",
      resetFormat: "compact",
      barWidth: 30,
      barColor: "success",
      pinActiveProvider: true,
      colors: { normal: "dim", warning: { at: 80, color: "warning" }, critical: { at: 90, color: "error" } },
    },
  };
}

async function _load(t: TestContext, config: unknown): Promise<LoadedConfig> {
  const { dir } = await _tempDir(t);
  const path = join(dir, "usage.json");
  await writeFile(path, JSON.stringify(config));
  return loadConfig(path);
}

async function _tempDir(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "pi-usage-config-"));
  t.after(() => rm(dir, { recursive: true }));
  return { dir };
}
