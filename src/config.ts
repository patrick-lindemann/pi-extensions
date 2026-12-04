import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

export const EFFORTS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export const DEFAULT_TIERS = ["fast", "balanced", "strong"];
export const DEFAULT_TABLE = "default";

export type Effort = (typeof EFFORTS)[number];
export type Target = { provider: string; id: string; effort?: Effort };
export type Config = {
  tiers: string[];
  defaultTier?: string;
  providers: Map<string, Map<string, Target>>;
};

const TIER_NAME = /^[a-z0-9][a-z0-9_-]*$/i;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Reads the tier config from a JSON file.
 *
 * The file holds `{ "tiers"?: string[], "defaultTier"?: string, "providers": { "<provider>": { "<tier>": { "model": "<provider>/<id>", "effort"?: "<level>" } } } }`.
 * The provider key `default` names the table for orchestrators whose provider has no table of its own.
 * A missing file yields the default tier names and no tables. Invalid entries are skipped and reported in `errors`.
 *
 * @param path Path to the JSON file. Defaults to `subagent-tiers.json` in Pi's agent directory.
 */
export function loadConfig(path = join(getAgentDir(), "subagent-tiers.json")): { config: Config; errors: string[] } {
  const config: Config = { tiers: DEFAULT_TIERS, providers: new Map() };
  const errors: string[] = [];
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      errors.push(`cannot read ${path}: ${(error as Error).message}`);
    }
    return { config, errors };
  }
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    errors.push(`invalid JSON in ${path}: ${(error as Error).message}`);
    return { config, errors };
  }
  if (!isObject(data)) {
    errors.push(`${path} must contain a JSON object`);
    return { config, errors };
  }

  if (data.tiers !== undefined) {
    const tiers = Array.isArray(data.tiers) ? data.tiers : [];
    const valid = tiers.filter((tier): tier is string => typeof tier === "string" && TIER_NAME.test(tier));
    if (valid.length === 0 || valid.length !== tiers.length) {
      errors.push(`"tiers" must be a non-empty list of names made of letters, digits, "-" and "_"`);
    }
    if (valid.length > 0) {
      config.tiers = [...new Set(valid)];
    }
  }

  if (data.defaultTier !== undefined) {
    if (typeof data.defaultTier === "string" && config.tiers.includes(data.defaultTier)) {
      config.defaultTier = data.defaultTier;
    } else {
      errors.push(`"defaultTier" ${JSON.stringify(data.defaultTier)} is not one of the tiers`);
    }
  }

  if (data.providers !== undefined && !isObject(data.providers)) {
    errors.push(`"providers" must be an object`);
    return { config, errors };
  }
  for (const [provider, table] of Object.entries(data.providers ?? {})) {
    if (!isObject(table)) {
      errors.push(`skipped provider ${JSON.stringify(provider)}: its value must be an object`);
      continue;
    }
    const targets = new Map<string, Target>();
    for (const [tier, entry] of Object.entries(table)) {
      const where = `${provider}.${tier}`;
      if (!config.tiers.includes(tier)) {
        errors.push(`skipped ${where}: ${JSON.stringify(tier)} is not one of the tiers`);
        continue;
      }
      const target = parseTarget(entry);
      if (typeof target === "string") {
        errors.push(`skipped ${where}: ${target}`);
        continue;
      }
      targets.set(tier, target);
    }
    config.providers.set(provider, targets);
  }
  return { config, errors };
}

function parseTarget(entry: unknown): Target | string {
  if (!isObject(entry)) {
    return `the value must be an object with "model" and an optional "effort"`;
  }
  const model = typeof entry.model === "string" ? entry.model : "";
  const slash = model.indexOf("/");
  if (slash <= 0 || slash === model.length - 1) {
    return `"model" must be "<provider>/<model id>"`;
  }
  const target: Target = { provider: model.slice(0, slash), id: model.slice(slash + 1) };
  if (entry.effort !== undefined) {
    if (!EFFORTS.includes(entry.effort as Effort)) {
      return `"effort" must be one of ${EFFORTS.join(", ")}`;
    }
    target.effort = entry.effort as Effort;
  }
  return target;
}

/**
 * Returns the target of `tier` for an orchestrator on `provider`: the provider's own table first,
 * then the `default` table. Returns undefined when neither table sets the tier.
 */
export function selectTarget(config: Config, provider: string | undefined, tier: string): Target | undefined {
  const own = provider === undefined ? undefined : config.providers.get(provider)?.get(tier);
  return own ?? config.providers.get(DEFAULT_TABLE)?.get(tier);
}
