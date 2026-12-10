import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

export type Config = {
  /** Also rewind when a run ends with an error before producing disallowed output. */
  rewindOnError: boolean;
  /** Keep the turn eligible for rewind even after the assistant streamed reply text. */
  allowAfterPartialText: boolean;
};

export const defaultConfig: Config = {
  rewindOnError: false,
  allowAfterPartialText: false,
};

const KNOWN_KEYS = new Set(["$schema", "rewindOnError", "allowAfterPartialText"]);

/**
 * Reads the config from a JSON file.
 *
 * The file holds an object with optional keys `rewindOnError` and `allowAfterPartialText`.
 * A missing file yields `defaultConfig`. Invalid values and unknown keys keep defaults and are
 * reported in `warnings`.
 *
 * @param path Path to the JSON file. Defaults to `abort-edit.json` in Pi's agent directory.
 */
export function loadConfig(path = join(getAgentDir(), "abort-edit.json")): { config: Config; warnings: string[] } {
  const config: Config = { ...defaultConfig };
  const warnings: string[] = [];
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      warnings.push(`cannot read ${path}: ${(error as Error).message}`);
    }
    return { config, warnings };
  }
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    warnings.push(`invalid JSON in ${path}: ${(error as Error).message}`);
    return { config, warnings };
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    warnings.push(`${path} must contain a JSON object`);
    return { config, warnings };
  }
  const values = data as Record<string, unknown>;
  for (const key of Object.keys(values)) {
    if (!KNOWN_KEYS.has(key)) {
      warnings.push(`unknown setting ${JSON.stringify(key)}`);
    }
  }
  for (const key of ["rewindOnError", "allowAfterPartialText"] as const) {
    const value = values[key];
    if (typeof value === "boolean") {
      config[key] = value;
    } else if (value !== undefined) {
      warnings.push(`"${key}" must be true or false, not ${JSON.stringify(value)}`);
    }
  }
  return { config, warnings };
}
