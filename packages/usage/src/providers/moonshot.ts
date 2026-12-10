import { type Balance, createSnapshot, readNumber, readRecord } from "../usage.ts";
import { HttpUsageProvider, type ProviderContext } from "./provider.ts";

const globalEndpoint = "https://api.moonshot.ai/v1/users/me/balance";
const chinaEndpoint = "https://api.moonshot.cn/v1/users/me/balance";

/** Moonshot (Kimi API platform) balance. Kimi Code subscriptions use the Kimi provider. */
export class MoonshotProvider extends HttpUsageProvider {
  readonly id = "moonshotai";
  readonly name = "Moonshot";
  readonly windows = [];
  readonly endpoints = [globalEndpoint, chinaEndpoint];

  matches(providerId: string): boolean {
    return providerId.startsWith("moonshot");
  }

  async fetchUsage(ctx: ProviderContext, endpoints?: readonly string[]) {
    // A key works only in its own region, so the region of the active provider goes first.
    const regional = ctx.model?.provider.endsWith("-cn") ? [chinaEndpoint, globalEndpoint] : this.endpoints;
    return super.fetchUsage(ctx, endpoints ?? regional);
  }

  protected parse(payload: unknown, url: string) {
    const data = readRecord(readRecord(payload)?.data);
    // The global platform bills in USD and the China platform in CNY.
    const currency = new URL(url).hostname.endsWith(".cn") ? "CNY" : "USD";
    const balances: Balance[] = [];
    for (const [key, label] of [
      ["available_balance", "Available"],
      ["voucher_balance", "Vouchers"],
      ["cash_balance", "Cash"],
    ] as const) {
      const amount = readNumber(data?.[key]);
      if (amount !== undefined) {
        balances.push({ label, amount, currency });
      }
    }
    return createSnapshot([], balances);
  }
}
