import type { ExtensionAPI, ExtensionContext, ModelRouteRequest } from "@earendil-works/pi-coding-agent";
import { loadAgentTiers } from "./agents.ts";
import { type Config, EFFORTS, loadConfig, selectTarget } from "./config.ts";

export const TIER_PROVIDER = "tier";

const OWNER_KEY = Symbol.for("pi-subagent-tiers:owner");

type Options = { configPath?: string; agentDir?: string };
type AgentInput = { subagent_type?: unknown; model?: unknown };

/**
 * Returns the model and effort for one request to `tier/<tier>`. Tool follow-ups and retries stay on
 * the model that answered last, so that prompt caches and thinking signatures stay valid.
 */
export async function routeTier(config: Config, tier: string, request: ModelRouteRequest, ctx: ExtensionContext) {
  const sticky = request.reason === "user" ? undefined : (request.failed ?? request.previous);
  if (sticky) {
    return { model: sticky.model, thinkingLevel: sticky.thinkingLevel ?? request.thinkingLevel };
  }
  const provider = ctx.model?.provider;
  const target = selectTarget(config, provider, tier);
  if (!target) {
    throw new Error(
      `No model for tier "${tier}" with orchestrator provider "${provider}". ` +
        `Set providers.${provider}.${tier} or providers.default.${tier} in subagent-tiers.json.`,
    );
  }
  let model = ctx.modelRegistry.find(target.provider, target.id);
  if (!model) {
    // While a provider discovers its models, for example right after a subagent session starts, the
    // catalog can hold only the provider's built-in list. A refresh waits for the discovered list.
    await ctx.modelRegistry.refresh({ providers: [target.provider] });
    model = ctx.modelRegistry.find(target.provider, target.id);
  }
  if (!model) {
    throw new Error(`Tier "${tier}" names ${target.provider}/${target.id}, which is not in the model catalog.`);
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

export function registerExtension(pi: ExtensionAPI, options: Options = {}): void {
  const { config, errors } = loadConfig(options.configPath);
  const global = globalThis as { [OWNER_KEY]?: object };

  // Subagent sessions load this extension again in the same process and share the model runtime.
  // Only the first instance registers the tiers: its routing context reads the orchestrator's model.
  const token = {};
  const owner = global[OWNER_KEY] === undefined;
  if (owner) {
    global[OWNER_KEY] = token;
    for (const tier of config.tiers) {
      pi.registerVirtualModel({
        provider: TIER_PROVIDER,
        id: tier,
        name: `Tier ${tier}`,
        thinkingLevels: EFFORTS,
        route: (request, ctx) => routeTier(config, tier, request, ctx),
      });
    }
  }

  pi.on("session_start", (_event, ctx) => {
    if (!owner) {
      return;
    }
    const problems = [...errors];
    for (const [provider, table] of config.providers) {
      for (const [tier, target] of table) {
        if (!ctx.modelRegistry.find(target.provider, target.id)) {
          problems.push(`${provider}.${tier}: ${target.provider}/${target.id} is not in the model catalog`);
        }
      }
    }
    for (const problem of problems) {
      ctx.ui.notify(`pi-subagent-tiers: ${problem}`, "error");
    }
  });

  pi.on("session_shutdown", () => {
    if (global[OWNER_KEY] === token) {
      delete global[OWNER_KEY];
    }
  });

  pi.on("tool_call", (event, ctx) => {
    if (event.toolName === "Agent") {
      applyDefaultTier(event.input as AgentInput, config, ctx.cwd, options.agentDir);
    }
  });
}
