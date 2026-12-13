import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { type BuiltinItem, type CwdStyle, itemReaders } from "./items.ts";

/** Item names that start with this prefix place the status entry of an extension by its key. */
export const statusPrefix = "status:";

/** Item names that start with this prefix show the text after it. */
export const textPrefix = "text:";

const itemStyles: Partial<Record<string, readonly NonNullable<ItemStyle["style"]>[]>> = {
  cwd: ["home", "full", "name"],
  model: ["id", "name"],
  context: ["percent", "tokens", "remaining", "compact"],
};
const decimalsItems: readonly string[] = ["cost", "cacheHit", "context"];
const maxDecimals = 100;

/** Style and options of one item, set once by name in `items`. */
export interface ItemStyle {
  /** Template around the value. `{value}` stands for the value. */
  format?: string;
  /** A pi theme color, a CSS color name, a hex value, or `none` to keep the text's own colors. */
  color?: string;
  /** Text before the item when an item precedes it in the same column. */
  separator?: string;
  /** Items with a priority disappear on a narrow terminal, lowest first. Items without one stay. */
  priority?: number;
  style?: CwdStyle | "id" | "percent" | "tokens" | "remaining" | "compact";
  /** Limit on rows for a standalone extension status line. */
  maxLines?: number;
  /** Digits after the decimal point. Only for `cost`, `cacheHit` and `context`. */
  decimals?: number;
  /** Only for `provider`: show it although pi knows a single provider. */
  alwaysShow?: boolean;
}

/** A line is a list of columns, and a column is a list of item names. */
export type Line = readonly (readonly string[])[];

/** A color that applies to the context value above a share of the context window. */
export interface ThresholdColor {
  /** Context share in percent above which the color applies. */
  at: number;
  /** A pi theme color, a CSS color name, a hex value, or `none` to keep the text's own colors. */
  color: string;
}

/** Colors of the context value by share of the context window. */
export interface ContextColors {
  /** Color below the warning threshold. Unset keeps the item or default footer color. */
  normal?: string;
  warning: ThresholdColor;
  critical: ThresholdColor;
}

export interface FooterConfig {
  /** Default text between two items of a column. */
  separator: string;
  /** Smallest number of spaces between two columns. */
  gap: number;
  /** Default color of pi's items and of all separators. */
  color: string;
  lines: readonly Line[];
  /** Styles and options by item name, merged over the built-in styles. */
  items: Readonly<Record<string, ItemStyle>>;
  /** Colors of `context` and `auto` by context share, or `false` to color them like the other items. */
  contextColors: ContextColors | false;
  /** Keys of the status entries that `status:*` leaves out. A `status:<key>` item still shows them. */
  excludeStatuses: readonly string[];
}

/** Built-in styles that rebuild pi's footer from bare values. A user style replaces these field by field. */
const defaultItemStyles: Readonly<Record<string, ItemStyle>> = {
  branch: { format: "({value})" },
  sessionName: { separator: " • " },
  input: { format: "↑{value}" },
  output: { format: "↓{value}" },
  cacheRead: { format: "R{value}" },
  cacheWrite: { format: "W{value}" },
  cacheHit: { format: "CH{value}%" },
  // A literal dollar sign before the value, not a template placeholder.
  cost: { format: "\u0024{value}" },
  subscription: { format: "({value})" },
  auto: { format: "({value})" },
  experimental: { separator: " • ", color: "warning" },
  // Pi drops the provider first when the line is too narrow.
  provider: { format: "({value})", priority: 0 },
  thinking: { separator: " • " },
  route: { separator: " → " },
};

const defaultContextColors: ContextColors = {
  warning: { at: 70, color: "warning" },
  critical: { at: 90, color: "error" },
};

export const defaultConfig: FooterConfig = {
  separator: " ",
  gap: 2,
  color: "dim",
  lines: [
    [["cwd", "branch", "sessionName"]],
    [
      [
        "input",
        "output",
        "cacheRead",
        "cacheWrite",
        "cacheHit",
        "cost",
        "subscription",
        "context",
        "auto",
        "experimental",
      ],
      ["provider", "model", "thinking", "route"],
    ],
    [["status:*"]],
  ],
  items: {},
  contextColors: defaultContextColors,
  excludeStatuses: [],
};

/** Tells whether a configured color exists. */
export type ColorCheck = (color: string) => boolean;

/**
 * Reads the optional layout without writing it.
 * @param isColor Tells whether a color exists in the current theme.
 * @param path Path to the JSON file. Defaults to `footer.json` in pi's agent directory.
 * @returns The configuration, or pi's own layout when the file is missing, and one warning per skipped part.
 */
export async function loadConfig(
  isColor: ColorCheck,
  path = join(getAgentDir(), "footer.json"),
): Promise<{ config: FooterConfig; warnings: string[] }> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { config: defaultConfig, warnings: [] };
    }
    return {
      config: defaultConfig,
      warnings: [`Cannot read ${path}: ${(error as Error).message}. Using pi's footer.`],
    };
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { config: defaultConfig, warnings: [`${path} is not valid JSON. Using pi's footer.`] };
  }
  return parseConfig(value, isColor);
}

/**
 * Validates a parsed configuration.
 * @param value Parsed JSON.
 * @param isColor Tells whether a color exists. Without it, every color is accepted.
 * @returns The configuration with pi's defaults for every missing setting, and a warning for each skipped part.
 */
export function parseConfig(
  value: unknown,
  isColor: ColorCheck = () => true,
): { config: FooterConfig; warnings: string[] } {
  const warnings: string[] = [];
  const source = _readObject(value, "The configuration", warnings) ?? {};
  _warnUnknown(
    source,
    ["$schema", "separator", "gap", "color", "lines", "items", "contextColors", "excludeStatuses"],
    "the configuration",
    warnings,
  );
  const gap = source.gap;
  const validGap = typeof gap === "number" && Number.isInteger(gap) && gap >= 0;
  if (gap !== undefined && !validGap) {
    warnings.push("`gap` must be a whole number of 0 or more.");
  }
  const color = _readString(source.color, "`color`", warnings);
  const config: FooterConfig = {
    separator: _readString(source.separator, "`separator`", warnings) ?? defaultConfig.separator,
    gap: validGap ? gap : defaultConfig.gap,
    color: color !== undefined && _checkColor(color, "`color`", isColor, warnings) ? color : defaultConfig.color,
    lines: source.lines === undefined ? defaultConfig.lines : _readLines(source.lines, warnings),
    items: source.items === undefined ? {} : _readItems(source.items, isColor, warnings),
    contextColors:
      source.contextColors === undefined
        ? defaultContextColors
        : _readContextColors(source.contextColors, isColor, warnings),
    excludeStatuses: source.excludeStatuses === undefined ? [] : _readExcludeStatuses(source.excludeStatuses, warnings),
  };
  return { config, warnings };
}

/**
 * Resolves the style of an item.
 * @param config The configuration.
 * @param name The item name. Status entries without a style of their own take the style of `status:*`.
 * @returns The user style merged over the built-in style.
 */
export function resolveStyle(config: FooterConfig, name: string): ItemStyle {
  const own = config.items[name];
  const fallback = name.startsWith(statusPrefix) && name !== "status:*" ? config.items["status:*"] : undefined;
  return { ...defaultItemStyles[name], ...fallback, ...own };
}

function _isItemName(name: string): boolean {
  if (Object.hasOwn(itemReaders, name as BuiltinItem)) {
    return true;
  }
  // A bare prefix names no entry or text.
  return (
    (name.startsWith(statusPrefix) && name !== statusPrefix) || (name.startsWith(textPrefix) && name !== textPrefix)
  );
}

function _readLines(value: unknown, warnings: string[]): Line[] {
  if (!Array.isArray(value)) {
    warnings.push("`lines` must be a list of lines. Using pi's lines.");
    return [...defaultConfig.lines];
  }
  return value.flatMap((line, lineIndex) => {
    const where = `Line ${lineIndex + 1}`;
    if (!Array.isArray(line) || !line.every(Array.isArray)) {
      warnings.push(`${where} must be a list of columns, for example [["cwd", "branch"]]. It is skipped.`);
      return [];
    }
    return [
      line.map((column: unknown[]) =>
        column.filter((item): item is string => {
          if (typeof item === "string" && _isItemName(item)) {
            return true;
          }
          warnings.push(`${where} has an unknown item ${JSON.stringify(item)}. It is skipped.`);
          return false;
        }),
      ),
    ];
  });
}

function _readItems(value: unknown, isColor: ColorCheck, warnings: string[]): Record<string, ItemStyle> {
  const source = _readObject(value, "`items`", warnings) ?? {};
  const items: Record<string, ItemStyle> = {};
  for (const [name, raw] of Object.entries(source)) {
    if (!_isItemName(name)) {
      warnings.push(`\`items\` has an unknown item "${name}". It is skipped.`);
      continue;
    }
    const where = `\`items.${name}\``;
    const style = _readObject(raw, where, warnings);
    if (!style) {
      continue;
    }
    _warnUnknown(
      style,
      ["format", "color", "separator", "priority", "style", "decimals", "alwaysShow", "maxLines"],
      where,
      warnings,
    );
    const result: ItemStyle = {};
    for (const key of ["format", "color", "separator"] as const) {
      const text = _readString(style[key], `${where}.${key}`, warnings);
      if (text === undefined) {
        continue;
      }
      if (key === "format" && !text.includes("{value}")) {
        warnings.push(`${where}.format must contain {value}. It is skipped.`);
      } else if (key !== "color" || _checkColor(text, `${where}.color`, isColor, warnings)) {
        result[key] = text;
      }
    }
    if (style.priority !== undefined) {
      if (typeof style.priority === "number" && Number.isFinite(style.priority)) {
        result.priority = style.priority;
      } else {
        warnings.push(`${where}.priority must be a number. It is skipped.`);
      }
    }
    if (style.style !== undefined) {
      const options = itemStyles[name];
      const choice = options?.find((value) => value === style.style);
      if (choice) {
        result.style = choice;
      } else {
        warnings.push(
          `${where}.style ${options ? `must be one of ${options.join(", ")}` : "is not supported"}. It is skipped.`,
        );
      }
    }
    if (style.maxLines !== undefined) {
      if (
        name === "status:*" &&
        typeof style.maxLines === "number" &&
        Number.isSafeInteger(style.maxLines) &&
        style.maxLines > 0
      ) {
        result.maxLines = style.maxLines;
      } else {
        warnings.push(`${where}.maxLines must be a positive whole number on status:*. It is skipped.`);
      }
    }
    if (style.decimals !== undefined) {
      const decimals = style.decimals;
      if (!decimalsItems.includes(name)) {
        warnings.push(`${where}.decimals is only for ${decimalsItems.join(", ")}. It is skipped.`);
      } else if (
        typeof decimals === "number" &&
        Number.isInteger(decimals) &&
        decimals >= 0 &&
        decimals <= maxDecimals
      ) {
        result.decimals = decimals;
      } else {
        warnings.push(`${where}.decimals must be a whole number from 0 to ${maxDecimals}. It is skipped.`);
      }
    }
    if (style.alwaysShow !== undefined) {
      if (name !== "provider") {
        warnings.push(`${where}.alwaysShow is only for provider. It is skipped.`);
      } else if (typeof style.alwaysShow === "boolean") {
        result.alwaysShow = style.alwaysShow;
      } else {
        warnings.push(`${where}.alwaysShow must be true or false. It is skipped.`);
      }
    }
    items[name] = result;
  }
  return items;
}

function _readContextColors(value: unknown, isColor: ColorCheck, warnings: string[]): ContextColors | false {
  if (value === false) {
    return false;
  }
  const source = _readObject(value, "`contextColors`", warnings);
  if (!source) {
    return defaultContextColors;
  }
  _warnUnknown(source, ["normal", "warning", "critical"], "`contextColors`", warnings);
  const normal = _readString(source.normal, "`contextColors`.normal", warnings);
  const resolved: ContextColors = {
    warning: _readThreshold(source.warning, "warning", defaultContextColors.warning, isColor, warnings),
    critical: _readThreshold(source.critical, "critical", defaultContextColors.critical, isColor, warnings),
  };
  if (normal !== undefined && _checkColor(normal, "`contextColors`.normal", isColor, warnings)) {
    resolved.normal = normal;
  }
  return resolved;
}

function _readThreshold(
  value: unknown,
  level: string,
  fallback: ThresholdColor,
  isColor: ColorCheck,
  warnings: string[],
): ThresholdColor {
  const where = `\`contextColors.${level}\``;
  if (value === undefined) {
    return fallback;
  }
  const source = _readObject(value, where, warnings);
  if (!source) {
    return fallback;
  }
  _warnUnknown(source, ["at", "color"], where, warnings);
  const at = source.at;
  const validAt = typeof at === "number" && at >= 0 && at <= 100;
  if (at !== undefined && !validAt) {
    warnings.push(`${where}.at must be a number from 0 to 100. It is skipped.`);
  }
  return {
    at: validAt ? at : fallback.at,
    color: _readColorSetting(source.color, `${where}.color`, fallback.color, isColor, warnings),
  };
}

function _readColorSetting(
  value: unknown,
  where: string,
  fallback: string,
  isColor: ColorCheck,
  warnings: string[],
): string {
  const color = _readString(value, where, warnings);
  return color !== undefined && _checkColor(color, where, isColor, warnings) ? color : fallback;
}

function _readExcludeStatuses(value: unknown, warnings: string[]): string[] {
  if (!Array.isArray(value)) {
    warnings.push("`excludeStatuses` must be a list of status keys. It is skipped.");
    return [];
  }
  return value.filter((key): key is string => {
    if (typeof key === "string") {
      return true;
    }
    warnings.push(`\`excludeStatuses\` has an entry ${JSON.stringify(key)} that is not a string. It is skipped.`);
    return false;
  });
}

function _checkColor(color: string, where: string, isColor: ColorCheck, warnings: string[]): boolean {
  if (color === "none" || isColor(color)) {
    return true;
  }
  warnings.push(`${where} has the unknown color "${color}". It is skipped.`);
  return false;
}

function _readObject(value: unknown, where: string, warnings: string[]): Record<string, unknown> | undefined {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  warnings.push(`${where} must be an object. It is skipped.`);
  return undefined;
}

function _readString(value: unknown, where: string, warnings: string[]): string | undefined {
  if (value === undefined || typeof value === "string") {
    return value;
  }
  warnings.push(`${where} must be a string. It is skipped.`);
  return undefined;
}

function _warnUnknown(source: Record<string, unknown>, known: readonly string[], where: string, warnings: string[]) {
  for (const key of Object.keys(source)) {
    if (!known.includes(key)) {
      warnings.push(`Unknown setting "${key}" in ${where}. It is skipped.`);
    }
  }
}
