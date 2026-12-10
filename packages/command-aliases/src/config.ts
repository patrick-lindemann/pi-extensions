import { readFileSync } from "node:fs";
import { join } from "node:path";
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

function defaultPaths(cwd = process.cwd()): string[] {
  return [join(getAgentDir(), "command-aliases.json"), join(cwd, ".pi", "command-aliases.json")];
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
export function loadConfig(paths: string | readonly string[] = defaultPaths()): {
  config: Config;
  warnings: string[];
} {
  const aliases: Aliases = new Map();
  const warnings: string[] = [];
  const files = typeof paths === "string" ? [paths] : paths;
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
