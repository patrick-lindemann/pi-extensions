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

/** Settings of `plan.json`, with defaults for every missing or invalid value. */
export interface PlanConfig {
  /** Keyboard shortcut in pi keybinding syntax, or false to disable the shortcut. */
  shortcut: string | false;
  /** Whether to show the mode entry in the footer. */
  footer: boolean;
  plan: ModeDisplay;
  build: ModeDisplay;
}

export const defaultConfig: PlanConfig = {
  shortcut: "ctrl+shift+m",
  footer: true,
  plan: { format: "⏸ plan", color: "warning" },
  build: { format: "▶ build", color: "none" },
};

/**
 * Reads the optional configuration file synchronously without creating or modifying it.
 * @param path Path to the JSON file. Defaults to `plan.json` in pi's agent directory.
 * @returns Validated settings, falling back to defaults for missing files, invalid JSON, or invalid fields.
 */
export function loadConfig(path = join(getAgentDir(), "plan.json")): PlanConfig {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return defaultConfig;
  }
  try {
    return parseConfig(JSON.parse(text));
  } catch {
    return defaultConfig;
  }
}

/**
 * Validates parsed configuration JSON against the defaults.
 * @param value Parsed JSON value.
 * @returns Validated settings with defaults for any missing or invalid keys.
 */
export function parseConfig(value: unknown): PlanConfig {
  const source = _readRecord(value);
  if (!source) {
    return defaultConfig;
  }
  const shortcut = _readShortcut(source.shortcut);
  const footer = typeof source.footer === "boolean" ? source.footer : defaultConfig.footer;
  return {
    shortcut,
    footer,
    plan: _readMode(source.plan, defaultConfig.plan),
    build: _readMode(source.build, defaultConfig.build),
  };
}

/**
 * Formats the footer status entry for the current mode.
 * @param config Loaded extension settings.
 * @param plan Whether plan mode is active.
 * @param theme Pi's color formatter.
 * @returns Colored status text, or undefined when the footer entry is hidden.
 */
export function formatStatus(
  config: PlanConfig,
  plan: boolean,
  theme: Pick<Theme, "fg" | "style">,
): string | undefined {
  if (!config.footer) {
    return undefined;
  }
  const mode = plan ? config.plan : config.build;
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

function _readRecord(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return undefined;
}

function _readShortcut(value: unknown): string | false {
  if (value === false) {
    return false;
  }
  if (typeof value === "string" && value.trim() !== "") {
    return value.trim();
  }
  return defaultConfig.shortcut;
}

function _readMode(value: unknown, fallback: ModeDisplay): ModeDisplay {
  const source = _readRecord(value);
  if (!source) {
    return fallback;
  }
  let format = fallback.format;
  if (source.format === false || typeof source.format === "string") {
    format = source.format;
  }
  const color = typeof source.color === "string" && source.color.trim() !== "" ? source.color.trim() : fallback.color;
  return { format, color };
}
