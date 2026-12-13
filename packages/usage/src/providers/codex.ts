import {
  clampPercent,
  commonWindows,
  createSnapshot,
  createWindow,
  type Detail,
  findWindow,
  readCount,
  readEpoch,
  readNumber,
  readRecord,
  readString,
  showInStatus,
  type UsageWindow,
  type WindowSpec,
} from "../usage.ts";
import {
  type Authorization,
  HttpUsageProvider,
  hashAccount,
  type ProviderContext,
  readJwtAccount,
  readModelAuth,
} from "./provider.ts";

const spendLimit: WindowSpec = { id: "spend", label: "Workspace spend limit", short: "WS", status: true };

/** ChatGPT subscription quota for Codex. */
export class CodexProvider extends HttpUsageProvider {
  readonly id = "openai-codex";
  readonly name = "Codex";
  readonly endpoints = ["https://chatgpt.com/backend-api/wham/usage"];
  readonly windows = [showInStatus(commonWindows.fiveHour), commonWindows.weekly, spendLimit];

  matches(providerId: string): boolean {
    return providerId === "openai-codex" || providerId.startsWith("openai-codex-");
  }

  async resolveAccountKey(ctx: ProviderContext): Promise<string | null | undefined> {
    try {
      const auth = await readModelAuth(ctx);
      if (!auth || auth.isOAuth === false || _isOpenAiApiKey(auth.token)) {
        return null;
      }
      return hashAccount(`openai-codex:${_readAccount(auth.token) ?? readJwtAccount(auth.token) ?? auth.token}`);
    } catch {
      return undefined;
    }
  }

  protected async authorize(ctx: ProviderContext): Promise<Authorization | undefined> {
    const auth = await readModelAuth(ctx);
    if (!auth || auth.isOAuth === false || _isOpenAiApiKey(auth.token)) {
      return undefined;
    }
    const account = _readAccount(auth.token);
    return {
      headers: { Authorization: `Bearer ${auth.token}`, ...(account ? { "chatgpt-account-id": account } : {}) },
    };
  }

  protected parse(payload: unknown) {
    const source = readRecord(payload);
    const windows = _readRateLimit(source?.rate_limit);
    const spend = _readSpendControl(source?.spend_control);
    if (spend) {
      windows.push(spend);
    }
    // Model-specific limits appear in `/usage` under the model's name and never in the status entry.
    for (const limit of Array.isArray(source?.additional_rate_limits) ? source.additional_rate_limits : []) {
      const item = readRecord(limit);
      windows.push(..._readRateLimit(item?.rate_limit, readString(item?.limit_name) ?? "Additional limit"));
    }
    const credits = readRecord(source?.credits);
    const balance = readCount(credits?.balance);
    const balances =
      credits?.has_credits === true && credits.unlimited !== true && balance !== undefined
        ? [{ label: "Credits", amount: balance, currency: "credits" }]
        : [];
    const details: Detail[] =
      windows.length === 0 && credits?.unlimited === true ? [{ label: "Credits", value: "Unlimited" }] : [];
    return createSnapshot(windows, balances, readString(source?.plan_type), details);
  }
}

function _readRateLimit(value: unknown, group?: string): UsageWindow[] {
  const rateLimit = readRecord(value);
  const windows: UsageWindow[] = [];
  for (const window of [readRecord(rateLimit?.primary_window), readRecord(rateLimit?.secondary_window)]) {
    const usedPercent = readNumber(window?.used_percent);
    const seconds = readNumber(window?.limit_window_seconds);
    if (usedPercent === undefined || seconds === undefined) {
      continue;
    }
    const resetAfter = readNumber(window?.reset_after_seconds);
    const normalizedReset =
      readEpoch(window?.reset_at) ?? (resetAfter !== undefined ? Date.now() + resetAfter * 1000 : undefined);
    const spec: WindowSpec = findWindow(seconds) ?? {
      id: `${Math.round(seconds / 3_600)}h`,
      label: `${Math.round(seconds / 3_600)}-hour limit`,
      short: `${Math.round(seconds / 3_600)}h`,
    };
    windows.push(createWindow(spec, clampPercent(usedPercent), normalizedReset, { group, status: !group }));
  }
  return windows;
}

/** Reads workspace credit spend limits reported by credit-billed Business and Enterprise seats. */
function _readSpendControl(value: unknown): UsageWindow | undefined {
  const control = readRecord(value);
  const individual = readRecord(control?.individual_limit);
  if (!individual) {
    return undefined;
  }
  const directPercent = readNumber(individual.used_percent);
  const limit = readCount(individual.limit);
  const used = readCount(individual.used);
  const remaining = readCount(individual.remaining);
  let usedPercent = directPercent;
  if (usedPercent === undefined && limit !== undefined && limit > 0) {
    const spent = used ?? (remaining !== undefined ? limit - remaining : undefined);
    if (spent !== undefined) {
      usedPercent = (spent / limit) * 100;
    }
  }
  if (usedPercent === undefined && control?.reached === true) {
    usedPercent = 100;
  }
  if (usedPercent === undefined) {
    return undefined;
  }
  const resetAfter = readNumber(individual.reset_after_seconds);
  const resetAt =
    readEpoch(individual.reset_at) ?? (resetAfter !== undefined ? Date.now() + resetAfter * 1000 : undefined);
  return createWindow(spendLimit, clampPercent(usedPercent), resetAt);
}

function _readAccount(token: string): string | undefined {
  try {
    const payload = readRecord(JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")));
    const auth = readRecord(payload?.["https://api.openai.com/auth"]);
    return typeof auth?.chatgpt_account_id === "string" ? auth.chatgpt_account_id : undefined;
  } catch {
    return undefined;
  }
}

function _isOpenAiApiKey(token: string): boolean {
  return token.startsWith("sk-");
}
