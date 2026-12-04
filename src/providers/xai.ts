import { createSnapshot, readCount, readRecord } from "../usage.ts";
import { fetchJson, UsageProvider } from "./provider.ts";

/**
 * xAI API prepaid balance. The xAI inference key cannot read billing, so this provider needs a Management API key in
 * `XAI_MANAGEMENT_API_KEY` and the team ID in `XAI_TEAM_ID`.
 */
export class XaiProvider extends UsageProvider {
  readonly id = "xai";
  readonly name = "xAI API";
  readonly windows = [];

  async fetchUsage() {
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
