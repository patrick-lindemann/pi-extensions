import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
  type ExtensionAPI,
  type ExtensionContext,
  getAgentDir,
  isToolCallEventType,
  type ModelRouteRequest,
  parseFrontmatter,
} from "@earendil-works/pi-coding-agent";
import {
  ALIAS_PROVIDER,
  AUTO,
  type Config,
  EFFORTS,
  findGaps,
  findTarget,
  formatTarget,
  loadConfig,
  selectPreset,
} from "./config.ts";

const PRESET_ENTRY = "model-aliases-preset";
const PROMPT_SECTION = "model-aliases";
const OWNER_KEY = Symbol.for("pi-model-aliases:owner");

type Agent = { alias?: string; model?: string; enabled: boolean; path: string };
type Owner = { presetInEffect: () => ReturnType<typeof selectPreset> };

/**
 * Returns the model and effort for one request to `alias/<alias>` from the preset in effect, its
 * parents or the default preset. When none sets the alias, or no preset applies, the request runs on
 * the session's model and the user gets a warning. Tool follow-ups and retries stay on the
 * model that answered last, so that prompt caches and thinking signatures stay valid.
 */
export async function routeAlias(
  config: Config,
  applied: string | undefined,
  alias: string,
  request: ModelRouteRequest,
  ctx: ExtensionContext,
) {
  const sticky = request.reason === "user" ? undefined : (request.failed ?? request.previous);
  if (sticky) {
    return { model: sticky.model, thinkingLevel: sticky.thinkingLevel ?? request.thinkingLevel };
  }
  const provider = ctx.model?.provider;
  const selected = selectPreset(config, applied, provider);
  const target = selected && findTarget(config, selected.id, alias);
  if (!target) {
    const current = ctx.model;
    const reason = selected
      ? `preset ${selected.id}, its parents and the default preset have no model for alias "${alias}"`
      : `no preset applies to provider "${provider}"`;
    if (config.onMissingAlias === "error") {
      throw new Error(`pi-model-aliases: ${reason}.`);
    }
    if (!current || current.api === "virtual" || current.provider === ALIAS_PROVIDER) {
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

/**
 * Reads the agent files that pi-subagents loads from directories, with its naming rules: the
 * frontmatter `name:`, else the file name, and no file whose name holds ":". A later folder
 * overrides an earlier one. Agents from Pi packages are not read.
 */
function loadAgents(cwd: string): Map<string, Agent> {
  const agents = new Map<string, Agent>();
  for (const dir of [join(getAgentDir(), "agents"), join(cwd, ".agents", "agents"), join(cwd, ".pi", "agents")]) {
    let files: string[];
    try {
      files = readdirSync(dir).filter((file) => file.endsWith(".md"));
    } catch {
      continue;
    }
    for (const file of files) {
      const path = join(dir, file);
      let frontmatter: Record<string, unknown>;
      try {
        const content = readFileSync(path, "utf8");
        frontmatter = parseFrontmatter<Record<string, unknown>>(content.replace(/^\uFEFF/, "")).frontmatter;
      } catch {
        continue;
      }
      const declared = typeof frontmatter.name === "string" ? frontmatter.name.trim() : "";
      const name = declared || basename(file, ".md");
      if (name.includes(":")) {
        continue;
      }
      agents.set(name, {
        alias: typeof frontmatter.alias === "string" ? frontmatter.alias : undefined,
        model: typeof frontmatter.model === "string" ? frontmatter.model : undefined,
        enabled: frontmatter.enabled !== false,
        path,
      });
    }
  }
  return agents;
}

/** Finds an enabled agent by exact name, else by a case-insensitive name that matches one agent only. */
function findAgent(agents: Map<string, Agent>, type: string): Agent | undefined {
  const matches = [...agents].filter(([name]) => name.toLowerCase() === type.toLowerCase());
  const agent = agents.get(type) ?? (matches.length === 1 ? matches[0][1] : undefined);
  return agent?.enabled ? agent : undefined;
}

/**
 * Sets `model` on an `Agent` tool call that names none: `alias/<alias>` from the agent file's `alias:`,
 * else `alias/<defaultAlias>`. Leaves the call alone when no preset is in effect or when the agent
 * file sets `model:`, which pi-subagents ranks above the call.
 */
function applyDefaultAlias(
  input: { subagent_type?: string; model?: string },
  config: Config,
  owner: Owner | undefined,
  cwd: string,
): void {
  if (input.model?.trim() || owner?.presetInEffect() === undefined) {
    return;
  }
  const agent = findAgent(loadAgents(cwd), input.subagent_type?.trim() ?? "");
  if (agent?.model !== undefined) {
    return;
  }
  const alias = agent?.alias !== undefined && config.aliases.includes(agent.alias) ? agent.alias : config.defaultAlias;
  if (alias !== undefined) {
    input.model = `${ALIAS_PROVIDER}/${alias}`;
  }
}

/**
 * Registers the aliases as virtual models, the `/model-aliases` command and the hooks that give
 * subagents an alias and tell the main session about the aliases. Reads `model-aliases.json` from
 * Pi's agent directory once, when the extension loads.
 */
export function registerExtension(pi: ExtensionAPI, paths?: string | readonly string[]): void {
  const { config, warnings } = loadConfig(paths);
  const global = globalThis as { [OWNER_KEY]?: Owner };

  pi.on("tool_call", (event, ctx) => {
    if (isToolCallEventType<"Agent", { subagent_type?: string; model?: string }>("Agent", event)) {
      applyDefaultAlias(event.input, config, global[OWNER_KEY], ctx.cwd);
    }
  });

  // Subagent sessions load this extension again in the same process and share the model runtime.
  // Only the first instance, in the orchestrator's session, registers the aliases and the command,
  // and holds the applied preset. The other instances read the preset through the shared owner.
  if (global[OWNER_KEY] !== undefined) {
    return;
  }
  let applied: string | undefined;
  let session: ExtensionContext | undefined;
  global[OWNER_KEY] = { presetInEffect: () => selectPreset(config, applied, session?.model?.provider) };

  for (const alias of config.aliases) {
    pi.registerVirtualModel({
      provider: ALIAS_PROVIDER,
      id: alias,
      name: `Alias ${alias}`,
      thinkingLevels: EFFORTS,
      route: (request, ctx) => routeAlias(config, applied, alias, request, ctx),
    });
  }

  const SUBCOMMANDS = ["show", "list", "use"] as const;

  function showActivePreset(ctx: ExtensionContext): void {
    const provider = ctx.model?.provider;
    const selected = selectPreset(config, applied, provider);
    if (!selected) {
      ctx.ui.notify(`No preset for provider "${provider}". Presets: ${[...config.presets.keys()].join(", ")}`, "info");
      return;
    }
    const lines = config.aliases.map((alias) => {
      const target = findTarget(config, selected.id, alias);
      return `  ${alias}: ${target ? formatTarget(target) : "session's model (no preset sets this alias)"}`;
    });
    const source = applied === undefined ? `default for ${provider}` : "applied";
    ctx.ui.notify([`Preset ${selected.id} (${source})`, ...lines].join("\n"), "info");
  }

  function listPresets(ctx: ExtensionContext): void {
    if (config.presets.size === 0) {
      ctx.ui.notify("No presets configured.", "info");
      return;
    }
    const selected = selectPreset(config, applied, ctx.model?.provider);
    const lines = [...config.presets.keys()].map((id) => {
      const marker = selected?.id === id ? " (active)" : "";
      const summary = config.aliases
        .map((alias) => {
          const target = findTarget(config, id, alias);
          return `${alias}=${target ? formatTarget(target) : "session"}`;
        })
        .join(", ");
      return `  ${id}${marker}: ${summary}`;
    });
    ctx.ui.notify(["Presets:", ...lines].join("\n"), "info");
  }

  pi.registerCommand("model-aliases", {
    description: "Inspect or switch model alias presets: /model-aliases [show | list | use <preset|auto>]",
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
        pi.appendEntry(PRESET_ENTRY, applied === undefined ? {} : { preset: applied });
        showActivePreset(ctx);
        return;
      }
      ctx.ui.notify(`Unknown subcommand "${sub}". Usage: /model-aliases [show | list | use <preset|auto>]`, "error");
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
  };

  pi.on("session_start", (_event, ctx) => {
    session = ctx;
    restore(ctx);
    const problems = [...warnings];
    for (const [name, agent] of loadAgents(ctx.cwd)) {
      if (agent.alias !== undefined && !config.aliases.includes(agent.alias)) {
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
    const selected = selectPreset(config, applied, ctx.model?.provider);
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
    const fallback = config.defaultAlias
      ? ` Without a model, a subagent uses its agent file's alias, else ${config.defaultAlias}.`
      : "";
    sections[PROMPT_SECTION] =
      `Model aliases: ${aliases.join(", ")}. ` +
      `Pass model "alias/<name>" to Agent or workflow agent() to pick a subagent model.${fallback}`;
  });

  pi.on("session_shutdown", () => {
    // An alias that a reload removes would otherwise stay registered with this instance's stale context.
    for (const alias of config.aliases) {
      pi.unregisterVirtualModel(ALIAS_PROVIDER, alias);
    }
    delete global[OWNER_KEY];
  });
}
