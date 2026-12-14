import {
  type Balance,
  clampPercent,
  commonWindows,
  createSnapshot,
  createWindow,
  findWindow,
  parseDate,
  readCount,
  readRecord,
  readString,
  showInStatus,
} from "../usage.ts";
import { type Authorization, HttpUsageProvider, hashAccount, type ProviderContext, readModelAuth } from "./provider.ts";

const tokenPlanEndpoints: Readonly<Record<string, string>> = {
  ams: "https://token-plan-ams.xiaomimimo.com/v1/platform/token_plan",
  sgp: "https://token-plan-sgp.xiaomimimo.com/v1/platform/token_plan",
  cn: "https://token-plan-cn.xiaomimimo.com/v1/platform/token_plan",
};

const balanceEndpoint = "https://api.xiaomimimo.com/v1/platform/balance";

/** Xiaomi MiMo Token Plan quota for AMS, SGP and CN regional endpoints. */
export class XiaomiTokenPlanProvider extends HttpUsageProvider {
  readonly id = "xiaomi-token-plan";
  readonly name = "Xiaomi MiMo Token Plan";
  readonly endpoints = [tokenPlanEndpoints.ams as string];
  readonly windows = [showInStatus(commonWindows.monthly), commonWindows.weekly, commonWindows.daily];

  matches(providerId: string): boolean {
    return _readTokenPlanRegion(providerId) !== undefined;
  }

  async resolveAccountKey(ctx: ProviderContext): Promise<string | null | undefined> {
    try {
      const region = _readTokenPlanRegion(ctx.model?.provider);
      const auth = await readModelAuth(ctx);
      if (!region || !auth || _isPayAsYouGoKey(auth.token)) {
        return null;
      }
      return hashAccount(`xiaomi-token-plan:${region}:${auth.token}`);
    } catch {
      return undefined;
    }
  }

  protected async authorize(ctx: ProviderContext): Promise<Authorization | undefined> {
    const region = _readTokenPlanRegion(ctx.model?.provider);
    if (!region) {
      return undefined;
    }
    const auth = await readModelAuth(ctx);
    if (!auth || _isPayAsYouGoKey(auth.token)) {
      return undefined;
    }
    return {
      headers: { Authorization: `Bearer ${auth.token}` },
      endpoints: [tokenPlanEndpoints[region] as string],
    };
  }

  protected parse(payload: unknown) {
    return parseXiaomiTokenPlan(payload);
  }
}

/** Xiaomi MiMo pay-as-you-go platform balance. */
export class XiaomiProvider extends HttpUsageProvider {
  readonly id = "xiaomi";
  readonly name = "Xiaomi MiMo";
  readonly endpoints = [balanceEndpoint];
  readonly windows = [];

  matches(providerId: string): boolean {
    return providerId === "xiaomi" || (providerId.startsWith("xiaomi-") && !providerId.startsWith("xiaomi-token-plan"));
  }

  async resolveAccountKey(ctx: ProviderContext): Promise<string | null | undefined> {
    try {
      const auth = await readModelAuth(ctx);
      if (!auth || _isTokenPlanKey(auth.token)) {
        return null;
      }
      return hashAccount(`xiaomi:${auth.token}`);
    } catch {
      return undefined;
    }
  }

  protected async authorize(ctx: ProviderContext): Promise<Authorization | undefined> {
    const auth = await readModelAuth(ctx);
    if (!auth || _isTokenPlanKey(auth.token)) {
      return undefined;
    }
    return { headers: { Authorization: `Bearer ${auth.token}` } };
  }

  protected parse(payload: unknown) {
    return parseXiaomiBalance(payload);
  }
}

/**
 * Normalizes the Xiaomi MiMo Token Plan `/v1/platform/token_plan` response.
 * @param payload Parsed response body.
 * @returns The period credit window, remaining credits and plan code, or undefined if no valid quota is present.
 */
export function parseXiaomiTokenPlan(payload: unknown) {
  const source = readRecord(payload);
  if (!source || (source.object !== undefined && source.object !== "token_plan")) {
    return undefined;
  }
  const quota = readRecord(source.quota);
  const total = readCount(quota?.total_credits);
  const used = readCount(quota?.used_credits);
  const remaining = readCount(quota?.remaining_credits);
  if (total === undefined || total <= 0 || (used === undefined && remaining === undefined)) {
    return undefined;
  }
  const usedCredits = used ?? Math.max(0, total - (remaining as number));
  const remainingCredits = remaining ?? Math.max(0, total - usedCredits);
  const period = readRecord(source.period);
  const startAt = _parseUtcTimestamp(period?.start_at);
  const resetAt = _parseUtcTimestamp(period?.end_at);
  const detected = startAt !== undefined && resetAt !== undefined ? findWindow((resetAt - startAt) / 1000) : undefined;
  const spec = detected && detected.id !== commonWindows.fiveHour.id ? detected : commonWindows.monthly;
  const windows = [createWindow(spec, clampPercent((usedCredits / total) * 100), resetAt)];
  const balances: Balance[] = [{ label: "Remaining credits", amount: remainingCredits, currency: "credits" }];
  const plan = readString(source.plan_code)?.replace(/^MIMO_TOKEN_PLAN_/iu, "");
  return createSnapshot(windows, balances, plan);
}

/**
 * Normalizes the Xiaomi MiMo pay-as-you-go `/v1/platform/balance` response.
 * @param payload Parsed response body.
 * @returns Available balances per currency, or undefined if none are reported.
 */
export function parseXiaomiBalance(payload: unknown) {
  const source = readRecord(payload);
  if (!source || (source.object !== undefined && source.object !== "balance")) {
    return undefined;
  }
  const balances: Balance[] = [];
  for (const info of Array.isArray(source.balance_infos) ? source.balance_infos : []) {
    const item = readRecord(info);
    const currency = readString(item?.currency);
    if (!currency) {
      continue;
    }
    const available = readCount(item?.total_available);
    if (available !== undefined) {
      balances.push({ label: "Available", amount: available, currency });
    }
    const cash = readCount(item?.cash_balance);
    if (cash !== undefined) {
      balances.push({ label: "Cash", amount: cash, currency });
    }
    const gift = readCount(item?.gift_balance);
    if (gift !== undefined && gift > 0) {
      balances.push({ label: "Gift", amount: gift, currency });
    }
  }
  return createSnapshot([], balances);
}

function _readTokenPlanRegion(providerId: string | undefined): string | undefined {
  return providerId?.match(/^xiaomi-token-plan-(ams|sgp|cn)(?:-.+)?$/u)?.[1];
}

function _parseUtcTimestamp(value: unknown): number | undefined {
  const text = readString(value)?.trim();
  if (!text) {
    return undefined;
  }
  // Xiaomi documents period timestamps in UTC as `YYYY-MM-DD HH:mm:ss`.
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/u.test(text)) {
    return parseDate(`${text.replace(" ", "T")}Z`);
  }
  return parseDate(text);
}

function _isPayAsYouGoKey(token: string): boolean {
  return token.startsWith("sk-");
}

function _isTokenPlanKey(token: string): boolean {
  return /^(?:t?tp)-/iu.test(token);
}
