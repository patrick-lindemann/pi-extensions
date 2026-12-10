import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

export const ALIAS_PROVIDER = "alias";
export const EFFORTS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export const AUTO = "auto";

const DEFAULT_ALIASES = ["fast", "balanced", "strong"];
const DEFAULT_PROVIDER = "default";
const NAME = /^[a-z0-9][a-z0-9._-]*$/i;

export type Effort = (typeof EFFORTS)[number];
export type Target = { provider: string; id: string; effort?: Effort };
export type Preset = Map<string, Target>;
export type Config = {
  aliases: string[];
  defaultAlias?: string;
  presets: Map<string, Preset>;
  providerPresets: Map<string, string>;
};

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Reads `model-aliases.json` from Pi's agent directory.
 *
 * The file holds `aliases` (optional list of alias names), `defaultAlias` (optional), `presets` and
 * `providerPresets`. A preset maps each alias to `{ "provider": "<provider>", "model": "<model id>", "effort"?: "<level>" }`
 * and may name another preset in `extends` to copy its aliases first. `providerPresets` maps an
 * session provider, or `default`, to a preset ID.
 * A missing file yields the default alias names and no presets. Invalid entries are skipped and
 * reported in `errors`. Aliases without a model are reported by `findGaps`.
 */
export function loadConfig(): { config: Config; errors: string[] } {
  const path = join(getAgentDir(), "model-aliases.json");
  const config: Config = { aliases: DEFAULT_ALIASES, presets: new Map(), providerPresets: new Map() };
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

  if (data.aliases !== undefined) {
    const aliases = Array.isArray(data.aliases) ? data.aliases : [];
    const valid = aliases.filter((alias): alias is string => typeof alias === "string" && NAME.test(alias));
    if (valid.length === 0 || valid.length !== aliases.length) {
      errors.push(`"aliases" must be a non-empty list of names made of letters, digits, ".", "-" and "_"`);
    }
    if (valid.length > 0) {
      config.aliases = [...new Set(valid)];
    }
  }

  if (data.defaultAlias !== undefined) {
    if (typeof data.defaultAlias === "string" && config.aliases.includes(data.defaultAlias)) {
      config.defaultAlias = data.defaultAlias;
    } else {
      errors.push(`"defaultAlias" ${JSON.stringify(data.defaultAlias)} is not one of the aliases`);
    }
  }

  if (data.presets !== undefined && !isObject(data.presets)) {
    errors.push(`"presets" must be an object`);
  }
  const rawPresets = isObject(data.presets) ? data.presets : {};
  const invalid = new Set<string>();
  const resolving = new Set<string>();
  const cyclic = new Set<string>();

  // Each preset is resolved once, parents first, so that each error is reported once.
  const resolve = (id: string): Preset | undefined => {
    if (config.presets.has(id) || invalid.has(id)) {
      return config.presets.get(id);
    }
    const skip = (reason: string) => {
      errors.push(`skipped preset ${JSON.stringify(id)}: ${reason}`);
      invalid.add(id);
      return undefined;
    };
    const raw = rawPresets[id];
    if (!NAME.test(id) || id === AUTO) {
      return skip(`the ID must be a name other than "${AUTO}"`);
    }
    if (!isObject(raw)) {
      return skip("its value must be an object");
    }
    let preset: Preset = new Map();
    if (raw.extends !== undefined) {
      const parent = raw.extends;
      if (typeof parent !== "string" || !Object.hasOwn(rawPresets, parent)) {
        return skip(`"extends" names no preset`);
      }
      if (parent === id || resolving.has(parent)) {
        const chain = [...resolving];
        for (const member of [...chain.slice(chain.indexOf(parent)), id]) {
          cyclic.add(member);
        }
        return skip(`"extends" forms a cycle`);
      }
      resolving.add(id);
      const base = resolve(parent);
      resolving.delete(id);
      if (!base) {
        return skip(cyclic.has(id) ? `"extends" forms a cycle` : `its parent ${JSON.stringify(parent)} is invalid`);
      }
      preset = new Map(base);
    }
    for (const [alias, entry] of Object.entries(raw)) {
      if (alias === "extends") {
        continue;
      }
      const where = `presets.${id}.${alias}`;
      if (!config.aliases.includes(alias)) {
        errors.push(`skipped ${where}: ${JSON.stringify(alias)} is not one of the aliases`);
        continue;
      }
      const target = parseTarget(entry);
      if (typeof target === "string") {
        errors.push(`skipped ${where}: ${target}`);
        continue;
      }
      preset.set(alias, target);
    }
    config.presets.set(id, preset);
    return preset;
  };
  for (const id of Object.keys(rawPresets)) {
    resolve(id);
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

function parseTarget(entry: unknown): Target | string {
  if (!isObject(entry)) {
    return `the value must be an object with "provider", "model" and an optional "effort"`;
  }
  const provider = typeof entry.provider === "string" ? entry.provider.trim() : "";
  const id = typeof entry.model === "string" ? entry.model.trim() : "";
  if (provider === "" || id === "") {
    return `"provider" and "model" must be non-empty strings, for example "provider": "opencode-go", "model": "glm-5.4"`;
  }
  if (provider === ALIAS_PROVIDER) {
    return `"provider" must name a real provider, not "${ALIAS_PROVIDER}"`;
  }
  const target: Target = { provider, id };
  if (entry.effort !== undefined) {
    if (!EFFORTS.includes(entry.effort as Effort)) {
      return `"effort" must be one of ${EFFORTS.join(", ")}`;
    }
    target.effort = entry.effort as Effort;
  }
  return target;
}

/**
 * Returns the preset in effect: the one applied in the session, else the preset mapped to the
 * session's provider, else the `default` mapping. Returns undefined when none applies.
 *
 * @param applied A preset ID that exists in `config.presets`, or undefined.
 */
export function selectPreset(
  config: Config,
  applied: string | undefined,
  provider: string | undefined,
): { id: string; preset: Preset } | undefined {
  const id =
    applied ??
    (provider === undefined ? undefined : config.providerPresets.get(provider)) ??
    config.providerPresets.get(DEFAULT_PROVIDER);
  const preset = id === undefined ? undefined : config.presets.get(id);
  return id === undefined || preset === undefined ? undefined : { id, preset };
}

/**
 * Returns the target of `alias` in the preset `presetId`, including aliases it inherits through
 * `extends`, else the target in the preset that `providerPresets.default` names. Returns
 * undefined when neither sets the alias: the request then runs on the session's model.
 */
export function findTarget(config: Config, presetId: string, alias: string): Target | undefined {
  const fallback = config.providerPresets.get(DEFAULT_PROVIDER);
  return (
    config.presets.get(presetId)?.get(alias) ??
    (fallback === undefined ? undefined : config.presets.get(fallback)?.get(alias))
  );
}

/** Lists each preset with the aliases that `findTarget` finds no model for. */
export function findGaps(config: Config): string[] {
  return [...config.presets.keys()].flatMap((id) => {
    const missing = config.aliases.filter((alias) => findTarget(config, id, alias) === undefined);
    return missing.length === 0
      ? []
      : [
          `preset ${id} has no model for ${missing.join(", ")} in itself, its parents or the default preset, ` +
            `so these aliases run on the session's model`,
        ];
  });
}

/** Returns `<provider>/<id>`, followed by ` · <effort>` when the target sets one. */
export function formatTarget(target: Target): string {
  return `${target.provider}/${target.id}${target.effort ? ` · ${target.effort}` : ""}`;
}
