import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { type BuiltinItem, type CwdStyle, itemReaders } from "./items.ts";

/** Item names that start with this prefix place the status entry of an extension by its key. */
export const statusPrefix = "status:";

const cwdStyles: readonly CwdStyle[] = ["home", "full", "name"];

/** Style of one item, set once by name in `items`. */
export interface ItemStyle {
  /** Template around the value. `{value}` stands for the value. */
  format?: string;
  /** A pi theme color, a CSS color name, a hex value, or `none` to keep the text's own colors. */
  color?: string;
  /** Text before the item when an item precedes it in the same column. */
  separator?: string;
  /** Items with a priority disappear on a narrow terminal, lowest first. Items without one stay. */
  priority?: number;
  /** Only for `cwd`. */
  style?: CwdStyle;
}

/** A line is a list of columns, and a column is a list of item names. */
export type Line = readonly (readonly string[])[];

export interface FooterConfig {
  /** Default text between two items of a column. */
  separator: string;
  /** Smallest number of spaces between two columns. */
  gap: number;
  /** Default color of pi's items and of all separators. */
  color: string;
  lines: readonly Line[];
  /** Styles by item name, merged over the built-in styles. */
  items: Readonly<Record<string, ItemStyle>>;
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
  _warnUnknown(source, ["separator", "gap", "color", "lines", "items"], "the configuration", warnings);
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
  return Object.hasOwn(itemReaders, name as BuiltinItem) || (name.startsWith(statusPrefix) && name !== statusPrefix);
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
    _warnUnknown(style, ["format", "color", "separator", "priority", "style"], where, warnings);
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
      if (name === "cwd" && cwdStyles.includes(style.style as CwdStyle)) {
        result.style = style.style as CwdStyle;
      } else {
        warnings.push(`${where}.style is only for cwd, with one of ${cwdStyles.join(", ")}. It is skipped.`);
      }
    }
    items[name] = result;
  }
  return items;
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
