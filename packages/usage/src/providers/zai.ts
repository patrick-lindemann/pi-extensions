import {
  clampPercent,
  commonWindows,
  createSnapshot,
  createWindow,
  findWindow,
  readCount,
  readNumber,
  readRecord,
  readString,
  showInStatus,
  type UsageWindow,
  type WindowSpec,
} from "../usage.ts";
import { HttpUsageProvider } from "./provider.ts";

const mcpCalls: WindowSpec = { id: "mcp", label: "MCP tool calls (monthly)", short: "MCP" };

/** Z.ai and BigModel GLM Coding Plan limits. */
export class ZaiProvider extends HttpUsageProvider {
  readonly id = "zai";
  readonly name = "GLM Coding Plan";
  readonly endpoints = [
    "https://api.z.ai/api/monitor/usage/quota/limit",
    "https://open.bigmodel.cn/api/monitor/usage/quota/limit",
  ];
  readonly windows = [showInStatus(commonWindows.fiveHour), commonWindows.weekly, commonWindows.monthly, mcpCalls];

  matches(providerId: string): boolean {
    return /^(zai|glm)/u.test(providerId);
  }

  protected parse(payload: unknown) {
    const data = readRecord(readRecord(payload)?.data);
    const windows: UsageWindow[] = [];
    for (const limit of Array.isArray(data?.limits) ? data.limits : []) {
      const item = readRecord(limit);
      const usedPercent = item && _readPercent(item);
      const spec = item && _readSpec(item);
      if (usedPercent !== undefined && spec) {
        windows.push(createWindow(spec, usedPercent, readNumber(item?.nextResetTime)));
      }
    }
    const plan = [data?.planName, data?.plan, data?.plan_type, data?.packageName, data?.level]
      .map(readString)
      .find(Boolean);
    return createSnapshot(windows, [], plan);
  }
}

function _readSpec(item: Record<string, unknown>): WindowSpec | undefined {
  if (item.type === "TIME_LIMIT") {
    return mcpCalls;
  }
  const unit = readNumber(item.unit);
  const amount = readNumber(item.number);
  const seconds =
    unit === 3 && amount !== undefined
      ? amount * 3_600
      : unit === 6 && amount !== undefined
        ? amount * 86_400
        : undefined;
  if (seconds !== undefined) {
    const spec = findWindow(seconds) ?? (seconds >= 25 * 86_400 ? commonWindows.monthly : undefined);
    if (spec) {
      return spec;
    }
  }
  // Older payloads omit `number`, so `unit` alone identifies the window.
  if (unit === 3) {
    return commonWindows.fiveHour;
  }
  if (unit === 6) {
    return commonWindows.weekly;
  }
  if (item.type === "TOKENS_LIMIT" || item.type === "CREDIT_LIMIT") {
    return commonWindows.fiveHour;
  }
  return undefined;
}

function _readPercent(item: Record<string, unknown>): number | undefined {
  const total = readCount(item.usage);
  const current = readCount(item.currentValue);
  const remaining = readCount(item.remaining);
  if (total !== undefined && total > 0) {
    const used = current ?? (remaining !== undefined ? total - remaining : undefined);
    if (used !== undefined) {
      return clampPercent((used / total) * 100);
    }
  }
  const percentage = readCount(item.percentage);
  return percentage !== undefined ? clampPercent(percentage) : undefined;
}
