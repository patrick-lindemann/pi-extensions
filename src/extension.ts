import type { ExtensionAPI, ExtensionContext, ModelRouteRequest } from "@earendil-works/pi-coding-agent";
import { loadAgentTiers } from "./agents.ts";
import { AUTO, type Config, EFFORTS, loadConfig, selectPreset } from "./config.ts";

export const TIER_PROVIDER = "tier";
export const PRESET_ENTRY = "subagent-tiers-preset";

const OWNER_KEY = Symbol.for("pi-subagent-tiers:owner");

type Options = { configPath?: string; agentDir?: string };
type AgentInput = { subagent_type?: unknown; model?: unknown };
type PresetEntry = { preset?: string };

/**
 * Returns the model and effort for one request to `tier/<tier>` from the preset in effect. Tool
 * follow-ups and retries stay on the model that answered last, so that prompt caches and thinking
 * signatures stay valid.
 */
export async function routeTier(
  config: Config,
  applied: string | undefined,
  tier: string,
  request: ModelRouteRequest,
  ctx: ExtensionContext,
) {
  const sticky = request.reason === "user" ? undefined : (request.failed ?? request.previous);
  if (sticky) {
    return { model: sticky.model, thinkingLevel: sticky.thinkingLevel ?? request.thinkingLevel };
  }
  const provider = ctx.model?.provider;
  const presetId = selectPreset(config, applied, provider);
  if (presetId === undefined) {
    throw new Error(
      `No tier preset for orchestrator provider "${provider}". ` +
        `Apply one with /tiers, or set providerPresets.${provider} or providerPresets.default in subagent-tiers.json.`,
    );
  }
  const target = config.presets.get(presetId)?.get(tier);
  if (!target) {
    throw new Error(`Preset "${presetId}" has no model for tier "${tier}".`);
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
      `Preset "${presetId}" names ${target.provider}/${target.id} for tier "${tier}", which is not in the model catalog.`,
    );
  }
  return { model, thinkingLevel: target.effort ?? request.thinkingLevel };
}

/**
 * Sets `model` on an `Agent` tool call that names none: `tier/<tier>` from the agent file's `tier:`,
 * else `tier/<defaultTier>`. An agent file with `model:` is left alone, because pi-subagents
 * gives that pin priority over the call.
 */
export function applyDefaultTier(input: AgentInput, config: Config, cwd: string, agentDir?: string): void {
  if (input.model !== undefined) {
    return;
  }
  const agents = loadAgentTiers(cwd, agentDir);
  const type = typeof input.subagent_type === "string" ? input.subagent_type : "";
  const agent =
    agents.get(type) ?? [...agents].find(([name]) => name.toLowerCase() === type.toLowerCase())?.[1] ?? undefined;
  if (agent?.model !== undefined) {
    return;
  }
  const tier = agent?.tier !== undefined && config.tiers.includes(agent.tier) ? agent.tier : config.defaultTier;
  if (tier !== undefined) {
    input.model = `${TIER_PROVIDER}/${tier}`;
  }
}

/** Returns the preset that the latest `/tiers` entry on the current branch applied, if any. */
export function readAppliedPreset(ctx: ExtensionContext): string | undefined {
  const entry = ctx.sessionManager
    .getBranch()
    .findLast((item) => item.type === "custom" && item.customType === PRESET_ENTRY);
  return entry?.type === "custom" ? (entry.data as PresetEntry | undefined)?.preset : undefined;
}

/** Describes the preset in effect and the model and effort of each tier. */
export function describePresets(config: Config, applied: string | undefined, provider: string | undefined): string {
  const presetId = selectPreset(config, applied, provider);
  if (presetId === undefined) {
    return `No preset for provider "${provider}". Presets: ${[...config.presets.keys()].join(", ") || "none"}.`;
  }
  const source = presetId === applied ? "applied" : `default for ${provider}`;
  const lines = [`Preset ${presetId} (${source})`];
  for (const tier of config.tiers) {
    const target = config.presets.get(presetId)?.get(tier);
    const model = target ? `${target.provider}/${target.id}${target.effort ? ` · ${target.effort}` : ""}` : "not set";
    lines.push(`  ${tier}: ${model}`);
  }
  return lines.join("\n");
}

/**
 * Returns the system prompt note that tells the orchestrator which tiers exist and which model each
 * tier uses now. Returns undefined when no preset applies.
 */
export function describeTiersForModel(
  config: Config,
  applied: string | undefined,
  provider: string | undefined,
): string | undefined {
  const preset = config.presets.get(selectPreset(config, applied, provider) ?? "");
  if (!preset) {
    return undefined;
  }
  const tiers = config.tiers
    .filter((tier) => preset.has(tier))
    .map((tier) => {
      const target = preset.get(tier);
      return `${tier} (${target?.id}${target?.effort ? `, ${target.effort}` : ""})`;
    });
  const fallback = config.defaultTier
    ? ` Without a model, a subagent uses its agent file's tier, else ${config.defaultTier}.`
    : "";
  return (
    `Subagent model tiers: ${tiers.join(", ")}. ` +
    `Pass model "tier/<name>" to Agent or workflow agent() to pick one by task difficulty.${fallback}`
  );
}

function checkConfig(config: Config, ctx: ExtensionContext): string[] {
  const problems: string[] = [];
  for (const [id, preset] of config.presets) {
    const missing = config.tiers.filter((tier) => !preset.has(tier));
    if (missing.length > 0) {
      problems.push(`preset ${id} sets no model for ${missing.join(", ")}`);
    }
    for (const [tier, target] of preset) {
      if (!ctx.modelRegistry.find(target.provider, target.id)) {
        problems.push(`presets.${id}.${tier}: ${target.provider}/${target.id} is not in the model catalog`);
      }
    }
  }
  return problems;
}

export function registerExtension(pi: ExtensionAPI, options: Options = {}): void {
  const { config, errors } = loadConfig(options.configPath);
  const global = globalThis as { [OWNER_KEY]?: object };

  pi.on("tool_call", (event, ctx) => {
    if (event.toolName === "Agent") {
      applyDefaultTier(event.input as AgentInput, config, ctx.cwd, options.agentDir);
    }
  });

  // Subagent sessions load this extension again in the same process and share the model runtime.
  // Only the first instance registers the tiers and the command: its routing context reads the
  // orchestrator's model, and its state holds the orchestrator's applied preset.
  if (global[OWNER_KEY] !== undefined) {
    return;
  }
  const token = {};
  global[OWNER_KEY] = token;
  let applied: string | undefined;

  for (const tier of config.tiers) {
    pi.registerVirtualModel({
      provider: TIER_PROVIDER,
      id: tier,
      name: `Tier ${tier}`,
      thinkingLevels: EFFORTS,
      route: (request, ctx) => routeTier(config, applied, tier, request, ctx),
    });
  }

  pi.registerCommand("tiers", {
    description: "Apply a subagent tier preset: /tiers <preset>, /tiers auto, or /tiers to show",
    getArgumentCompletions: (prefix) => {
      const items = [AUTO, ...config.presets.keys()]
        .filter((id) => id.startsWith(prefix.trim()))
        .map((id) => ({ value: id, label: id }));
      return items.length > 0 ? items : null;
    },
    handler: async (args, ctx) => {
      const id = args.trim();
      if (id !== "" && id !== AUTO && !config.presets.has(id)) {
        ctx.ui.notify(`Unknown preset "${id}". Presets: ${[...config.presets.keys()].join(", ")}`, "error");
        return;
      }
      if (id !== "") {
        applied = id === AUTO ? undefined : id;
        pi.appendEntry(PRESET_ENTRY, applied === undefined ? {} : { preset: applied });
      }
      ctx.ui.notify(describePresets(config, applied, ctx.model?.provider), "info");
    },
  });

  const restore = (ctx: ExtensionContext) => {
    const stored = readAppliedPreset(ctx);
    applied = stored !== undefined && config.presets.has(stored) ? stored : undefined;
    if (stored !== undefined && applied === undefined) {
      ctx.ui.notify(`pi-subagent-tiers: preset "${stored}" of this session no longer exists`, "warning");
    }
  };

  pi.on("session_start", (_event, ctx) => {
    restore(ctx);
    for (const error of errors) {
      ctx.ui.notify(`pi-subagent-tiers: ${error}`, "error");
    }
    // Providers can still be discovering their models at startup, so the check waits for a refresh.
    // The session can end before the refresh does, and its context then throws: nothing is reported.
    const providers = [...config.presets.values()].flatMap((preset) => [...preset.values()].map((t) => t.provider));
    void (async () => {
      try {
        await ctx.modelRegistry.refresh({ providers: [...new Set(providers)] });
        for (const problem of checkConfig(config, ctx)) {
          ctx.ui.notify(`pi-subagent-tiers: ${problem}`, "warning");
        }
      } catch {}
    })();
  });

  pi.on("session_tree", (_event, ctx) => restore(ctx));

  pi.on("before_agent_start", (event, ctx) => {
    const note = describeTiersForModel(config, applied, ctx.model?.provider);
    if (note === undefined) {
      delete event.systemPromptOptions.sections["subagent-tiers"];
    } else {
      event.systemPromptOptions.sections["subagent-tiers"] = note;
    }
  });

  pi.on("session_shutdown", () => {
    if (global[OWNER_KEY] === token) {
      delete global[OWNER_KEY];
    }
  });
}
