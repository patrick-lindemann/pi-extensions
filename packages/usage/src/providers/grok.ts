import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  type Balance,
  clampPercent,
  createSnapshot,
  createWindow,
  parseDate,
  readCount,
  readEpoch,
  readNumber,
  readRecord,
  readString,
  type Snapshot,
  type WindowSpec,
} from "../usage.ts";
import { fetchJson, hashAccount, type ProviderContext, UsageProvider } from "./provider.ts";

export const grokCreditsWindow: WindowSpec = { id: "credits", label: "Credits", short: "C", status: true };
export const grokCreditsEndpoint = "https://cli-chat-proxy.grok.com/v1/billing?format=credits";
export const grokUnifiedEndpoint = "https://cli-chat-proxy.grok.com/v1/billing";
export const grokBillingHeaders: Readonly<Record<string, string>> = { "x-xai-token-auth": "xai-grok-cli" };

const periodLabels: Record<string, string> = {
  USAGE_PERIOD_TYPE_WEEKLY: "Credits (weekly)",
  USAGE_PERIOD_TYPE_MONTHLY: "Credits (monthly)",
};

/** Stored Grok CLI login token read from `~/.grok/auth.json`. */
export interface GrokCliAuth {
  key: string;
  userId?: string;
}

export type GrokAuthReader = () => Promise<GrokCliAuth | undefined>;

/** SuperGrok credit usage, read with the login of the Grok CLI that Grok bridges use. */
export class GrokProvider extends UsageProvider {
  readonly id = "grok";
  readonly name = "Grok";
  readonly windows = [grokCreditsWindow];
  private readonly readAuth: GrokAuthReader;

  constructor(readAuth: GrokAuthReader = _readAuth) {
    super();
    this.readAuth = readAuth;
  }

  matches(providerId: string): boolean {
    return providerId.includes("grok");
  }

  async resolveAccountKey(): Promise<string | null | undefined> {
    const auth = await this.readAuth();
    if (!auth) {
      return null;
    }
    return hashAccount(`grok-cli:${auth.userId ?? auth.key}`);
  }

  async fetchUsage(_ctx: ProviderContext, endpoints?: readonly string[]): Promise<Snapshot | undefined> {
    const auth = await this.readAuth();
    if (!auth) {
      return undefined;
    }
    const headers = {
      ...grokBillingHeaders,
      Authorization: `Bearer ${auth.key}`,
      ...(auth.userId ? { "x-userid": auth.userId } : {}),
    };
    return await fetchGrokBilling(headers, endpoints);
  }
}

/**
 * Reads SuperGrok or X Premium billing from `cli-chat-proxy.grok.com`, falling back to unified monthly billing when
 * the `?format=credits` response reports `isUnifiedBillingUser: true` without a credit percentage.
 */
export async function fetchGrokBilling(
  headers: Record<string, string>,
  endpoints?: readonly string[],
): Promise<Snapshot | undefined> {
  if (endpoints?.length) {
    for (const [index, url] of endpoints.entries()) {
      try {
        const snapshot = parseGrokUsage(await fetchJson(url, headers));
        if (snapshot) {
          return snapshot;
        }
      } catch (error) {
        if (index === endpoints.length - 1) {
          throw error;
        }
      }
    }
    return undefined;
  }
  const creditsPayload = await fetchJson(grokCreditsEndpoint, headers);
  const creditsConfig = readRecord(readRecord(creditsPayload)?.config);
  const parsedCredits = parseGrokUsage(creditsPayload);
  // Unified-billing accounts omit `creditUsagePercent` from `?format=credits`; their monthly limit lives on `/v1/billing`.
  if (creditsConfig?.isUnifiedBillingUser === true && (!parsedCredits || parsedCredits.windows.length === 0)) {
    const unifiedPayload = await fetchJson(grokUnifiedEndpoint, headers);
    return parseGrokUsage(unifiedPayload) ?? parsedCredits;
  }
  return parsedCredits;
}

/**
 * Normalizes Grok CLI and xAI OAuth billing responses (both `?format=credits` and unified monthly `/v1/billing`).
 * @param payload Parsed body of `/v1/billing?format=credits` or `/v1/billing`.
 * @returns The credit window of the current period and the prepaid balance, or undefined if neither is reported.
 */
export function parseGrokUsage(payload: unknown): Snapshot | undefined {
  const source = readRecord(payload);
  const config = readRecord(source?.config);
  if (!config) {
    return undefined;
  }
  const period = readRecord(config.currentPeriod);
  const periodType = readString(period?.type);
  const periodEnd = parseDate(period?.end);
  const billingEnd = parseDate(config.billingPeriodEnd);
  const onDemandUsed = readCount(readRecord(config.onDemandUsed)?.val);
  const onDemandCap = readCount(readRecord(config.onDemandCap)?.val);
  const monthlyLimit = readCount(readRecord(config.monthlyLimit)?.val);
  const unifiedUsedRecord = readRecord(config.used);
  const unifiedUsed = unifiedUsedRecord
    ? (readCount(unifiedUsedRecord.val) ?? 0)
    : monthlyLimit !== undefined && monthlyLimit > 0 && billingEnd !== undefined
      ? 0
      : undefined;

  let usedPercent = readNumber(config.creditUsagePercent);
  let label = (periodType ? periodLabels[periodType] : undefined) ?? grokCreditsWindow.label;
  let resetAt = periodEnd ?? billingEnd;

  if (usedPercent === undefined && monthlyLimit !== undefined && monthlyLimit > 0 && unifiedUsed !== undefined) {
    usedPercent = (unifiedUsed / monthlyLimit) * 100;
    label = periodLabels.USAGE_PERIOD_TYPE_MONTHLY;
    resetAt = billingEnd ?? periodEnd;
  } else if (usedPercent === undefined && onDemandUsed !== undefined && onDemandCap !== undefined && onDemandCap > 0) {
    usedPercent = (onDemandUsed / onDemandCap) * 100;
  } else if (
    usedPercent === undefined &&
    config.isUnifiedBillingUser !== true &&
    periodType !== undefined &&
    Object.hasOwn(periodLabels, periodType) &&
    periodEnd !== undefined &&
    periodEnd > Date.now()
  ) {
    // Proto3 JSON omits zero `creditUsagePercent` during a fresh active billing period.
    usedPercent = 0;
  }

  const spec = { ...grokCreditsWindow, label };
  const windows = usedPercent === undefined ? [] : [createWindow(spec, clampPercent(usedPercent), resetAt)];
  const prepaid = readRecord(config.prepaidBalance);
  // Proto3 JSON drops zero values, so an empty object is a balance of zero.
  const cents = prepaid ? (readCount(prepaid.val) ?? 0) : undefined;
  const balances: Balance[] =
    cents === undefined ? [] : [{ label: "Prepaid credits", amount: cents / 100, currency: "USD" }];
  const plan = readString(source?.subscription_tier) ?? readString(config.subscriptionTier) ?? readString(config.tier);
  return createSnapshot(windows, balances, plan);
}

async function _readAuth(): Promise<GrokCliAuth | undefined> {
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
