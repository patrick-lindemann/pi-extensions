import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { readStoredCredential } from "@earendil-works/pi-coding-agent";
import { CopilotProvider } from "../packages/usage/src/providers/copilot.ts";
import { type ProviderContext, resolveProvider, type UsageProvider } from "../packages/usage/src/providers/index.ts";
import type { Snapshot } from "../packages/usage/src/usage.ts";

const DEFAULT_MAX_REQUESTS = 4;
const DEFAULT_TIMEOUT_MS = 15_000;
const CLI_ROUTES = new Set(["antigravity", "claude-code", "grok"]);
const OAUTH_DEFAULT_ROUTES = new Set(["google-ai-ultra", "openai-codex", "anthropic", "copilot"]);

export type LiveCheckOutcome = "PASS" | "FAIL" | "SKIP";

/** Parsed options for a single opt-in live-check run. */
export interface LiveCheckOptions {
  route?: string;
  authMode?: "oauth" | "api-key";
  tokenEnv?: string;
  mgmtKeyEnv?: string;
  teamEnv?: string;
  enterpriseHost?: string;
  baseUrl?: string;
  model?: string;
  endpoint?: string;
  usePiAuth: boolean;
  useCli: boolean;
  help: boolean;
}

/** Sanitized outcome returned by `runLiveCheck`. Contains no tokens, account IDs, emails, headers or raw bodies. */
export interface LiveCheckReport {
  date: string;
  piVersion: string;
  route: string;
  provider: string;
  outcome: LiveCheckOutcome;
  requests: number;
  summary: string;
  exitCode: number;
}

/** Injectable runtime dependencies for deterministic offline testing. */
export interface LiveCheckDeps {
  env?: Readonly<Record<string, string | undefined>>;
  fetchImpl?: typeof fetch;
  readStored?: typeof readStoredCredential;
  now?: () => Date;
  piVersion?: string;
  maxRequests?: number;
  timeoutMs?: number;
  resolve?: (route: string, endpoints?: readonly string[]) => UsageProvider | undefined;
}

/** Parses CLI flags for the single-route opt-in live check. */
export function parseLiveCheckArgs(argv: readonly string[]): LiveCheckOptions {
  const { values, positionals } = parseArgs({
    args: [...argv],
    allowPositionals: true,
    options: {
      route: { type: "string" },
      "auth-mode": { type: "string" },
      "token-env": { type: "string" },
      "mgmt-key-env": { type: "string" },
      "team-env": { type: "string" },
      "enterprise-host": { type: "string" },
      "base-url": { type: "string" },
      model: { type: "string" },
      endpoint: { type: "string" },
      "use-pi-auth": { type: "boolean", default: false },
      "use-cli": { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (positionals.length > 0) {
    throw new Error(`Unexpected positional arguments: ${positionals.join(" ")}. Pass a single --route <id>.`);
  }
  const rawMode = values["auth-mode"];
  if (rawMode !== undefined && rawMode !== "oauth" && rawMode !== "api-key") {
    throw new Error(`Invalid --auth-mode "${rawMode}". Use "oauth" or "api-key".`);
  }
  const route = values.route?.trim();
  if (route && /[\s,*]/u.test(route)) {
    throw new Error("Only one exact Pi provider ID may be checked per invocation.");
  }
  const endpoint = values.endpoint?.trim();
  if (endpoint) {
    _assertHttpsUrl(endpoint, "--endpoint");
  }
  const baseUrl = values["base-url"]?.trim();
  if (baseUrl) {
    _assertHttpsUrl(baseUrl, "--base-url");
  }
  return {
    route,
    authMode: rawMode,
    tokenEnv: values["token-env"]?.trim(),
    mgmtKeyEnv: values["mgmt-key-env"]?.trim(),
    teamEnv: values["team-env"]?.trim(),
    enterpriseHost: values["enterprise-host"]?.trim(),
    baseUrl,
    model: values.model?.trim(),
    endpoint,
    usePiAuth: Boolean(values["use-pi-auth"]),
    useCli: Boolean(values["use-cli"]),
    help: Boolean(values.help),
  };
}

/**
 * Redacts known secrets, tokens, headers and emails from diagnostic text so output stays safe to share or log.
 */
export function sanitizeOutput(text: string, secrets: readonly string[] = []): string {
  let clean = text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean)
    .join(" ");
  for (const secret of secrets) {
    if (secret.length >= 4) {
      clean = clean.replaceAll(secret, "[REDACTED]");
    }
  }
  return clean
    .replace(/(?:Bearer|token)\s+[A-Za-z0-9._~+/-]+=*/giu, "[REDACTED]")
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*\b/gu, "[REDACTED_JWT]")
    .replace(/\b(?:sk|AIza|gho_|ghp_|ghu_|github_pat_|tp-|ttp-|xai-)[A-Za-z0-9._-]{6,}\b/gu, "[REDACTED_KEY]")
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/gu, "[REDACTED_EMAIL]");
}

/**
 * Wraps `fetch` with strict safety limits: HTTPS only, no redirects, request cap and per-request timeout.
 */
export function createGuardedFetch(
  baseFetch: typeof fetch,
  limits: { maxRequests: number; timeoutMs: number },
): { fetch: typeof fetch; getCount: () => number } {
  let count = 0;
  const wrapped: typeof fetch = async (input, init) => {
    const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    _assertHttpsUrl(rawUrl, "request URL");
    if (count >= limits.maxRequests) {
      throw new Error(`Request cap (${limits.maxRequests}) exceeded.`);
    }
    count++;
    const timeoutSignal = AbortSignal.timeout(limits.timeoutMs);
    const signal = init?.signal ? AbortSignal.any([init.signal, timeoutSignal]) : timeoutSignal;
    return await baseFetch(input, {
      ...init,
      redirect: "error",
      signal,
    });
  };
  return { fetch: wrapped, getCount: () => count };
}

/**
 * Runs one bounded, opt-in live check for an explicitly selected route through the production provider adapter.
 */
export async function runLiveCheck(options: LiveCheckOptions, deps: LiveCheckDeps = {}): Promise<LiveCheckReport> {
  const date = (deps.now?.() ?? new Date()).toISOString().slice(0, 10);
  const piVersion = deps.piVersion ?? _readInstalledPiVersion();
  const route = options.route;
  if (!route) {
    throw new Error("Missing required --route <pi-provider-id>. Run with --help for usage.");
  }
  const endpoints = options.endpoint ? [options.endpoint] : undefined;
  const provider =
    deps.resolve?.(route, endpoints) ??
    resolveProvider(route, new Map(endpoints ? [[route, { endpoints }]] : []))?.provider;
  if (!provider) {
    return {
      date,
      piVersion,
      route,
      provider: "none",
      outcome: "FAIL",
      requests: 0,
      summary: `Unsupported Pi provider route "${route}".`,
      exitCode: 1,
    };
  }

  const env = deps.env ?? process.env;
  const secrets: string[] = [];

  if (CLI_ROUTES.has(provider.id) && !options.useCli) {
    return {
      date,
      piVersion,
      route,
      provider: provider.id,
      outcome: "SKIP",
      requests: 0,
      summary: `Local CLI/login route "${provider.id}" requires explicit --use-cli opt-in.`,
      exitCode: 0,
    };
  }

  const authSetup = _resolveExplicitAuth(
    route,
    provider,
    options,
    env,
    deps.readStored ?? readStoredCredential,
    secrets,
  );
  if (authSetup.skipReason) {
    return {
      date,
      piVersion,
      route,
      provider: provider.id,
      outcome: "SKIP",
      requests: 0,
      summary: authSetup.skipReason,
      exitCode: 0,
    };
  }

  const activeProvider = authSetup.providerOverride ?? provider;
  const guarded = createGuardedFetch(deps.fetchImpl ?? globalThis.fetch, {
    maxRequests: deps.maxRequests ?? DEFAULT_MAX_REQUESTS,
    timeoutMs: deps.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  });

  const originalFetch = globalThis.fetch;
  const restoreEnv = _applyScopedXaiEnv(authSetup.scopedXaiEnv);
  globalThis.fetch = guarded.fetch;
  try {
    const snapshot = await activeProvider.fetchUsage(authSetup.ctx, endpoints);
    if (!snapshot || !_hasMeaningfulData(snapshot)) {
      return {
        date,
        piVersion,
        route,
        provider: provider.id,
        outcome: "FAIL",
        requests: guarded.getCount(),
        summary: "Endpoint responded without meaningful quota, balance or detail data.",
        exitCode: 1,
      };
    }
    return {
      date,
      piVersion,
      route,
      provider: provider.id,
      outcome: "PASS",
      requests: guarded.getCount(),
      summary: sanitizeOutput(_summarizeSnapshot(snapshot), secrets),
      exitCode: 0,
    };
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error);
    return {
      date,
      piVersion,
      route,
      provider: provider.id,
      outcome: "FAIL",
      requests: guarded.getCount(),
      summary: sanitizeOutput(raw, secrets),
      exitCode: 1,
    };
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnv();
  }
}

/** Formats a sanitized report for terminal output. */
export function formatLiveCheckReport(report: LiveCheckReport): string {
  return [
    `date:      ${report.date}`,
    `piVersion: ${report.piVersion}`,
    `route:     ${report.route}`,
    `provider:  ${report.provider}`,
    `outcome:   ${report.outcome}`,
    `requests:  ${report.requests}`,
    `summary:   ${report.summary}`,
  ].join("\n");
}

function _resolveExplicitAuth(
  route: string,
  provider: UsageProvider,
  options: LiveCheckOptions,
  env: Readonly<Record<string, string | undefined>>,
  readStored: typeof readStoredCredential,
  secrets: string[],
): {
  ctx: ProviderContext;
  providerOverride?: UsageProvider;
  scopedXaiEnv?: { key?: string; teamId?: string };
  skipReason?: string;
} {
  const model = {
    id: options.model ?? "live-check",
    provider: route,
    ...(options.baseUrl ? { baseUrl: options.baseUrl } : {}),
  } as NonNullable<ProviderContext["model"]>;

  if (CLI_ROUTES.has(provider.id)) {
    return {
      ctx: {
        model,
        modelRegistry: {
          getApiKeyAndHeaders: async () => ({ ok: false, error: "No API key found" }),
        } as unknown as ProviderContext["modelRegistry"],
      },
    };
  }

  // xAI Management API mode: explicit env variable names only.
  if (provider.id === "xai" && (options.mgmtKeyEnv || options.teamEnv)) {
    const mgmtKey = options.mgmtKeyEnv ? env[options.mgmtKeyEnv]?.trim() : undefined;
    const teamId = options.teamEnv ? env[options.teamEnv]?.trim() : undefined;
    if (!mgmtKey || !teamId) {
      return {
        ctx: _emptyContext(model),
        skipReason: "Missing xAI Management API key or team ID in the specified environment variables.",
      };
    }
    secrets.push(mgmtKey, teamId);
    return {
      ctx: {
        model,
        modelRegistry: {
          isUsingOAuth: () => false,
          getApiKeyAndHeaders: async () => ({ ok: false, error: "No API key found" }),
        } as unknown as ProviderContext["modelRegistry"],
      },
      scopedXaiEnv: { key: mgmtKey, teamId },
    };
  }

  const defaultOAuth = OAUTH_DEFAULT_ROUTES.has(provider.id);
  const isOAuth = options.authMode ? options.authMode === "oauth" : defaultOAuth;

  if (options.tokenEnv) {
    const token = env[options.tokenEnv]?.trim();
    if (!token) {
      return {
        ctx: _emptyContext(model),
        skipReason: `Environment variable "${options.tokenEnv}" is unset or empty.`,
      };
    }
    secrets.push(token);
    if (provider.id === "copilot" && isOAuth) {
      return {
        ctx: {
          model,
          modelRegistry: {
            isUsingOAuth: () => true,
            getApiKeyAndHeaders: async () => ({ ok: true, apiKey: token }),
          } as unknown as ProviderContext["modelRegistry"],
        },
        providerOverride: new CopilotProvider(() => ({
          type: "oauth",
          refresh: token,
          access: token,
          expires: Date.now() + 3_600_000,
          ...(options.enterpriseHost ? { enterpriseUrl: options.enterpriseHost } : {}),
        })),
      };
    }
    return {
      ctx: {
        model,
        modelRegistry: {
          isUsingOAuth: () => isOAuth,
          getApiKeyAndHeaders: async () => ({ ok: true, apiKey: token }),
        } as unknown as ProviderContext["modelRegistry"],
      },
      ...(provider.id === "xai" ? { scopedXaiEnv: {} } : {}),
    };
  }

  if (options.usePiAuth) {
    const stored = readStored(route) as Record<string, unknown> | undefined;
    if (!stored) {
      return {
        ctx: _emptyContext(model),
        skipReason: `No stored Pi credential found for "${route}".`,
      };
    }
    if (stored.type === "oauth") {
      const access = typeof stored.access === "string" ? stored.access : undefined;
      const refresh = typeof stored.refresh === "string" ? stored.refresh : undefined;
      if (access) {
        secrets.push(access);
      }
      if (refresh) {
        secrets.push(refresh);
      }
      if (provider.id === "copilot") {
        if (!refresh) {
          return {
            ctx: _emptyContext(model),
            skipReason: `Stored Pi OAuth credential for "${route}" has no refresh token.`,
          };
        }
        return {
          ctx: {
            model,
            modelRegistry: {
              isUsingOAuth: () => true,
              getApiKeyAndHeaders: async () => ({ ok: true, apiKey: access ?? "" }),
            } as unknown as ProviderContext["modelRegistry"],
          },
          providerOverride: new CopilotProvider(() => stored as ReturnType<typeof readStoredCredential>),
        };
      }
      if (!access) {
        return {
          ctx: _emptyContext(model),
          skipReason: `Stored Pi OAuth credential for "${route}" has no access token.`,
        };
      }
      return {
        ctx: {
          model,
          modelRegistry: {
            isUsingOAuth: () => true,
            getApiKeyAndHeaders: async () => ({ ok: true, apiKey: access }),
          } as unknown as ProviderContext["modelRegistry"],
        },
        ...(provider.id === "xai" ? { scopedXaiEnv: {} } : {}),
      };
    }
    if (stored.type === "api_key" && typeof stored.key === "string" && stored.key.trim()) {
      const key = stored.key.trim();
      secrets.push(key);
      return {
        ctx: {
          model,
          modelRegistry: {
            isUsingOAuth: () => false,
            getApiKeyAndHeaders: async () => ({ ok: true, apiKey: key }),
          } as unknown as ProviderContext["modelRegistry"],
        },
        ...(provider.id === "xai" ? { scopedXaiEnv: {} } : {}),
      };
    }
    return {
      ctx: _emptyContext(model),
      skipReason: `Stored Pi credential for "${route}" is not a supported token entry.`,
    };
  }

  return {
    ctx: _emptyContext(model),
    skipReason:
      provider.id === "xai"
        ? "No credentials supplied. Pass --token-env <VAR> --auth-mode oauth, --mgmt-key-env <VAR> --team-env <VAR>, or --use-pi-auth."
        : "No credentials supplied. Pass --token-env <VAR> or --use-pi-auth.",
  };
}

function _emptyContext(model: NonNullable<ProviderContext["model"]>): ProviderContext {
  return {
    model,
    modelRegistry: {
      getApiKeyAndHeaders: async () => ({ ok: false, error: "No API key found" }),
    } as unknown as ProviderContext["modelRegistry"],
  };
}

function _applyScopedXaiEnv(scoped: { key?: string; teamId?: string } | undefined): () => void {
  if (!scoped) {
    return () => {};
  }
  const previousKey = process.env.XAI_MANAGEMENT_API_KEY;
  const previousTeam = process.env.XAI_TEAM_ID;
  if (scoped.key === undefined) {
    delete process.env.XAI_MANAGEMENT_API_KEY;
  } else {
    process.env.XAI_MANAGEMENT_API_KEY = scoped.key;
  }
  if (scoped.teamId === undefined) {
    delete process.env.XAI_TEAM_ID;
  } else {
    process.env.XAI_TEAM_ID = scoped.teamId;
  }
  return () => {
    if (previousKey === undefined) {
      delete process.env.XAI_MANAGEMENT_API_KEY;
    } else {
      process.env.XAI_MANAGEMENT_API_KEY = previousKey;
    }
    if (previousTeam === undefined) {
      delete process.env.XAI_TEAM_ID;
    } else {
      process.env.XAI_TEAM_ID = previousTeam;
    }
  };
}

function _hasMeaningfulData(snapshot: Snapshot): boolean {
  return snapshot.windows.length > 0 || snapshot.balances.length > 0 || (snapshot.details?.length ?? 0) > 0;
}

function _summarizeSnapshot(snapshot: Snapshot): string {
  const parts: string[] = [];
  if (snapshot.plan) {
    parts.push(`plan=${snapshot.plan}`);
  }
  if (snapshot.windows.length > 0) {
    const items = snapshot.windows.map(
      (window) => `${window.id ?? window.label}:${Math.round(window.usedPercent)}%${window.resetAt ? "(reset)" : ""}`,
    );
    parts.push(`windows=[${items.join(", ")}]`);
  }
  if (snapshot.balances.length > 0) {
    const items = snapshot.balances.map((balance) => `${balance.label}:${balance.amount} ${balance.currency}`);
    parts.push(`balances=[${items.join(", ")}]`);
  }
  if (snapshot.details?.length) {
    const items = snapshot.details.map((detail) => `${detail.label}=${detail.value}`);
    parts.push(`details=[${items.join(", ")}]`);
  }
  return parts.join("; ");
}

function _assertHttpsUrl(raw: string, label: string): void {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`Invalid ${label}. Use an HTTPS URL without embedded credentials.`);
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
    throw new Error(`Rejected ${label}. Use an HTTPS URL without embedded credentials.`);
  }
}

function _readInstalledPiVersion(): string {
  try {
    const pkgPath = join(
      import.meta.dirname,
      "..",
      "node_modules",
      "@earendil-works",
      "pi-coding-agent",
      "package.json",
    );
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { version?: string };
    return pkg.version ?? "unknown";
  } catch {
    return "unknown";
  }
}

function _printHelp(): void {
  console.log(
    [
      "Usage: npm run usage:live-check -- --route <pi-provider-id> [options]",
      "",
      "Checks one explicitly selected pi-usage provider route through its production adapter.",
      "Never runs in default tests, never probes in bulk, and never auto-discovers personal logins.",
      "",
      "Options:",
      "  --route <id>             Exact Pi provider ID to check (required, single route only)",
      "  --token-env <VAR>        Read OAuth token or API key from this explicit env variable",
      "  --auth-mode <mode>       Auth mode for --token-env: oauth or api-key",
      "  --mgmt-key-env <VAR>     xAI Management API key env variable (pair with --team-env)",
      "  --team-env <VAR>         xAI team ID env variable (pair with --mgmt-key-env)",
      "  --enterprise-host <host> GitHub Copilot Enterprise host name for --token-env",
      "  --base-url <https://..>  Custom HTTPS gateway base URL (for example self-hosted Radius)",
      "  --endpoint <https://..>  Explicit HTTPS usage endpoint override",
      "  --model <id>             Model ID to pass in the synthetic ProviderContext",
      "  --use-pi-auth            Explicitly read only --route from Pi's auth.json",
      "  --use-cli                Explicitly allow local CLI/login lookup (antigravity, claude-code, grok)",
      "  -h, --help               Show this help",
    ].join("\n"),
  );
}

if (import.meta.main) {
  try {
    const options = parseLiveCheckArgs(process.argv.slice(2));
    if (options.help) {
      _printHelp();
    } else {
      const report = await runLiveCheck(options);
      console.log(formatLiveCheckReport(report));
      process.exitCode = report.exitCode;
    }
  } catch (error) {
    console.error(sanitizeOutput(error instanceof Error ? error.message : String(error)));
    process.exitCode = 1;
  }
}
