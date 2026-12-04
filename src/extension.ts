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
  AUTO,
  type Config,
  EFFORTS,
  findGaps,
  findTarget,
  formatTarget,
  loadConfig,
  selectPreset,
  TIER_PROVIDER,
} from "./config.ts";

const PRESET_ENTRY = "subagent-tiers-preset";
const PROMPT_SECTION = "subagent-tiers";
const OWNER_KEY = Symbol.for("pi-subagent-tiers:owner");

type Agent = { tier?: string; model?: string; enabled: boolean; path: string };
type Owner = { presetInEffect: () => ReturnType<typeof selectPreset> };

/**
 * Returns the model and effort for one request to `tier/<tier>` from the preset in effect, its
 * parents or the default preset. When none sets the tier, or no preset applies, the request runs on
 * the orchestrator's model and the user gets a warning. Tool follow-ups and retries stay on the
 * model that answered last, so that prompt caches and thinking signatures stay valid.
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
  const selected = selectPreset(config, applied, provider);
  const target = selected && findTarget(config, selected.id, tier);
  if (!target) {
    const orchestrator = ctx.model;
    const reason = selected
      ? `preset ${selected.id}, its parents and the default preset have no model for tier "${tier}"`
      : `no preset applies to provider "${provider}"`;
    if (!orchestrator || orchestrator.api === "virtual" || orchestrator.provider === TIER_PROVIDER) {
      throw new Error(`pi-subagent-tiers: ${reason}, and the orchestrator's model cannot stand in.`);
    }
    ctx.ui.notify(`pi-subagent-tiers: ${reason}, so the subagent uses the orchestrator's model`, "warning");
    return { model: orchestrator, thinkingLevel: request.thinkingLevel };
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
      `Preset "${selected?.id}" names ${formatTarget(target)} for tier "${tier}", which is not in the model catalog.`,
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
        tier: typeof frontmatter.tier === "string" ? frontmatter.tier : undefined,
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
 * Sets `model` on an `Agent` tool call that names none: `tier/<tier>` from the agent file's `tier:`,
 * else `tier/<defaultTier>`. Leaves the call alone when no preset is in effect or when the agent
 * file sets `model:`, which pi-subagents ranks above the call.
 */
function applyDefaultTier(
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
  const tier = agent?.tier !== undefined && config.tiers.includes(agent.tier) ? agent.tier : config.defaultTier;
  if (tier !== undefined) {
    input.model = `${TIER_PROVIDER}/${tier}`;
  }
}

/**
 * Registers the tiers as virtual models, the `/tiers` command and the hooks that give subagents a
 * tier and tell the orchestrator about the tiers. Reads `subagent-tiers.json` from Pi's agent
 * directory once, when the extension loads.
 */
export function registerExtension(pi: ExtensionAPI): void {
  const { config, errors } = loadConfig();
  const global = globalThis as { [OWNER_KEY]?: Owner };

  pi.on("tool_call", (event, ctx) => {
    if (isToolCallEventType<"Agent", { subagent_type?: string; model?: string }>("Agent", event)) {
      applyDefaultTier(event.input, config, global[OWNER_KEY], ctx.cwd);
    }
  });

  // Subagent sessions load this extension again in the same process and share the model runtime.
  // Only the first instance, in the orchestrator's session, registers the tiers and the command,
  // and holds the applied preset. The other instances read the preset through the shared owner.
  if (global[OWNER_KEY] !== undefined) {
    return;
  }
  let applied: string | undefined;
  let session: ExtensionContext | undefined;
  global[OWNER_KEY] = { presetInEffect: () => selectPreset(config, applied, session?.model?.provider) };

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
      const provider = ctx.model?.provider;
      const selected = selectPreset(config, applied, provider);
      if (!selected) {
        ctx.ui.notify(
          `No preset for provider "${provider}". Presets: ${[...config.presets.keys()].join(", ")}`,
          "info",
        );
        return;
      }
      const lines = config.tiers.map((tier) => {
        const target = findTarget(config, selected.id, tier);
        return `  ${tier}: ${target ? formatTarget(target) : "orchestrator's model (no preset sets this tier)"}`;
      });
      const source = applied === undefined ? `default for ${provider}` : "applied";
      ctx.ui.notify([`Preset ${selected.id} (${source})`, ...lines].join("\n"), "info");
    },
  });

  const restore = (ctx: ExtensionContext) => {
    const entry = ctx.sessionManager
      .getBranch()
      .findLast((item) => item.type === "custom" && item.customType === PRESET_ENTRY);
    const stored = entry?.type === "custom" ? (entry.data as { preset?: string } | undefined)?.preset : undefined;
    applied = stored !== undefined && config.presets.has(stored) ? stored : undefined;
    if (stored !== undefined && applied === undefined) {
      ctx.ui.notify(`pi-subagent-tiers: preset "${stored}" of this session no longer exists`, "warning");
    }
  };

  pi.on("session_start", (_event, ctx) => {
    session = ctx;
    restore(ctx);
    const problems = [...errors];
    for (const [name, agent] of loadAgents(ctx.cwd)) {
      if (agent.tier !== undefined && !config.tiers.includes(agent.tier)) {
        const fallback = config.defaultTier ? `, so it uses ${config.defaultTier}` : "";
        problems.push(`agent ${name} (${agent.path}): tier "${agent.tier}" is not one of the tiers${fallback}`);
      }
    }
    for (const problem of problems) {
      ctx.ui.notify(`pi-subagent-tiers: ${problem}`, "error");
    }
    for (const gap of findGaps(config)) {
      ctx.ui.notify(`pi-subagent-tiers: ${gap}`, "warning");
    }
    // Providers can still be discovering their models at startup, so the check waits for a refresh.
    // The session can end before the refresh does, and its context then throws: nothing is reported.
    const targets = [...config.presets].flatMap(([id, preset]) =>
      [...preset].map(([tier, target]) => ({ id, tier, target })),
    );
    void (async () => {
      try {
        await ctx.modelRegistry.refresh({ providers: [...new Set(targets.map(({ target }) => target.provider))] });
        for (const { id, tier, target } of targets) {
          if (!ctx.modelRegistry.find(target.provider, target.id)) {
            ctx.ui.notify(
              `pi-subagent-tiers: presets.${id}.${tier}: ${formatTarget(target)} is not in the model catalog`,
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
    if (!selected) {
      delete sections[PROMPT_SECTION];
      return;
    }
    const tiers = config.tiers.flatMap((tier) => {
      const target = findTarget(config, selected.id, tier);
      return target ? [`${tier} (${formatTarget(target)})`] : [];
    });
    const fallback = config.defaultTier
      ? ` Without a model, a subagent uses its agent file's tier, else ${config.defaultTier}.`
      : "";
    sections[PROMPT_SECTION] =
      `Subagent model tiers: ${tiers.join(", ")}. ` +
      `Pass model "tier/<name>" to Agent or workflow agent() to pick one by task difficulty.${fallback}`;
  });

  pi.on("session_shutdown", () => {
    // A tier that a reload removes would otherwise stay registered with this instance's stale context.
    for (const tier of config.tiers) {
      pi.unregisterVirtualModel(TIER_PROVIDER, tier);
    }
    delete global[OWNER_KEY];
  });
}
