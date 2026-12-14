import {
  clampPercent,
  commonWindows,
  createSnapshot,
  createWindow,
  parseDate,
  readCount,
  readEpoch,
  readNumber,
  readRecord,
  readString,
  showInStatus,
} from "../usage.ts";
import { HttpUsageProvider } from "./provider.ts";

type Reading = { usedPercent: number; resetAt?: number };

/** Kimi Code subscription limits (works with Pi `/login kimi-coding` OAuth and `KIMI_API_KEY`). */
export class KimiProvider extends HttpUsageProvider {
  readonly id = "kimi";
  readonly name = "Kimi Code";
  readonly endpoints = ["https://api.kimi.com/coding/v1/usages"];
  readonly windows = [showInStatus(commonWindows.fiveHour), commonWindows.weekly, commonWindows.monthly];

  matches(providerId: string): boolean {
    return providerId.startsWith("kimi");
  }

  // The endpoint uses the user agent to identify its official CLI.
  protected readonly headers = { "User-Agent": "KimiCLI/1.5" };

  protected parse(payload: unknown) {
    const source = readRecord(payload);
    if (!source) {
      return undefined;
    }
    // The first reading of a window wins.
    const found = new Map<string, Reading>();
    const add = (id: string, reading: Reading | undefined) => {
      if (reading && !found.has(id)) {
        found.set(id, reading);
      }
    };
    for (const limit of Array.isArray(source.limits) ? source.limits : []) {
      const item = readRecord(limit);
      const minutes = _readDurationMinutes(item?.window);
      const id = minutes === 300 ? commonWindows.fiveHour.id : minutes === 7 * 24 * 60 ? commonWindows.weekly.id : "";
      add(id, _readCountWindow(item?.detail));
    }
    add(commonWindows.weekly.id, _readCountWindow(source.usage));
    add(commonWindows.monthly.id, _readCountWindow(source.usage_monthly));
    // Ratio pools can incorrectly report zero, so use them only when counts are absent.
    add(commonWindows.fiveHour.id, _readRatioWindow(source.limit5h));
    add(commonWindows.weekly.id, _readRatioWindow(source.limit7d));
    add(commonWindows.monthly.id, _readRatioWindow(source.usage_monthly));
    const windows = this.windows.flatMap((spec) => {
      const reading = found.get(spec.id);
      return reading ? [createWindow(spec, reading.usedPercent, reading.resetAt)] : [];
    });
    // The level is an enum such as `LEVEL_INTERMEDIATE`.
    const level = readString(readRecord(readRecord(source.user)?.membership)?.level)?.replace(/^LEVEL_/u, "");
    return createSnapshot(windows, [], level);
  }
}

function _readCountWindow(detail: unknown): Reading | undefined {
  const item = readRecord(detail);
  const limit = readCount(item?.limit);
  const remaining = readCount(item?.remaining);
  const used =
    readCount(item?.used) ?? (limit !== undefined && remaining !== undefined ? limit - remaining : undefined);
  if (limit === undefined || limit <= 0 || used === undefined) {
    return undefined;
  }
  return {
    usedPercent: clampPercent((used / limit) * 100),
    resetAt: _readResetTime(item),
  };
}

function _readDurationMinutes(window: unknown): number | undefined {
  const item = readRecord(window);
  const duration = readCount(item?.duration);
  if (duration === undefined || duration <= 0) {
    return undefined;
  }
  switch (item?.timeUnit) {
    case "TIME_UNIT_MINUTE":
      return duration;
    case "TIME_UNIT_HOUR":
      return duration * 60;
    case "TIME_UNIT_DAY":
      return duration * 24 * 60;
    default:
      return undefined;
  }
}

function _readRatioWindow(detail: unknown): Reading | undefined {
  const item = readRecord(detail);
  const ratio = readNumber(item?.usedRatio);
  if (ratio === undefined) {
    return undefined;
  }
  return {
    usedPercent: clampPercent(ratio <= 1 ? ratio * 100 : ratio),
    resetAt: _readResetTime(item),
  };
}

function _readResetTime(item: Record<string, unknown> | undefined): number | undefined {
  return (
    parseDate(item?.resetTime) ??
    parseDate(item?.reset_at) ??
    parseDate(item?.resetsAt) ??
    readEpoch(item?.resetTime) ??
    readEpoch(item?.reset_at)
  );
}
