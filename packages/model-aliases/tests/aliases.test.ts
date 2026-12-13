import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, type TestContext, test } from "node:test";
import type { Api, Model } from "@earendil-works/pi-ai";
import type {
  ExtensionAPI,
  ExtensionContext,
  ExtensionVirtualModel,
  ModelRouteRequest,
} from "@earendil-works/pi-coding-agent";
import { loadConfig, selectPreset } from "../src/config.ts";
import { registerExtension, routeAlias } from "../src/extension.ts";
import registerSubagent from "../src/subagent.ts";

const CONFIG = {
  defaultAlias: "balanced",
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

type Handler = (event?: unknown, ctx?: unknown) => unknown;
type TestCommand = {
  getArgumentCompletions: (prefix: string) => { value: string }[] | null;
  handler: (args: string, ctx: ExtensionContext) => Promise<void>;
};
type Previous = NonNullable<ModelRouteRequest["previous"]>;
type Failed = NonNullable<ModelRouteRequest["failed"]>;

function makeModel(provider: string, id: string, api = "test-api"): Model<Api> {
  return { provider, id, api } as unknown as Model<Api>;
}

const USER_REQUEST: ModelRouteRequest = {
  model: makeModel("alias", "balanced"),
  reason: "user",
  thinkingLevel: "medium",
  messages: [],
};

/** Points Pi's agent directory at a new temporary folder that holds `config` and the agent files. */
function makeAgentDir(t: TestContext, config: unknown, agents: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "pi-model-aliases-"));
  writeFileSync(join(dir, "model-aliases.json"), typeof config === "string" ? config : JSON.stringify(config));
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

function makeContext(
  provider: string,
  find: (provider: string, id: string) => unknown = (provider, id) => ({ provider, id }),
  extra: object = {},
): ExtensionContext {
  return {
    model: makeModel(provider, "orchestrator"),
    modelRegistry: { find, refresh: async () => {} },
    ...extra,
  } as unknown as ExtensionContext;
}

function emit(handlers: Map<string, Handler>, name: string, event: unknown, ctx: unknown) {
  const handler = handlers.get(name);
  assert.ok(handler, `no ${name} handler`);
  return handler(event, ctx);
}

function startExtension(
  t: TestContext,
  config: unknown,
  agents?: Record<string, string>,
  options: {
    trusted?: boolean;
    cwd?: string;
    model?: Model<Api>;
    defaultProvider?: string;
    tools?: string[];
  } = {},
) {
  const agentDir = makeAgentDir(t, config, agents);
  const cwd = options.cwd ?? agentDir;
  const handlers = new Map<string, Handler>();
  const commands = new Map<string, TestCommand>();
  const routers = new Map<string, ExtensionVirtualModel["route"]>();
  const entries: {
    type: string;
    customType?: string;
    data?: unknown;
    provider?: string;
    modelId?: string;
    message?: unknown;
  }[] = [];
  const unregistered: string[] = [];
  registerExtension({
    on: (name: string, handler: Handler) => handlers.set(name, handler),
    registerVirtualModel: (model: ExtensionVirtualModel) => routers.set(model.id, model.route),
    unregisterVirtualModel: (provider: string, id: string) => unregistered.push(`${provider}/${id}`),
    registerCommand: (name: string, command: unknown) => commands.set(name, command as TestCommand),
    appendEntry: (customType: string, data: unknown) => entries.push({ type: "custom", customType, data }),
    getSettings: () => ({ defaultProvider: options.defaultProvider }),
    getAllTools: () => (options.tools ?? []).map((name) => ({ name })),
  } as unknown as ExtensionAPI);
  const notify = mock.fn();
  const ctx = makeContext("claude-code", undefined, {
    ...(options.model ? { model: options.model } : {}),
    cwd,
    isProjectTrusted: () => options.trusted ?? true,
    ui: { notify },
    sessionManager: { getBranch: () => entries, getSessionId: () => "test-parent" },
  });
  const shutdown = () => handlers.get("session_shutdown")?.();
  t.after(shutdown);
  return { handlers, commands, routers, entries, unregistered, notify, ctx, shutdown };
}

test("loadConfig reads presets, resolves extends and maps providers", (t) => {
  makeAgentDir(t, CONFIG);
  const { config, warnings } = loadConfig();
  assert.deepEqual(warnings, []);
  assert.deepEqual(config.aliases, ["fast", "balanced", "strong"]);
  const claudeGlm = config.presets.get("claude-glm");
  assert.ok(claudeGlm);
  assert.deepEqual(claudeGlm.get("fast"), { provider: "claude-code", id: "claude-haiku-5-5", effort: "low" });
  assert.deepEqual(claudeGlm.get("balanced"), { provider: "opencode-go", id: "glm-5.4", effort: "high" });
  assert.equal(config.presets.get("claude")?.get("balanced")?.id, "claude-sonnet-5-5");
  assert.deepEqual(config.presets.get("glm")?.get("strong"), {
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
    aliases: ["cheap", "deep"],
    defaultAlias: "strong",
    providers: {},
    presets: {
      ok: { cheap: { provider: "a", model: "b" }, deep: { model: "b" }, strong: { provider: "a", model: "b" } },
      stringy: { cheap: "a/b", deep: { provider: "alias", model: "cheap" } },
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
  const { config, warnings } = loadConfig();
  assert.deepEqual(config.aliases, ["cheap", "deep"]);
  assert.equal(config.defaultAlias, undefined);
  assert.deepEqual([...config.presets.keys()], ["ok", "stringy", "effort"]);
  assert.equal(config.providerPresets.size, 0);
  assert.deepEqual(warnings, [
    `"providers" is no longer read: move its tables to "presets" and map providers in "providerPresets"`,
    `"defaultAlias" "strong" is not one of the aliases`,
    `skipped presets.ok.deep: "provider" and "model" must be non-empty strings, for example "provider": "opencode-go", "model": "glm-5.4"`,
    `skipped presets.ok.strong: "strong" is not one of the aliases`,
    `skipped presets.stringy.cheap: the value must be an object with "provider", "model" and an optional "effort"`,
    `skipped presets.stringy.deep: "provider" must name a real provider, not "alias"`,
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
  const [firstError] = loadConfig().warnings;
  assert.ok(firstError);
  assert.match(firstError, /invalid JSON/);
  process.env.PI_CODING_AGENT_DIR = join(dir, "missing");
  const missing = loadConfig();
  assert.deepEqual(missing.warnings, []);
  assert.deepEqual(missing.config.aliases, ["fast", "balanced", "strong"]);
});

test("selectPreset prefers the applied preset, then the provider, then default", (t) => {
  makeAgentDir(t, CONFIG);
  const { config } = loadConfig();
  assert.equal(selectPreset(config, "claude-glm", "openai-codex")?.id, "claude-glm");
  assert.equal(selectPreset(config, undefined, "claude-code")?.id, "claude");
  assert.equal(selectPreset(config, undefined, "openai-codex")?.id, "glm");
  makeAgentDir(t, { presets: CONFIG.presets });
  assert.equal(selectPreset(loadConfig().config, undefined, "claude-code"), undefined);
});

test("routeAlias routes each user request by the preset in effect", async (t) => {
  makeAgentDir(t, CONFIG);
  const { config } = loadConfig();
  assert.deepEqual(await routeAlias(config, undefined, "fast", USER_REQUEST, makeContext("claude-code")), {
    model: { provider: "claude-code", id: "claude-haiku-5-5" },
    thinkingLevel: "low",
  });
  assert.deepEqual(await routeAlias(config, "claude-glm", "balanced", USER_REQUEST, makeContext("claude-code")), {
    model: { provider: "opencode-go", id: "glm-5.4" },
    thinkingLevel: "high",
  });
  const glm = await routeAlias(config, undefined, "balanced", USER_REQUEST, makeContext("openai-codex"));
  assert.equal(glm.thinkingLevel, "medium");

  const previous: Previous = { model: makeModel("x", "y"), thinkingLevel: "high" };
  const nextUserTurn = await routeAlias(
    config,
    undefined,
    "fast",
    { ...USER_REQUEST, previous },
    makeContext("claude-code"),
  );
  assert.equal(nextUserTurn.model.id, "claude-haiku-5-5");
});

test("routeAlias keeps the previous model on continuations and retries", async (t) => {
  makeAgentDir(t, CONFIG);
  const { config } = loadConfig();
  const previous: Previous = { model: makeModel("x", "y"), thinkingLevel: "high" };
  const failed: Failed = {
    model: makeModel("x", "z"),
    thinkingLevel: "low",
    message: {} as Failed["message"],
  };
  const ctx = makeContext("claude-code");
  const continuation: ModelRouteRequest = { ...USER_REQUEST, reason: "continuation", previous };
  assert.deepEqual(await routeAlias(config, undefined, "fast", continuation, ctx), previous);
  const retry: ModelRouteRequest = { ...USER_REQUEST, reason: "retry", previous, failed };
  assert.deepEqual(await routeAlias(config, undefined, "fast", retry, ctx), {
    model: failed.model,
    thinkingLevel: "low",
  });
});

test("routeAlias refreshes a provider whose model is not listed yet, and explains failures", async (t) => {
  makeAgentDir(t, CONFIG);
  const { config } = loadConfig();
  let refreshed = false;
  const ctx = makeContext("claude-code", undefined, {
    modelRegistry: {
      find: (provider: string, id: string) => (refreshed ? { provider, id } : undefined),
      refresh: async (options: unknown) => {
        assert.deepEqual(options, { providers: ["claude-code"] });
        refreshed = true;
      },
    },
  });
  assert.equal((await routeAlias(config, undefined, "fast", USER_REQUEST, ctx)).model.id, "claude-haiku-5-5");

  const missing = makeContext("claude-code", () => undefined);
  await assert.rejects(routeAlias(config, undefined, "fast", USER_REQUEST, missing), /not in the model catalog/);
});

test("routeAlias falls back to the default preset, then to the orchestrator's model with a warning", async (t) => {
  makeAgentDir(t, {
    aliases: ["fast", "strong", "rare"],
    presets: {
      base: { fast: { provider: "a", model: "base-fast" } },
      child: { extends: "base" },
      fallback: { fast: { provider: "a", model: "default-fast" }, strong: { provider: "a", model: "default-strong" } },
    },
    providerPresets: { default: "fallback" },
  });
  const { config } = loadConfig();
  const notify = mock.fn();
  const ctx = makeContext("claude-code", undefined, { ui: { notify } });
  const route = (alias: string) => routeAlias(config, "child", alias, USER_REQUEST, ctx);

  assert.equal((await route("fast")).model.id, "base-fast");
  assert.equal((await route("strong")).model.id, "default-strong");
  assert.equal(notify.mock.callCount(), 0);

  assert.deepEqual(await route("rare"), { model: ctx.model, thinkingLevel: "medium" });
  assert.match(notify.mock.calls[0]?.arguments[0], /preset child, its parents and the default preset have no model/);

  const virtual = makeContext("claude-code", undefined, {
    ui: { notify },
    model: { provider: "alias", id: "fast", api: "virtual" },
  });
  await assert.rejects(routeAlias(config, "child", "rare", USER_REQUEST, virtual), /cannot stand in/);

  makeAgentDir(t, { presets: { p: { fast: { provider: "a", model: "b" } } } });
  const unmapped = loadConfig().config;
  const noPreset = await routeAlias(unmapped, undefined, "fast", USER_REQUEST, ctx);
  assert.equal(noPreset.model, ctx.model);
  assert.match(notify.mock.calls.at(-1)?.arguments[0], /no preset applies to provider "claude-code"/);
});

test("session_start warns about aliases that no preset sets, also through extends and default", (t) => {
  const ext = startExtension(t, {
    aliases: ["fast", "strong", "rare"],
    presets: {
      base: { fast: { provider: "a", model: "b" } },
      child: { extends: "base", rare: { provider: "a", model: "c" } },
      fallback: { strong: { provider: "a", model: "d" } },
    },
    providerPresets: { default: "fallback" },
  });
  emit(ext.handlers, "session_start", {}, ext.ctx);
  const warnings = ext.notify.mock.calls
    .filter((call) => call.arguments[1] === "warning")
    .map((call) => call.arguments[0]);
  assert.deepEqual(warnings, [
    "pi-model-aliases: preset base has no model for rare in itself, its parents or the default preset, so these aliases run on the session's model",
    "pi-model-aliases: preset fallback has no model for fast, rare in itself, its parents or the default preset, so these aliases run on the session's model",
  ]);
});

test("the Agent hook sets the agent file's alias, then the default alias", async (t) => {
  const ext = startExtension(t, CONFIG, {
    "reviewer.md": "name: reviewer\nalias: strong",
    "pinned.md": "model: claude-code/claude-opus-5-5",
    "off.md": "name: off\nalias: strong\nenabled: false",
    "a.md": "name: Twin\nalias: fast",
    "b.md": "name: twin\nalias: strong",
    "blank.md": "name: '  '\nalias: fast",
    "bom.md": "\uFEFF---\nalias: fast\n---\nBody\n",
  });
  writeFileSync(join(ext.ctx.cwd, "agents", "bom.md"), "\uFEFF---\nalias: fast\n---\nBody\n");
  emit(ext.handlers, "session_start", {}, ext.ctx);
  const run = (input: { subagent_type: string; model?: string }, toolName = "Agent") => {
    emit(ext.handlers, "tool_call", { type: "tool_call", toolName, toolCallId: "1", input }, ext.ctx);
    return input.model;
  };
  assert.equal(run({ subagent_type: " reviewer " }), "alias/strong");
  assert.equal(run({ subagent_type: "REVIEWER" }), "alias/strong");
  assert.equal(run({ subagent_type: "blank" }), "alias/fast");
  assert.equal(run({ subagent_type: "bom" }), "alias/fast");
  assert.equal(run({ subagent_type: "general-purpose" }), "alias/balanced");
  assert.equal(run({ subagent_type: "off" }), "alias/balanced");
  assert.equal(run({ subagent_type: "TWIN" }), "alias/balanced");
  assert.equal(run({ subagent_type: "pinned" }), undefined);
  assert.equal(run({ subagent_type: "reviewer", model: "alias/fast" }), "alias/fast");
  assert.equal(run({ subagent_type: "reviewer", model: " " }), "alias/strong");
  assert.equal(run({ subagent_type: "reviewer" }, "bash"), undefined);
});

test("pi-subagents keeps its own model selection and agent nicknames", async (t) => {
  const ext = startExtension(
    t,
    CONFIG,
    {
      "check.md": "alias: audit\nmodel: alias/strong",
      "search.md": "alias: fast",
      "peer.md": "model: inherit",
    },
    { tools: ["subagent"] },
  );
  emit(ext.handlers, "session_start", {}, ext.ctx);
  assert.equal(ext.notify.mock.callCount(), 0);
  for (const model of [undefined, "alias/strong", "vendor/model", "inherit"]) {
    const input = { agent: "search", model };
    emit(ext.handlers, "tool_call", { type: "tool_call", toolName: "subagent", input }, ext.ctx);
    assert.deepEqual(input, { agent: "search", model });
  }
  const command = ext.commands.get("model-aliases");
  assert.ok(command);
  await command.handler("explain check", ext.ctx);
  assert.match(
    ext.notify.mock.calls.at(-1)?.arguments[0],
    /Alias: strong\nPreset: claude\nTarget: claude-code\/claude-opus/,
  );
  await command.handler("explain search", ext.ctx);
  assert.match(ext.notify.mock.calls.at(-1)?.arguments[0], /No model override/);
  await command.handler("explain peer", ext.ctx);
  assert.match(ext.notify.mock.calls.at(-1)?.arguments[0], /Inherits the parent model/);
});

function childRegistry() {
  const routers = new Map<string, ExtensionVirtualModel["route"]>();
  const handlers = new Map<string, Handler>();
  const pi = {
    on: (name: string, handler: Handler) => handlers.set(name, handler),
    registerVirtualModel: (model: ExtensionVirtualModel) => routers.set(model.id, model.route),
  } as unknown as ExtensionAPI;
  return { pi, routers, handlers };
}

async function childModel(
  { routers }: { routers: Map<string, ExtensionVirtualModel["route"]> },
  ctx = makeContext("alias"),
) {
  const route = routers.get("balanced");
  assert.ok(route);
  return (await route(USER_REQUEST, ctx)).model.id;
}

test("foreground children get the preset at launch without replacing the parent registry", async (t) => {
  const ext = startExtension(t, CONFIG, {}, { tools: ["subagent"] });
  emit(ext.handlers, "session_start", {}, ext.ctx);
  const first = childRegistry();
  registerSubagent(first.pi);
  await ext.commands.get("model-aliases")?.handler("use claude-glm", ext.ctx);
  const second = childRegistry();
  registerSubagent(second.pi);
  assert.equal(await childModel(first), "claude-sonnet-5-5");
  assert.equal(await childModel(second), "glm-5.4");
  assert.equal(await childModel(ext, ext.ctx), "glm-5.4");
});

test("detached runners inherit only their parent's preset and register in each child", async (t) => {
  const ext = startExtension(t, CONFIG, {}, { tools: ["subagents_enable"] });
  const key = "PI_MODEL_ALIASES_PRESET_test-parent";
  emit(ext.handlers, "session_start", {}, ext.ctx);
  assert.equal(process.env[key], "claude");
  await ext.commands.get("model-aliases")?.handler("use claude-glm", ext.ctx);
  const preset = process.env[key];
  assert.equal(preset, "claude-glm");
  await ext.commands.get("model-aliases")?.handler("use auto", ext.ctx);
  assert.equal(process.env[key], "claude");
  ext.shutdown();
  assert.equal(process.env[key], undefined);

  const env = process.env;
  try {
    process.env = { ...env, [key]: preset, PI_SUBAGENT_RUNNER_PID: String(process.pid) };
    for (const id of ["test-parent", "test-parent", "unrelated"]) {
      process.env.PI_SUBAGENT_PARENT_SESSION = id;
      const child = childRegistry();
      registerExtension(child.pi);
      emit(child.handlers, "session_start", {}, ext.ctx);
      assert.equal(await childModel(child), id === "test-parent" ? "glm-5.4" : "glm-5.3");
    }
    process.env[key] = "unknown";
    process.env.PI_SUBAGENT_PARENT_SESSION = "test-parent";
    const missing = childRegistry();
    registerExtension(missing.pi);
    await assert.rejects(childModel(missing), /parent preset "unknown" is missing/);
  } finally {
    process.env = env;
  }
});

test("a child without a shared registry reads project targets only after trust is established", async (t) => {
  const cwd = makeAgentDir(t, CONFIG);
  mkdirSync(join(cwd, ".pi"));
  writeFileSync(
    join(cwd, ".pi/model-aliases.json"),
    JSON.stringify({
      presets: { glm: { balanced: { provider: "other", model: "project" } } },
    }),
  );
  for (const trusted of [false, true]) {
    const child = childRegistry();
    registerSubagent(child.pi);
    assert.ok(child.routers.has("balanced"));
    emit(child.handlers, "session_start", {}, { cwd, isProjectTrusted: () => trusted });
    assert.equal(await childModel(child), trusted ? "project" : "glm-5.3");
  }
});

test("explain uses the agent's alias, pin or default and reports strict gaps", async (t) => {
  const ext = startExtension(
    t,
    { ...CONFIG, aliases: ["fast", "balanced", "strong", "rare"], onMissingAlias: "error" },
    {
      "reviewer.md": "alias: strong",
      "pinned.md": "model: vendor/model\nalias: fast",
    },
  );
  emit(ext.handlers, "session_start", {}, ext.ctx);
  assert.ok(ext.notify.mock.calls.some((c) => /model: vendor\/model overrides alias: fast/.test(c.arguments[0])));
  const run = async (args: string) => {
    await ext.commands.get("model-aliases")?.handler(args, ext.ctx);
    return String(ext.notify.mock.calls.at(-1)?.arguments[0]);
  };
  assert.match(
    await run("explain REVIEWER"),
    /reviewer\.md\nAlias: strong\nPreset: claude\nTarget: claude-code\/claude-opus-5-5 · high/,
  );
  assert.match(await run("explain pinned"), /Pinned model: vendor\/model/);
  assert.match(await run("explain built-in"), /balanced \(default\)/);
  assert.match(await run("show"), /rare: error/);
  assert.match(await run("list"), /rare=error/);
});

test("the Agent hook leaves calls alone when no preset applies", (t) => {
  const ext = startExtension(t, { presets: CONFIG.presets, defaultAlias: "fast" });
  const input: { subagent_type: string; model?: string } = { subagent_type: "general-purpose" };
  emit(ext.handlers, "tool_call", { type: "tool_call", toolName: "Agent", toolCallId: "1", input }, ext.ctx);
  assert.equal(input.model, undefined);
});

test("session_start warns about an unknown alias in an agent file and config errors", (t) => {
  const ext = startExtension(t, { ...CONFIG, providers: {} }, { "typo.md": "name: typo\nalias: strnog" });
  emit(ext.handlers, "session_start", {}, ext.ctx);
  const messages = ext.notify.mock.calls.map((call) => call.arguments[0]).join("\n");
  assert.match(messages, /"providers" is no longer read/);
  assert.match(messages, /agent typo \(.*typo\.md\): alias "strnog" is not one of the aliases, so it uses balanced/);
});

test("only the first instance registers the aliases and the command, and it unregisters them on shutdown", (t) => {
  const root = startExtension(t, CONFIG);
  const child = startExtension(t, CONFIG);
  assert.deepEqual([...root.routers.keys()], ["fast", "balanced", "strong"]);
  assert.ok(root.commands.has("model-aliases"));
  assert.equal(child.routers.size, 0);
  assert.equal(child.commands.size, 0);
  assert.ok(child.handlers.has("tool_call"));

  root.shutdown();
  assert.deepEqual(root.unregistered, ["alias/fast", "alias/balanced", "alias/strong"]);
  assert.equal(startExtension(t, CONFIG).routers.size, 3);
});

test("/model-aliases shows, lists, applies a preset, stores it in the session and returns to auto", async (t) => {
  const ext = startExtension(t, CONFIG);
  const cmd = ext.commands.get("model-aliases");
  assert.ok(cmd);
  const router = ext.routers.get("balanced");
  assert.ok(router);
  const route = async () => router(USER_REQUEST, ext.ctx);
  const lastNotice = () => ext.notify.mock.calls.at(-1)?.arguments[0];

  assert.deepEqual(
    cmd.getArgumentCompletions("")?.map((item) => item.value),
    ["show", "list", "use", "explain"],
  );
  assert.deepEqual(
    cmd.getArgumentCompletions("use cl")?.map((item) => item.value),
    ["use claude", "use claude-glm"],
  );
  assert.equal((await route()).model.id, "claude-sonnet-5-5");

  await cmd.handler("", ext.ctx);
  assert.match(lastNotice(), /^Preset claude \(default for claude-code\)/);

  await cmd.handler("list", ext.ctx);
  assert.match(lastNotice(), /^Presets:\n {2}claude \(active\): /);
  assert.match(lastNotice(), /\n {2}claude-glm: /);

  await cmd.handler("use claude-glm", ext.ctx);
  assert.equal((await route()).model.id, "glm-5.4");
  assert.deepEqual(ext.entries.at(-1)?.data, { preset: "claude-glm" });
  assert.match(lastNotice(), /^Preset claude-glm \(applied\)\n {2}fast: claude-code\/claude-haiku-5-5 · low\n/);

  await cmd.handler("use nope", ext.ctx);
  assert.match(lastNotice(), /Unknown preset "nope"/);
  assert.equal((await route()).model.id, "glm-5.4");

  await cmd.handler("use", ext.ctx);
  assert.match(lastNotice(), /Usage: \/model-aliases use <preset\|auto>/);

  await cmd.handler("bogus", ext.ctx);
  assert.match(lastNotice(), /Unknown subcommand "bogus"/);

  await cmd.handler("use auto", ext.ctx);
  assert.equal((await route()).model.id, "claude-sonnet-5-5");
  assert.match(lastNotice(), /^Preset claude \(default for claude-code\)/);
});

test("session_start and session_tree restore the applied preset from the branch", async (t) => {
  const ext = startExtension(t, CONFIG);
  const router = ext.routers.get("balanced");
  assert.ok(router);
  const route = async () => router(USER_REQUEST, ext.ctx);
  ext.entries.push({ type: "custom", customType: "model-aliases-preset", data: { preset: "claude-glm" } });
  emit(ext.handlers, "session_start", {}, ext.ctx);
  assert.equal((await route()).model.id, "glm-5.4");

  ext.entries.push({ type: "custom", customType: "model-aliases-preset", data: { preset: "deleted" } });
  emit(ext.handlers, "session_tree", {}, ext.ctx);
  assert.equal((await route()).model.id, "claude-sonnet-5-5");
  assert.match(ext.notify.mock.calls.at(-1)?.arguments[0], /"deleted" of this session no longer exists/);
});

test("before_agent_start adds a note with the aliases of the preset in effect", async (t) => {
  const ext = startExtension(t, CONFIG);
  const run = (
    handlers: Map<string, Handler>,
    ctx: ExtensionContext,
    sections: Record<string, string> = { other: "x" },
  ) => {
    emit(handlers, "before_agent_start", { systemPromptOptions: { sections } }, ctx);
    return sections;
  };
  assert.equal(
    run(ext.handlers, ext.ctx)["model-aliases"],
    "Model aliases: fast (claude-code/claude-haiku-5-5 · low), balanced (claude-code/claude-sonnet-5-5), " +
      "strong (claude-code/claude-opus-5-5 · high). " +
      'Pass model "alias/<name>" to Agent or workflow agent() to pick a subagent model. ' +
      "Without a model, a subagent uses its agent file's alias, else balanced.",
  );
  await ext.commands.get("model-aliases")?.handler("use claude-glm", ext.ctx);
  assert.match(String(run(ext.handlers, ext.ctx)["model-aliases"]), /balanced \(opencode-go\/glm-5\.4 · high\)/);
  ext.shutdown();

  const bare = startExtension(t, { presets: CONFIG.presets });
  assert.deepEqual(run(bare.handlers, bare.ctx, { "model-aliases": "stale", other: "x" }), { other: "x" });
});

test("loadConfig merges project overrides and warns on unknown keys", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-model-aliases-merge-"));
  const globalPath = join(dir, "global.json");
  const projectPath = join(dir, "project.json");
  writeFileSync(globalPath, JSON.stringify({ ...CONFIG, $schema: "https://example.com/s.json" }));
  writeFileSync(
    projectPath,
    JSON.stringify({
      defaultAlias: "strong",
      presets: { claude: { fast: { provider: "opencode-go", model: "glm-5.3-flash", extra: 1 } } },
      providerPresets: { "openai-codex": "glm" },
      unknownTop: true,
    }),
  );
  const { config, warnings } = loadConfig([globalPath, projectPath]);
  assert.equal(config.defaultAlias, "strong");
  assert.equal(config.presets.get("claude")?.get("fast")?.id, "glm-5.3-flash");
  assert.equal(config.presets.get("claude")?.get("strong")?.id, "claude-opus-5-5");
  assert.equal(config.providerPresets.get("openai-codex"), "glm");
  assert.equal(config.providerPresets.get("claude-code"), "claude");
  assert.equal(warnings.length, 2);
});

test("supports alias descriptions, prompt false/custom, onMissingAlias error and checkCatalogOnStart false", async (t) => {
  const ext = startExtension(t, {
    aliases: [{ name: "fast", description: "quick lookups" }, "strong"],
    defaultAlias: "fast",
    prompt: "Pick from: {aliases} (default: {defaultAlias})",
    onMissingAlias: "error",
    checkCatalogOnStart: false,
    presets: { p: { fast: { provider: "a", model: "b" } } },
    providerPresets: { "claude-code": "p" },
  });
  const sections: Record<string, string> = {};
  emit(ext.handlers, "before_agent_start", { systemPromptOptions: { sections } }, ext.ctx);
  assert.equal(sections["model-aliases"], "Pick from: fast (a/b — quick lookups) (default: fast)");

  const refresh = mock.fn(async () => {});
  const ctxWithRefresh = {
    ...ext.ctx,
    modelRegistry: { find: () => undefined, refresh },
  } as unknown as ExtensionContext;
  emit(ext.handlers, "session_start", {}, ctxWithRefresh);
  assert.equal(refresh.mock.callCount(), 0);

  const missingRouter = ext.routers.get("strong");
  assert.ok(missingRouter);
  await assert.rejects(async () => await missingRouter(USER_REQUEST, ext.ctx), /no model for alias "strong"/);
  ext.shutdown();

  const silent = startExtension(t, { ...CONFIG, prompt: false });
  const silentSections: Record<string, string> = { "model-aliases": "old" };
  emit(silent.handlers, "before_agent_start", { systemPromptOptions: { sections: silentSections } }, silent.ctx);
  assert.equal(silentSections["model-aliases"], undefined);
});

test("routeAlias resolves direct requests fresh and keeps previous model only for continuation and retry", async (t) => {
  makeAgentDir(t, CONFIG);
  const { config } = loadConfig();
  const ctx = makeContext("claude-code");
  const previous: Previous = { model: makeModel("antigravity", "gemini-4-carbon"), thinkingLevel: "high" };

  const direct = await routeAlias(config, undefined, "fast", { ...USER_REQUEST, reason: "direct", previous }, ctx);
  assert.equal(direct.model.id, "claude-haiku-5-5");
  assert.equal(direct.thinkingLevel, "low");

  const continuation = await routeAlias(
    config,
    undefined,
    "fast",
    { ...USER_REQUEST, reason: "continuation", previous },
    ctx,
  );
  assert.equal(continuation.model.id, "gemini-4-carbon");
  assert.equal(continuation.thinkingLevel, "high");

  const failed: Failed = {
    model: makeModel("opencode-go", "glm-5.4"),
    thinkingLevel: "medium",
    message: {} as Failed["message"],
  };
  const retry = await routeAlias(
    config,
    undefined,
    "fast",
    { ...USER_REQUEST, reason: "retry", previous, failed },
    ctx,
  );
  assert.equal(retry.model.id, "glm-5.4");
  assert.equal(retry.thinkingLevel, "medium");

  // A virtual session model with pi-virtual API cannot stand in as fallback.
  const virtualCtx = makeContext("alias", undefined, {
    model: makeModel("alias", "fast", "pi-virtual"),
    ui: { notify: mock.fn() },
  });
  await assert.rejects(
    async () =>
      await routeAlias({ ...config, providerPresets: new Map() }, undefined, "fast", USER_REQUEST, virtualCtx),
    /cannot stand in/,
  );
});

test("selecting alias/fast keeps the physical provider anchor across model switches, resume, and startup", async (t) => {
  const noDefault = {
    ...CONFIG,
    providerPresets: { "claude-code": "claude" },
  };
  const ext = startExtension(t, noDefault);
  emit(ext.handlers, "session_start", {}, ext.ctx);

  // Switching from claude-code to alias/fast keeps claude-code as the anchor.
  const aliasFast = makeModel("alias", "fast", "pi-virtual");
  emit(ext.handlers, "model_select", { model: aliasFast, previousModel: ext.ctx.model, source: "set" }, ext.ctx);
  const virtualCtx = { ...ext.ctx, model: aliasFast } as ExtensionContext;
  const router = ext.routers.get("fast");
  assert.ok(router);
  const routed = await router(USER_REQUEST, virtualCtx);
  assert.equal(routed.model.id, "claude-haiku-5-5");

  await ext.commands.get("model-aliases")?.handler("show", virtualCtx);
  assert.match(String(ext.notify.mock.calls.at(-1)?.arguments[0]), /^Preset claude \(default for claude-code\)/);

  // Reading or routing with another physical context must not overwrite the session's stored anchor.
  const otherCtx = { ...ext.ctx, model: makeModel("antigravity", "gemini-4-carbon") } as ExtensionContext;
  await ext.commands.get("model-aliases")?.handler("show", otherCtx);
  assert.equal((await router(USER_REQUEST, virtualCtx)).model.id, "claude-haiku-5-5");
  ext.shutdown();

  // Startup with --model alias/fast and no prior physical model uses settings.defaultProvider, else providerPresets.default.
  const fromSettings = startExtension(t, noDefault, undefined, {
    model: aliasFast,
    defaultProvider: "claude-code",
  });
  emit(fromSettings.handlers, "session_start", {}, fromSettings.ctx);
  const fromSettingsRouter = fromSettings.routers.get("fast");
  assert.ok(fromSettingsRouter);
  assert.equal((await fromSettingsRouter(USER_REQUEST, fromSettings.ctx)).model.id, "claude-haiku-5-5");
  fromSettings.shutdown();

  // Resuming a session on alias/fast reads the physical model_change anchor from the branch.
  const resumed = startExtension(t, noDefault, undefined, { model: aliasFast });
  resumed.entries.push(
    { type: "model_change", provider: "claude-code", modelId: "claude-opus-5-5" },
    { type: "model_change", provider: "alias", modelId: "fast" },
    {
      type: "message",
      message: { role: "assistant", provider: "opencode-go", model: "glm-5.4", stopReason: "stop" },
    },
  );
  emit(resumed.handlers, "session_start", {}, resumed.ctx);
  const resumedRouter = resumed.routers.get("fast");
  assert.ok(resumedRouter);
  assert.equal((await resumedRouter(USER_REQUEST, resumed.ctx)).model.id, "claude-haiku-5-5");
});

test("project model-aliases config and project agents apply only in trusted sessions", async (t) => {
  const projectDir = mkdtempSync(join(tmpdir(), "pi-model-aliases-proj-"));
  mkdirSync(join(projectDir, ".pi", "agents"), { recursive: true });
  writeFileSync(
    join(projectDir, ".pi", "model-aliases.json"),
    JSON.stringify({
      aliases: ["fast", "balanced", "strong", "custom"],
      presets: {
        claude: {
          fast: { provider: "opencode-go", model: "glm-5.3-flash" },
          custom: { provider: "opencode-go", model: "glm-5.4" },
        },
      },
    }),
  );
  writeFileSync(join(projectDir, ".pi", "agents", "helper.md"), "---\nname: helper\nalias: strong\n---\nBody\n");

  const untrusted = startExtension(t, CONFIG, undefined, { cwd: projectDir, trusted: false });
  emit(untrusted.handlers, "session_start", {}, untrusted.ctx);
  assert.equal(untrusted.routers.has("custom"), false);
  const untrustedFast = untrusted.routers.get("fast");
  assert.ok(untrustedFast);
  assert.equal((await untrustedFast(USER_REQUEST, untrusted.ctx)).model.id, "claude-haiku-5-5");
  const untrustedCall = {
    toolName: "Agent",
    input: { subagent_type: "helper" } as { subagent_type: string; model?: string },
  };
  emit(untrusted.handlers, "tool_call", untrustedCall, untrusted.ctx);
  assert.equal(untrustedCall.input.model, "alias/balanced");
  untrusted.shutdown();

  const trusted = startExtension(t, CONFIG, undefined, { cwd: projectDir, trusted: true });
  emit(trusted.handlers, "session_start", {}, trusted.ctx);
  assert.equal(trusted.routers.has("custom"), true);
  const trustedFast = trusted.routers.get("fast");
  assert.ok(trustedFast);
  assert.equal((await trustedFast(USER_REQUEST, trusted.ctx)).model.id, "glm-5.3-flash");
  const trustedCall = {
    toolName: "Agent",
    input: { subagent_type: "helper" } as { subagent_type: string; model?: string },
  };
  emit(trusted.handlers, "tool_call", trustedCall, trusted.ctx);
  assert.equal(trustedCall.input.model, "alias/strong");
});
