import {
  clampPercent,
  createSnapshot,
  createWindow,
  parseDate,
  readCount,
  readRecord,
  readString,
  type UsageWindow,
  type WindowSpec,
} from "../usage.ts";
import { HttpUsageProvider } from "./provider.ts";

/** Monthly quotas, in the order the status entry prefers them. */
const quotas = [
  ["premium_interactions", { id: "premium", label: "Premium requests (monthly)", short: "P", status: true }],
  ["chat", { id: "chat", label: "Chat messages (monthly)", short: "C" }],
  ["completions", { id: "completions", label: "Code completions (monthly)", short: "CC" }],
  ["code", { id: "code", label: "Code (monthly)", short: "Code" }],
] as const satisfies readonly (readonly [string, WindowSpec])[];

/** GitHub Copilot monthly quotas. */
export class CopilotProvider extends HttpUsageProvider {
  readonly id = "copilot";
  readonly name = "GitHub Copilot";
  readonly endpoints = ["https://api.github.com/copilot_internal/user"];
  readonly windows = quotas.map(([, spec]) => spec);

  matches(providerId: string): boolean {
    return providerId === "copilot" || providerId === "github-copilot" || providerId.startsWith("copilot-");
  }

  protected readonly headers = { Accept: "application/vnd.github+json" };

  protected parse(payload: unknown) {
    const source = readRecord(payload);
    const snapshots = readRecord(source?.quota_snapshots);
    if (!snapshots) {
      return undefined;
    }
    const resetAt = parseDate(source?.quota_reset_date);
    const windows: UsageWindow[] = [];
    for (const [key, spec] of quotas) {
      const quota = readRecord(snapshots[key]);
      if (!quota || quota.unlimited === true) {
        continue;
      }
      const entitlement = readCount(quota.entitlement);
      const remaining = readCount(quota.remaining);
      const percentRemaining = readCount(quota.percent_remaining);
      const usedPercent =
        entitlement !== undefined && entitlement > 0 && remaining !== undefined
          ? clampPercent(((entitlement - remaining) / entitlement) * 100)
          : percentRemaining !== undefined
            ? clampPercent(100 - percentRemaining)
            : undefined;
      if (usedPercent !== undefined) {
        windows.push(createWindow(spec, usedPercent, resetAt));
      }
    }
    return createSnapshot(windows, [], readString(source?.copilot_plan));
  }
}
