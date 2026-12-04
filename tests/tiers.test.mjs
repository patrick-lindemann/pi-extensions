import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import { loadConfig, selectPreset } from "../src/config.ts";
import { applyDefaultTier, PRESET_ENTRY, registerExtension, routeTier } from "../src/extension.ts";

function tempDir() {
  return mkdtempSync(join(tmpdir(), "pi-subagent-tiers-"));
}

function writeConfig(content) {
  const path = join(tempDir(), "subagent-tiers.json");
  writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content));
  return path;
}

function writeAgent(dir, file, frontmatter) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, file), `---\n${frontmatter}\n---\nBody\n`);
}

const CONFIG = {
  defaultTier: "balanced",
  presets: {
    claude: {
      fast: { model: "claude-code/claude-haiku-5-5", effort: "low" },
      balanced: { model: "claude-code/claude-sonnet-5-5" },
      strong: { model: "claude-code/claude-opus-5-5", effort: "high" },
    },
    "claude-glm": {
      extends: "claude",
      balanced: { model: "opencode-go/glm-5.4", effort: "high" },
    },
    glm: {
      fast: { model: "opencode-go/glm-5.3-flash" },
      balanced: { model: "opencode-go/glm-5.3" },
      strong: { model: "opencode-go/glm-5.4", effort: "xhigh" },
    },
  },
  providerPresets: { "claude-code": "claude", default: "glm" },
};

const USER_REQUEST = { reason: "user", thinkingLevel: "medium", messages: [] };

function fakeContext(provider) {
  return {
    model: provider && { provider, id: "orchestrator" },
    modelRegistry: { find: (provider, id) => ({ provider, id }), refresh: async () => {} },
  };
}

test("loadConfig reads presets, resolves extends and maps providers", () => {
  const { config, errors } = loadConfig(writeConfig(CONFIG));
  assert.deepEqual(errors, []);
  assert.deepEqual(config.tiers, ["fast", "balanced", "strong"]);
  const claudeGlm = config.presets.get("claude-glm");
  assert.deepEqual(claudeGlm.get("fast"), { provider: "claude-code", id: "claude-haiku-5-5", effort: "low" });
  assert.deepEqual(claudeGlm.get("balanced"), { provider: "opencode-go", id: "glm-5.4", effort: "high" });
  assert.equal(config.presets.get("claude").get("balanced").id, "claude-sonnet-5-5");
  assert.deepEqual(
    [...config.providerPresets],
    [
      ["claude-code", "claude"],
      ["default", "glm"],
    ],
  );
});

test("loadConfig reports invalid entries, unknown parents, cycles and the old providers key", () => {
  const { config, errors } = loadConfig(
    writeConfig({
      tiers: ["cheap", "deep"],
      defaultTier: "strong",
      providers: {},
      presets: {
        ok: { cheap: { model: "a/b" }, deep: { model: "no-slash" }, strong: { model: "a/b" } },
        stringy: { cheap: "a/b" },
        orphan: { extends: "missing" },
        loopA: { extends: "loopB" },
        loopB: { extends: "loopA" },
        auto: {},
      },
      providerPresets: { x: "orphan" },
    }),
  );
  assert.deepEqual(config.tiers, ["cheap", "deep"]);
  assert.equal(config.defaultTier, undefined);
  assert.deepEqual([...config.presets.keys()], ["ok", "stringy"]);
  assert.deepEqual([...config.presets.get("ok").keys()], ["cheap"]);
  assert.equal(config.providerPresets.size, 0);
  const text = errors.join("\n");
  assert.match(text, /"providers" is no longer read/);
  assert.match(text, /"defaultTier"/);
  assert.match(text, /presets\.ok\.deep: "model" must be/);
  assert.match(text, /presets\.ok\.strong: "strong" is not one of the tiers/);
  assert.match(text, /presets\.stringy\.cheap: the value must be an object/);
  assert.match(text, /preset "orphan": "extends" names no preset/);
  assert.match(text, /preset "loopA": its parent "loopB" is invalid/);
  assert.match(text, /preset "auto"/);
  assert.match(text, /providerPresets\.x/);
});

test("loadConfig rejects an unknown effort", () => {
  const { errors } = loadConfig(writeConfig({ presets: { p: { fast: { model: "a/b", effort: "huge" } } } }));
  assert.match(errors[0], /"effort" must be one of/);
});

test("loadConfig returns defaults for a missing file and reports invalid JSON", () => {
  const missing = loadConfig(join(tmpdir(), "pi-subagent-tiers-missing", "none.json"));
  assert.deepEqual(missing.errors, []);
  assert.deepEqual(missing.config.tiers, ["fast", "balanced", "strong"]);
  assert.match(loadConfig(writeConfig("{")).errors[0], /invalid JSON/);
});

test("selectPreset prefers the applied preset, then the provider, then default", () => {
  const { config } = loadConfig(writeConfig(CONFIG));
  assert.equal(selectPreset(config, "claude-glm", "openai-codex"), "claude-glm");
  assert.equal(selectPreset(config, undefined, "claude-code"), "claude");
  assert.equal(selectPreset(config, undefined, "openai-codex"), "glm");
  assert.equal(selectPreset(config, "gone", "claude-code"), "claude");
  const { config: empty } = loadConfig(writeConfig({ presets: CONFIG.presets }));
  assert.equal(selectPreset(empty, undefined, "claude-code"), undefined);
});

test("routeTier picks the model and effort of the preset in effect", async () => {
  const { config } = loadConfig(writeConfig(CONFIG));
  assert.deepEqual(await routeTier(config, undefined, "fast", USER_REQUEST, fakeContext("claude-code")), {
    model: { provider: "claude-code", id: "claude-haiku-5-5" },
    thinkingLevel: "low",
  });
  assert.deepEqual(await routeTier(config, undefined, "balanced", USER_REQUEST, fakeContext("openai-codex")), {
    model: { provider: "opencode-go", id: "glm-5.3" },
    thinkingLevel: "medium",
  });
  const applied = await routeTier(config, "claude-glm", "balanced", USER_REQUEST, fakeContext("claude-code"));
  assert.equal(applied.model.id, "glm-5.4");
});

test("routeTier keeps the previous model on continuations and retries", async () => {
  const { config } = loadConfig(writeConfig(CONFIG));
  const previous = { model: { provider: "x", id: "y" }, thinkingLevel: "high" };
  const failed = { model: { provider: "x", id: "z" }, thinkingLevel: "low", message: {} };
  const ctx = fakeContext("claude-code");
  const continuation = { reason: "continuation", previous, messages: [] };
  assert.deepEqual(await routeTier(config, undefined, "fast", continuation, ctx), previous);
  const retry = { reason: "retry", previous, failed, messages: [] };
  assert.deepEqual(await routeTier(config, undefined, "fast", retry, ctx), {
    model: failed.model,
    thinkingLevel: "low",
  });
});

test("routeTier explains a missing preset, a missing tier and an unknown model", async () => {
  const { config: noMapping } = loadConfig(writeConfig({ presets: CONFIG.presets }));
  await assert.rejects(
    routeTier(noMapping, undefined, "fast", USER_REQUEST, fakeContext("openai-codex")),
    /providerPresets\.openai-codex/,
  );
  const { config: partial } = loadConfig(
    writeConfig({ presets: { p: { fast: { model: "a/b" } } }, providerPresets: { default: "p" } }),
  );
  await assert.rejects(routeTier(partial, undefined, "strong", USER_REQUEST, fakeContext("x")), /no model for tier/);

  const { config } = loadConfig(writeConfig(CONFIG));
  const refresh = mock.fn(async () => {});
  const ctx = { ...fakeContext("claude-code"), modelRegistry: { find: () => undefined, refresh } };
  await assert.rejects(routeTier(config, undefined, "fast", USER_REQUEST, ctx), /not in the model catalog/);
  assert.deepEqual(refresh.mock.calls[0].arguments, [{ providers: ["claude-code"] }]);
});

test("routeTier refreshes the provider when its model is not listed yet", async () => {
  const { config } = loadConfig(writeConfig(CONFIG));
  let refreshed = false;
  const modelRegistry = {
    find: (provider, id) => (refreshed ? { provider, id } : undefined),
    refresh: async () => {
      refreshed = true;
    },
  };
  const route = await routeTier(config, undefined, "fast", USER_REQUEST, {
    model: { provider: "claude-code" },
    modelRegistry,
  });
  assert.equal(route.model.id, "claude-haiku-5-5");
});

test("applyDefaultTier uses the agent file's tier, then the default tier", () => {
  const { config } = loadConfig(writeConfig(CONFIG));
  const agentDir = tempDir();
  const cwd = tempDir();
  writeAgent(join(agentDir, "agents"), "reviewer.md", "name: reviewer\ntier: strong");
  writeAgent(join(agentDir, "agents"), "pinned.md", "model: claude-code/claude-opus-5-5");
  writeAgent(join(cwd, ".pi", "agents"), "local.md", "name: Local\ntier: fast");

  const run = (input) => {
    applyDefaultTier(input, config, cwd, agentDir);
    return input.model;
  };
  assert.equal(run({ subagent_type: "reviewer" }), "tier/strong");
  assert.equal(run({ subagent_type: "local" }), "tier/fast");
  assert.equal(run({ subagent_type: "general-purpose" }), "tier/balanced");
  assert.equal(run({ subagent_type: "pinned" }), undefined);
  assert.equal(run({ subagent_type: "reviewer", model: "tier/fast" }), "tier/fast");
});

function startExtension(config) {
  const handlers = new Map();
  const commands = new Map();
  const routers = new Map();
  const entries = [];
  registerExtension(
    {
      on: (name, handler) => handlers.set(name, handler),
      registerVirtualModel: (model) => routers.set(model.id, model.route),
      registerCommand: (name, command) => commands.set(name, command),
      appendEntry: (customType, data) => entries.push({ type: "custom", customType, data }),
    },
    { configPath: writeConfig(config) },
  );
  const notify = mock.fn();
  const ctx = {
    ...fakeContext("claude-code"),
    ui: { notify },
    sessionManager: { getBranch: () => entries },
  };
  return { handlers, commands, routers, entries, notify, ctx };
}

test("only the first instance registers tiers and the command", () => {
  const root = startExtension(CONFIG);
  const child = startExtension(CONFIG);
  assert.deepEqual([...root.routers.keys()], ["fast", "balanced", "strong"]);
  assert.ok(root.commands.has("tiers"));
  assert.equal(child.routers.size, 0);
  assert.equal(child.commands.size, 0);
  assert.ok(child.handlers.has("tool_call"));

  root.handlers.get("session_shutdown")();
  const next = startExtension(CONFIG);
  assert.equal(next.routers.size, 3);
  next.handlers.get("session_shutdown")();
});

test("/tiers applies a preset, stores it in the session and returns to auto", async () => {
  const ext = startExtension(CONFIG);
  const tiers = ext.commands.get("tiers");
  const route = () => ext.routers.get("balanced")(USER_REQUEST, ext.ctx);

  assert.deepEqual(
    tiers.getArgumentCompletions("cl").map((item) => item.value),
    ["claude", "claude-glm"],
  );
  assert.equal((await route()).model.id, "claude-sonnet-5-5");

  await tiers.handler("claude-glm", ext.ctx);
  assert.equal((await route()).model.id, "glm-5.4");
  assert.deepEqual(ext.entries.at(-1), { type: "custom", customType: PRESET_ENTRY, data: { preset: "claude-glm" } });
  assert.match(ext.notify.mock.calls.at(-1).arguments[0], /Preset claude-glm \(applied\)\n {2}fast: /);

  await tiers.handler("nope", ext.ctx);
  assert.match(ext.notify.mock.calls.at(-1).arguments[0], /Unknown preset "nope"/);
  assert.equal((await route()).model.id, "glm-5.4");

  await tiers.handler("auto", ext.ctx);
  assert.equal((await route()).model.id, "claude-sonnet-5-5");
  ext.handlers.get("session_shutdown")();
});

test("before_agent_start adds a note with the tiers of the preset in effect", async () => {
  const ext = startExtension(CONFIG);
  const run = () => {
    const event = { systemPromptOptions: { sections: { other: "x" } } };
    ext.handlers.get("before_agent_start")(event, ext.ctx);
    return event.systemPromptOptions.sections;
  };
  assert.equal(
    run()["subagent-tiers"],
    "Subagent model tiers: fast (claude-haiku-5-5, low), balanced (claude-sonnet-5-5), strong (claude-opus-5-5, high). " +
      'Pass model "tier/<name>" to Agent or workflow agent() to pick one by task difficulty. ' +
      "Without a model, a subagent uses its agent file's tier, else balanced.",
  );
  await ext.commands.get("tiers").handler("claude-glm", ext.ctx);
  assert.match(run()["subagent-tiers"], /balanced \(glm-5\.4, high\)/);
  ext.handlers.get("session_shutdown")();

  const bare = startExtension({ presets: CONFIG.presets });
  const event = { systemPromptOptions: { sections: { "subagent-tiers": "stale", other: "x" } } };
  bare.handlers.get("before_agent_start")(event, bare.ctx);
  assert.deepEqual(event.systemPromptOptions.sections, { other: "x" });
  bare.handlers.get("session_shutdown")();
});

test("session_start restores the applied preset from the branch", async () => {
  const ext = startExtension(CONFIG);
  ext.entries.push({ type: "custom", customType: PRESET_ENTRY, data: { preset: "claude-glm" } });
  ext.handlers.get("session_start")({}, ext.ctx);
  assert.equal((await ext.routers.get("balanced")(USER_REQUEST, ext.ctx)).model.id, "glm-5.4");

  ext.entries.push({ type: "custom", customType: PRESET_ENTRY, data: { preset: "deleted" } });
  ext.handlers.get("session_tree")({}, ext.ctx);
  assert.equal((await ext.routers.get("balanced")(USER_REQUEST, ext.ctx)).model.id, "claude-sonnet-5-5");
  assert.match(ext.notify.mock.calls.at(-1).arguments[0], /"deleted" of this session no longer exists/);
  ext.handlers.get("session_shutdown")();
});
