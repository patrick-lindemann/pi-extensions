import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir, type Theme, type ThemeColor } from "@earendil-works/pi-coding-agent";
import { parseColor, rgbColor } from "@earendil-works/pi-tui";
import namedColors from "color-name";

/** Footer appearance for one mode. */
export interface ModeDisplay {
  /** Footer text for the mode, or false to hide the footer entry. */
  format: string | false;
  /** Footer color: `none`, a pi theme color, a CSS color name, or a hex value. */
  color: string;
}

/** Footer display settings, or false to hide the footer entry in both modes. */
export type DisplayConfig =
  | false
  | {
      build: ModeDisplay;
      plan: ModeDisplay;
    };

/** OS sandbox settings for plan mode. */
export interface SandboxConfig {
  /** Whether to run bash in the OS sandbox when one is available. */
  enabled: boolean;
  /** Whether sandboxed bash may use the network. */
  allowNetwork: boolean;
  /** Directories that plan mode may write to, besides the OS temp directory. `~` and relative paths are allowed. */
  writable: string[];
}

/** Tool, command, and prompt rules for plan mode. */
export interface RulesConfig {
  /** Tool names that plan mode blocks. */
  blockedTools: string[];
  /** Text that blocks a bash command when the command contains it. */
  blockedCommands: string[];
  /** Instructions for the model in plan mode, or null for the built-in text. Supports `{writable}`. */
  prompt: string | null;
}

/** Settings of `plan.json`, with defaults for every missing or invalid value. */
export interface Config {
  /** Keyboard shortcut in pi keybinding syntax, or false to disable the shortcut. */
  shortcut: string | false;
  /** Mode of a session that has no stored mode. */
  defaultMode: "build" | "plan";
  sandbox: SandboxConfig;
  rules: RulesConfig;
  display: DisplayConfig;
}

const defaultDisplay: Exclude<DisplayConfig, false> = {
  build: { format: "▶ build", color: "none" },
  plan: { format: "⏸ plan", color: "warning" },
};

export const defaultConfig: Config = {
  shortcut: "ctrl+shift+m",
  defaultMode: "build",
  sandbox: {
    enabled: true,
    allowNetwork: true,
    writable: ["/tmp", "~/.cache", "~/Library/Caches", "~/.npm"],
  },
  rules: {
    blockedTools: [],
    blockedCommands: [],
    prompt: null,
  },
  display: defaultDisplay,
};

/**
 * Reads optional configuration files synchronously and merges them in order.
 * Missing files (`ENOENT`) are skipped without warnings.
 * @param paths Paths to JSON files, from lowest to highest precedence. Defaults to `<agent-dir>/plan.json`.
 * @returns Validated settings and one warning for each unreadable, invalid, or unknown entry.
 */
export function loadConfig(paths: readonly string[] = [join(getAgentDir(), "plan.json")]): {
  config: Config;
  warnings: string[];
} {
  let config = defaultConfig;
  const warnings: string[] = [];
  for (const path of paths) {
    let text: string;
    try {
      text = readFileSync(path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        continue;
      }
      warnings.push(`Cannot read ${path}: ${(error as Error).message}.`);
      continue;
    }
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      warnings.push(`${path} is not valid JSON.`);
      continue;
    }
    const parsed = parseConfig(value, config);
    config = parsed.config;
    warnings.push(...parsed.warnings);
  }
  return { config, warnings };
}

/**
 * Validates parsed configuration JSON and merges it over `base`.
 * @param value Parsed JSON value.
 * @param base Fallback settings for omitted or invalid fields. Defaults to `defaultConfig`.
 * @returns Validated settings and warnings for any invalid or unknown keys.
 */
export function parseConfig(value: unknown, base: Config = defaultConfig): { config: Config; warnings: string[] } {
  const warnings: string[] = [];
  const source = _readRecord(value, "The configuration", warnings);
  if (!source) {
    return { config: base, warnings };
  }
  _warnUnknown(
    source,
    ["$schema", "shortcut", "defaultMode", "sandbox", "rules", "display"],
    "the configuration",
    warnings,
  );

  const sandbox = _readRecord(source.sandbox, "`sandbox`", warnings);
  if (sandbox) {
    _warnUnknown(sandbox, ["enabled", "allowNetwork", "writable"], "`sandbox`", warnings);
  }

  const rules = _readRecord(source.rules, "`rules`", warnings);
  if (rules) {
    _warnUnknown(rules, ["blockedTools", "blockedCommands", "prompt"], "`rules`", warnings);
  }

  const config: Config = {
    shortcut: _readShortcut(source.shortcut, base.shortcut, warnings),
    defaultMode: _readDefaultMode(source.defaultMode, base.defaultMode, warnings),
    sandbox: {
      enabled: _readBoolean(sandbox?.enabled, base.sandbox.enabled, "`sandbox.enabled`", warnings),
      allowNetwork: _readBoolean(sandbox?.allowNetwork, base.sandbox.allowNetwork, "`sandbox.allowNetwork`", warnings),
      writable: _readStrings(sandbox?.writable, base.sandbox.writable, "`sandbox.writable`", warnings),
    },
    rules: {
      blockedTools: _readStrings(rules?.blockedTools, base.rules.blockedTools, "`rules.blockedTools`", warnings),
      blockedCommands: _readStrings(
        rules?.blockedCommands,
        base.rules.blockedCommands,
        "`rules.blockedCommands`",
        warnings,
      ),
      prompt: _readPrompt(rules?.prompt, base.rules.prompt, warnings),
    },
    display: _readDisplay(source.display, base.display, warnings),
  };
  return { config, warnings };
}

/**
 * Formats the footer status entry for the current mode.
 * @param config Loaded extension settings.
 * @param plan Whether plan mode is active.
 * @param theme Pi's color formatter.
 * @returns Colored status text, or undefined when the footer entry is hidden.
 */
export function formatStatus(config: Config, plan: boolean, theme: Pick<Theme, "fg" | "style">): string | undefined {
  if (config.display === false) {
    return undefined;
  }
  const mode = plan ? config.display.plan : config.display.build;
  if (mode.format === false) {
    return undefined;
  }
  return applyColor(theme, mode.format, mode.color, "dim");
}

/**
 * Colors text with a configured color.
 * @param theme Pi's color formatter.
 * @param text The text to color.
 * @param color `none`, a hex value, a CSS color name, or a pi theme color.
 * @param fallback The theme color to use when the configured color is unknown.
 * @returns The colored text.
 */
export function applyColor(
  theme: Pick<Theme, "fg" | "style">,
  text: string,
  color: string,
  fallback: ThemeColor,
): string {
  // Pi draws extension status entries as is, while the rest of the footer uses `dim`.
  if (color === "none") {
    return theme.fg("dim", text);
  }
  if (/^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(color)) {
    return theme.style(text, { fg: parseColor(color) });
  }
  const name = color.toLowerCase() as keyof typeof namedColors;
  if (Object.hasOwn(namedColors, name)) {
    return theme.style(text, { fg: rgbColor(...namedColors[name]) });
  }
  try {
    return theme.fg(color as ThemeColor, text);
  } catch {
    return theme.fg(fallback, text);
  }
}

function _readRecord(value: unknown, where: string, warnings: string[]): Record<string, unknown> | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  warnings.push(`${where} must be an object.`);
  return undefined;
}

function _warnUnknown(source: Record<string, unknown>, known: readonly string[], where: string, warnings: string[]) {
  for (const key of Object.keys(source)) {
    if (!known.includes(key)) {
      warnings.push(`Unknown setting "${key}" in ${where}.`);
    }
  }
}

function _readBoolean(value: unknown, fallback: boolean, where: string, warnings: string[]): boolean {
  if (value === undefined) {
    return fallback;
  }
  if (typeof value === "boolean") {
    return value;
  }
  warnings.push(`${where} must be a boolean.`);
  return fallback;
}

function _readStrings(value: unknown, fallback: string[], where: string, warnings: string[]): string[] {
  if (value === undefined) {
    return fallback;
  }
  if (!Array.isArray(value)) {
    warnings.push(`${where} must be a list of strings.`);
    return fallback;
  }
  return value.filter((item): item is string => {
    if (typeof item === "string" && item.trim() !== "") {
      return true;
    }
    warnings.push(`${where} has an invalid entry ${JSON.stringify(item)}.`);
    return false;
  });
}

function _readShortcut(value: unknown, fallback: string | false, warnings: string[]): string | false {
  if (value === undefined) {
    return fallback;
  }
  if (value === false) {
    return false;
  }
  if (typeof value === "string" && value.trim() !== "") {
    return value.trim();
  }
  warnings.push("`shortcut` must be a non-empty string or false.");
  return fallback;
}

function _readDefaultMode(value: unknown, fallback: "build" | "plan", warnings: string[]): "build" | "plan" {
  if (value === undefined) {
    return fallback;
  }
  if (value === "build" || value === "plan") {
    return value;
  }
  warnings.push('`defaultMode` must be "build" or "plan".');
  return fallback;
}

function _readPrompt(value: unknown, fallback: string | null, warnings: string[]): string | null {
  if (value === undefined) {
    return fallback;
  }
  if (value === null || typeof value === "string") {
    return value;
  }
  warnings.push("`rules.prompt` must be a string or null.");
  return fallback;
}

function _readDisplay(value: unknown, base: DisplayConfig, warnings: string[]): DisplayConfig {
  if (value === undefined) {
    return base;
  }
  if (value === false) {
    return false;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    warnings.push("`display` must be an object or false.");
    return base;
  }
  const source = value as Record<string, unknown>;
  _warnUnknown(source, ["build", "plan"], "`display`", warnings);
  const fallback = base === false ? defaultDisplay : base;
  return {
    build: _readMode(source.build, fallback.build, "`display.build`", warnings),
    plan: _readMode(source.plan, fallback.plan, "`display.plan`", warnings),
  };
}

function _readMode(value: unknown, fallback: ModeDisplay, where: string, warnings: string[]): ModeDisplay {
  const source = _readRecord(value, where, warnings);
  if (!source) {
    return fallback;
  }
  _warnUnknown(source, ["format", "color"], where, warnings);
  let format = fallback.format;
  if (source.format !== undefined) {
    if (source.format === false || typeof source.format === "string") {
      format = source.format;
    } else {
      warnings.push(`${where}.format must be a string or false.`);
    }
  }
  let color = fallback.color;
  if (source.color !== undefined) {
    if (typeof source.color === "string" && source.color.trim() !== "") {
      color = source.color.trim();
    } else {
      warnings.push(`${where}.color must be a non-empty string.`);
    }
  }
  return { format, color };
}
