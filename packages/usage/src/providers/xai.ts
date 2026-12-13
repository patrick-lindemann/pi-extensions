import { createSnapshot, readCount, readRecord } from "../usage.ts";
import { fetchGrokBilling, grokBillingHeaders, grokCreditsWindow } from "./grok.ts";
import {
  fetchJson,
  hashAccount,
  type ProviderContext,
  readJwtAccount,
  readModelAuth,
  UsageProvider,
} from "./provider.ts";

/**
 * xAI usage across both Pi routes:
 * - Pi `/login xai` OAuth (SuperGrok / X Premium) reads subscription credits from `cli-chat-proxy.grok.com/v1/billing`.
 * - API-key mode reads prepaid team credits via `XAI_MANAGEMENT_API_KEY` and `XAI_TEAM_ID` (inference keys cannot read
 *   billing and are never sent to billing endpoints).
 */
export class XaiProvider extends UsageProvider {
  readonly id = "xai";
  readonly name = "xAI";
  readonly windows = [grokCreditsWindow];

  matches(providerId: string): boolean {
    return providerId === "xai" || providerId.startsWith("xai-");
  }

  async resolveAccountKey(ctx: ProviderContext): Promise<string | null | undefined> {
    if (ctx.model && ctx.modelRegistry.isUsingOAuth?.(ctx.model)) {
      try {
        const auth = await readModelAuth(ctx);
        if (!auth) {
          return null;
        }
        return hashAccount(`xai-oauth:${readJwtAccount(auth.token) ?? auth.token}`);
      } catch {
        return undefined;
      }
    }
    const key = process.env.XAI_MANAGEMENT_API_KEY;
    const team = process.env.XAI_TEAM_ID;
    return key && team ? hashAccount(`xai-mgmt:${team}:${key}`) : null;
  }

  async fetchUsage(ctx: ProviderContext, endpoints?: readonly string[]) {
    if (ctx.model && ctx.modelRegistry.isUsingOAuth?.(ctx.model)) {
      const auth = await readModelAuth(ctx);
      if (!auth) {
        return undefined;
      }
      return await fetchGrokBilling({ ...grokBillingHeaders, Authorization: `Bearer ${auth.token}` }, endpoints);
    }
    const key = process.env.XAI_MANAGEMENT_API_KEY;
    const team = process.env.XAI_TEAM_ID;
    if (!key || !team) {
      return undefined;
    }
    const url = `https://management-api.x.ai/v1/billing/teams/${encodeURIComponent(team)}/prepaid/balance`;
    return parseXaiBalance(await fetchJson(url, { Authorization: `Bearer ${key}` }));
  }
}

/**
 * Normalizes the xAI prepaid balance response.
 * @param payload Parsed response body.
 * @returns The posted prepaid balance in USD, or undefined if the response has no total.
 */
export function parseXaiBalance(payload: unknown) {
  // The ledger counts top-ups as negative cents, so a balance of $10 arrives as "-1000".
  const cents = readCount(readRecord(readRecord(payload)?.total)?.val);
  return cents === undefined
    ? undefined
    : createSnapshot([], [{ label: "Prepaid credits", amount: -cents / 100, currency: "USD" }]);
}
