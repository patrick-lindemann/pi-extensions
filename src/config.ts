import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

export const EFFORTS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export const DEFAULT_TIERS = ["fast", "balanced", "strong"];
export const DEFAULT_PROVIDER = "default";
export const AUTO = "auto";

export type Effort = (typeof EFFORTS)[number];
export type Target = { provider: string; id: string; effort?: Effort };
export type Preset = Map<string, Target>;
export type Config = {
  tiers: string[];
  defaultTier?: string;
  presets: Map<string, Preset>;
  providerPresets: Map<string, string>;
};

const NAME = /^[a-z0-9][a-z0-9._-]*$/i;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Reads the tier config from a JSON file.
 *
 * The file holds `tiers` (optional list of tier names), `defaultTier` (optional), `presets` and
 * `providerPresets`. A preset maps each tier to `{ "model": "<provider>/<id>", "effort"?: "<level>" }`
 * and may name another preset in `extends` to copy its tiers first. `providerPresets` maps an
 * orchestrator provider, or `default`, to a preset ID.
 * A missing file yields the default tier names and no presets. Invalid entries are skipped and
 * reported in `errors`.
 *
 * @param path Path to the JSON file. Defaults to `subagent-tiers.json` in Pi's agent directory.
 */
export function loadConfig(path = join(getAgentDir(), "subagent-tiers.json")): { config: Config; errors: string[] } {
  const config: Config = { tiers: DEFAULT_TIERS, presets: new Map(), providerPresets: new Map() };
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
  if (data.providers !== undefined) {
    errors.push(`"providers" is no longer read: move its tables to "presets" and map providers in "providerPresets"`);
  }

  if (data.tiers !== undefined) {
    const tiers = Array.isArray(data.tiers) ? data.tiers : [];
    const valid = tiers.filter((tier): tier is string => typeof tier === "string" && NAME.test(tier));
    if (valid.length === 0 || valid.length !== tiers.length) {
      errors.push(`"tiers" must be a non-empty list of names made of letters, digits, ".", "-" and "_"`);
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

  const rawPresets = isObject(data.presets) ? data.presets : {};
  if (data.presets !== undefined && !isObject(data.presets)) {
    errors.push(`"presets" must be an object`);
  }
  for (const id of Object.keys(rawPresets)) {
    if (!NAME.test(id) || id === AUTO) {
      errors.push(`skipped preset ${JSON.stringify(id)}: the ID must be a name other than "${AUTO}"`);
      continue;
    }
    const preset = resolvePreset(id, rawPresets, config.tiers, errors, []);
    if (preset) {
      config.presets.set(id, preset);
    }
  }

  if (data.providerPresets !== undefined && !isObject(data.providerPresets)) {
    errors.push(`"providerPresets" must be an object`);
  }
  for (const [provider, id] of Object.entries(isObject(data.providerPresets) ? data.providerPresets : {})) {
    if (typeof id === "string" && config.presets.has(id)) {
      config.providerPresets.set(provider, id);
    } else {
      errors.push(`skipped providerPresets.${provider}: ${JSON.stringify(id)} is not a valid preset`);
    }
  }
  return { config, errors };
}

function resolvePreset(
  id: string,
  rawPresets: Record<string, unknown>,
  tiers: string[],
  errors: string[],
  chain: string[],
): Preset | undefined {
  const raw = rawPresets[id];
  if (!isObject(raw)) {
    errors.push(`skipped preset ${JSON.stringify(id)}: its value must be an object`);
    return undefined;
  }
  // Errors of a parent preset are reported when the parent itself loads, not again for each child.
  const report = chain.length === 0 ? errors : [];
  let preset: Preset = new Map();
  if (raw.extends !== undefined) {
    const parent = raw.extends;
    if (typeof parent !== "string" || !(parent in rawPresets)) {
      report.push(`skipped preset ${JSON.stringify(id)}: "extends" names no preset`);
      return undefined;
    }
    if (parent === id || chain.includes(parent)) {
      report.push(`skipped preset ${JSON.stringify(id)}: "extends" forms a cycle`);
      return undefined;
    }
    const base = resolvePreset(parent, rawPresets, tiers, [], [...chain, id]);
    if (!base) {
      report.push(`skipped preset ${JSON.stringify(id)}: its parent ${JSON.stringify(parent)} is invalid`);
      return undefined;
    }
    preset = new Map(base);
  }
  for (const [tier, entry] of Object.entries(raw)) {
    if (tier === "extends") {
      continue;
    }
    const where = `presets.${id}.${tier}`;
    if (!tiers.includes(tier)) {
      report.push(`skipped ${where}: ${JSON.stringify(tier)} is not one of the tiers`);
      continue;
    }
    const target = parseTarget(entry);
    if (typeof target === "string") {
      report.push(`skipped ${where}: ${target}`);
      continue;
    }
    preset.set(tier, target);
  }
  return preset;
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
 * Returns the ID of the preset in effect: the one applied in the session, else the preset mapped to
 * the orchestrator's provider, else the `default` mapping. Returns undefined when none applies.
 */
export function selectPreset(config: Config, applied: string | undefined, provider: string | undefined) {
  if (applied !== undefined && config.presets.has(applied)) {
    return applied;
  }
  return (
    (provider === undefined ? undefined : config.providerPresets.get(provider)) ??
    config.providerPresets.get(DEFAULT_PROVIDER)
  );
}
