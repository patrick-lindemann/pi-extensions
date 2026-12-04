import {
  clampPercent,
  commonWindows,
  createSnapshot,
  createWindow,
  findWindow,
  readCount,
  readRecord,
  readString,
  showInStatus,
  type UsageWindow,
} from "../usage.ts";
import { HttpUsageProvider, type ProviderContext } from "./provider.ts";

const globalEndpoint = "https://api.minimax.io/v1/token_plan/remains";
const chinaEndpoint = "https://api.minimaxi.com/v1/token_plan/remains";

/** MiniMax Token Plan (Coding Plan) interval and weekly limits per model. */
export class MiniMaxProvider extends HttpUsageProvider {
  readonly id = "minimax";
  readonly name = "MiniMax";
  readonly endpoints = [globalEndpoint, chinaEndpoint];
  /** The status entry shows the text model limits. Speech, video and image quotas appear only in `/usage`. */
  readonly windows = [showInStatus(commonWindows.fiveHour), commonWindows.weekly];

  matches(providerId: string): boolean {
    return providerId.startsWith("minimax");
  }

  async fetchUsage(ctx: ProviderContext, endpoints?: readonly string[]) {
    // A key works only in its own region, so the region of the active provider goes first.
    const regional = ctx.model?.provider.endsWith("-cn") ? [chinaEndpoint, globalEndpoint] : this.endpoints;
    return super.fetchUsage(ctx, endpoints ?? regional);
  }

  protected parse(payload: unknown) {
    const models = readRecord(payload)?.model_remains;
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
      );
      if (interval !== undefined) {
        const start = readCount(item.start_time);
        const end = readCount(item.end_time);
        const known = start !== undefined && end !== undefined ? findWindow((end - start) / 1000) : undefined;
        const spec = known ?? { id: "interval", label: "Interval limit", short: "I" };
        windows.push(createWindow(spec, interval, end, { group: name, status: isText }));
      }
      const weekly = _readPercent(
        item,
        "current_weekly_usage_count",
        "current_weekly_total_count",
        "current_weekly_remaining_percent",
      );
      if (weekly !== undefined) {
        windows.push(
          createWindow(commonWindows.weekly, weekly, readCount(item.weekly_end_time), { group: name, status: isText }),
        );
      }
    }
    return createSnapshot(windows);
  }
}

/**
 * Reads a used percentage. The API reports `*_usage_count` as the remaining count in older responses and as the used
 * count in newer ones, so an explicit remaining percentage decides when it is present.
 */
function _readPercent(
  item: Record<string, unknown>,
  countKey: string,
  totalKey: string,
  percentKey: string,
): number | undefined {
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
