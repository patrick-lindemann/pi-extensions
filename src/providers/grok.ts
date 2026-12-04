import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  type Balance,
  createSnapshot,
  createWindow,
  parseDate,
  readCount,
  readEpoch,
  readNumber,
  readRecord,
  readString,
  type WindowSpec,
} from "../usage.ts";
import { type Authorization, HttpUsageProvider } from "./provider.ts";

const credits: WindowSpec = { id: "credits", label: "Credits", short: "C", status: true };
const periodLabels: Record<string, string> = {
  USAGE_PERIOD_TYPE_WEEKLY: "Credits (weekly)",
  USAGE_PERIOD_TYPE_MONTHLY: "Credits (monthly)",
};

/** SuperGrok credit usage, read with the login of the Grok CLI that Grok bridges use. */
export class GrokProvider extends HttpUsageProvider {
  readonly id = "grok";
  readonly name = "Grok";
  readonly endpoints = ["https://cli-chat-proxy.grok.com/v1/billing?format=credits"];
  readonly windows = [credits];
  protected readonly headers = { "x-xai-token-auth": "xai-grok-cli" };

  matches(providerId: string): boolean {
    return providerId.includes("grok");
  }

  protected parse(payload: unknown) {
    return parseGrokUsage(payload);
  }

  /** Reads the login of the Grok CLI, which Grok bridges share. */
  protected async authorize(): Promise<Authorization | undefined> {
    const auth = await _readAuth();
    if (!auth) {
      return undefined;
    }
    return {
      headers: { Authorization: `Bearer ${auth.key}`, ...(auth.userId ? { "x-userid": auth.userId } : {}) },
    };
  }
}

/**
 * Normalizes the Grok CLI credits response.
 * @param payload Parsed body of `/v1/billing?format=credits`.
 * @returns The credit window of the current period and the prepaid balance, or undefined if neither is reported.
 */
export function parseGrokUsage(payload: unknown) {
  const source = readRecord(payload);
  const config = readRecord(source?.config);
  const period = readRecord(config?.currentPeriod);
  const onDemandUsed = readCount(readRecord(config?.onDemandUsed)?.val);
  const onDemandCap = readCount(readRecord(config?.onDemandCap)?.val);
  const usedPercent =
    readNumber(config?.creditUsagePercent) ??
    (onDemandUsed !== undefined && onDemandCap ? (onDemandUsed / onDemandCap) * 100 : undefined);
  const spec = { ...credits, label: periodLabels[String(period?.type)] ?? credits.label };
  const resetAt = parseDate(period?.end) ?? parseDate(config?.billingPeriodEnd);
  const windows = usedPercent === undefined ? [] : [createWindow(spec, usedPercent, resetAt)];
  const prepaid = readRecord(config?.prepaidBalance);
  // Proto3 JSON drops zero values, so an empty object is a balance of zero.
  const cents = prepaid ? (readCount(prepaid.val) ?? 0) : undefined;
  const balances: Balance[] =
    cents === undefined ? [] : [{ label: "Prepaid credits", amount: cents / 100, currency: "USD" }];
  return createSnapshot(windows, balances, readString(source?.subscription_tier));
}

async function _readAuth(): Promise<{ key: string; userId?: string } | undefined> {
  const path = join(process.env.GROK_HOME ?? join(homedir(), ".grok"), "auth.json");
  let entries: [string, unknown][];
  try {
    entries = Object.entries(readRecord(JSON.parse(await readFile(path, "utf8"))) ?? {});
  } catch {
    return undefined;
  }
  // SuperGrok logins are stored under `https://auth.x.ai::<client-id>`, older sessions under other scopes.
  entries.sort(([a], [b]) => Number(b.startsWith("https://auth.x.ai")) - Number(a.startsWith("https://auth.x.ai")));
  for (const [, value] of entries) {
    const entry = readRecord(value);
    const key = readString(entry?.key);
    const expiresAt = parseDate(entry?.expires_at) ?? readEpoch(entry?.expires_at);
    if (key && (expiresAt === undefined || expiresAt > Date.now())) {
      return { key, userId: readString(entry?.user_id) };
    }
  }
  return undefined;
}
