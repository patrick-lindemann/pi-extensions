import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";
import {
  type Balance,
  clampPercent,
  commonWindows,
  createSnapshot,
  createWindow,
  parseDate,
  readNumber,
  readRecord,
  readString,
  showInStatus,
  type UsageWindow,
  type WindowSpec,
} from "../usage.ts";
import {
  type Authorization,
  fetchJson,
  HttpUsageProvider,
  hashAccount,
  type ProviderContext,
  readModelAuth,
} from "./provider.ts";

const execFileAsync = promisify(execFile);

/** Model-scoped weekly limits, matched by the model's display name. */
const modelWindows = {
  fable: { id: "fable", label: "Weekly limit (Fable)", short: "F" },
  opus: { id: "opus", label: "Weekly limit (Opus)", short: "O" },
  sonnet: { id: "sonnet", label: "Weekly limit (Sonnet)", short: "S" },
} as const satisfies Record<string, WindowSpec>;

const extraUsage: WindowSpec = { id: "extra", label: "Extra usage (monthly)", short: "X" };

/** Stored Claude Code OAuth credential returned by Keychain or `~/.claude/.credentials.json`. */
export interface ClaudeCodeCredentials {
  accessToken: string;
  accountId?: string;
  plan?: string;
}

export type ClaudeCodeCredentialReader = () => Promise<ClaudeCodeCredentials | undefined>;

/** Claude Pro, Max and Ultra quota through Pi's `/login` OAuth credential. */
export class AnthropicProvider extends HttpUsageProvider {
  readonly id: string = "anthropic";
  readonly name = "Claude";
  readonly endpoints = ["https://api.anthropic.com/api/oauth/usage"];
  readonly windows = [
    showInStatus(commonWindows.fiveHour),
    commonWindows.weekly,
    showInStatus(modelWindows.fable),
    modelWindows.opus,
    modelWindows.sonnet,
    extraUsage,
  ];

  // The endpoint answers 429 unless the request identifies as Claude Code.
  protected readonly headers = { "anthropic-beta": "oauth-2025-04-20", "User-Agent": "claude-code/2.1.0" };
  /**
   * The plan per Pi provider ID, with a hash of the credential it was read for. The profile endpoint is rate-limited,
   * and the plan of a login does not change. A new token replaces the entry, so the map holds no token and does not grow.
   */
  private readonly plans = new Map<string, { hash: string; plan: Promise<string | undefined> }>();

  matches(providerId: string): boolean {
    return providerId === "anthropic" || providerId.startsWith("anthropic-");
  }

  async resolveAccountKey(ctx: ProviderContext): Promise<string | null | undefined> {
    try {
      const token = await _readAnthropicOAuthToken(ctx);
      return token ? hashAccount(`anthropic:${token}`) : null;
    } catch {
      return undefined;
    }
  }

  protected async authorize(ctx: ProviderContext): Promise<Authorization | undefined> {
    const token = await _readAnthropicOAuthToken(ctx);
    if (!token) {
      return undefined;
    }
    const auth: Authorization = { headers: { Authorization: `Bearer ${token}` } };
    const id = ctx.model?.provider ?? this.id;
    const hash = hashAccount(auth.headers.Authorization as string);
    let entry = this.plans.get(id);
    if (entry?.hash !== hash) {
      const created: { hash: string; plan: Promise<string | undefined> } = {
        hash,
        plan: fetchJson("https://api.anthropic.com/api/oauth/profile", { ...this.headers, ...auth.headers }).then(
          (profile) => parseClaudePlan(readRecord(readRecord(profile)?.organization)),
          () => {
            // A failed request is tried again on the next refresh.
            if (this.plans.get(id) === created) {
              this.plans.delete(id);
            }
            return undefined;
          },
        ),
      };
      this.plans.set(id, created);
      entry = created;
    }
    return { ...auth, plan: await entry.plan };
  }

  protected parse(payload: unknown) {
    const source = readRecord(payload);
    const found = new Map<string, UsageWindow>();
    for (const [key, spec] of [
      ["five_hour", commonWindows.fiveHour],
      ["seven_day", commonWindows.weekly],
      ["seven_day_opus", modelWindows.opus],
      ["seven_day_sonnet", modelWindows.sonnet],
    ] as const) {
      const window = readRecord(source?.[key]);
      const usedPercent = readNumber(window?.utilization);
      if (usedPercent !== undefined) {
        found.set(spec.id, createWindow(spec, clampPercent(usedPercent), parseDate(window?.resets_at)));
      }
    }
    for (const limit of Array.isArray(source?.limits) ? source.limits : []) {
      const item = readRecord(limit);
      const usedPercent = readNumber(item?.percent);
      const resetAt = parseDate(item?.resets_at);
      // Skip disabled placeholders (`is_active: false` with no reset time), while keeping live non-binding limits.
      if (usedPercent === undefined || (item?.is_active === false && resetAt === undefined)) {
        continue;
      }
      const spec = _selectSpec(item);
      // The `limits` array is newer than the top-level fields, so it wins.
      if (spec) {
        found.set(spec.id, createWindow(spec, clampPercent(usedPercent), resetAt));
      }
    }
    const extra = _readSpendUsage(readRecord(source?.spend)) ?? _readExtraUsage(readRecord(source?.extra_usage));
    if (extra.window) {
      found.set(extraUsage.id, extra.window);
    }
    const windows = this.windows.flatMap((spec) => found.get(spec.id) ?? []);
    for (const [id, window] of found) {
      if (!this.windows.some((spec) => spec.id === id)) {
        windows.push(window);
      }
    }
    return createSnapshot(windows, extra.balances);
  }
}

/** Claude quota through the credentials of a Claude Code login (used by `pi-claude-code` and `pi-claude-bridge`). */
export class ClaudeCodeProvider extends AnthropicProvider {
  readonly id = "claude-code";
  private readonly readCredentials: ClaudeCodeCredentialReader;

  constructor(readCredentials: ClaudeCodeCredentialReader = _readClaudeCodeCredentials) {
    super();
    this.readCredentials = readCredentials;
  }

  matches(providerId: string): boolean {
    return (
      providerId === "claude-code" ||
      providerId.startsWith("claude-code-") ||
      providerId === "claude-bridge" ||
      providerId.startsWith("claude-bridge-")
    );
  }

  async resolveAccountKey(): Promise<string | null | undefined> {
    const credentials = await this.readCredentials();
    if (!credentials) {
      return null;
    }
    return hashAccount(`claude-code:${credentials.accountId ?? credentials.accessToken}`);
  }

  /** Reads the token and the plan from the same login, so that no profile request is needed. */
  protected async authorize(): Promise<Authorization | undefined> {
    const credentials = await this.readCredentials();
    if (!credentials) {
      return undefined;
    }
    return { headers: { Authorization: `Bearer ${credentials.accessToken}` }, plan: credentials.plan };
  }
}

/**
 * Names the Claude plan from the organization of the OAuth profile.
 * @param organization The `organization` object of `/api/oauth/profile`.
 * @returns A raw plan such as `max_5x` or `pro`, or undefined if the profile names none.
 */
export function parseClaudePlan(organization: Record<string, unknown> | undefined): string | undefined {
  // `default_claude_max_5x` names the plan and its multiplier, `claude_max` only the plan.
  const tier = readString(organization?.rate_limit_tier)?.match(/claude_(\w+)$/u)?.[1];
  return tier ?? readString(organization?.organization_type)?.replace(/^claude_/u, "");
}

async function _readAnthropicOAuthToken(ctx: ProviderContext): Promise<string | undefined> {
  const auth = await readModelAuth(ctx);
  if (!auth) {
    return undefined;
  }
  // Never send pay-as-you-go Anthropic API keys to the subscription OAuth usage endpoint.
  if (auth.token.startsWith("sk-ant-api")) {
    return undefined;
  }
  if (auth.isOAuth === false && !auth.token.startsWith("sk-ant-oat")) {
    return undefined;
  }
  return auth.token;
}

async function _readClaudeCodeCredentials(): Promise<ClaudeCodeCredentials | undefined> {
  const standardDir = `${homedir()}/.claude`;
  const configDir = resolve(process.env.PI_CLAUDE_CODE_CONFIG_DIR ?? process.env.CLAUDE_CONFIG_DIR ?? standardDir);
  try {
    let contents: string;
    if (process.platform === "darwin") {
      const suffix =
        configDir === standardDir ? "" : `-${createHash("sha256").update(configDir).digest("hex").slice(0, 8)}`;
      const { stdout } = await execFileAsync("security", [
        "find-generic-password",
        "-s",
        `Claude Code-credentials${suffix}`,
        "-w",
      ]);
      contents = stdout;
    } else {
      contents = await readFile(`${configDir}/.credentials.json`, "utf8");
    }
    const oauth = readRecord(readRecord(JSON.parse(contents))?.claudeAiOauth);
    const accessToken = readString(oauth?.accessToken);
    if (!accessToken) {
      return undefined;
    }
    const plan = parseClaudePlan({
      rate_limit_tier: oauth?.rateLimitTier,
      organization_type: oauth?.subscriptionType,
    });
    const accountId = readString(oauth?.accountUuid) ?? readString(oauth?.refreshToken);
    return { accessToken, ...(accountId ? { accountId } : {}), ...(plan ? { plan } : {}) };
  } catch {
    return undefined;
  }
}

function _selectSpec(item: Record<string, unknown> | undefined): WindowSpec | undefined {
  if (item?.kind === "session") {
    return commonWindows.fiveHour;
  }
  if (item?.kind === "weekly_all") {
    return commonWindows.weekly;
  }
  if (item?.kind !== "weekly_scoped") {
    return undefined;
  }
  const name = readString(readRecord(readRecord(item.scope)?.model)?.display_name);
  if (!name) {
    return undefined;
  }
  const key = name.toLowerCase();
  const known = Object.entries(modelWindows).find(([family]) => key.includes(family))?.[1];
  // A model that has no profile entry yet still appears in `/usage`, and the status entry can select it by its ID.
  return known ?? { id: key.replace(/[^a-z0-9]+/gu, "-"), label: `Weekly limit (${name})`, short: name.slice(0, 1) };
}

function _readSpendUsage(
  block: Record<string, unknown> | undefined,
): { window?: UsageWindow; balances: Balance[] } | undefined {
  if (block?.enabled !== true) {
    return undefined;
  }
  const used = _readMoney(readRecord(block.used));
  if (!used) {
    return undefined;
  }
  const limit = _readMoney(readRecord(block.limit));
  const window =
    limit && limit.amount > 0 && limit.currency === used.currency
      ? createWindow(extraUsage, clampPercent((used.amount / limit.amount) * 100))
      : undefined;
  const balances: Balance[] = [{ label: "Extra usage spent", amount: used.amount, currency: used.currency }];
  if (limit) {
    balances.push({ label: "Extra usage limit", amount: limit.amount, currency: limit.currency });
  }
  return { window, balances };
}

function _readMoney(block: Record<string, unknown> | undefined): { amount: number; currency: string } | undefined {
  const minor = readNumber(block?.amount_minor);
  const exponent = readNumber(block?.exponent);
  const currency = readString(block?.currency);
  if (minor === undefined || exponent === undefined || exponent < 0 || !currency) {
    return undefined;
  }
  return { amount: minor / 10 ** exponent, currency };
}

function _readExtraUsage(block: Record<string, unknown> | undefined): { window?: UsageWindow; balances: Balance[] } {
  if (block?.is_enabled !== true) {
    return { balances: [] };
  }
  // Amounts arrive in minor units of the currency.
  const scale = 10 ** (readNumber(block.decimal_places) ?? 2);
  const used = readNumber(block.used_credits);
  const limit = readNumber(block.monthly_limit);
  const currency = readString(block.currency) ?? "USD";
  const window = used !== undefined && limit ? createWindow(extraUsage, clampPercent((used / limit) * 100)) : undefined;
  const balances: Balance[] =
    used === undefined ? [] : [{ label: "Extra usage spent", amount: used / scale, currency }];
  if (limit !== undefined) {
    balances.push({ label: "Extra usage limit", amount: limit / scale, currency });
  }
  return { window, balances };
}
