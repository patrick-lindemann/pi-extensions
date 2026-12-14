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
} from "../usage.ts";
import { HttpUsageProvider, type ProviderContext } from "./provider.ts";

const globalEndpoint = "https://api.minimax.io/v1/token_plan/remains";
const chinaEndpoint = "https://api.minimaxi.com/v1/token_plan/remains";
const statusExhausted = 2;
const statusUnlimited = 3;

/** MiniMax Token Plan (Coding Plan) interval and weekly limits per model. */
export class MiniMaxProvider extends HttpUsageProvider {
  readonly id = "minimax";
  readonly name = "MiniMax";
  readonly endpoints = [globalEndpoint];
  /** The status entry shows the text model limits. Speech, video and image quotas appear only in `/usage`. */
  readonly windows = [showInStatus(commonWindows.fiveHour), commonWindows.weekly];

  matches(providerId: string): boolean {
    return providerId.startsWith("minimax");
  }

  async fetchUsage(ctx: ProviderContext, endpoints?: readonly string[]) {
    // Keys are strictly region-bound, so never send a key to the other region's host.
    return await super.fetchUsage(ctx, endpoints ?? [_regionalEndpoint(ctx)]);
  }

  protected parse(payload: unknown) {
    const root = readRecord(payload);
    const baseResp = readRecord(root?.base_resp);
    const statusCode = readNumber(baseResp?.status_code);
    if (statusCode !== undefined && statusCode !== 0) {
      throw new Error(`MiniMax API error ${statusCode}`);
    }
    const models = root?.model_remains;
    const windows: UsageWindow[] = [];
    for (const model of Array.isArray(models) ? models : []) {
      const item = readRecord(model);
      const name = readString(item?.model_name);
      if (!item || !name) {
        continue;
      }
      const isText = name.startsWith("MiniMax-M") || name === "general";
      const interval = _readPercent(
        item,
        "current_interval_usage_count",
        "current_interval_total_count",
        "current_interval_remaining_percent",
        "current_interval_status",
      );
      if (interval !== undefined) {
        const start = _readTimestampMs(item.start_time);
        const end = _readTimestampMs(item.end_time);
        const known = start !== undefined && end !== undefined ? findWindow((end - start) / 1000) : undefined;
        const spec = known ?? { id: "interval", label: "Interval limit", short: "I" };
        windows.push(createWindow(spec, interval, end, { group: name, status: isText }));
      }
      const weekly = _readPercent(
        item,
        "current_weekly_usage_count",
        "current_weekly_total_count",
        "current_weekly_remaining_percent",
        "current_weekly_status",
      );
      if (weekly !== undefined) {
        windows.push(
          createWindow(commonWindows.weekly, weekly, _readTimestampMs(item.weekly_end_time), {
            group: name,
            status: isText,
          }),
        );
      }
    }
    return createSnapshot(windows);
  }
}

function _readTimestampMs(value: unknown): number | undefined {
  const num = readCount(value);
  if (num === undefined) {
    return undefined;
  }
  return num >= 1e9 && num < 1e11 ? num * 1000 : num;
}

function _regionalEndpoint(ctx: ProviderContext): string {
  const providerId = ctx.model?.provider ?? "";
  const baseUrl =
    ctx.model && "baseUrl" in ctx.model ? (readString((ctx.model as { baseUrl?: unknown }).baseUrl) ?? "") : "";
  return providerId.endsWith("-cn") || baseUrl.includes("minimaxi.com") ? chinaEndpoint : globalEndpoint;
}

/**
 * Reads a used percentage. The API reports `*_usage_count` as the remaining count in older responses and as the used
 * count in newer ones, so an explicit remaining percentage decides when it is present. Status 2 means exhausted and
 * status 3 means unlimited or not included in the plan.
 */
function _readPercent(
  item: Record<string, unknown>,
  countKey: string,
  totalKey: string,
  percentKey: string,
  statusKey: string,
): number | undefined {
  const status = readNumber(item[statusKey]);
  if (status === statusUnlimited) {
    return undefined;
  }
  if (status === statusExhausted) {
    return 100;
  }
  const count = readCount(item[countKey]);
  const total = readCount(item[totalKey]);
  const remainingPercent = readCount(item[percentKey]);
  if (remainingPercent !== undefined) {
    return clampPercent(100 - remainingPercent);
  }
  if (count === undefined || total === undefined || total <= 0 || count > total) {
    return undefined;
  }
  return clampPercent((count / total) * 100);
}
