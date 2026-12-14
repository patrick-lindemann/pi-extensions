import {
  type ExtensionAPI,
  type ExtensionContext,
  type ExtensionVirtualModel,
  isToolCallEventType,
  type ModelRouteRequest,
} from "@earendil-works/pi-coding-agent";
import { agentAlias, applyDefaultAlias, findAgent, loadAgents, type Owner } from "./agents.ts";
import {
  ALIAS_PROVIDER,
  AUTO,
  type Config,
  EFFORTS,
  findGaps,
  findTarget,
  formatTarget,
  loadConfig,
  resolveConfigPaths,
  selectPreset,
} from "./config.ts";

const PRESET_ENTRY = "model-aliases-preset";
const PROMPT_SECTION = "model-aliases";
const OWNER_KEY = Symbol.for("pi-model-aliases:owner");
const VIRTUAL_MODEL_API = "pi-virtual";

function isVirtualModel(model: { api?: string; provider?: string } | undefined): boolean {
  return model !== undefined && (model.api === VIRTUAL_MODEL_API || model.provider === ALIAS_PROVIDER);
}

/** Finds the latest physical provider recorded on the current branch before or beneath virtual selections. */
function findBranchAnchorProvider(ctx: ExtensionContext): string | undefined {
  const branch = ctx.sessionManager.getBranch();
  for (let index = branch.length - 1; index >= 0; index -= 1) {
    const entry = branch[index];
    if (entry.type === "model_change" && entry.provider !== ALIAS_PROVIDER) {
      const model = ctx.modelRegistry.find(entry.provider, entry.modelId);
      if (!model || !isVirtualModel(model)) {
        return entry.provider;
      }
    }
  }
  for (let index = branch.length - 1; index >= 0; index -= 1) {
    const entry = branch[index];
    if (
      entry.type === "message" &&
      entry.message.role === "assistant" &&
      entry.message.stopReason !== "error" &&
      entry.message.stopReason !== "aborted" &&
      !isVirtualModel(entry.message)
    ) {
      return entry.message.provider;
    }
  }
  return undefined;
}

/**
 * Returns the model and effort for one request to `alias/<alias>` from the preset in effect, its
 * parents or the default preset. When none sets the alias, or no preset applies, the request runs on
 * the session's model and the user gets a warning. Tool follow-ups (`continuation`) and retries
 * (`retry`) stay on the model that answered or failed last, so that prompt caches and thinking
 * signatures stay valid. User turns and `direct` requests always route fresh from the preset.
 */
export async function routeAlias(
  config: Config,
  applied: string | undefined,
  alias: string,
  request: ModelRouteRequest,
  ctx: ExtensionContext,
  anchorProvider?: string,
) {
  const sticky =
    request.reason === "retry"
      ? (request.failed ?? request.previous)
      : request.reason === "continuation"
        ? request.previous
        : undefined;
  if (sticky) {
    return { model: sticky.model, thinkingLevel: sticky.thinkingLevel ?? request.thinkingLevel };
  }
  const provider = ctx.model && !isVirtualModel(ctx.model) ? ctx.model.provider : anchorProvider;
  const selected = selectPreset(config, applied, provider);
  const target = selected && findTarget(config, selected.id, alias);
  if (!target) {
    const current = ctx.model;
    const reason = selected
      ? `preset ${selected.id}, its parents and the default preset have no model for alias "${alias}"`
      : provider
        ? `no preset applies to provider "${provider}"`
        : "no preset applies and no default preset is configured";
    if (config.onMissingAlias === "error") {
      throw new Error(`pi-model-aliases: ${reason}.`);
    }
    if (!current || isVirtualModel(current)) {
      throw new Error(`pi-model-aliases: ${reason}, and the session's model cannot stand in.`);
    }
    ctx.ui.notify(`pi-model-aliases: ${reason}, so the request uses the session's model`, "warning");
    return { model: current, thinkingLevel: request.thinkingLevel };
  }
  let model = ctx.modelRegistry.find(target.provider, target.id);
  if (!model) {
    // While a provider discovers its models, for example right after a subagent session starts, the
    // catalog can hold only the provider's built-in list. A refresh waits for the discovered list.
    await ctx.modelRegistry.refresh({ providers: [target.provider] });
    model = ctx.modelRegistry.find(target.provider, target.id);
  }
  if (!model) {
    throw new Error(
      `Preset "${selected?.id}" names ${formatTarget(target)} for alias "${alias}", which is not in the model catalog.`,
    );
  }
  return { model, thinkingLevel: target.effort ?? request.thinkingLevel };
}

function registerAlias(pi: ExtensionAPI, id: string, route: ExtensionVirtualModel["route"]): void {
  pi.registerVirtualModel({ provider: ALIAS_PROVIDER, id, name: `Alias ${id}`, thinkingLevels: EFFORTS, route });
}

// pi-subagents resolves the model in a child registry before session_start. A detached
// runner can host several children, so none of them should claim the orchestrator's slot.
export function registerSubagent(pi: ExtensionAPI): void {
  const parentId = process.env.PI_SUBAGENT_PARENT_SESSION;
  const parent = (globalThis as { [OWNER_KEY]?: Owner })[OWNER_KEY];
  const preset = parent ? parent.presetInEffect()?.id : parentId && process.env[`PI_MODEL_ALIASES_PRESET_${parentId}`];
  let config = parent?.getConfig() ?? loadConfig().config;
  if (!parent) {
    pi.on("session_start", (_event, ctx) => {
      config = loadConfig(resolveConfigPaths(undefined, ctx.cwd, ctx.isProjectTrusted())).config;
    });
  }
  for (const id of config.aliases) {
    registerAlias(pi, id, (request, ctx) => {
      if (!config.aliases.includes(id)) {
        throw new Error(`pi-model-aliases: alias "${id}" is not enabled in the child session.`);
      }
      if (preset && !config.presets.has(preset)) {
        throw new Error(`pi-model-aliases: parent preset "${preset}" is missing from the child configuration.`);
      }
      return routeAlias(config, preset, id, request, ctx);
    });
  }
}

/**
 * Registers the aliases as virtual models, the `/model-aliases` command and the hooks that give
 * subagents an alias and tell the main session about the aliases. Reads global `model-aliases.json`
 * at load time and merges project-local `.pi/model-aliases.json` on `session_start` only when the
 * project is trusted.
 */
export function registerExtension(pi: ExtensionAPI, paths?: string | readonly string[]): void {
  if (process.env.PI_SUBAGENT_RUNNER_PID === String(process.pid)) {
    registerSubagent(pi);
    return;
  }
  let { config, warnings } = loadConfig(resolveConfigPaths(paths));
  const global = globalThis as { [OWNER_KEY]?: Owner };

  pi.on("tool_call", (event, ctx) => {
    if (isToolCallEventType<"Agent", { subagent_type?: string; model?: string }>("Agent", event)) {
      applyDefaultAlias(event.input, global[OWNER_KEY], ctx.cwd, ctx.isProjectTrusted());
    }
  });

  // @tintinweb/pi-subagents shares the parent's registry. Registering again here would
  // replace the parent's routes with closures bound to a short-lived child.
  if (global[OWNER_KEY] !== undefined) {
    return;
  }
  let applied: string | undefined;
  let session: ExtensionContext | undefined;
  let anchorProvider: string | undefined;
  let childPresetKey: string | undefined;
  let usesAgentNicknames = false;
  const registeredAliases = new Set<string>();

  // Detached runners inherit the environment at launch and identify their parent by
  // session ID. Pass only the preset name. The child reads its own trusted config.
  function syncChildPreset(): void {
    if (!childPresetKey) {
      return;
    }
    const preset = selectPreset(config, applied, anchorProvider ?? resolveAnchorProvider())?.id;
    if (preset) {
      process.env[childPresetKey] = preset;
    } else {
      delete process.env[childPresetKey];
    }
  }

  // The anchor is the physical provider that picks the preset while an alias is the selected model.
  // It follows the session's physical model, else the last one seen or recorded on the branch, else
  // Pi's `defaultProvider` setting, which covers a fresh `--model alias/<name>` start.
  function resolveAnchorProvider(ctx: ExtensionContext | undefined = session): string | undefined {
    if (ctx?.model && !isVirtualModel(ctx.model)) {
      return ctx.model.provider;
    }
    const provider =
      anchorProvider ?? (ctx ? findBranchAnchorProvider(ctx) : undefined) ?? pi.getSettings().defaultProvider;
    return typeof provider === "string" && provider.trim() !== "" && provider !== ALIAS_PROVIDER
      ? provider.trim()
      : undefined;
  }

  function syncVirtualModels(aliases: readonly string[]): void {
    const wanted = new Set(aliases);
    for (const existing of [...registeredAliases]) {
      if (!wanted.has(existing)) {
        pi.unregisterVirtualModel(ALIAS_PROVIDER, existing);
        registeredAliases.delete(existing);
      }
    }
    for (const alias of aliases) {
      if (registeredAliases.has(alias)) {
        continue;
      }
      registerAlias(pi, alias, (request, ctx) =>
        routeAlias(config, applied, alias, request, ctx, resolveAnchorProvider(ctx)),
      );
      registeredAliases.add(alias);
    }
  }

  global[OWNER_KEY] = {
    getConfig: () => config,
    presetInEffect: () => selectPreset(config, applied, resolveAnchorProvider()),
  };

  syncVirtualModels(config.aliases);

  const SUBCOMMANDS = ["show", "list", "use", "explain"] as const;

  function describeTarget(preset: string, alias: string): string {
    const target = findTarget(config, preset, alias);
    if (target) {
      return formatTarget(target);
    }
    return config.onMissingAlias === "error" ? "error (unmapped alias)" : "session's model (no preset sets this alias)";
  }

  function explainAgent(ctx: ExtensionContext, name: string): void {
    if (!name) {
      ctx.ui.notify("Usage: /model-aliases explain <agent>", "warning");
      return;
    }
    const agent = findAgent(loadAgents(ctx.cwd, ctx.isProjectTrusted()), name);
    const lines = [`Agent: ${name}`, `Source: ${agent?.path ?? "no matching enabled agent file"}`];
    const preset = selectPreset(config, applied, resolveAnchorProvider(ctx));
    const modelAlias = agent?.model?.match(/^alias\/([^:]+)/)?.[1];
    const alias = modelAlias ?? (usesAgentNicknames ? undefined : agentAlias(agent, config));
    if (usesAgentNicknames && agent?.model === "inherit") {
      lines.push("Inherits the parent model.");
    } else if (agent?.model !== undefined && !modelAlias) {
      lines.push(`Pinned model: ${agent.model}. The model pin overrides aliases.`);
    } else if (!preset || !alias) {
      lines.push(!preset ? "No preset applies. No model override." : "No agent or default alias. No model override.");
    } else {
      lines.push(
        `Alias: ${alias}${modelAlias || agent?.alias === alias ? "" : " (default)"}`,
        `Preset: ${preset.id}`,
        `Target: ${describeTarget(preset.id, alias)}`,
        modelAlias
          ? "A subagent run can override this model."
          : "An explicit model in the Agent call takes precedence.",
      );
    }
    ctx.ui.notify(lines.join("\n"), "info");
  }

  function showActivePreset(ctx: ExtensionContext): void {
    const provider = resolveAnchorProvider(ctx);
    const selected = selectPreset(config, applied, provider);
    if (!selected) {
      const detail = provider ? `No preset for provider "${provider}".` : "No preset applies.";
      ctx.ui.notify(`${detail} Presets: ${[...config.presets.keys()].join(", ")}`, "info");
      return;
    }
    const lines = config.aliases.map((alias) => `  ${alias}: ${describeTarget(selected.id, alias)}`);
    const source =
      applied !== undefined
        ? "applied"
        : provider && config.providerPresets.has(provider)
          ? `default for ${provider}`
          : "default";
    ctx.ui.notify([`Preset ${selected.id} (${source})`, ...lines].join("\n"), "info");
  }

  function listPresets(ctx: ExtensionContext): void {
    if (config.presets.size === 0) {
      ctx.ui.notify("No presets configured.", "info");
      return;
    }
    const selected = selectPreset(config, applied, resolveAnchorProvider(ctx));
    const lines = [...config.presets.keys()].map((id) => {
      const marker = selected?.id === id ? " (active)" : "";
      const summary = config.aliases
        .map((alias) => {
          const target = findTarget(config, id, alias);
          return `${alias}=${target ? formatTarget(target) : config.onMissingAlias}`;
        })
        .join(", ");
      return `  ${id}${marker}: ${summary}`;
    });
    ctx.ui.notify(["Presets:", ...lines].join("\n"), "info");
  }

  pi.registerCommand("model-aliases", {
    description: "Inspect model aliases: /model-aliases [show | list | use <preset|auto> | explain <agent>]",
    getArgumentCompletions: (prefix) => {
      const trimmed = prefix.trimStart();
      if (!trimmed.includes(" ")) {
        const items = SUBCOMMANDS.filter((sub) => sub.startsWith(trimmed)).map((sub) => ({ value: sub, label: sub }));
        return items.length > 0 ? items : null;
      }
      const match = /^use\s+(\S*)$/.exec(trimmed);
      if (!match) {
        return null;
      }
      const query = match[1];
      const items = [AUTO, ...config.presets.keys()]
        .filter((id) => id.startsWith(query))
        .map((id) => ({ value: `use ${id}`, label: id }));
      return items.length > 0 ? items : null;
    },
    handler: async (args, ctx) => {
      const trimmed = args.trim();
      if (trimmed === "" || trimmed === "show") {
        showActivePreset(ctx);
        return;
      }
      if (trimmed === "list") {
        listPresets(ctx);
        return;
      }
      const [sub, ...rest] = trimmed.split(/\s+/);
      if (sub === "explain") {
        explainAgent(ctx, rest.join(" "));
        return;
      }
      if (sub === "use") {
        const id = rest.join(" ");
        if (!id) {
          ctx.ui.notify("Usage: /model-aliases use <preset|auto>", "error");
          return;
        }
        if (id !== AUTO && !config.presets.has(id)) {
          ctx.ui.notify(`Unknown preset "${id}". Presets: ${[...config.presets.keys()].join(", ")}`, "error");
          return;
        }
        applied = id === AUTO ? undefined : id;
        syncChildPreset();
        pi.appendEntry(PRESET_ENTRY, applied === undefined ? {} : { preset: applied });
        showActivePreset(ctx);
        return;
      }
      ctx.ui.notify(
        `Unknown subcommand "${sub}". Usage: /model-aliases [show | list | use <preset|auto> | explain <agent>]`,
        "error",
      );
    },
  });

  const restore = (ctx: ExtensionContext) => {
    const entry = ctx.sessionManager
      .getBranch()
      .findLast((item) => item.type === "custom" && item.customType === PRESET_ENTRY);
    const stored = entry?.type === "custom" ? (entry.data as { preset?: string } | undefined)?.preset : undefined;
    applied = stored !== undefined && config.presets.has(stored) ? stored : undefined;
    if (stored !== undefined && applied === undefined) {
      ctx.ui.notify(`pi-model-aliases: preset "${stored}" of this session no longer exists`, "warning");
    }
    anchorProvider = ctx.model && !isVirtualModel(ctx.model) ? ctx.model.provider : findBranchAnchorProvider(ctx);
    syncChildPreset();
  };

  pi.on("model_select", (event) => {
    if (event.model && !isVirtualModel(event.model)) {
      anchorProvider = event.model.provider;
    } else if (event.previousModel && !isVirtualModel(event.previousModel)) {
      anchorProvider = event.previousModel.provider;
    }
    syncChildPreset();
  });

  pi.on("session_start", (_event, ctx) => {
    session = ctx;
    const tools = pi.getAllTools();
    const hasSubagent = tools.some((tool) => tool.name === "subagent" || tool.name === "subagents_enable");
    // pi-subagents uses alias: for agent nicknames. Only the Agent tool uses it for models.
    usesAgentNicknames = hasSubagent && !tools.some((tool) => tool.name === "Agent");
    if (childPresetKey) {
      delete process.env[childPresetKey];
    }
    childPresetKey = hasSubagent ? `PI_MODEL_ALIASES_PRESET_${ctx.sessionManager.getSessionId()}` : undefined;
    const trusted = ctx.isProjectTrusted();
    if (paths === undefined) {
      const loaded = loadConfig(resolveConfigPaths(undefined, ctx.cwd, trusted));
      config = loaded.config;
      warnings = loaded.warnings;
      syncVirtualModels(config.aliases);
    }
    restore(ctx);
    const problems = [...warnings];
    for (const [name, agent] of usesAgentNicknames ? [] : loadAgents(ctx.cwd, trusted)) {
      if (!agent.enabled) {
        continue;
      }
      if (agent.alias !== undefined && agent.model !== undefined) {
        problems.push(`agent ${name} (${agent.path}): model: ${agent.model} overrides alias: ${agent.alias}`);
      } else if (agent.alias !== undefined && !config.aliases.includes(agent.alias)) {
        const fallback = config.defaultAlias ? `, so it uses ${config.defaultAlias}` : "";
        problems.push(`agent ${name} (${agent.path}): alias "${agent.alias}" is not one of the aliases${fallback}`);
      }
    }
    for (const problem of problems) {
      ctx.ui.notify(`pi-model-aliases: ${problem}`, "warning");
    }
    for (const gap of findGaps(config)) {
      ctx.ui.notify(`pi-model-aliases: ${gap}`, "warning");
    }
    if (!config.checkCatalogOnStart) {
      return;
    }
    // Providers can still be discovering their models at startup, so the check waits for a refresh.
    // The session can end before the refresh does, and its context then throws: nothing is reported.
    const targets = [...config.presets].flatMap(([id, preset]) =>
      [...preset].map(([alias, target]) => ({ id, alias, target })),
    );
    void (async () => {
      try {
        await ctx.modelRegistry.refresh({ providers: [...new Set(targets.map(({ target }) => target.provider))] });
        for (const { id, alias, target } of targets) {
          if (!ctx.modelRegistry.find(target.provider, target.id)) {
            ctx.ui.notify(
              `pi-model-aliases: presets.${id}.${alias}: ${formatTarget(target)} is not in the model catalog`,
              "warning",
            );
          }
        }
      } catch {}
    })();
  });

  pi.on("session_tree", (_event, ctx) => restore(ctx));

  pi.on("before_agent_start", (event, ctx) => {
    const sections = event.systemPromptOptions.sections;
    const selected = selectPreset(config, applied, resolveAnchorProvider(ctx));
    if (!selected || config.prompt === false) {
      delete sections[PROMPT_SECTION];
      return;
    }
    const aliases = config.aliases.flatMap((alias) => {
      const target = findTarget(config, selected.id, alias);
      if (!target) {
        return [];
      }
      const description = config.aliasDescriptions.get(alias);
      return [`${alias} (${formatTarget(target)}${description ? ` — ${description}` : ""})`];
    });
    if (typeof config.prompt === "string") {
      sections[PROMPT_SECTION] = config.prompt
        .replaceAll("{aliases}", aliases.join(", "))
        .replaceAll("{defaultAlias}", config.defaultAlias ?? "");
      return;
    }
    if (usesAgentNicknames) {
      sections[PROMPT_SECTION] =
        `Model aliases: ${aliases.join(", ")}. Use model "alias/<name>" for a subagent model override.`;
      return;
    }
    const fallback = config.defaultAlias
      ? ` Without a model, a subagent uses its agent file's alias, else ${config.defaultAlias}.`
      : "";
    sections[PROMPT_SECTION] =
      `Model aliases: ${aliases.join(", ")}. ` +
      `Pass model "alias/<name>" to Agent or workflow agent() to pick a subagent model.${fallback}`;
  });

  pi.on("session_shutdown", () => {
    // An alias that a reload removes would otherwise stay registered with this instance's stale context.
    for (const alias of registeredAliases) {
      pi.unregisterVirtualModel(ALIAS_PROVIDER, alias);
    }
    registeredAliases.clear();
    if (childPresetKey) {
      delete process.env[childPresetKey];
    }
    delete global[OWNER_KEY];
  });
}
