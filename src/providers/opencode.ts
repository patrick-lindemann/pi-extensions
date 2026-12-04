import {
  commonWindows,
  createSnapshot,
  createWindow,
  parseDate,
  readNumber,
  readRecord,
  showInStatus,
  type UsageWindow,
} from "../usage.ts";
import { HttpUsageProvider } from "./provider.ts";

/** OpenCode Go rolling, weekly and monthly limits. */
export class OpenCodeProvider extends HttpUsageProvider {
  readonly id = "opencode";
  readonly name = "OpenCode Go";
  readonly endpoints = ["https://opencode.ai/zen/go/v1/usage"];
  readonly windows = [showInStatus(commonWindows.fiveHour), commonWindows.weekly, commonWindows.monthly];

  matches(providerId: string): boolean {
    return providerId === "opencode" || providerId === "opencode-go";
  }

  protected parse(payload: unknown) {
    const usage = readRecord(readRecord(payload)?.usage);
    const windows: UsageWindow[] = [];
    for (const [key, spec] of [
      ["rolling", commonWindows.fiveHour],
      ["weekly", commonWindows.weekly],
      ["monthly", commonWindows.monthly],
    ] as const) {
      const window = readRecord(usage?.[key]);
      const usedPercent = readNumber(window?.percent);
      if (usedPercent !== undefined) {
        windows.push(createWindow(spec, usedPercent, parseDate(window?.resetsAt)));
      }
    }
    return createSnapshot(windows);
  }
}
