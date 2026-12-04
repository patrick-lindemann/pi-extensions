import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import { loadConfig, selectTarget } from "../src/config.ts";
import { applyDefaultTier, registerExtension, routeTier } from "../src/extension.ts";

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
  providers: {
    "claude-code": {
      fast: { model: "claude-code/claude-haiku-5-5", effort: "low" },
      balanced: { model: "opencode-go/glm-5.4", effort: "high" },
    },
    default: {
      balanced: { model: "opencode-go/glm-5.3" },
      strong: { model: "openai-codex/gpt-6.2-sol", effort: "xhigh" },
    },
  },
};

function fakeContext(provider) {
  return {
    model: provider && { provider, id: "orchestrator" },
    modelRegistry: { find: (provider, id) => ({ provider, id }) },
  };
}

test("loadConfig reads tables and uses the default tier names", () => {
  const { config, errors } = loadConfig(writeConfig(CONFIG));
  assert.deepEqual(errors, []);
  assert.deepEqual(config.tiers, ["fast", "balanced", "strong"]);
  assert.equal(config.defaultTier, "balanced");
  assert.deepEqual(config.providers.get("claude-code").get("fast"), {
    provider: "claude-code",
    id: "claude-haiku-5-5",
    effort: "low",
  });
});

test("loadConfig accepts custom tiers and reports invalid entries", () => {
  const { config, errors } = loadConfig(
    writeConfig({
      tiers: ["cheap", "deep"],
      defaultTier: "strong",
      providers: {
        default: {
          cheap: { model: "a/b" },
          deep: { model: "no-slash" },
          strong: { model: "a/b" },
          bad: "a/b",
        },
      },
    }),
  );
  assert.deepEqual(config.tiers, ["cheap", "deep"]);
  assert.equal(config.defaultTier, undefined);
  assert.deepEqual([...config.providers.get("default").keys()], ["cheap"]);
  assert.equal(errors.length, 4);
});

test("loadConfig rejects an unknown effort and string entries", () => {
  const { errors } = loadConfig(
    writeConfig({ providers: { default: { fast: { model: "a/b", effort: "huge" }, strong: "a/b" } } }),
  );
  assert.match(errors[0], /"effort" must be one of/);
  assert.match(errors[1], /must be an object/);
});

test("loadConfig returns defaults for a missing file and reports invalid JSON", () => {
  const missing = loadConfig(join(tmpdir(), "pi-subagent-tiers-missing", "none.json"));
  assert.deepEqual(missing.errors, []);
  assert.deepEqual(missing.config.tiers, ["fast", "balanced", "strong"]);
  assert.match(loadConfig(writeConfig("{")).errors[0], /invalid JSON/);
});

test("selectTarget prefers the orchestrator's table and falls back to default", () => {
  const { config } = loadConfig(writeConfig(CONFIG));
  assert.equal(selectTarget(config, "claude-code", "balanced").id, "glm-5.4");
  assert.equal(selectTarget(config, "claude-code", "strong").id, "gpt-6.2-sol");
  assert.equal(selectTarget(config, "openai-codex", "balanced").id, "glm-5.3");
  assert.equal(selectTarget(config, "openai-codex", "fast"), undefined);
});

test("routeTier picks the target model and effort for a user request", async () => {
  const { config } = loadConfig(writeConfig(CONFIG));
  const request = { reason: "user", thinkingLevel: "medium", messages: [] };
  assert.deepEqual(await routeTier(config, "fast", request, fakeContext("claude-code")), {
    model: { provider: "claude-code", id: "claude-haiku-5-5" },
    thinkingLevel: "low",
  });
  assert.deepEqual(await routeTier(config, "balanced", request, fakeContext("openai-codex")), {
    model: { provider: "opencode-go", id: "glm-5.3" },
    thinkingLevel: "medium",
  });
});

test("routeTier keeps the previous model on continuations and retries", async () => {
  const { config } = loadConfig(writeConfig(CONFIG));
  const previous = { model: { provider: "x", id: "y" }, thinkingLevel: "high" };
  const failed = { model: { provider: "x", id: "z" }, thinkingLevel: "low", message: {} };
  const ctx = fakeContext("claude-code");
  assert.deepEqual(await routeTier(config, "fast", { reason: "continuation", previous, messages: [] }, ctx), previous);
  assert.deepEqual(await routeTier(config, "fast", { reason: "retry", previous, failed, messages: [] }, ctx), {
    model: failed.model,
    thinkingLevel: "low",
  });
});

test("routeTier explains a missing tier and an unknown model", async () => {
  const { config } = loadConfig(writeConfig(CONFIG));
  const request = { reason: "user", thinkingLevel: "medium", messages: [] };
  await assert.rejects(routeTier(config, "fast", request, fakeContext("openai-codex")), /providers\.default\.fast/);
  const refresh = mock.fn(async () => {});
  const ctx = { ...fakeContext("claude-code"), modelRegistry: { find: () => undefined, refresh } };
  await assert.rejects(routeTier(config, "fast", request, ctx), /not in the model catalog/);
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
  const route = await routeTier(
    config,
    "fast",
    { reason: "user", thinkingLevel: "medium", messages: [] },
    { model: { provider: "claude-code" }, modelRegistry },
  );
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

test("only the first instance registers the tiers and reports problems", () => {
  const path = writeConfig({ providers: { default: { fast: { model: "a/missing" } } } });
  const start = () => {
    const handlers = new Map();
    const registered = [];
    registerExtension(
      {
        on: (name, handler) => handlers.set(name, handler),
        registerVirtualModel: (model) => registered.push(model.id),
      },
      { configPath: path },
    );
    return { handlers, registered };
  };
  const root = start();
  const child = start();
  assert.deepEqual(root.registered, ["fast", "balanced", "strong"]);
  assert.deepEqual(child.registered, []);

  const notify = mock.fn();
  const ctx = { ui: { notify }, modelRegistry: { find: () => undefined } };
  child.handlers.get("session_start")({}, ctx);
  assert.equal(notify.mock.callCount(), 0);
  root.handlers.get("session_start")({}, ctx);
  assert.match(notify.mock.calls[0].arguments[0], /a\/missing is not in the model catalog/);

  root.handlers.get("session_shutdown")();
  assert.deepEqual(start().registered, ["fast", "balanced", "strong"]);
});
