import { type Balance, createSnapshot, type Detail, parseDate, readCount, readRecord } from "../usage.ts";
import { HttpUsageProvider } from "./provider.ts";

/** Vercel AI Gateway credit balance and Token Pass status. */
export class VercelAiGatewayProvider extends HttpUsageProvider {
  readonly id = "vercel-ai-gateway";
  readonly name = "Vercel AI Gateway";
  readonly endpoints = ["https://ai-gateway.vercel.sh/v1/credits"];
  readonly windows = [];

  matches(providerId: string): boolean {
    return providerId === "vercel-ai-gateway" || providerId.startsWith("vercel-ai-gateway-");
  }

  protected parse(payload: unknown) {
    return parseVercelGatewayCredits(payload);
  }
}

/**
 * Normalizes the Vercel AI Gateway `/v1/credits` response.
 * @param payload Parsed response body.
 * @returns Credit balance, total spent and optional Token Pass remaining balance in USD.
 */
export function parseVercelGatewayCredits(payload: unknown) {
  const source = readRecord(payload);
  const balances: Balance[] = [];
  const balance = readCount(source?.balance);
  if (balance !== undefined) {
    balances.push({ label: "Balance", amount: balance, currency: "USD" });
  }
  const totalUsed = readCount(source?.total_used);
  if (totalUsed !== undefined) {
    balances.push({ label: "Total used", amount: totalUsed, currency: "USD" });
  }
  const details: Detail[] = [];
  const tokenPass = readRecord(source?.token_pass);
  const passRemaining = readCount(tokenPass?.remaining);
  if (passRemaining !== undefined) {
    balances.push({ label: "Token Pass remaining", amount: passRemaining, currency: "USD" });
    const resetAt = parseDate(tokenPass?.resets_at);
    if (resetAt !== undefined) {
      details.push({ label: "Token Pass resets", value: new Date(resetAt).toISOString().slice(0, 10) });
    }
  }
  return createSnapshot([], balances, undefined, details);
}
