import { readStoredCredential } from "@earendil-works/pi-coding-agent";
import {
  clampPercent,
  createSnapshot,
  createWindow,
  parseDate,
  readCount,
  readRecord,
  readString,
  type UsageWindow,
  type WindowSpec,
} from "../usage.ts";
import { type Authorization, HttpUsageProvider, type ProviderContext, readModelToken } from "./provider.ts";

/** Monthly quotas, in the order the status entry prefers them. */
const quotas = [
  ["premium_interactions", { id: "premium", label: "Premium requests (monthly)", short: "P", status: true }],
  ["chat", { id: "chat", label: "Chat messages (monthly)", short: "C" }],
  ["completions", { id: "completions", label: "Code completions (monthly)", short: "CC" }],
  ["code", { id: "code", label: "Code (monthly)", short: "Code" }],
] as const satisfies readonly (readonly [string, WindowSpec])[];

type CredentialReader = (providerId: string) => ReturnType<typeof readStoredCredential>;

// The stored GitHub token goes to this host, so only a bare host name with an optional port is accepted.
const ENTERPRISE_HOST = /^[a-z\d](?:[a-z\d.-]*[a-z\d])?(?::\d+)?$/i;

function _isExchangedCopilotToken(token: string): boolean {
  return /(?:^|;)tid=/u.test(token) && /(?:^|;)exp=/u.test(token);
}

/** GitHub Copilot monthly quotas. */
export class CopilotProvider extends HttpUsageProvider {
  readonly id = "copilot";
  readonly name = "GitHub Copilot";
  readonly endpoints = ["https://api.github.com/copilot_internal/user"];
  readonly windows = quotas.map(([, spec]) => spec);
  private readonly readCredential: CredentialReader;

  constructor(readCredential: CredentialReader = readStoredCredential) {
    super();
    this.readCredential = readCredential;
  }

  matches(providerId: string): boolean {
    return providerId === "copilot" || providerId === "github-copilot" || providerId.startsWith("copilot-");
  }

  protected readonly headers = { Accept: "application/vnd.github+json" };

  protected async authorize(ctx: ProviderContext): Promise<Authorization | undefined> {
    if (!ctx.model) {
      return undefined;
    }
    if (ctx.modelRegistry.isUsingOAuth?.(ctx.model)) {
      // Pi exchanges the GitHub OAuth credential for a short-lived Copilot inference token.
      // GitHub's quota endpoint expects the original GitHub token stored under `refresh`.
      const stored = readRecord(this.readCredential(ctx.model.provider));
      const refresh = stored?.type === "oauth" ? readString(stored.refresh) : undefined;
      if (!refresh) {
        throw new Error("Copilot OAuth login has no stored GitHub token for quota lookup.");
      }
      const enterpriseUrl = readString(stored?.enterpriseUrl);
      if (enterpriseUrl && !ENTERPRISE_HOST.test(enterpriseUrl)) {
        throw new Error("Copilot OAuth login has an enterprise URL that is not a host name.");
      }
      return {
        headers: { Authorization: `token ${refresh}` },
        endpoints: enterpriseUrl ? [`https://api.${enterpriseUrl}/copilot_internal/user`] : undefined,
      };
    }
    const token = await readModelToken(ctx);
    if (!token) {
      return undefined;
    }
    if (_isExchangedCopilotToken(token)) {
      throw new Error("Copilot inference token cannot be used for GitHub quota lookup.");
    }
    return { headers: { Authorization: `token ${token}` } };
  }

  protected parse(payload: unknown) {
    const source = readRecord(payload);
    const snapshots = readRecord(source?.quota_snapshots);
    if (!snapshots) {
      return undefined;
    }
    const resetAt = parseDate(source?.quota_reset_date);
    const windows: UsageWindow[] = [];
    for (const [key, spec] of quotas) {
      const quota = readRecord(snapshots[key]);
      if (!quota || quota.unlimited === true) {
        continue;
      }
      const entitlement = readCount(quota.entitlement);
      const remaining = readCount(quota.remaining);
      const percentRemaining = readCount(quota.percent_remaining);
      const usedPercent =
        entitlement !== undefined && entitlement > 0 && remaining !== undefined
          ? clampPercent(((entitlement - remaining) / entitlement) * 100)
          : percentRemaining !== undefined
            ? clampPercent(100 - percentRemaining)
            : undefined;
      if (usedPercent !== undefined) {
        windows.push(createWindow(spec, usedPercent, resetAt));
      }
    }
    return createSnapshot(windows, [], readString(source?.copilot_plan));
  }
}
