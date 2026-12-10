import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

const ALIAS_NAME = /^[^\s/]+$/;
const TARGET_COMMAND = /^[^\s/]+(?:\s+[\s\S]+)?$/;
const KNOWN_TOP_KEYS = new Set(["$schema", "aliases"]);
const KNOWN_ENTRY_KEYS = new Set(["target", "description"]);

export type AliasEntry = {
  target: string;
  description?: string;
};

export type Aliases = Map<string, AliasEntry>;

export type Config = {
  aliases: Aliases;
};

export const defaultConfig: Config = {
  aliases: new Map(),
};

/** Returns the ordered config file paths to read: global first, then project-local. */
export function resolveConfigPaths(paths?: string | readonly string[], cwd = process.cwd()): string[] {
  if (paths === undefined) {
    return [join(getAgentDir(), "command-aliases.json"), join(cwd, ".pi", "command-aliases.json")];
  }
  return typeof paths === "string" ? [paths] : [...paths];
}

/** Strips an optional leading `/` and returns the alias name if valid, else `undefined`. */
export function normalizeAliasName(raw: string): string | undefined {
  const alias = raw.trim().replace(/^\//, "");
  return ALIAS_NAME.test(alias) ? alias : undefined;
}

/** Strips an optional leading `/` and returns the target command if valid, else `undefined`. */
export function normalizeTargetCommand(raw: string): string | undefined {
  const target = raw.trim().replace(/^\//, "");
  return TARGET_COMMAND.test(target) ? target : undefined;
}

function readJsonObject(filePath: string): Record<string, unknown> | undefined {
  let raw: string;
  try {
    raw = readFileSync(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }
    throw new Error(`cannot read ${filePath}: ${(error as Error).message}`);
  }
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    throw new Error(`invalid JSON in ${filePath}: ${(error as Error).message}`);
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    throw new Error(`${filePath} must contain a JSON object`);
  }
  return data as Record<string, unknown>;
}

/**
 * Adds or updates one alias entry in `filePath`, creating the file and parent directories if needed.
 * Preserves an existing entry's `description` when updating an object entry.
 */
export function saveAlias(filePath: string, rawAlias: string, rawTarget: string): { alias: string; target: string } {
  const alias = normalizeAliasName(rawAlias);
  if (!alias) {
    throw new Error(`invalid alias name ${JSON.stringify(rawAlias)}`);
  }
  const target = normalizeTargetCommand(rawTarget);
  if (!target) {
    throw new Error(`invalid target command ${JSON.stringify(rawTarget)}`);
  }
  const data = readJsonObject(filePath) ?? {};
  if (
    data.aliases !== undefined &&
    (typeof data.aliases !== "object" || data.aliases === null || Array.isArray(data.aliases))
  ) {
    throw new Error(`${filePath} must contain an "aliases" object`);
  }
  const aliases = (data.aliases as Record<string, unknown> | undefined) ?? {};
  const existing = aliases[alias] ?? aliases[`/${alias}`];
  const existingDescription =
    typeof existing === "object" &&
    existing !== null &&
    !Array.isArray(existing) &&
    typeof (existing as Record<string, unknown>).description === "string"
      ? (existing as Record<string, unknown>).description
      : undefined;
  delete aliases[`/${alias}`];
  aliases[alias] = existingDescription !== undefined ? { target, description: existingDescription } : target;
  data.aliases = aliases;
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  return { alias, target };
}

/** Removes an alias entry from `filePath`. Returns `true` if an entry was removed, `false` if absent. */
export function deleteAlias(filePath: string, rawAlias: string): boolean {
  const alias = normalizeAliasName(rawAlias);
  if (!alias) {
    return false;
  }
  const data = readJsonObject(filePath);
  if (!data || typeof data.aliases !== "object" || data.aliases === null || Array.isArray(data.aliases)) {
    return false;
  }
  const aliases = data.aliases as Record<string, unknown>;
  const hadBare = Object.hasOwn(aliases, alias);
  const hadSlashed = Object.hasOwn(aliases, `/${alias}`);
  if (!hadBare && !hadSlashed) {
    return false;
  }
  delete aliases[alias];
  delete aliases[`/${alias}`];
  writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  return true;
}

function parseEntry(key: string, value: unknown, warnings: string[]): AliasEntry | undefined {
  if (typeof value === "string") {
    const target = value.trim().replace(/^\//, "");
    if (!TARGET_COMMAND.test(target)) {
      warnings.push(`skipped alias ${JSON.stringify(key)} -> ${JSON.stringify(value)}`);
      return undefined;
    }
    return { target };
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    warnings.push(`skipped alias ${JSON.stringify(key)} -> ${JSON.stringify(value)}`);
    return undefined;
  }
  const record = value as Record<string, unknown>;
  for (const field of Object.keys(record)) {
    if (!KNOWN_ENTRY_KEYS.has(field)) {
      warnings.push(`unknown setting ${JSON.stringify(field)} in aliases.${key}`);
    }
  }
  const rawTarget = typeof record.target === "string" ? record.target.trim().replace(/^\//, "") : "";
  if (!TARGET_COMMAND.test(rawTarget)) {
    warnings.push(`skipped alias ${JSON.stringify(key)}: "target" must be a command string`);
    return undefined;
  }
  const entry: AliasEntry = { target: rawTarget };
  if (record.description !== undefined) {
    if (typeof record.description === "string" && record.description.trim() !== "") {
      entry.description = record.description.trim();
    } else {
      warnings.push(`aliases.${key}.description must be a non-empty string`);
    }
  }
  return entry;
}

/**
 * Reads the alias map from one or more JSON files.
 *
 * Each file holds `{ "aliases": { "<alias>": "<target>" | { "target": "<target>", "description"?: "..." } } }`.
 * Later files override earlier ones per alias key. Missing files are ignored. Invalid entries and
 * unknown keys are skipped and reported in `warnings`.
 *
 * @param paths Path or ordered paths to JSON files. Defaults to `command-aliases.json` in Pi's
 *   agent directory followed by `.pi/command-aliases.json` in the current working directory.
 */
export function loadConfig(paths: string | readonly string[] = resolveConfigPaths()): {
  config: Config;
  warnings: string[];
} {
  const aliases: Aliases = new Map();
  const warnings: string[] = [];
  const files = resolveConfigPaths(paths);
  for (const path of files) {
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
    if (typeof data !== "object" || data === null || Array.isArray(data)) {
      warnings.push(`${path} must contain a JSON object`);
      continue;
    }
    const record = data as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      if (!KNOWN_TOP_KEYS.has(key)) {
        warnings.push(`unknown setting ${JSON.stringify(key)} in ${path}`);
      }
    }
    const entries = record.aliases;
    if (entries === undefined) {
      continue;
    }
    if (typeof entries !== "object" || entries === null || Array.isArray(entries)) {
      warnings.push(`${path} must contain an "aliases" object`);
      continue;
    }
    for (const [key, value] of Object.entries(entries)) {
      const alias = key.replace(/^\//, "");
      if (!ALIAS_NAME.test(alias)) {
        warnings.push(`skipped alias ${JSON.stringify(key)} -> ${JSON.stringify(value)}`);
        continue;
      }
      const parsed = parseEntry(key, value, warnings);
      if (parsed) {
        aliases.set(alias, parsed);
      }
    }
  }
  return { config: { aliases }, warnings };
}
