import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

export const ALIAS_PROVIDER = "alias";
export const EFFORTS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export const AUTO = "auto";

const DEFAULT_ALIASES = ["fast", "balanced", "strong"];
const DEFAULT_PROVIDER = "default";
const NAME = /^[a-z0-9][a-z0-9._-]*$/i;
const MISSING_BEHAVIORS = ["session", "error"] as const;
const KNOWN_TOP_KEYS = new Set([
  "$schema",
  "aliases",
  "defaultAlias",
  "prompt",
  "onMissingAlias",
  "checkCatalogOnStart",
  "presets",
  "providerPresets",
  "providers",
]);
const KNOWN_TARGET_KEYS = new Set(["provider", "model", "effort"]);
const KNOWN_ALIAS_OBJ_KEYS = new Set(["name", "description"]);

export type Effort = (typeof EFFORTS)[number];
export type MissingAliasBehavior = (typeof MISSING_BEHAVIORS)[number];
export type Target = { provider: string; id: string; effort?: Effort };
export type Preset = Map<string, Target>;
export type Config = {
  aliases: string[];
  aliasDescriptions: Map<string, string>;
  defaultAlias?: string;
  prompt: boolean | string;
  onMissingAlias: MissingAliasBehavior;
  checkCatalogOnStart: boolean;
  presets: Map<string, Preset>;
  providerPresets: Map<string, string>;
};

export const defaultConfig: Config = {
  aliases: DEFAULT_ALIASES,
  aliasDescriptions: new Map(),
  prompt: true,
  onMissingAlias: "session",
  checkCatalogOnStart: true,
  presets: new Map(),
  providerPresets: new Map(),
};

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Returns the ordered config file paths to read: global first, then project-local when trusted.
 * @param paths Explicit path(s) override, or undefined for Pi's default locations.
 * @param cwd Project directory for `.pi/model-aliases.json`.
 * @param trusted Whether the project is trusted to supply `.pi/model-aliases.json`.
 */
export function resolveConfigPaths(paths?: string | readonly string[], cwd?: string, trusted = false): string[] {
  if (paths !== undefined) {
    return typeof paths === "string" ? [paths] : [...paths];
  }
  const globalPath = join(getAgentDir(), "model-aliases.json");
  return trusted && cwd ? [globalPath, join(cwd, ".pi", "model-aliases.json")] : [globalPath];
}

function mergeRawConfigs(files: Record<string, unknown>[]): Record<string, unknown> {
  const merged: Record<string, unknown> = {};
  for (const data of files) {
    for (const [key, value] of Object.entries(data)) {
      if (key === "providerPresets" && isObject(merged.providerPresets) && isObject(value)) {
        merged.providerPresets = { ...merged.providerPresets, ...value };
      } else if (key === "presets" && isObject(merged.presets) && isObject(value)) {
        const nextPresets: Record<string, unknown> = { ...merged.presets };
        for (const [presetId, presetVal] of Object.entries(value)) {
          const prev = nextPresets[presetId];
          nextPresets[presetId] = isObject(prev) && isObject(presetVal) ? { ...prev, ...presetVal } : presetVal;
        }
        merged.presets = nextPresets;
      } else {
        merged[key] = value;
      }
    }
  }
  return merged;
}

/**
 * Reads `model-aliases.json` from one or more files and merges them in order.
 *
 * Defaults to Pi's global `<agent-dir>/model-aliases.json`. Project-local overrides are included
 * only when passed explicitly (for example via `resolveConfigPaths(undefined, cwd, true)`).
 * A missing file yields `defaultConfig`. Invalid entries and unknown keys are skipped and reported
 * in `warnings`. Aliases without a model are reported by `findGaps`.
 */
export function loadConfig(paths: string | readonly string[] = resolveConfigPaths()): {
  config: Config;
  warnings: string[];
} {
  const config: Config = {
    aliases: [...DEFAULT_ALIASES],
    aliasDescriptions: new Map(),
    prompt: true,
    onMissingAlias: "session",
    checkCatalogOnStart: true,
    presets: new Map(),
    providerPresets: new Map(),
  };
  const warnings: string[] = [];
  const fileList = typeof paths === "string" ? [paths] : paths;
  const loadedObjects: Record<string, unknown>[] = [];

  for (const path of fileList) {
    let raw: string;
    try {
      raw = readFileSync(path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        warnings.push(`cannot read ${path}: ${(error as Error).message}`);
      }
      continue;
    }
    let data: unknown;
    try {
      data = JSON.parse(raw);
    } catch (error) {
      warnings.push(`invalid JSON in ${path}: ${(error as Error).message}`);
      continue;
    }
    if (!isObject(data)) {
      warnings.push(`${path} must contain a JSON object`);
      continue;
    }
    for (const key of Object.keys(data)) {
      if (!KNOWN_TOP_KEYS.has(key)) {
        warnings.push(`unknown setting ${JSON.stringify(key)} in ${path}`);
      }
    }
    loadedObjects.push(data);
  }

  if (loadedObjects.length === 0) {
    return { config, warnings };
  }

  const data = mergeRawConfigs(loadedObjects);

  if (data.providers !== undefined) {
    warnings.push(`"providers" is no longer read: move its tables to "presets" and map providers in "providerPresets"`);
  }

  if (data.aliases !== undefined) {
    const rawList = Array.isArray(data.aliases) ? data.aliases : [];
    const valid: string[] = [];
    let hadInvalid = !Array.isArray(data.aliases);
    for (const item of rawList) {
      if (typeof item === "string" && NAME.test(item)) {
        valid.push(item);
      } else if (isObject(item) && typeof item.name === "string" && NAME.test(item.name)) {
        for (const key of Object.keys(item)) {
          if (!KNOWN_ALIAS_OBJ_KEYS.has(key)) {
            warnings.push(`unknown setting ${JSON.stringify(key)} in aliases.${item.name}`);
          }
        }
        valid.push(item.name);
        if (item.description !== undefined) {
          if (typeof item.description === "string" && item.description.trim() !== "") {
            config.aliasDescriptions.set(item.name, item.description.trim());
          } else {
            warnings.push(`aliases.${item.name}.description must be a non-empty string`);
          }
        }
      } else {
        hadInvalid = true;
      }
    }
    if (valid.length === 0 || hadInvalid) {
      warnings.push(
        `"aliases" must be a non-empty list of names (or { "name", "description" } objects) made of letters, digits, ".", "-" and "_"`,
      );
    }
    if (valid.length > 0) {
      config.aliases = [...new Set(valid)];
    }
  }

  if (data.defaultAlias !== undefined) {
    if (typeof data.defaultAlias === "string" && config.aliases.includes(data.defaultAlias)) {
      config.defaultAlias = data.defaultAlias;
    } else {
      warnings.push(`"defaultAlias" ${JSON.stringify(data.defaultAlias)} is not one of the aliases`);
    }
  }

  if (data.prompt !== undefined) {
    if (typeof data.prompt === "boolean" || (typeof data.prompt === "string" && data.prompt.trim() !== "")) {
      config.prompt = data.prompt;
    } else {
      warnings.push(`"prompt" must be true, false or a non-empty string, not ${JSON.stringify(data.prompt)}`);
    }
  }

  if (data.onMissingAlias !== undefined) {
    if (
      typeof data.onMissingAlias === "string" &&
      MISSING_BEHAVIORS.includes(data.onMissingAlias as MissingAliasBehavior)
    ) {
      config.onMissingAlias = data.onMissingAlias as MissingAliasBehavior;
    } else {
      warnings.push(
        `"onMissingAlias" must be one of ${MISSING_BEHAVIORS.join(", ")}, not ${JSON.stringify(data.onMissingAlias)}`,
      );
    }
  }

  if (data.checkCatalogOnStart !== undefined) {
    if (typeof data.checkCatalogOnStart === "boolean") {
      config.checkCatalogOnStart = data.checkCatalogOnStart;
    } else {
      warnings.push(`"checkCatalogOnStart" must be true or false, not ${JSON.stringify(data.checkCatalogOnStart)}`);
    }
  }

  if (data.presets !== undefined && !isObject(data.presets)) {
    warnings.push(`"presets" must be an object`);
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
      warnings.push(`skipped preset ${JSON.stringify(id)}: ${reason}`);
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
        warnings.push(`skipped ${where}: ${JSON.stringify(alias)} is not one of the aliases`);
        continue;
      }
      const target = parseTarget(entry, where, warnings);
      if (typeof target === "string") {
        warnings.push(`skipped ${where}: ${target}`);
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
    warnings.push(`"providerPresets" must be an object`);
  }
  for (const [provider, id] of Object.entries(isObject(data.providerPresets) ? data.providerPresets : {})) {
    if (typeof id === "string" && config.presets.has(id)) {
      config.providerPresets.set(provider, id);
    } else {
      warnings.push(`skipped providerPresets.${provider}: ${JSON.stringify(id)} is not a valid preset`);
    }
  }
  return { config, warnings };
}

function parseTarget(entry: unknown, where: string, warnings: string[]): Target | string {
  if (!isObject(entry)) {
    return `the value must be an object with "provider", "model" and an optional "effort"`;
  }
  for (const key of Object.keys(entry)) {
    if (!KNOWN_TARGET_KEYS.has(key)) {
      warnings.push(`unknown setting ${JSON.stringify(key)} in ${where}`);
    }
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
            (config.onMissingAlias === "error"
              ? "so requests for these aliases fail"
              : "so these aliases run on the session's model"),
        ];
  });
}

/** Returns `<provider>/<id>`, followed by ` · <effort>` when the target sets one. */
export function formatTarget(target: Target): string {
  return `${target.provider}/${target.id}${target.effort ? ` · ${target.effort}` : ""}`;
}
