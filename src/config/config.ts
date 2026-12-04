import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { readNumber, readRecord, readString } from "../usage.ts";

const defaultDisplay = {
  barColor: "success",
  format: "{percent}%/{label} ↺{reset}",
  quotaColors: {
    normal: "dim",
    warning: { at: 80, color: "warning" },
    critical: { at: 90, color: "error" },
  },
} satisfies QuotaDisplay;

/** Settings of `usage.json`, with defaults for every missing value. */
export interface UsageConfig extends QuotaDisplay {
  refreshIntervalSeconds: number;
  /** Whether to show the output speed of the last response as its own status entry. */
  tokenSpeed: boolean;
  /** Pi provider IDs or family IDs in `/usage` tab order. Unlisted providers follow. */
  providerOrder: readonly string[];
  providers: ReadonlyMap<string, ProviderSettings>;
}

/** How the status entry and `/usage` show the quota of one provider. */
export interface QuotaDisplay {
  /** Window IDs from the provider's profile, in display order. Unset shows the windows the profile marks `status`. */
  windows?: readonly string[];
  /** Name fragments of the quota groups that `/usage` shows, case-insensitive. Unset uses the provider's default. */
  groups?: readonly string[];
  /** Color of the `/usage` bars below the warning threshold: a Pi theme color, CSS color name or hex value. */
  barColor: string;
  /** Template of one window in the status entry, with `{percent}`, `{remaining}`, `{label}` and `{reset}`. */
  format: string;
  /** Colors by used share, or false for uncolored text. */
  quotaColors: false | QuotaColors;
}

interface QuotaColors {
  normal: string;
  warning: ThresholdColor;
  critical: ThresholdColor;
}

interface ThresholdColor {
  at: number;
  color: string;
}

type ColorOverrides = Partial<Pick<QuotaColors, "normal">> & {
  warning?: Partial<ThresholdColor>;
  critical?: Partial<ThresholdColor>;
};

interface DisplayOverrides extends Partial<Omit<QuotaDisplay, "quotaColors">> {
  quotaColors?: false | ColorOverrides;
}

interface ProviderSettings extends DisplayOverrides {
  endpoints?: readonly string[];
  enabled?: boolean;
}

/**
 * Reads the optional configuration without writing or migrating it.
 *
 * @param paths JSON files to try in order. Defaults to `usage.json` in Pi's agent directory, then the
 *   `usage-footer.json` of earlier versions.
 * @returns Validated settings from the first readable file. Invalid JSON or no readable file uses defaults.
 */
export async function loadConfig(paths: string | readonly string[] = _defaultPaths()): Promise<UsageConfig> {
  for (const path of typeof paths === "string" ? [paths] : paths) {
    let text: string;
    try {
      text = await readFile(path, "utf8");
    } catch {
      continue;
    }
    try {
      return _parseConfig(JSON.parse(text));
    } catch {
      break;
    }
  }
  return _parseConfig(undefined);
}

function _defaultPaths(): string[] {
  const dir = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
  return [join(dir, "usage.json"), join(dir, "usage-footer.json")];
}

/**
 * Resolves display settings by applying family overrides before exact provider overrides.
 * @param config Loaded configuration.
 * @param id The exact Pi provider ID.
 * @param family The built-in provider family, if it differs from the exact ID.
 * @returns The windows, template and colors to use for this provider.
 */
export function resolveDisplay(config: UsageConfig, id: string, family: string): QuotaDisplay {
  const familyDisplay = _mergeDisplay(config, config.providers.get(family));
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

function _readNames(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  return value.filter((id): id is string => typeof id === "string" && id.trim() !== "");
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

function _readThreshold(value: unknown): Partial<ThresholdColor> {
  const source = readRecord(value);
  const at = readNumber(source?.at);
  return { at: at !== undefined && at >= 0 && at <= 100 ? at : undefined, color: readString(source?.color)?.trim() };
}

function _readDisplay(source: Record<string, unknown> | undefined): DisplayOverrides {
  const colors = readRecord(source?.quotaColors);
  return {
    windows: _readNames(source?.windows),
    groups: _readNames(source?.groups),
    barColor: readString(source?.barColor)?.trim(),
    format: readString(source?.format),
    quotaColors:
      source?.quotaColors === false
        ? false
        : colors && {
            normal: readString(colors.normal)?.trim(),
            warning: _readThreshold(colors.warning),
            critical: _readThreshold(colors.critical),
          },
  };
}

function _mergeDisplay(base: QuotaDisplay, override: DisplayOverrides | undefined): QuotaDisplay {
  const colors = override?.quotaColors;
  let quotaColors = base.quotaColors;
  if (colors === false) {
    quotaColors = false;
  } else if (colors) {
    const fallback = base.quotaColors || defaultDisplay.quotaColors;
    quotaColors = {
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
  return {
    windows: override?.windows ?? base.windows,
    groups: override?.groups ?? base.groups,
    barColor: override?.barColor ?? base.barColor,
    format: override?.format ?? base.format,
    quotaColors,
  };
}

function _parseConfig(value: unknown): UsageConfig {
  const source = readRecord(value);
  const providers = new Map<string, ProviderSettings>();
  for (const [id, value] of Object.entries(readRecord(source?.providers) ?? {})) {
    const provider = readRecord(value);
    if (!provider) {
      continue;
    }
    const raw = provider.endpoints;
    const urls = (Array.isArray(raw) ? raw : [raw]).map(_readEndpoint).filter((url) => url !== undefined);
    providers.set(id, {
      ..._readDisplay(provider),
      endpoints: urls.length ? urls : undefined,
      enabled: typeof provider.enabled === "boolean" ? provider.enabled : undefined,
    });
  }
  const interval = readNumber(source?.refreshIntervalSeconds);
  const refreshIntervalSeconds =
    interval !== undefined && Number.isInteger(interval) && interval >= 0 && interval * 1000 <= 2 ** 31 - 1
      ? interval
      : 60;
  const providerOrder = _readNames(source?.providerOrder) ?? [];
  const tokenSpeed = source?.tokenSpeed === true;
  return {
    ..._mergeDisplay(defaultDisplay, _readDisplay(source)),
    refreshIntervalSeconds,
    tokenSpeed,
    providerOrder,
    providers,
  };
}
