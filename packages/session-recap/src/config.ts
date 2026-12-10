import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

const MODEL_NAME = /^[^/\s]+\/\S.*$/;
const MIN_SECONDS = 5;

export type Config = {
  /** `provider/id` of the model that writes the recap, or `null` for the session's model. */
  model: string | null;
  awaySeconds: number;
  idleSeconds: number;
  focusReporting: boolean;
  duringActive: boolean;
  enabled: boolean;
};

export const defaultConfig: Config = {
  model: null,
  awaySeconds: 90,
  idleSeconds: 120,
  focusReporting: true,
  duringActive: false,
  enabled: true,
};

/**
 * Reads the config from a JSON file.
 *
 * The file holds an object with the optional keys of `Config`. A missing file yields `defaultConfig`.
 * An invalid value keeps its default and is reported in `errors`. `awaySeconds` and `idleSeconds`
 * must be at least 5.
 *
 * @param path Path to the JSON file. Defaults to `session-recap.json` in Pi's agent directory.
 */
export function loadConfig(path = join(getAgentDir(), "session-recap.json")): { config: Config; errors: string[] } {
  const config: Config = { ...defaultConfig };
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
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    errors.push(`${path} must contain a JSON object`);
    return { config, errors };
  }
  const values = data as Record<string, unknown>;
  const { model } = values;
  if (model === null || (typeof model === "string" && MODEL_NAME.test(model))) {
    config.model = model;
  } else if (model !== undefined) {
    errors.push(`"model" must be "provider/id" or null, not ${JSON.stringify(model)}`);
  }
  for (const key of ["awaySeconds", "idleSeconds"] as const) {
    const value = values[key];
    if (typeof value === "number" && Number.isFinite(value) && value >= MIN_SECONDS) {
      config[key] = value;
    } else if (value !== undefined) {
      errors.push(`"${key}" must be a number of at least ${MIN_SECONDS}, not ${JSON.stringify(value)}`);
    }
  }
  for (const key of ["focusReporting", "duringActive", "enabled"] as const) {
    const value = values[key];
    if (typeof value === "boolean") {
      config[key] = value;
    } else if (value !== undefined) {
      errors.push(`"${key}" must be true or false, not ${JSON.stringify(value)}`);
    }
  }
  return { config, errors };
}
