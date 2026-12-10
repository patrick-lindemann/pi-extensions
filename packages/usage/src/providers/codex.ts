import {
  commonWindows,
  createSnapshot,
  createWindow,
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
import { type Authorization, HttpUsageProvider, type ProviderContext, readModelToken } from "./provider.ts";

/** ChatGPT subscription quota for Codex. */
export class CodexProvider extends HttpUsageProvider {
  readonly id = "openai-codex";
  readonly name = "Codex";
  readonly endpoints = ["https://chatgpt.com/backend-api/wham/usage"];
  readonly windows = [showInStatus(commonWindows.fiveHour), commonWindows.weekly];

  matches(providerId: string): boolean {
    return /^openai-codex(?:-\d+)?$/u.test(providerId);
  }

  protected async authorize(ctx: ProviderContext): Promise<Authorization | undefined> {
    const token = await readModelToken(ctx);
    if (!token) {
      return undefined;
    }
    const account = _readAccount(token);
    return { headers: { Authorization: `Bearer ${token}`, ...(account ? { "chatgpt-account-id": account } : {}) } };
  }

  protected parse(payload: unknown) {
    const source = readRecord(payload);
    const windows = _readRateLimit(source?.rate_limit);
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
    return createSnapshot(windows, balances, readString(source?.plan_type));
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
    windows.push(createWindow(spec, usedPercent, normalizedReset, { group, status: !group }));
  }
  return windows;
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
