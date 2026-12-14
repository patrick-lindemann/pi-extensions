import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

const MODEL_NAME = /^[^/\s]+\/\S.*$/;
const MIN_SECONDS = 5;
const PLACEMENTS = ["aboveEditor", "belowEditor"] as const;

export type Placement = (typeof PLACEMENTS)[number];

export type TriggersConfig = {
  enabled: boolean;
  awaySeconds: number;
  idleSeconds: number;
  focusReporting: boolean;
  onResume: boolean;
  duringActive: boolean;
  minAssistantWords: number;
};

export type ContextConfig = {
  recentMessages: number;
  includeInitialTask: boolean;
  includeSummary: boolean;
};

export type DisplayConfig = {
  format: string;
  color: string;
  placement: Placement;
  showStatus: boolean;
};

export type Config = {
  /** `provider/id` of the model that writes the recap, or `null` for the session's model. */
  model: string | null;
  fallbackToSessionModel: boolean;
  maxTokens: number;
  /** Custom recap instruction prompt, or `null` for the built-in prompt. */
  prompt: string | null;
  triggers: TriggersConfig;
  context: ContextConfig;
  display: DisplayConfig;
};

export const defaultConfig: Config = {
  model: null,
  fallbackToSessionModel: true,
  maxTokens: 1024,
  prompt: null,
  triggers: {
    enabled: true,
    awaySeconds: 90,
    idleSeconds: 120,
    focusReporting: true,
    onResume: true,
    duringActive: false,
    minAssistantWords: 30,
  },
  context: {
    recentMessages: 30,
    includeInitialTask: true,
    includeSummary: true,
  },
  display: {
    format: "Recap: {text}",
    color: "dim",
    placement: "aboveEditor",
    showStatus: true,
  },
};

const KNOWN_TOP = new Set([
  "$schema",
  "model",
  "fallbackToSessionModel",
  "maxTokens",
  "prompt",
  "triggers",
  "context",
  "display",
]);
const KNOWN_TRIGGERS = new Set([
  "enabled",
  "awaySeconds",
  "idleSeconds",
  "focusReporting",
  "onResume",
  "duringActive",
  "minAssistantWords",
]);
const KNOWN_CONTEXT = new Set(["recentMessages", "includeInitialTask", "includeSummary"]);
const KNOWN_DISPLAY = new Set(["format", "color", "placement", "showStatus"]);

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function warnUnknown(source: Record<string, unknown>, known: ReadonlySet<string>, where: string, warnings: string[]) {
  for (const key of Object.keys(source)) {
    if (!known.has(key)) {
      warnings.push(`unknown setting ${JSON.stringify(key)} in ${where}`);
    }
  }
}

/**
 * Reads the config from a JSON file.
 *
 * A missing file yields `defaultConfig`. Invalid values and unknown keys keep defaults and are
 * reported in `warnings`.
 *
 * @param path Path to the JSON file. Defaults to `session-recap.json` in Pi's agent directory.
 */
export function loadConfig(path = join(getAgentDir(), "session-recap.json")): { config: Config; warnings: string[] } {
  const config: Config = {
    ...defaultConfig,
    triggers: { ...defaultConfig.triggers },
    context: { ...defaultConfig.context },
    display: { ...defaultConfig.display },
  };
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
  if (!isObject(data)) {
    warnings.push(`${path} must contain a JSON object`);
    return { config, warnings };
  }
  warnUnknown(data, KNOWN_TOP, "config", warnings);

  if (data.model === null || (typeof data.model === "string" && MODEL_NAME.test(data.model))) {
    config.model = data.model;
  } else if (data.model !== undefined) {
    warnings.push(`"model" must be "provider/id" or null, not ${JSON.stringify(data.model)}`);
  }

  if (typeof data.fallbackToSessionModel === "boolean") {
    config.fallbackToSessionModel = data.fallbackToSessionModel;
  } else if (data.fallbackToSessionModel !== undefined) {
    warnings.push(`"fallbackToSessionModel" must be true or false, not ${JSON.stringify(data.fallbackToSessionModel)}`);
  }
  if (typeof data.maxTokens === "number" && Number.isInteger(data.maxTokens) && data.maxTokens > 0) {
    config.maxTokens = data.maxTokens;
  } else if (data.maxTokens !== undefined) {
    warnings.push(`"maxTokens" must be a positive integer, not ${JSON.stringify(data.maxTokens)}`);
  }

  if (data.prompt === null || (typeof data.prompt === "string" && data.prompt.trim() !== "")) {
    config.prompt = data.prompt;
  } else if (data.prompt !== undefined) {
    warnings.push(`"prompt" must be a non-empty string or null, not ${JSON.stringify(data.prompt)}`);
  }

  if (data.triggers !== undefined) {
    if (!isObject(data.triggers)) {
      warnings.push(`"triggers" must be an object`);
    } else {
      warnUnknown(data.triggers, KNOWN_TRIGGERS, "triggers", warnings);
      for (const key of ["awaySeconds", "idleSeconds"] as const) {
        const value = data.triggers[key];
        if (typeof value === "number" && Number.isFinite(value) && value >= MIN_SECONDS) {
          config.triggers[key] = value;
        } else if (value !== undefined) {
          warnings.push(`"triggers.${key}" must be a number of at least ${MIN_SECONDS}, not ${JSON.stringify(value)}`);
        }
      }
      const minWords = data.triggers.minAssistantWords;
      if (typeof minWords === "number" && Number.isInteger(minWords) && minWords >= 0) {
        config.triggers.minAssistantWords = minWords;
      } else if (minWords !== undefined) {
        warnings.push(
          `"triggers.minAssistantWords" must be a whole number of 0 or more, not ${JSON.stringify(minWords)}`,
        );
      }
      for (const key of ["enabled", "focusReporting", "onResume", "duringActive"] as const) {
        const value = data.triggers[key];
        if (typeof value === "boolean") {
          config.triggers[key] = value;
        } else if (value !== undefined) {
          warnings.push(`"triggers.${key}" must be true or false, not ${JSON.stringify(value)}`);
        }
      }
    }
  }

  if (data.context !== undefined) {
    if (!isObject(data.context)) {
      warnings.push(`"context" must be an object`);
    } else {
      warnUnknown(data.context, KNOWN_CONTEXT, "context", warnings);
      const recent = data.context.recentMessages;
      if (typeof recent === "number" && Number.isInteger(recent) && recent > 0) {
        config.context.recentMessages = recent;
      } else if (recent !== undefined) {
        warnings.push(`"context.recentMessages" must be a positive integer, not ${JSON.stringify(recent)}`);
      }
      for (const key of ["includeInitialTask", "includeSummary"] as const) {
        const value = data.context[key];
        if (typeof value === "boolean") {
          config.context[key] = value;
        } else if (value !== undefined) {
          warnings.push(`"context.${key}" must be true or false, not ${JSON.stringify(value)}`);
        }
      }
    }
  }

  if (data.display !== undefined) {
    if (!isObject(data.display)) {
      warnings.push(`"display" must be an object`);
    } else {
      warnUnknown(data.display, KNOWN_DISPLAY, "display", warnings);
      const format = data.display.format;
      if (typeof format === "string" && format.trim() !== "" && format.includes("{text}")) {
        config.display.format = format;
      } else if (format !== undefined) {
        warnings.push(`"display.format" must be a non-empty string containing "{text}", not ${JSON.stringify(format)}`);
      }
      const color = data.display.color;
      if (typeof color === "string" && color.trim() !== "") {
        config.display.color = color;
      } else if (color !== undefined) {
        warnings.push(`"display.color" must be a non-empty string, not ${JSON.stringify(color)}`);
      }
      const placement = data.display.placement;
      if (typeof placement === "string" && PLACEMENTS.includes(placement as Placement)) {
        config.display.placement = placement as Placement;
      } else if (placement !== undefined) {
        warnings.push(`"display.placement" must be one of ${PLACEMENTS.join(", ")}, not ${JSON.stringify(placement)}`);
      }
      const showStatus = data.display.showStatus;
      if (typeof showStatus === "boolean") {
        config.display.showStatus = showStatus;
      } else if (showStatus !== undefined) {
        warnings.push(`"display.showStatus" must be true or false, not ${JSON.stringify(showStatus)}`);
      }
    }
  }

  return { config, warnings };
}
