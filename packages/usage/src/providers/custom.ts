import {
  commonWindows,
  createSnapshot,
  createWindow,
  readNumber,
  readRecord,
  showInStatus,
  type UsageWindow,
} from "../usage.ts";
import { HttpUsageProvider } from "./provider.ts";

const profile = [
  showInStatus(commonWindows.fiveHour),
  commonWindows.daily,
  commonWindows.weekly,
  commonWindows.monthly,
];

/** A provider without a built-in adapter, read from configured endpoints in the normalized format. */
export class CustomProvider extends HttpUsageProvider {
  readonly id: string;
  readonly name: string;
  readonly endpoints: readonly string[];
  readonly windows = profile;

  /**
   * @param id The exact Pi provider ID.
   * @param endpoints Configured HTTPS URLs, tried in order.
   */
  constructor(id: string, endpoints: readonly string[]) {
    super();
    this.id = id;
    this.name = id;
    this.endpoints = endpoints;
  }

  /**
   * Reads windows keyed by window ID, each with a used percentage and an optional reset time in milliseconds.
   * Percentages outside 0 to 100 are skipped.
   */
  protected parse(payload: unknown) {
    const source = readRecord(payload);
    const windows: UsageWindow[] = [];
    for (const spec of profile) {
      const window = readRecord(source?.[spec.id]);
      const usedPercent = readNumber(window?.usedPercent);
      if (usedPercent !== undefined && usedPercent >= 0 && usedPercent <= 100) {
        windows.push(createWindow(spec, usedPercent, readNumber(window?.resetAt)));
      }
    }
    return createSnapshot(windows);
  }
}
