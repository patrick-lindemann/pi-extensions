import type { Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import { parseColor, rgbColor } from "@earendil-works/pi-tui";
import namedColors from "color-name";
import type { Display, DisplayColors, ResetFormat } from "./config/config.ts";
import type { Snapshot, UsageWindow, WindowSpec } from "./usage.ts";

const secondsPerDay = 86_400;

/**
 * Formats the selected quota windows as the status text.
 * @param snapshot The last successful provider response, if available.
 * @param profile The provider's profile. Unless `display.windows` is set, the status shows the entries marked `status`.
 * @param display Resolved window order, templates, separator and color rules.
 * @param theme Pi's color formatter.
 * @param stale Whether the last refresh failed.
 * @returns Quota text with warning colors, or undefined when no selected window is available.
 */
export function formatQuota(
  snapshot: Snapshot | undefined,
  profile: readonly WindowSpec[],
  display: Display,
  theme: Pick<Theme, "fg" | "style">,
  stale = false,
): string | undefined {
  const parts: string[] = [];
  const marker = stale && display.staleMarker ? display.staleMarker : "";
  const ids = display.windows ?? profile.filter((spec) => spec.status).map((spec) => spec.id);
  for (const id of ids) {
    const window = snapshot?.windows.find((item) => item.id === id);
    if (!window) {
      continue;
    }
    const short = profile.find((spec) => spec.id === id)?.short ?? id;
    const text = _formatWindow(display.format, short, window, display.resetFormat, marker);
    if (!text) {
      continue;
    }
    const colors = display.colors;
    parts.push(
      colors ? applyColor(theme, text, ...selectColor(colors, window.usedPercent, [colors.normal, "dim"])) : text,
    );
  }
  if (!parts.length) {
    return undefined;
  }
  const suffix = marker && !display.format.includes("{stale}") ? ` ${marker}` : "";
  return parts.join(display.separator) + suffix;
}

/**
 * Selects the color for a used share of a quota.
 * @param colors The warning and critical thresholds with their colors, or false for no warning colors.
 * @param usedPercent The used share of the window.
 * @param normal The color and fallback theme color below the warning threshold.
 * @returns The configured color and the theme color to use when the configured one is unknown.
 */
export function selectColor(
  colors: false | DisplayColors,
  usedPercent: number,
  normal: [string, ThemeColor],
): [string, ThemeColor] {
  const used = Math.round(usedPercent);
  if (colors && used >= colors.critical.at) {
    return [colors.critical.color, "error"];
  }
  if (colors && used >= colors.warning.at) {
    return [colors.warning.color, "warning"];
  }
  return normal;
}

/**
 * Colors text with a configured color.
 * @param theme Pi's color formatter.
 * @param text The text.
 * @param color A hex value, a CSS color name or a Pi theme color.
 * @param fallback The theme color for names that are neither.
 * @returns The colored text.
 */
export function applyColor(
  theme: Pick<Theme, "fg" | "style">,
  text: string,
  color: string,
  fallback: ThemeColor,
): string {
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

/**
 * Formats the time until a window resets.
 * @param window The quota window.
 * @param format Whether to show a countdown such as `1h12m` or `3d4h`, the local clock time such as `15:30`, which
 *   names the weekday when the reset is more than a day away, or both.
 * @returns The reset time, or undefined when it is unknown.
 */
export function formatReset(window: Pick<UsageWindow, "resetAt">, format: ResetFormat): string | undefined {
  if (!window.resetAt || !Number.isFinite(window.resetAt)) {
    return undefined;
  }
  const seconds = Math.max(0, Math.round((window.resetAt - Date.now()) / 1000));
  if (format === "clock") {
    return _formatClock(window.resetAt, seconds);
  }
  const countdown = _formatCountdown(seconds);
  return format === "both" ? `${countdown} (${_formatClock(window.resetAt, seconds)})` : countdown;
}

function _formatCountdown(seconds: number): string {
  const days = Math.floor(seconds / secondsPerDay);
  const hours = Math.floor((seconds % secondsPerDay) / 3_600);
  const minutes = Math.floor((seconds % 3_600) / 60);
  return days ? `${days}d${hours}h` : hours ? `${hours}h${minutes}m` : `${minutes}m`;
}

function _formatClock(resetAt: number, seconds: number): string {
  return new Date(resetAt).toLocaleTimeString(undefined, {
    ...(seconds > secondsPerDay ? { weekday: "short" } : {}),
    hour: "2-digit",
    minute: "2-digit",
  });
}

function _formatWindow(
  template: string,
  label: string,
  window: UsageWindow,
  resetFormat: ResetFormat,
  marker: string,
): string {
  const used = Math.round(window.usedPercent);
  const reset = formatReset(window, resetFormat);
  // Remove only decoration touching a missing reset. A preceding % or {stale} belongs to another field.
  const format = reset ? template.replaceAll("{reset}", reset) : template.replace(/\s*[^\w\s{}%]*\{reset\}/gu, "");
  return format
    .replaceAll("{percent}", String(used))
    .replaceAll("{remaining}", String(Math.max(0, 100 - used)))
    .replaceAll("{label}", label)
    .replace(/(\s*)\{stale\}/gu, (_match, space: string) => (marker ? space + marker : ""))
    .trim();
}
