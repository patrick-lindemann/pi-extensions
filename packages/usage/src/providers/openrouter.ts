import {
  type Balance,
  clampPercent,
  createSnapshot,
  createWindow,
  readNumber,
  readRecord,
  type WindowSpec,
} from "../usage.ts";
import { fetchJson, type ProviderContext, readModelToken, resolveModelAccountKey, UsageProvider } from "./provider.ts";

const keyLimit: WindowSpec = { id: "key", label: "Key limit", short: "Key", status: true };
const resetLabels: Record<string, string> = {
  daily: "Key limit (daily)",
  weekly: "Key limit (weekly)",
  monthly: "Key limit (monthly)",
};

/** OpenRouter key spending limit and account credits. */
export class OpenRouterProvider extends UsageProvider {
  readonly id = "openrouter";
  readonly name = "OpenRouter";
  readonly windows = [keyLimit];

  async resolveAccountKey(ctx: ProviderContext): Promise<string | null | undefined> {
    return await resolveModelAccountKey(ctx);
  }

  async fetchUsage(ctx: ProviderContext) {
    const token = await readModelToken(ctx);
    if (!token) {
      return undefined;
    }
    const headers = { Authorization: `Bearer ${token}` };
    // Either endpoint may fail independently (for example a regular key refused `/credits` or a
    // transient 503 on `/key`), so whichever succeeds still reports its data.
    const [keyResult, creditsResult] = await Promise.allSettled([
      fetchJson("https://openrouter.ai/api/v1/key", headers),
      fetchJson("https://openrouter.ai/api/v1/credits", headers),
    ]);
    if (keyResult.status === "rejected" && creditsResult.status === "rejected") {
      throw keyResult.reason;
    }
    const key = keyResult.status === "fulfilled" ? keyResult.value : undefined;
    const credits = creditsResult.status === "fulfilled" ? creditsResult.value : undefined;
    const snapshot = _parseOpenRouterUsage(key, credits);
    if (snapshot) {
      return snapshot;
    }
    if (keyResult.status === "rejected") {
      throw keyResult.reason;
    }
    if (creditsResult.status === "rejected") {
      throw creditsResult.reason;
    }
    return undefined;
  }
}

/**
 * Normalizes the OpenRouter key and credits responses.
 * @param key Parsed body of `/api/v1/key`.
 * @param credits Parsed body of `/api/v1/credits`, if available.
 * @returns The key limit as a window and the remaining credits as a balance, or undefined if neither is reported.
 */
function _parseOpenRouterUsage(key: unknown, credits: unknown) {
  const data = readRecord(readRecord(key)?.data);
  const limit = readNumber(data?.limit);
  const remaining = readNumber(data?.limit_remaining);
  const spec = { ...keyLimit, label: resetLabels[String(data?.limit_reset)] ?? keyLimit.label };
  const windows =
    limit && remaining !== undefined ? [createWindow(spec, clampPercent(((limit - remaining) / limit) * 100))] : [];
  const creditData = readRecord(readRecord(credits)?.data);
  const total = readNumber(creditData?.total_credits);
  const used = readNumber(creditData?.total_usage);
  const balances: Balance[] =
    total !== undefined && used !== undefined ? [{ label: "Credits", amount: total - used, currency: "USD" }] : [];
  return createSnapshot(windows, balances);
}
