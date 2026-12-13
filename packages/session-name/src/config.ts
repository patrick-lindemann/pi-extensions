import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

const MODEL_NAME = /^[^/\s]+\/\S.*$/;
const KNOWN_KEYS = new Set([
  "$schema",
  "model",
  "mode",
  "fallbackToSessionModel",
  "maxWords",
  "maxLength",
  "maxInputChars",
  "notify",
  "fallbackToHeuristic",
  "renameAfterTurns",
  "prompt",
]);

export type Config = {
  /** `provider/id` of the model that writes the title, or `null` for the session's model. */
  model: string | null;
  mode: "model" | "heuristic";
  fallbackToSessionModel: boolean;
  maxWords: number;
  maxLength: number;
  maxInputChars: number;
  notify: boolean;
  fallbackToHeuristic: boolean;
  renameAfterTurns: number;
  /** Custom title instruction sent after the conversation (supports `{maxWords}`), or `null` for the built-in one. */
  prompt: string | null;
};

export const defaultConfig: Config = {
  model: null,
  mode: "model",
  fallbackToSessionModel: true,
  maxWords: 6,
  maxLength: 60,
  maxInputChars: 1000,
  notify: true,
  fallbackToHeuristic: true,
  renameAfterTurns: 0,
  prompt: null,
};

/**
 * Reads the config from a JSON file.
 *
 * A missing file yields `defaultConfig`. Invalid values and unknown keys keep defaults and are
 * reported in `warnings`.
 *
 * @param path Path to the JSON file. Defaults to `session-name.json` in Pi's agent directory.
 */
export function loadConfig(path = join(getAgentDir(), "session-name.json")): { config: Config; warnings: string[] } {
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
  const { mode, model, prompt, renameAfterTurns } = values;
  if (mode === "model" || mode === "heuristic") {
    config.mode = mode;
  } else if (mode !== undefined) {
    warnings.push(`"mode" must be "model" or "heuristic", not ${JSON.stringify(mode)}`);
  }
  if (model === null || (typeof model === "string" && MODEL_NAME.test(model))) {
    config.model = model;
  } else if (model !== undefined) {
    warnings.push(`"model" must be "provider/id" or null, not ${JSON.stringify(model)}`);
  }
  if (prompt === null || (typeof prompt === "string" && prompt.trim() !== "")) {
    config.prompt = prompt;
  } else if (prompt !== undefined) {
    warnings.push(`"prompt" must be a non-empty string or null, not ${JSON.stringify(prompt)}`);
  }
  for (const key of ["maxWords", "maxLength", "maxInputChars"] as const) {
    const value = values[key];
    if (typeof value === "number" && Number.isInteger(value) && value > 0) {
      config[key] = value;
    } else if (value !== undefined) {
      warnings.push(`"${key}" must be a positive integer, not ${JSON.stringify(value)}`);
    }
  }
  if (typeof renameAfterTurns === "number" && Number.isInteger(renameAfterTurns) && renameAfterTurns >= 0) {
    config.renameAfterTurns = renameAfterTurns;
  } else if (renameAfterTurns !== undefined) {
    warnings.push(`"renameAfterTurns" must be a whole number of 0 or more, not ${JSON.stringify(renameAfterTurns)}`);
  }
  for (const key of ["notify", "fallbackToHeuristic", "fallbackToSessionModel"] as const) {
    const value = values[key];
    if (typeof value === "boolean") {
      config[key] = value;
    } else if (value !== undefined) {
      warnings.push(`"${key}" must be true or false, not ${JSON.stringify(value)}`);
    }
  }
  return { config, warnings };
}
