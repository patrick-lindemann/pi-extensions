import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import { loadConfig, selectPreset } from "../src/config.ts";
import { registerExtension, routeTier } from "../src/extension.ts";

const CONFIG = {
  defaultTier: "balanced",
  presets: {
    claude: {
      fast: { provider: "claude-code", model: "claude-haiku-5-5", effort: "low" },
      balanced: { provider: "claude-code", model: "claude-sonnet-5-5" },
      strong: { provider: "claude-code", model: "claude-opus-5-5", effort: "high" },
    },
    "claude-glm": {
      extends: "claude",
      balanced: { provider: "opencode-go", model: "glm-5.4", effort: "high" },
    },
    glm: {
      fast: { provider: "opencode-go", model: "glm-5.3-flash" },
      balanced: { provider: "opencode-go", model: "glm-5.3" },
      strong: { provider: "openrouter", model: "z-ai/glm-5.4", effort: "xhigh" },
    },
  },
  providerPresets: { "claude-code": "claude", default: "glm" },
};

const USER_REQUEST = { reason: "user", thinkingLevel: "medium", messages: [] };

/** Points Pi's agent directory at a new temporary folder that holds `config` and the agent files. */
function makeAgentDir(t, config, agents = {}) {
  const dir = mkdtempSync(join(tmpdir(), "pi-subagent-tiers-"));
  writeFileSync(join(dir, "subagent-tiers.json"), typeof config === "string" ? config : JSON.stringify(config));
  mkdirSync(join(dir, "agents"));
  for (const [file, frontmatter] of Object.entries(agents)) {
    writeFileSync(join(dir, "agents", file), `---\n${frontmatter}\n---\nBody\n`);
  }
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(() => {
    if (previous === undefined) {
      delete process.env.PI_CODING_AGENT_DIR;
    } else {
      process.env.PI_CODING_AGENT_DIR = previous;
    }
  });
  return dir;
}

function makeContext(provider, find = (provider, id) => ({ provider, id })) {
  return { model: provider && { provider, id: "orchestrator" }, modelRegistry: { find, refresh: async () => {} } };
}

function startExtension(t, config, agents) {
  const cwd = makeAgentDir(t, config, agents);
  const handlers = new Map();
  const commands = new Map();
  const routers = new Map();
  const entries = [];
  const unregistered = [];
  registerExtension({
    on: (name, handler) => handlers.set(name, handler),
    registerVirtualModel: (model) => routers.set(model.id, model.route),
    unregisterVirtualModel: (provider, id) => unregistered.push(`${provider}/${id}`),
    registerCommand: (name, command) => commands.set(name, command),
    appendEntry: (customType, data) => entries.push({ type: "custom", customType, data }),
  });
  const notify = mock.fn();
  const ctx = { ...makeContext("claude-code"), cwd, ui: { notify }, sessionManager: { getBranch: () => entries } };
  const shutdown = () => handlers.get("session_shutdown")?.();
  t.after(shutdown);
  return { handlers, commands, routers, entries, unregistered, notify, ctx, shutdown };
}

test("loadConfig reads presets, resolves extends and maps providers", (t) => {
  makeAgentDir(t, CONFIG);
  const { config, errors } = loadConfig();
  assert.deepEqual(errors, []);
  assert.deepEqual(config.tiers, ["fast", "balanced", "strong"]);
  const claudeGlm = config.presets.get("claude-glm");
  assert.deepEqual(claudeGlm.get("fast"), { provider: "claude-code", id: "claude-haiku-5-5", effort: "low" });
  assert.deepEqual(claudeGlm.get("balanced"), { provider: "opencode-go", id: "glm-5.4", effort: "high" });
  assert.equal(config.presets.get("claude").get("balanced").id, "claude-sonnet-5-5");
  assert.deepEqual(config.presets.get("glm").get("strong"), {
    provider: "openrouter",
    id: "z-ai/glm-5.4",
    effort: "xhigh",
  });
  assert.deepEqual(
    [...config.providerPresets],
    [
      ["claude-code", "claude"],
      ["default", "glm"],
    ],
  );
});

test("loadConfig reports each invalid entry once", (t) => {
  makeAgentDir(t, {
    tiers: ["cheap", "deep"],
    defaultTier: "strong",
    providers: {},
    presets: {
      ok: { cheap: { provider: "a", model: "b" }, deep: { model: "b" }, strong: { provider: "a", model: "b" } },
      stringy: { cheap: "a/b", deep: { provider: "tier", model: "cheap" } },
      orphan: { extends: "missing" },
      proto: { extends: "__proto__" },
      loopA: { extends: "loopB" },
      loopB: { extends: "loopA" },
      self: { extends: "self" },
      tail: { extends: "loopA" },
      auto: { cheap: { provider: "a", model: "b" } },
      child: { extends: "auto" },
      effort: { cheap: { provider: "a", model: "b", effort: "huge" } },
    },
    providerPresets: { x: "orphan" },
  });
  const { config, errors } = loadConfig();
  assert.deepEqual(config.tiers, ["cheap", "deep"]);
  assert.equal(config.defaultTier, undefined);
  assert.deepEqual([...config.presets.keys()], ["ok", "stringy", "effort"]);
  assert.equal(config.providerPresets.size, 0);
  assert.deepEqual(errors, [
    `"providers" is no longer read: move its tables to "presets" and map providers in "providerPresets"`,
    `"defaultTier" "strong" is not one of the tiers`,
    `skipped presets.ok.deep: "provider" and "model" must be non-empty strings, for example "provider": "opencode-go", "model": "glm-5.4"`,
    `skipped presets.ok.strong: "strong" is not one of the tiers`,
    `skipped presets.stringy.cheap: the value must be an object with "provider", "model" and an optional "effort"`,
    `skipped presets.stringy.deep: "provider" must name a real provider, not "tier"`,
    `skipped preset "orphan": "extends" names no preset`,
    `skipped preset "proto": "extends" names no preset`,
    `skipped preset "loopB": "extends" forms a cycle`,
    `skipped preset "loopA": "extends" forms a cycle`,
    `skipped preset "self": "extends" forms a cycle`,
    `skipped preset "tail": its parent "loopA" is invalid`,
    `skipped preset "auto": the ID must be a name other than "auto"`,
    `skipped preset "child": its parent "auto" is invalid`,
    `skipped presets.effort.cheap: "effort" must be one of off, minimal, low, medium, high, xhigh, max`,
    `skipped providerPresets.x: "orphan" is not a valid preset`,
  ]);
});

test("loadConfig returns defaults for a missing file and reports invalid JSON", (t) => {
  const dir = makeAgentDir(t, "{");
  assert.match(loadConfig().errors[0], /invalid JSON/);
  process.env.PI_CODING_AGENT_DIR = join(dir, "missing");
  const missing = loadConfig();
  assert.deepEqual(missing.errors, []);
  assert.deepEqual(missing.config.tiers, ["fast", "balanced", "strong"]);
});

test("selectPreset prefers the applied preset, then the provider, then default", (t) => {
  makeAgentDir(t, CONFIG);
  const { config } = loadConfig();
  assert.equal(selectPreset(config, "claude-glm", "openai-codex").id, "claude-glm");
  assert.equal(selectPreset(config, undefined, "claude-code").id, "claude");
  assert.equal(selectPreset(config, undefined, "openai-codex").id, "glm");
  makeAgentDir(t, { presets: CONFIG.presets });
  assert.equal(selectPreset(loadConfig().config, undefined, "claude-code"), undefined);
});

test("routeTier routes each user request by the preset in effect", async (t) => {
  makeAgentDir(t, CONFIG);
  const { config } = loadConfig();
  assert.deepEqual(await routeTier(config, undefined, "fast", USER_REQUEST, makeContext("claude-code")), {
    model: { provider: "claude-code", id: "claude-haiku-5-5" },
    thinkingLevel: "low",
  });
  assert.deepEqual(await routeTier(config, "claude-glm", "balanced", USER_REQUEST, makeContext("claude-code")), {
    model: { provider: "opencode-go", id: "glm-5.4" },
    thinkingLevel: "high",
  });
  const glm = await routeTier(config, undefined, "balanced", USER_REQUEST, makeContext("openai-codex"));
  assert.equal(glm.thinkingLevel, "medium");

  const previous = { model: { provider: "x", id: "y" }, thinkingLevel: "high" };
  const nextUserTurn = await routeTier(
    config,
    undefined,
    "fast",
    { ...USER_REQUEST, previous },
    makeContext("claude-code"),
  );
  assert.equal(nextUserTurn.model.id, "claude-haiku-5-5");
});

test("routeTier keeps the previous model on continuations and retries", async (t) => {
  makeAgentDir(t, CONFIG);
  const { config } = loadConfig();
  const previous = { model: { provider: "x", id: "y" }, thinkingLevel: "high" };
  const failed = { model: { provider: "x", id: "z" }, thinkingLevel: "low", message: {} };
  const ctx = makeContext("claude-code");
  const continuation = { reason: "continuation", previous, messages: [] };
  assert.deepEqual(await routeTier(config, undefined, "fast", continuation, ctx), previous);
  const retry = { reason: "retry", previous, failed, messages: [] };
  assert.deepEqual(await routeTier(config, undefined, "fast", retry, ctx), {
    model: failed.model,
    thinkingLevel: "low",
  });
});

test("routeTier refreshes a provider whose model is not listed yet, and explains failures", async (t) => {
  makeAgentDir(t, CONFIG);
  const { config } = loadConfig();
  let refreshed = false;
  const ctx = makeContext("claude-code", (provider, id) => (refreshed ? { provider, id } : undefined));
  ctx.modelRegistry.refresh = async (options) => {
    assert.deepEqual(options, { providers: ["claude-code"] });
    refreshed = true;
  };
  assert.equal((await routeTier(config, undefined, "fast", USER_REQUEST, ctx)).model.id, "claude-haiku-5-5");

  const missing = makeContext("claude-code", () => undefined);
  await assert.rejects(routeTier(config, undefined, "fast", USER_REQUEST, missing), /not in the model catalog/);
});

test("routeTier falls back to the default preset, then to the orchestrator's model with a warning", async (t) => {
  makeAgentDir(t, {
    tiers: ["fast", "strong", "rare"],
    presets: {
      base: { fast: { provider: "a", model: "base-fast" } },
      child: { extends: "base" },
      fallback: { fast: { provider: "a", model: "default-fast" }, strong: { provider: "a", model: "default-strong" } },
    },
    providerPresets: { default: "fallback" },
  });
  const { config } = loadConfig();
  const notify = mock.fn();
  const ctx = { ...makeContext("claude-code"), ui: { notify } };
  const route = (tier) => routeTier(config, "child", tier, USER_REQUEST, ctx);

  assert.equal((await route("fast")).model.id, "base-fast");
  assert.equal((await route("strong")).model.id, "default-strong");
  assert.equal(notify.mock.callCount(), 0);

  assert.deepEqual(await route("rare"), { model: ctx.model, thinkingLevel: "medium" });
  assert.match(notify.mock.calls[0].arguments[0], /preset child, its parents and the default preset have no model/);

  const virtual = { ...ctx, model: { provider: "tier", id: "fast", api: "virtual" } };
  await assert.rejects(routeTier(config, "child", "rare", USER_REQUEST, virtual), /cannot stand in/);

  makeAgentDir(t, { presets: { p: { fast: { provider: "a", model: "b" } } } });
  const unmapped = loadConfig().config;
  const noPreset = await routeTier(unmapped, undefined, "fast", USER_REQUEST, ctx);
  assert.equal(noPreset.model, ctx.model);
  assert.match(notify.mock.calls.at(-1).arguments[0], /no preset applies to provider "claude-code"/);
});

test("session_start warns about tiers that no preset sets, also through extends and default", (t) => {
  const ext = startExtension(t, {
    tiers: ["fast", "strong", "rare"],
    presets: {
      base: { fast: { provider: "a", model: "b" } },
      child: { extends: "base", rare: { provider: "a", model: "c" } },
      fallback: { strong: { provider: "a", model: "d" } },
    },
    providerPresets: { default: "fallback" },
  });
  ext.handlers.get("session_start")({}, ext.ctx);
  const warnings = ext.notify.mock.calls
    .filter((call) => call.arguments[1] === "warning")
    .map((call) => call.arguments[0]);
  assert.deepEqual(warnings, [
    "pi-subagent-tiers: preset base has no model for rare in itself, its parents or the default preset, so these tiers run on the orchestrator's model",
    "pi-subagent-tiers: preset fallback has no model for fast, rare in itself, its parents or the default preset, so these tiers run on the orchestrator's model",
  ]);
});

test("the Agent hook sets the agent file's tier, then the default tier", async (t) => {
  const ext = startExtension(t, CONFIG, {
    "reviewer.md": "name: reviewer\ntier: strong",
    "pinned.md": "model: claude-code/claude-opus-5-5",
    "off.md": "name: off\ntier: strong\nenabled: false",
    "a.md": "name: Twin\ntier: fast",
    "b.md": "name: twin\ntier: strong",
    "blank.md": "name: '  '\ntier: fast",
    "bom.md": "\uFEFF---\ntier: fast\n---\nBody\n",
  });
  writeFileSync(join(ext.ctx.cwd, "agents", "bom.md"), "\uFEFF---\ntier: fast\n---\nBody\n");
  ext.handlers.get("session_start")({}, ext.ctx);
  const run = (input, toolName = "Agent") => {
    ext.handlers.get("tool_call")({ type: "tool_call", toolName, toolCallId: "1", input }, ext.ctx);
    return input.model;
  };
  assert.equal(run({ subagent_type: " reviewer " }), "tier/strong");
  assert.equal(run({ subagent_type: "REVIEWER" }), "tier/strong");
  assert.equal(run({ subagent_type: "blank" }), "tier/fast");
  assert.equal(run({ subagent_type: "bom" }), "tier/fast");
  assert.equal(run({ subagent_type: "general-purpose" }), "tier/balanced");
  assert.equal(run({ subagent_type: "off" }), "tier/balanced");
  assert.equal(run({ subagent_type: "TWIN" }), "tier/balanced");
  assert.equal(run({ subagent_type: "pinned" }), undefined);
  assert.equal(run({ subagent_type: "reviewer", model: "tier/fast" }), "tier/fast");
  assert.equal(run({ subagent_type: "reviewer", model: " " }), "tier/strong");
  assert.equal(run({ subagent_type: "reviewer" }, "bash"), undefined);
});

test("the Agent hook leaves calls alone when no preset applies", (t) => {
  const ext = startExtension(t, { presets: CONFIG.presets, defaultTier: "fast" });
  const input = { subagent_type: "general-purpose" };
  ext.handlers.get("tool_call")({ type: "tool_call", toolName: "Agent", toolCallId: "1", input }, ext.ctx);
  assert.equal(input.model, undefined);
});

test("session_start warns about an unknown tier in an agent file and config errors", (t) => {
  const ext = startExtension(t, { ...CONFIG, providers: {} }, { "typo.md": "name: typo\ntier: strnog" });
  ext.handlers.get("session_start")({}, ext.ctx);
  const messages = ext.notify.mock.calls.map((call) => call.arguments[0]).join("\n");
  assert.match(messages, /"providers" is no longer read/);
  assert.match(messages, /agent typo \(.*typo\.md\): tier "strnog" is not one of the tiers, so it uses balanced/);
});

test("only the first instance registers the tiers and the command, and it unregisters them on shutdown", (t) => {
  const root = startExtension(t, CONFIG);
  const child = startExtension(t, CONFIG);
  assert.deepEqual([...root.routers.keys()], ["fast", "balanced", "strong"]);
  assert.ok(root.commands.has("tiers"));
  assert.equal(child.routers.size, 0);
  assert.equal(child.commands.size, 0);
  assert.ok(child.handlers.has("tool_call"));

  root.shutdown();
  assert.deepEqual(root.unregistered, ["tier/fast", "tier/balanced", "tier/strong"]);
  assert.equal(startExtension(t, CONFIG).routers.size, 3);
});

test("/tiers applies a preset, stores it in the session and returns to auto", async (t) => {
  const ext = startExtension(t, CONFIG);
  const tiers = ext.commands.get("tiers");
  const route = () => ext.routers.get("balanced")(USER_REQUEST, ext.ctx);
  const lastNotice = () => ext.notify.mock.calls.at(-1).arguments[0];

  assert.deepEqual(
    tiers.getArgumentCompletions("cl").map((item) => item.value),
    ["claude", "claude-glm"],
  );
  assert.equal((await route()).model.id, "claude-sonnet-5-5");

  await tiers.handler("claude-glm", ext.ctx);
  assert.equal((await route()).model.id, "glm-5.4");
  assert.deepEqual(ext.entries.at(-1).data, { preset: "claude-glm" });
  assert.match(lastNotice(), /^Preset claude-glm \(applied\)\n {2}fast: claude-code\/claude-haiku-5-5 · low\n/);

  await tiers.handler("nope", ext.ctx);
  assert.match(lastNotice(), /Unknown preset "nope"/);
  assert.equal((await route()).model.id, "glm-5.4");

  await tiers.handler("auto", ext.ctx);
  assert.equal((await route()).model.id, "claude-sonnet-5-5");
  assert.match(lastNotice(), /^Preset claude \(default for claude-code\)/);
});

test("session_start and session_tree restore the applied preset from the branch", async (t) => {
  const ext = startExtension(t, CONFIG);
  const route = () => ext.routers.get("balanced")(USER_REQUEST, ext.ctx);
  ext.entries.push({ type: "custom", customType: "subagent-tiers-preset", data: { preset: "claude-glm" } });
  ext.handlers.get("session_start")({}, ext.ctx);
  assert.equal((await route()).model.id, "glm-5.4");

  ext.entries.push({ type: "custom", customType: "subagent-tiers-preset", data: { preset: "deleted" } });
  ext.handlers.get("session_tree")({}, ext.ctx);
  assert.equal((await route()).model.id, "claude-sonnet-5-5");
  assert.match(ext.notify.mock.calls.at(-1).arguments[0], /"deleted" of this session no longer exists/);
});

test("before_agent_start adds a note with the tiers of the preset in effect", async (t) => {
  const ext = startExtension(t, CONFIG);
  const run = (handlers, ctx, sections = { other: "x" }) => {
    handlers.get("before_agent_start")({ systemPromptOptions: { sections } }, ctx);
    return sections;
  };
  assert.equal(
    run(ext.handlers, ext.ctx)["subagent-tiers"],
    "Subagent model tiers: fast (claude-code/claude-haiku-5-5 · low), balanced (claude-code/claude-sonnet-5-5), " +
      "strong (claude-code/claude-opus-5-5 · high). " +
      'Pass model "tier/<name>" to Agent or workflow agent() to pick one by task difficulty. ' +
      "Without a model, a subagent uses its agent file's tier, else balanced.",
  );
  await ext.commands.get("tiers").handler("claude-glm", ext.ctx);
  assert.match(run(ext.handlers, ext.ctx)["subagent-tiers"], /balanced \(opencode-go\/glm-5\.4 · high\)/);
  ext.shutdown();

  const bare = startExtension(t, { presets: CONFIG.presets });
  assert.deepEqual(run(bare.handlers, bare.ctx, { "subagent-tiers": "stale", other: "x" }), { other: "x" });
});
