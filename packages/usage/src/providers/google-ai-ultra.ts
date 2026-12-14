import {
  commonWindows,
  createSnapshot,
  createWindow,
  type Detail,
  parseDate,
  readNumber,
  readRecord,
  readString,
  showInStatus,
} from "../usage.ts";
import {
  type Authorization,
  HttpUsageProvider,
  hashAccount,
  type ProviderContext,
  readJwtAccount,
  readModelAuth,
} from "./provider.ts";

/** Native Google AI Ultra monthly allowance through Pi's `/login google-ai-ultra` OAuth credential. */
export class GoogleAiUltraProvider extends HttpUsageProvider {
  readonly id = "google-ai-ultra";
  readonly name = "Google AI Ultra";
  readonly endpoints = ["https://generativelanguage.googleapis.com/v1alpha:getUsagePerUserQuota"];
  readonly windows = [showInStatus(commonWindows.monthly)];

  matches(providerId: string): boolean {
    return providerId === "google-ai-ultra" || providerId.startsWith("google-ai-ultra-");
  }

  async resolveAccountKey(ctx: ProviderContext): Promise<string | null | undefined> {
    try {
      const auth = await readModelAuth(ctx);
      if (!auth || auth.isOAuth === false || _isGeminiApiKey(auth.token)) {
        return null;
      }
      return hashAccount(`google-ai-ultra:${readJwtAccount(auth.token) ?? auth.token}`);
    } catch {
      return undefined;
    }
  }

  protected async authorize(ctx: ProviderContext): Promise<Authorization | undefined> {
    const auth = await readModelAuth(ctx);
    if (!auth || auth.isOAuth === false || _isGeminiApiKey(auth.token)) {
      return undefined;
    }
    // Google's pooled quota endpoint expects a plain OAuth Bearer token without DPoP.
    return { headers: { Authorization: `Bearer ${auth.token}` }, plan: "AI Ultra" };
  }

  protected parse(payload: unknown) {
    return parseGoogleAiUltraUsage(payload);
  }
}

/**
 * Normalizes the Google AI Ultra pooled quota response.
 * Missing `remainingPercentage` (for example HTTP 200 `{}`) returns undefined rather than inventing 0% or 100%.
 * `modelUsages` entries describe each model's share of total monthly usage so far, not independent model caps, so they
 * appear only as `/usage` detail lines when usage is above zero.
 */
export function parseGoogleAiUltraUsage(payload: unknown) {
  const source = readRecord(payload);
  const remaining = readNumber(source?.remainingPercentage);
  if (remaining === undefined) {
    return undefined;
  }
  const remainingTenths = Math.min(1000, Math.max(0, Math.round(remaining * 10)));
  const usedPercent = (1000 - remainingTenths) / 10;
  const resetAt = parseDate(source?.resetTime);
  const windows = [createWindow(commonWindows.monthly, usedPercent, resetAt)];
  const details = usedPercent > 0 ? _readModelShares(source?.modelUsages) : [];
  return createSnapshot(windows, [], "AI Ultra", details);
}

function _readModelShares(value: unknown): Detail[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const entries: { modelId: string; share: number }[] = [];
  for (const item of value) {
    const record = readRecord(item);
    const modelId = readString(record?.modelId);
    const share = readNumber(record?.usedPercentage);
    if (modelId && share !== undefined && share >= 0 && share <= 100) {
      entries.push({ modelId, share });
    }
  }
  entries.sort((a, b) => b.share - a.share || a.modelId.localeCompare(b.modelId));
  return entries.map(({ modelId, share }) => ({
    label: `Usage share (${modelId})`,
    value: `${_formatPercent(share)}%`,
  }));
}

function _formatPercent(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

function _isGeminiApiKey(token: string): boolean {
  return token.startsWith("AIza");
}
