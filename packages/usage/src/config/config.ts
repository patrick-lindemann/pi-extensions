import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { readNumber, readRecord, readString } from "../usage.ts";

/** How `{reset}` shows the time until a window resets: a countdown, the local clock time, or both. */
export type ResetFormat = "compact" | "clock" | "both";

const resetFormats: readonly ResetFormat[] = ["compact", "clock", "both"];

/** The `display` keys that the root and every provider can override. */
const displayKeys = ["format", "separator", "resetFormat", "barColor", "colors", "staleMarker", "notify"] as const;

/** Settings of `usage.json`, with defaults for every missing value. */
export interface UsageConfig {
  /** Seconds between periodic refreshes. `0` stops polling. */
  refreshIntervalSeconds: number;
  /** Pi provider IDs or family IDs in `/usage` tab order. Unlisted providers follow. */
  providerOrder: readonly string[];
  /** The output speed of the last response as the status entry `pi-usage.tps`. */
  speed: SpeedDisplay;
  display: DisplaySettings;
  providers: ReadonlyMap<string, ProviderSettings>;
}

/** The output speed of the last response as the status entry `pi-usage.tps`. */
export interface SpeedDisplay {
  enabled: boolean;
  /** Template of the entry, with `{value}` for the tokens per second. */
  format: string;
  /** Color of the entry: a Pi theme color, CSS color name or hex value. */
  color: string;
}

/** How the status entry and `/usage` show the quota of one provider. */
export interface Display {
  /** Window IDs from the provider's profile, in display order. Unset shows the windows the profile marks `status`. */
  windows?: readonly string[];
  /** Name fragments of the quota groups that `/usage` shows, case-insensitive. Unset uses the provider's default. */
  groups?: readonly string[];
  /** Optional marker for the last good reading after a failed refresh. */
  staleMarker?: string | false;
  /** Warn on upward threshold crossings in Pi's UI only. */
  notify?: boolean | "critical";
  /** One window in the status entry, with `{percent}`, `{remaining}`, `{label}`, `{reset}` and `{stale}`. */
  format: string;
  /** Text that joins the windows in the status entry. */
  separator: string;
  /** Format of `{reset}`. */
  resetFormat: ResetFormat;
  /** Color of the `/usage` bars below the warning threshold: a Pi theme color, CSS color name or hex value. */
  barColor: string;
  /** Width of the `/usage` bars in characters. */
  barWidth: number;
  /** Colors by used share, or false for uncolored text and bars. */
  colors: false | DisplayColors;
}

/** The settings of the status entry and `/usage` as a whole, with the `display` settings of every provider. */
export interface DisplaySettings extends Display {
  /** Whether the status line shows the usage of the active model. */
  status: boolean;
  /** Whether the provider of the active model stays the first `/usage` tab. */
  pinActiveProvider: boolean;
}

export interface DisplayColors {
  /** Color below the warning threshold: a Pi theme color, CSS color name or hex value. */
  normal: string;
  warning: ThresholdColor;
  critical: ThresholdColor;
}

export interface ThresholdColor {
  /** Used share in percent from which the color applies. */
  at: number;
  color: string;
}

type ColorOverrides = Partial<Pick<DisplayColors, "normal">> & {
  warning?: Partial<ThresholdColor>;
  critical?: Partial<ThresholdColor>;
};

/** The `display` settings that the root and a provider can override, with the windows and groups next to them. */
interface DisplayOverrides extends Partial<Omit<Display, "barWidth" | "colors">> {
  colors?: false | ColorOverrides;
}

export interface ProviderSettings extends DisplayOverrides {
  /** HTTPS URLs that replace the bundled endpoints of the provider. */
  endpoints?: readonly string[];
  /** False turns the provider off in the status line and in `/usage`. */
  enabled?: boolean;
}

/** A loaded configuration with the problems found in the file. */
export interface LoadedConfig {
  config: UsageConfig;
  /** One message per unreadable file, invalid value and unknown key. Empty when the file has no problem. */
  warnings: string[];
}

const defaultSpeed: SpeedDisplay = { enabled: false, format: "TPS{value}", color: "dim" };

export const defaultColors: DisplayColors = {
  normal: "dim",
  warning: { at: 80, color: "warning" },
  critical: { at: 90, color: "error" },
};

const defaultDisplay: DisplaySettings = {
  status: true,
  notify: false,
  staleMarker: "(stale)",
  format: "{percent}%/{label} ↺{reset}",
  separator: " ",
  resetFormat: "compact",
  barWidth: 30,
  barColor: "success",
  pinActiveProvider: true,
  colors: defaultColors,
};

type Warn = (message: string) => void;

/**
 * Reads the configuration without writing or migrating it.
 * @param path The JSON file to read. Defaults to `usage.json` in Pi's agent directory.
 * @returns Validated settings with defaults for every missing or invalid value, and a warning for each problem. A
 *   missing file uses the defaults without a warning.
 */
export async function loadConfig(path: string = join(getAgentDir(), "usage.json")): Promise<LoadedConfig> {
  const warnings: string[] = [];
  const warn: Warn = (message) => warnings.push(message);
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      warn(`Cannot read ${path}: ${(error as Error).message}`);
    }
    return { config: _parseConfig(undefined, warn), warnings };
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    warn(`Invalid JSON in ${path}: ${(error as Error).message}`);
  }
  return { config: _parseConfig(value, warn), warnings };
}

/**
 * Resolves display settings by applying family overrides before exact provider overrides.
 * @param config Loaded configuration.
 * @param id The exact Pi provider ID.
 * @param family The built-in provider family, if it differs from the exact ID.
 * @returns The windows, templates and colors to use for this provider.
 */
export function resolveDisplay(config: UsageConfig, id: string, family: string): Display {
  const familyDisplay = _mergeDisplay(config.display, config.providers.get(family));
  return id === family ? familyDisplay : _mergeDisplay(familyDisplay, config.providers.get(id));
}

/**
 * Tells whether the configuration turns a provider off.
 * @param config Loaded configuration.
 * @param id The exact Pi provider ID.
 * @param family The built-in provider family.
 * @returns False if `enabled: false` is set for the exact ID, or for the family without an exact setting.
 */
export function isEnabled(config: Pick<UsageConfig, "providers">, id: string, family: string): boolean {
  return config.providers.get(id)?.enabled ?? config.providers.get(family)?.enabled ?? true;
}

function _invalid(path: string, value: unknown, expected: string): string {
  return `Invalid value for "${path}": ${JSON.stringify(value)}. Use ${expected}.`;
}

function _unknownKeys(source: Record<string, unknown>, known: readonly string[], path: string, warn: Warn): void {
  for (const key of Object.keys(source)) {
    if (key !== "$schema" && !known.includes(key)) {
      warn(`Unknown key "${path}${key}".`);
    }
  }
}

/** Reads a field with a fallback for a missing or invalid value, which gets a warning. */
function _readValue<T>(
  value: unknown,
  fallback: T,
  path: string,
  expected: string,
  warn: Warn,
  read: (value: unknown) => T | undefined,
): T {
  if (value === undefined) {
    return fallback;
  }
  const result = read(value);
  if (result === undefined) {
    warn(_invalid(path, value, expected));
    return fallback;
  }
  return result;
}

function _readBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function _readText(value: unknown): string | undefined {
  return readString(value)?.trim() || undefined;
}

/** Reads a list, or undefined for a missing value or a value that is not a list. Invalid entries are dropped with a warning. */
function _readList<T>(
  value: unknown,
  path: string,
  expected: string,
  warn: Warn,
  read: (item: unknown) => T | undefined,
): T[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    warn(_invalid(path, value, expected));
    return undefined;
  }
  const valid = value.map(read).filter((item): item is T => item !== undefined);
  if (valid.length !== value.length) {
    warn(
      _invalid(
        path,
        value.filter((item) => read(item) === undefined),
        expected,
      ),
    );
  }
  return valid;
}

function _readEndpoint(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const url = URL.parse(value);
  if (url?.protocol === "https:" && !url.username && !url.password) {
    return url.href;
  }
  return undefined;
}

function _readThreshold(value: unknown, path: string, warn: Warn): Partial<ThresholdColor> {
  const source = readRecord(value);
  if (!source) {
    if (value !== undefined) {
      warn(_invalid(path, value, "an object with at and color"));
    }
    return {};
  }
  _unknownKeys(source, ["at", "color"], `${path}.`, warn);
  return {
    at: _readValue(source.at, undefined, `${path}.at`, "a number from 0 to 100", warn, (at) => {
      const number = readNumber(at);
      return number !== undefined && number >= 0 && number <= 100 ? number : undefined;
    }),
    color: _readValue(source.color, undefined, `${path}.color`, "a color", warn, _readText),
  };
}

function _readColors(value: unknown, path: string, warn: Warn): ColorOverrides | false | undefined {
  if (value === undefined || value === false) {
    return value;
  }
  const source = readRecord(value);
  if (!source) {
    warn(_invalid(path, value, "false or an object with normal, warning and critical"));
    return undefined;
  }
  _unknownKeys(source, ["normal", "warning", "critical"], `${path}.`, warn);
  return {
    normal: _readValue(source.normal, undefined, `${path}.normal`, "a color", warn, _readText),
    warning: _readThreshold(source.warning, `${path}.warning`, warn),
    critical: _readThreshold(source.critical, `${path}.critical`, warn),
  };
}

/** Reads the keys that the root `display` and the `display` of a provider share. The caller checks unknown keys. */
function _readDisplayKeys(source: Record<string, unknown>, path: string, warn: Warn): DisplayOverrides {
  return {
    format: _readValue(source.format, undefined, `${path}format`, "a template", warn, _readText),
    staleMarker: _readValue(source.staleMarker, undefined, `${path}staleMarker`, "a marker or false", warn, (value) =>
      value === false ? false : _readText(value),
    ),
    notify: _readValue(source.notify, undefined, `${path}notify`, 'true, false or "critical"', warn, (value) =>
      value === "critical" ? ("critical" as const) : _readBoolean(value),
    ),
    separator: _readValue(source.separator, undefined, `${path}separator`, "a string", warn, (separator) =>
      typeof separator === "string" ? separator : undefined,
    ),
    resetFormat: _readValue(
      source.resetFormat,
      undefined,
      `${path}resetFormat`,
      "compact, clock or both",
      warn,
      (value) => resetFormats.find((format) => format === value),
    ),
    barColor: _readValue(source.barColor, undefined, `${path}barColor`, "a color", warn, _readText),
    colors: _readColors(source.colors, `${path}colors`, warn),
  };
}

function _readSpeed(value: unknown, warn: Warn): SpeedDisplay {
  if (value === undefined || typeof value === "boolean") {
    return { ...defaultSpeed, enabled: value === true };
  }
  const source = readRecord(value);
  if (!source) {
    warn(_invalid("speed", value, "true, false or an object with enabled, format and color"));
    return defaultSpeed;
  }
  _unknownKeys(source, ["enabled", "format", "color"], "speed.", warn);
  return {
    enabled: _readValue(source.enabled, false, "speed.enabled", "true or false", warn, _readBoolean),
    format: _readValue(source.format, defaultSpeed.format, "speed.format", "a template", warn, _readText),
    color: _readValue(source.color, defaultSpeed.color, "speed.color", "a color", warn, _readText),
  };
}

function _readProvider(id: string, value: unknown, warn: Warn): ProviderSettings | undefined {
  const source = readRecord(value);
  if (!source) {
    warn(_invalid(`providers.${id}`, value, "an object"));
    return undefined;
  }
  const path = `providers.${id}.`;
  _unknownKeys(source, ["enabled", "endpoints", "windows", "groups", "display"], path, warn);
  const display = readRecord(source.display);
  if (display) {
    _unknownKeys(display, displayKeys, `${path}display.`, warn);
  } else if (source.display !== undefined) {
    warn(_invalid(`${path}display`, source.display, "an object"));
  }
  // A single endpoint is short for a list with one URL. Without a valid URL, the provider keeps its bundled ones.
  const endpoints =
    Array.isArray(source.endpoints) || source.endpoints === undefined ? source.endpoints : [source.endpoints];
  const urls = _readList(
    endpoints,
    `${path}endpoints`,
    "a list of HTTPS URLs without credentials",
    warn,
    _readEndpoint,
  );
  return {
    ..._readDisplayKeys(display ?? {}, `${path}display.`, warn),
    windows: _readList(source.windows, `${path}windows`, "a list of window IDs", warn, readString),
    groups: _readList(source.groups, `${path}groups`, "a list of group names", warn, readString),
    endpoints: urls?.length ? urls : undefined,
    enabled: _readValue(source.enabled, undefined, `${path}enabled`, "true or false", warn, _readBoolean),
  };
}

function _mergeDisplay(base: Display, override: DisplayOverrides | undefined): Display {
  const colors = override?.colors;
  let merged = base.colors;
  if (colors === false) {
    merged = false;
  } else if (colors) {
    const baseColors = base.colors;
    const fallback = baseColors === false ? defaultColors : baseColors;
    merged = {
      normal: colors.normal ?? fallback.normal,
      warning: {
        at: colors.warning?.at ?? fallback.warning.at,
        color: colors.warning?.color ?? fallback.warning.color,
      },
      critical: {
        at: colors.critical?.at ?? fallback.critical.at,
        color: colors.critical?.color ?? fallback.critical.color,
      },
    };
  }
  const windows = override?.windows ?? base.windows;
  const groups = override?.groups ?? base.groups;
  return {
    ...(windows === undefined ? {} : { windows }),
    ...(groups === undefined ? {} : { groups }),
    format: override?.format ?? base.format,
    staleMarker: override?.staleMarker ?? base.staleMarker,
    notify: override?.notify ?? base.notify,
    separator: override?.separator ?? base.separator,
    resetFormat: override?.resetFormat ?? base.resetFormat,
    barColor: override?.barColor ?? base.barColor,
    barWidth: base.barWidth,
    colors: merged,
  };
}

function _parseConfig(value: unknown, warn: Warn): UsageConfig {
  const source = readRecord(value);
  if (!source && value !== undefined) {
    warn(_invalid("the configuration", value, "a JSON object"));
  }
  const root = source ?? {};
  _unknownKeys(
    root,
    ["refreshIntervalSeconds", "providerOrder", "speed", "display", "providers", "windows", "groups"],
    "",
    warn,
  );
  const refreshIntervalSeconds = _readValue(
    root.refreshIntervalSeconds,
    60,
    "refreshIntervalSeconds",
    "an integer from 0 to 2147483",
    warn,
    (seconds) => {
      const number = readNumber(seconds);
      return number !== undefined && Number.isInteger(number) && number >= 0 && number * 1000 <= 2 ** 31 - 1
        ? number
        : undefined;
    },
  );
  const providerOrder =
    _readList(root.providerOrder, "providerOrder", "a list of provider IDs", warn, readString) ?? [];
  const windows = _readList(root.windows, "windows", "a list of window IDs", warn, readString);
  const groups = _readList(root.groups, "groups", "a list of group names", warn, readString);
  const speed = _readSpeed(root.speed, warn);
  const display = readRecord(root.display);
  if (display) {
    _unknownKeys(display, [...displayKeys, "status", "barWidth", "pinActiveProvider"], "display.", warn);
  } else if (root.display !== undefined) {
    warn(_invalid("display", root.display, "an object"));
  }
  const status = _readValue(display?.status, true, "display.status", "true or false", warn, _readBoolean);
  const overrides = _readDisplayKeys(display ?? {}, "display.", warn);
  const barWidth = _readValue(display?.barWidth, 30, "display.barWidth", "a positive integer", warn, (width) => {
    const number = readNumber(width);
    return number !== undefined && Number.isInteger(number) && number > 0 ? number : undefined;
  });
  const pinActiveProvider = _readValue(
    display?.pinActiveProvider,
    true,
    "display.pinActiveProvider",
    "true or false",
    warn,
    _readBoolean,
  );
  const providers = new Map<string, ProviderSettings>();
  const settings = readRecord(root.providers);
  if (!settings && root.providers !== undefined) {
    warn(_invalid("providers", root.providers, "an object with one object per provider ID"));
  }
  for (const [id, provider] of Object.entries(settings ?? {})) {
    const parsed = _readProvider(id, provider, warn);
    if (parsed) {
      providers.set(id, parsed);
    }
  }
  return {
    refreshIntervalSeconds,
    providerOrder,
    speed,
    display: {
      ..._mergeDisplay(defaultDisplay, { ...overrides, windows, groups }),
      status,
      barWidth,
      pinActiveProvider,
    },
    providers,
  };
}
