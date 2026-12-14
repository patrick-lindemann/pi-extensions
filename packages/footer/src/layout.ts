import { stripVTControlCharacters } from "node:util";
import type { Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import { parseColor, rgbColor, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import namedColors from "color-name";
import { type FooterConfig, type ItemStyle, resolveStyle, statusPrefix, textPrefix } from "./config.ts";
import { type BuiltinItem, type FooterState, type ItemValue, itemReaders, readStats, usageItems } from "./items.ts";

const hexColor = /^#(?:[\da-f]{3}|[\da-f]{6})$/iu;

type LayoutTheme = Pick<Theme, "fg" | "bold" | "style">;

/** One visible item of a column, ready to join. */
interface Part {
  text: string;
  /** Styled text before the item when an item precedes it. */
  separator: string;
  priority: number | undefined;
}

/**
 * Renders the footer lines of a configuration.
 * @param config The layout and item styles.
 * @param state The session, model and settings to read.
 * @param statuses Status entries of all extensions by key.
 * @param theme Pi's color formatter.
 * @param width Number of terminal columns.
 * @returns One string per line with a visible item, each at most `width` columns wide.
 */
export function renderLayout(
  config: FooterConfig,
  state: FooterState,
  statuses: ReadonlyMap<string, string>,
  theme: LayoutTheme,
  width: number,
): string[] {
  const placed = new Set(config.lines.flat(2));
  const needUsage = [...usageItems].some((item) => placed.has(item));
  const needContext = placed.has("context") || (placed.has("auto") && config.contextColors !== false);
  const stats = readStats(state, { usage: needUsage, context: needContext });
  // Pi sorts status entries by key, so the entries that no item places follow the same order.
  const unplaced = [...statuses.keys()]
    .filter((key) => !placed.has(statusPrefix + key) && !config.excludeStatuses.includes(key))
    .sort((a, b) => a.localeCompare(b));
  const readValue = (name: string, style: ItemStyle): ItemValue | undefined => {
    if (name.startsWith(statusPrefix)) {
      return _cleanStatus(statuses.get(name.slice(statusPrefix.length)));
    }
    if (name.startsWith(textPrefix)) {
      return { text: name.slice(textPrefix.length) };
    }
    return itemReaders[name as BuiltinItem]({ state, stats, theme, style, contextColors: config.contextColors });
  };
  const readParts = (name: string): Part[] => {
    if (name === "status:*") {
      return unplaced.flatMap((key) => readParts(statusPrefix + key));
    }
    const style = resolveStyle(config, name);
    const value = readValue(name, style);
    if (!value) {
      return [];
    }
    const isStatus = name.startsWith(statusPrefix);
    // Status entries keep the colors their extension set, unless the configuration names a color for them.
    const color = value.color ?? style.color ?? (isStatus ? "none" : config.color);
    const plain = isStatus && color !== "none" ? stripVTControlCharacters(value.text) : value.text;
    // A replacement function keeps `$` patterns in the value as they are.
    const text = (style.format ?? "{value}").replaceAll("{value}", () => plain);
    return [
      {
        text: applyColor(theme, text, color),
        separator: applyColor(theme, style.separator ?? config.separator, config.color),
        priority: style.priority,
      },
    ];
  };
  const maxLines = config.items["status:*"]?.maxLines ?? 1;
  return config.lines.flatMap((line) => {
    const columns = line.map((column) => column.flatMap(readParts));
    const column = line[0];
    if (
      maxLines > 1 &&
      width > 0 &&
      line.length === 1 &&
      column?.includes("status:*") &&
      column.every((name) => name.startsWith(statusPrefix))
    ) {
      return wrapStatuses(columns[0] ?? [], width, maxLines);
    }
    const fitted = _fitLine(columns, config.gap, theme, width);
    return fitted ? [fitted] : [];
  });
}

/**
 * Colors text with a configured color.
 * @param theme Pi's color formatter.
 * @param text The text.
 * @param color A pi theme color, a CSS color name, a hex value, or `none` to keep the text as it is.
 * @returns The colored text. An unknown name leaves the text as it is.
 */
export function applyColor(theme: Pick<Theme, "fg" | "style">, text: string, color: string): string {
  if (color === "none" || !text) {
    return text;
  }
  if (hexColor.test(color)) {
    return theme.style(text, { fg: parseColor(color) });
  }
  const name = color.toLowerCase() as keyof typeof namedColors;
  if (Object.hasOwn(namedColors, name)) {
    return theme.style(text, { fg: rgbColor(...namedColors[name]) });
  }
  try {
    return theme.fg(color as ThemeColor, text);
  } catch {
    return text;
  }
}

/**
 * Tells whether `applyColor` knows a color.
 * @param theme Pi's color formatter, which knows the theme colors.
 * @param color The configured color.
 * @returns True for a hex value, a CSS color name or a color of the theme.
 */
export function isKnownColor(theme: Pick<Theme, "fg">, color: string): boolean {
  if (hexColor.test(color) || Object.hasOwn(namedColors, color.toLowerCase())) {
    return true;
  }
  try {
    theme.fg(color as ThemeColor, "");
    return true;
  } catch {
    return false;
  }
}

/** Pi shows status text on one line, so line breaks and tabs become spaces. */
function _cleanStatus(text: string | undefined): ItemValue | undefined {
  const clean = text
    ?.replace(/[\r\n\t]/gu, " ")
    .replace(/ +/gu, " ")
    .trim();
  return clean ? { text: clean } : undefined;
}

/** Keep readings intact when possible, and never carry a separator onto a new row. */
function wrapStatuses(parts: Part[], width: number, maxLines: number): string[] {
  const lines: string[] = [];
  for (const part of parts) {
    const last = lines.at(-1);
    if (last && visibleWidth(last + part.separator + part.text) <= width) {
      lines[lines.length - 1] = last + part.separator + part.text;
      continue;
    }
    if (lines.length === maxLines) {
      lines[maxLines - 1] = truncateToWidth(`${last}${part.separator}${part.text}`, width, "...");
      break;
    }
    const rows = visibleWidth(part.text) > width ? wrapTextWithAnsi(part.text, width) : [part.text];
    for (const row of rows) {
      if (lines.length === maxLines) {
        lines[maxLines - 1] = truncateToWidth(`${lines[maxLines - 1]}...`, width, "...");
        return lines;
      }
      lines.push(truncateToWidth(row, width, "..."));
    }
  }
  return lines;
}

function _joinColumn(column: readonly Part[]): string {
  return column.map((part, index) => (index === 0 ? part.text : `${part.separator}${part.text}`)).join("");
}

/**
 * Spreads the columns across the width like justified text.
 *
 * The first column starts at the left edge and the last ends at the right edge. The free space is split evenly
 * between the gaps, with the remainder going to the leftmost gaps. When the columns do not fit with `gap` spaces
 * between them, items with a priority disappear, lowest first, and then the line is clipped from the right.
 *
 * @returns The line, or undefined when no item is visible.
 */
function _fitLine(columns: Part[][], gap: number, theme: Pick<Theme, "fg">, width: number): string | undefined {
  const working = columns.map((column) => [...column]);
  // Columns that lost all their items take no gap.
  const readTexts = () => working.map(_joinColumn).filter(Boolean);
  const measureText = (texts: string[]) => texts.reduce((sum, text) => sum + visibleWidth(text), 0);
  const measure = (texts: string[]) => measureText(texts) + gap * Math.max(0, texts.length - 1);
  const droppable = working
    .flat()
    .filter((part) => part.priority !== undefined)
    .sort((a, b) => (a.priority as number) - (b.priority as number));
  let texts = readTexts();
  for (const part of droppable) {
    if (measure(texts) <= width) {
      break;
    }
    for (const column of working) {
      const index = column.indexOf(part);
      if (index >= 0) {
        column.splice(index, 1);
      }
    }
    texts = readTexts();
  }
  if (!texts.length) {
    return undefined;
  }
  const gaps = texts.length - 1;
  const free = width - measureText(texts);
  if (gaps === 0 || free < gap * gaps) {
    return _clipFromRight(texts, gap, width, theme);
  }
  const base = Math.floor(free / gaps);
  const extra = free % gaps;
  return texts.map((text, index) => (index === 0 ? text : " ".repeat(base + (index <= extra ? 1 : 0)) + text)).join("");
}

/**
 * Joins columns with the smallest gap and clips the line from the right.
 *
 * Like pi's footer, the first column is clipped with `...` when it alone is too wide. Otherwise it stays whole, and
 * later columns are clipped without a marker or dropped when no room is left.
 */
function _clipFromRight(texts: string[], gap: number, width: number, theme: Pick<Theme, "fg">): string {
  const first = texts[0] as string;
  if (visibleWidth(first) > width) {
    return truncateToWidth(first, width, theme.fg("dim", "..."));
  }
  let line = first;
  for (const text of texts.slice(1)) {
    const room = width - visibleWidth(line) - gap;
    if (room <= 0) {
      break;
    }
    line += " ".repeat(gap) + truncateToWidth(text, room, "");
  }
  return line;
}
