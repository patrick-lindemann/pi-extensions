import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { resolveProvider } from "../packages/usage/src/providers/index.ts";

export type ProviderAuditStatus = "supported" | "unavailable";
export type FindingSeverity = "OK" | "WARN" | "DRIFT";

/** One drift-check result item. */
export interface DriftFinding {
  area: "pi-catalog" | "radius-openapi" | "endpoint-liveness";
  target: string;
  severity: FindingSeverity;
  message: string;
}

/** Complete sanitized output of a usage drift check run. */
export interface DriftReport {
  date: string;
  piVersion: string;
  findings: DriftFinding[];
  driftCount: number;
  warnCount: number;
  okCount: number;
  exitCode: number;
}

/** Endpoint liveness check definition. */
export interface EndpointProbe {
  name: string;
  url: string;
  /** True for APIs that return HTTP 200 with a JSON application error when unauthenticated (for example Z.AI and MiniMax). */
  expectJsonEnvelope?: boolean;
}

/** Injectable dependencies for offline unit testing. */
export interface DriftCheckDeps {
  now?: () => Date;
  fetchImpl?: typeof fetch;
  loadPiCatalog?: () => Promise<{ version: string; providers: string[]; oauthProviders: string[] }>;
  resolve?: (id: string) => boolean;
  skipNetwork?: boolean;
}

/**
 * Audited Pi built-in provider IDs (last synced against Pi 1.10.0).
 * Adding a new built-in provider upstream triggers a weekly drift report until audited here.
 */
export const KNOWN_PI_PROVIDERS: Readonly<Record<string, ProviderAuditStatus>> = {
  "amazon-bedrock": "unavailable",
  "ant-ling": "unavailable",
  anthropic: "supported",
  azure: "unavailable",
  baseten: "unavailable",
  cerebras: "unavailable",
  "cloudflare-ai-gateway": "unavailable",
  "cloudflare-workers-ai": "unavailable",
  deepseek: "supported",
  fireworks: "unavailable",
  "github-copilot": "supported",
  google: "unavailable",
  "google-ai-ultra": "supported",
  "google-vertex": "unavailable",
  groq: "unavailable",
  huggingface: "unavailable",
  "kimi-coding": "supported",
  meta: "unavailable",
  minimax: "supported",
  "minimax-cn": "supported",
  mistral: "unavailable",
  moonshotai: "supported",
  "moonshotai-cn": "supported",
  nvidia: "unavailable",
  openai: "unavailable",
  "openai-codex": "supported",
  opencode: "supported",
  "opencode-go": "supported",
  openrouter: "supported",
  "qwen-token-plan": "unavailable",
  "qwen-token-plan-cn": "unavailable",
  "qwen-token-plan-individual": "unavailable",
  "qwen-token-plan-individual-cn": "unavailable",
  radius: "supported",
  together: "unavailable",
  typesafe: "unavailable",
  "vercel-ai-gateway": "supported",
  xai: "supported",
  xiaomi: "supported",
  "xiaomi-token-plan-ams": "supported",
  "xiaomi-token-plan-cn": "supported",
  "xiaomi-token-plan-sgp": "supported",
  zai: "supported",
  "zai-coding-cn": "supported",
};

/** Audited Pi built-in providers that expose OAuth login in Pi 1.10.0. */
export const KNOWN_PI_OAUTH_PROVIDERS: readonly string[] = [
  "anthropic",
  "github-copilot",
  "google-ai-ultra",
  "kimi-coding",
  "meta",
  "openai",
  "openai-codex",
  "openrouter",
  "radius",
  "xai",
];

export const RADIUS_OPENAPI_URL = "https://radius.pi.dev/v1/openapi.json";

/** Public HTTPS provider endpoints checked unauthenticated for 404/410/redirect/DNS removal. */
export const DRIFT_ENDPOINTS: readonly EndpointProbe[] = [
  { name: "google-ai-ultra", url: "https://generativelanguage.googleapis.com/v1alpha:getUsagePerUserQuota" },
  { name: "openai-codex", url: "https://chatgpt.com/backend-api/wham/usage" },
  { name: "anthropic", url: "https://api.anthropic.com/api/oauth/usage" },
  { name: "opencode-go (primary)", url: "https://opencode.ai/inference/go/v1/usage" },
  { name: "opencode-go (fallback)", url: "https://opencode.ai/zen/go/v1/usage" },
  { name: "github-copilot", url: "https://api.github.com/copilot_internal/user" },
  { name: "grok / xai-oauth", url: "https://cli-chat-proxy.grok.com/v1/billing?format=credits" },
  { name: "xiaomi-token-plan-ams", url: "https://token-plan-ams.xiaomimimo.com/v1/platform/token_plan" },
  { name: "xiaomi-token-plan-sgp", url: "https://token-plan-sgp.xiaomimimo.com/v1/platform/token_plan" },
  { name: "xiaomi-token-plan-cn", url: "https://token-plan-cn.xiaomimimo.com/v1/platform/token_plan" },
  { name: "xiaomi", url: "https://api.xiaomimimo.com/v1/platform/balance" },
  { name: "radius", url: "https://radius.pi.dev/v1/context" },
  { name: "vercel-ai-gateway", url: "https://ai-gateway.vercel.sh/v1/credits" },
  { name: "openrouter (key)", url: "https://openrouter.ai/api/v1/key" },
  { name: "openrouter (credits)", url: "https://openrouter.ai/api/v1/credits" },
  { name: "deepseek", url: "https://api.deepseek.com/user/balance" },
  { name: "moonshotai", url: "https://api.moonshot.ai/v1/users/me/balance" },
  { name: "moonshotai-cn", url: "https://api.moonshot.cn/v1/users/me/balance" },
  { name: "kimi-coding", url: "https://api.kimi.com/coding/v1/usages" },
  { name: "zai", url: "https://api.z.ai/api/monitor/usage/quota/limit", expectJsonEnvelope: true },
  { name: "zai-coding-cn", url: "https://open.bigmodel.cn/api/monitor/usage/quota/limit", expectJsonEnvelope: true },
  { name: "minimax", url: "https://api.minimax.io/v1/token_plan/remains", expectJsonEnvelope: true },
  { name: "minimax-cn", url: "https://api.minimaxi.com/v1/token_plan/remains", expectJsonEnvelope: true },
];

/**
 * Compares Pi's built-in provider and OAuth lists against the audited manifest and production resolver.
 */
export function comparePiCatalog(
  actualProviders: readonly string[],
  actualOAuthProviders: readonly string[],
  resolve: (id: string) => boolean = (id) => resolveProvider(id, new Map()) !== undefined,
): DriftFinding[] {
  const findings: DriftFinding[] = [];
  const knownIds = new Set(Object.keys(KNOWN_PI_PROVIDERS));
  const actualSet = new Set(actualProviders);
  const knownOAuth = new Set(KNOWN_PI_OAUTH_PROVIDERS);

  const added = [...actualSet].filter((id) => !knownIds.has(id)).sort();
  const removed = [...knownIds].filter((id) => !actualSet.has(id)).sort();
  const addedOAuth = [...new Set(actualOAuthProviders)].filter((id) => !knownOAuth.has(id)).sort();

  for (const id of added) {
    findings.push({
      area: "pi-catalog",
      target: id,
      severity: "DRIFT",
      message: `New Pi built-in provider "${id}" is not audited in KNOWN_PI_PROVIDERS.`,
    });
  }
  for (const id of removed) {
    findings.push({
      area: "pi-catalog",
      target: id,
      severity: "DRIFT",
      message: `Audited Pi provider "${id}" is no longer in Pi's built-in catalog.`,
    });
  }
  for (const id of addedOAuth) {
    findings.push({
      area: "pi-catalog",
      target: id,
      severity: "DRIFT",
      message: `Pi provider "${id}" gained OAuth support; audit whether a quota endpoint is now reachable.`,
    });
  }

  for (const [id, status] of Object.entries(KNOWN_PI_PROVIDERS)) {
    const matched = resolve(id);
    if (status === "supported" && !matched) {
      findings.push({
        area: "pi-catalog",
        target: id,
        severity: "DRIFT",
        message: `Manifest marks "${id}" supported, but resolveProvider() does not match it.`,
      });
    } else if (status === "unavailable" && matched) {
      findings.push({
        area: "pi-catalog",
        target: id,
        severity: "DRIFT",
        message: `Manifest marks "${id}" unavailable, but resolveProvider() matches it.`,
      });
    }
  }

  if (findings.length === 0) {
    findings.push({
      area: "pi-catalog",
      target: "all",
      severity: "OK",
      message: `Matched all ${actualSet.size} Pi built-in providers and ${knownOAuth.size} OAuth routes.`,
    });
  }
  return findings;
}

/**
 * Validates that Radius's machine-readable OpenAPI document keeps the paths, gateway scope and response fields
 * consumed by `RadiusProvider`.
 */
export function checkRadiusOpenApi(spec: unknown): DriftFinding[] {
  const findings: DriftFinding[] = [];
  const root = _asRecord(spec);
  const paths = _asRecord(root?.paths);
  if (!paths) {
    return [
      {
        area: "radius-openapi",
        target: RADIUS_OPENAPI_URL,
        severity: "DRIFT",
        message: "OpenAPI document has no `paths` object.",
      },
    ];
  }

  const requiredContracts: readonly {
    path: string;
    fields: readonly (readonly string[])[];
  }[] = [
    {
      path: "/v1/context",
      fields: [
        ["actor", "principal_id"],
        ["organization", "id"],
      ],
    },
    {
      path: "/v1/organizations/{organizationId}/billing",
      fields: [
        ["currency"],
        ["balance", "available"],
        ["balance", "credit_balance"],
        ["balance", "reserved"],
        ["current_period", "actual_charged"],
      ],
    },
    {
      path: "/v1/organizations/{organizationId}/billing/membership",
      fields: [
        ["tiers"],
        ["membership"],
        ["seats", "items", "principal_id"],
        ["seats", "items", "tier"],
        ["seats", "items", "allowance"],
        ["seats", "items", "used"],
      ],
    },
  ];

  for (const contract of requiredContracts) {
    const pathItem = _asRecord(paths[contract.path]);
    const operation = _asRecord(pathItem?.get);
    if (!operation) {
      findings.push({
        area: "radius-openapi",
        target: contract.path,
        severity: "DRIFT",
        message: `Missing GET operation for ${contract.path}.`,
      });
      continue;
    }
    const radiusAuth = _asRecord(operation["x-radius-auth"]);
    if (radiusAuth && Array.isArray(radiusAuth.scopes) && !radiusAuth.scopes.includes("gateway")) {
      findings.push({
        area: "radius-openapi",
        target: contract.path,
        severity: "DRIFT",
        message: `${contract.path} no longer accepts the "gateway" OAuth scope.`,
      });
    }
    const schema = _asRecord(
      _asRecord(_asRecord(_asRecord(_asRecord(operation.responses)?.["200"])?.content)?.["application/json"])?.schema,
    );
    if (!schema) {
      findings.push({
        area: "radius-openapi",
        target: contract.path,
        severity: "DRIFT",
        message: `${contract.path} has no 200 application/json response schema.`,
      });
      continue;
    }
    for (const fieldPath of contract.fields) {
      if (!_hasSchemaField(schema, fieldPath)) {
        findings.push({
          area: "radius-openapi",
          target: contract.path,
          severity: "DRIFT",
          message: `Missing response schema field "${fieldPath.join(".")}" on ${contract.path}.`,
        });
      }
    }
  }

  if (findings.length === 0) {
    findings.push({
      area: "radius-openapi",
      target: RADIUS_OPENAPI_URL,
      severity: "OK",
      message: "Verified all 3 Radius OpenAPI GET endpoints, gateway scope and response fields.",
    });
  }
  return findings;
}

/**
 * Probes one public HTTPS endpoint without credentials to detect retired (404/410), redirected or missing hosts.
 */
export async function probeEndpointLiveness(
  probe: EndpointProbe,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<DriftFinding> {
  try {
    const response = await fetchImpl(probe.url, {
      method: "GET",
      redirect: "manual",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
    const status = response.status;
    if (status === 404 || status === 410) {
      return {
        area: "endpoint-liveness",
        target: probe.name,
        severity: "DRIFT",
        message: `Endpoint returned HTTP ${status} (moved or removed).`,
      };
    }
    if (status >= 300 && status < 400) {
      const location = _sanitizeLocation(response.headers.get("location"));
      return {
        area: "endpoint-liveness",
        target: probe.name,
        severity: "DRIFT",
        message: `Endpoint redirected (HTTP ${status}${location ? ` -> ${location}` : ""}).`,
      };
    }
    if (status === 401 || status === 403 || status === 400 || status === 405 || status === 429) {
      return {
        area: "endpoint-liveness",
        target: probe.name,
        severity: "OK",
        message: `Alive (HTTP ${status}).`,
      };
    }
    if (status === 200) {
      if (probe.expectJsonEnvelope) {
        return {
          area: "endpoint-liveness",
          target: probe.name,
          severity: "OK",
          message: "Alive (HTTP 200 JSON error envelope).",
        };
      }
      return {
        area: "endpoint-liveness",
        target: probe.name,
        severity: "WARN",
        message: "Returned unexpected unauthenticated HTTP 200 (possible login wall or WAF page).",
      };
    }
    return {
      area: "endpoint-liveness",
      target: probe.name,
      severity: "WARN",
      message: `Transient or unexpected HTTP ${status}.`,
    };
  } catch (error) {
    const code = _readErrorCode(error);
    if (code === "ENOTFOUND" || code === "ERR_NAME_NOT_RESOLVED") {
      return {
        area: "endpoint-liveness",
        target: probe.name,
        severity: "DRIFT",
        message: `Host could not be resolved (${code}).`,
      };
    }
    const reason = code ?? (error instanceof Error ? error.name : "NetworkError");
    return {
      area: "endpoint-liveness",
      target: probe.name,
      severity: "WARN",
      message: `Transient network error (${reason}).`,
    };
  }
}

/**
 * Installs the latest `@earendil-works/pi-ai` from npm into a temporary directory and reads its built-in providers.
 */
export async function inspectLatestPiCatalog(): Promise<{
  version: string;
  providers: string[];
  oauthProviders: string[];
}> {
  const version = execFileSync("npm", ["view", "@earendil-works/pi-ai", "version"], { encoding: "utf8" }).trim();
  const scratch = mkdtempSync(join(tmpdir(), `pi-usage-drift-${version}-`));
  try {
    writeFileSync(join(scratch, "package.json"), '{"private":true}\n');
    execFileSync(
      "npm",
      ["install", "--no-audit", "--no-fund", "--ignore-scripts", `@earendil-works/pi-ai@${version}`],
      { cwd: scratch, stdio: ["ignore", "ignore", "inherit"] },
    );
    const allPath = join(scratch, "node_modules", "@earendil-works", "pi-ai", "dist", "providers", "all.js");
    const mod = (await import(pathToFileURL(allPath).href)) as {
      getBuiltinProviders?: () => string[];
      builtinProviders?: () => Array<{ id: string; auth?: { oauth?: unknown } }>;
      googleAiUltraProvider?: () => { id: string; auth?: { oauth?: unknown } };
    };
    const providers = typeof mod.getBuiltinProviders === "function" ? [...mod.getBuiltinProviders()].sort() : [];
    const instances = [
      ...(typeof mod.builtinProviders === "function" ? mod.builtinProviders() : []),
      ...(typeof mod.googleAiUltraProvider === "function" ? [mod.googleAiUltraProvider()] : []),
    ];
    const oauthProviders = [
      ...new Set(instances.filter((item) => Boolean(item.auth?.oauth)).map((item) => item.id)),
    ].sort();
    return { version, providers, oauthProviders };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** Runs all usage drift checks and summarizes findings. */
export async function runDriftCheck(deps: DriftCheckDeps = {}): Promise<DriftReport> {
  const date = (deps.now?.() ?? new Date()).toISOString().slice(0, 10);
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  const resolve = deps.resolve ?? ((id: string) => resolveProvider(id, new Map()) !== undefined);
  const findings: DriftFinding[] = [];
  let piVersion = _readLocalPiVersion();

  if (deps.skipNetwork) {
    findings.push(...comparePiCatalog(Object.keys(KNOWN_PI_PROVIDERS), KNOWN_PI_OAUTH_PROVIDERS, resolve));
  } else {
    const catalog = await (deps.loadPiCatalog ?? inspectLatestPiCatalog)();
    piVersion = catalog.version;
    findings.push(...comparePiCatalog(catalog.providers, catalog.oauthProviders, resolve));

    try {
      const response = await fetchImpl(RADIUS_OPENAPI_URL, {
        method: "GET",
        redirect: "error",
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) {
        findings.push({
          area: "radius-openapi",
          target: RADIUS_OPENAPI_URL,
          severity: response.status === 404 || response.status === 410 ? "DRIFT" : "WARN",
          message: `OpenAPI fetch returned HTTP ${response.status}.`,
        });
      } else {
        findings.push(...checkRadiusOpenApi(await response.json()));
      }
    } catch (error) {
      const reason = _readErrorCode(error) ?? (error instanceof Error ? error.name : "NetworkError");
      findings.push({
        area: "radius-openapi",
        target: RADIUS_OPENAPI_URL,
        severity: "WARN",
        message: `Could not fetch Radius OpenAPI (${reason}).`,
      });
    }

    const liveness = await Promise.all(DRIFT_ENDPOINTS.map((probe) => probeEndpointLiveness(probe, fetchImpl)));
    findings.push(...liveness);
  }

  const driftCount = findings.filter((item) => item.severity === "DRIFT").length;
  const warnCount = findings.filter((item) => item.severity === "WARN").length;
  const okCount = findings.filter((item) => item.severity === "OK").length;
  return {
    date,
    piVersion,
    findings,
    driftCount,
    warnCount,
    okCount,
    exitCode: driftCount > 0 ? 2 : 0,
  };
}

/** Formats a drift report as Markdown suitable for terminal output or a GitHub issue body. */
export function formatDriftMarkdown(report: DriftReport): string {
  const lines = [
    `## pi-usage upstream drift report (${report.date})`,
    "",
    `- **Latest Pi checked:** \`${report.piVersion}\``,
    `- **Drift findings:** ${report.driftCount}`,
    `- **Warnings:** ${report.warnCount}`,
    `- **Passed checks:** ${report.okCount}`,
  ];
  const driftItems = report.findings.filter((item) => item.severity === "DRIFT");
  if (driftItems.length > 0) {
    lines.push("", "### Drift detected", "");
    for (const item of driftItems) {
      lines.push(`- **[${item.area}] \`${item.target}\`**: ${item.message}`);
    }
  }
  const warnItems = report.findings.filter((item) => item.severity === "WARN");
  if (warnItems.length > 0) {
    lines.push("", "### Warnings (transient or manual check)", "");
    for (const item of warnItems) {
      lines.push(`- **[${item.area}] \`${item.target}\`**: ${item.message}`);
    }
  }
  if (driftItems.length === 0 && warnItems.length === 0) {
    lines.push("", "All automated catalog, OpenAPI, and endpoint liveness checks passed.");
  }
  lines.push(
    "",
    "### Next steps",
    "- For new Pi providers or OAuth routes, audit the route and update `KNOWN_PI_PROVIDERS` / `KNOWN_PI_OAUTH_PROVIDERS` in `scripts/check-usage-drift.ts`.",
    "- For changed or moved endpoints, verify locally with `npm run usage:live-check -- --route <id> --use-pi-auth` and update `packages/usage/tests/fixtures.ts`.",
  );
  return lines.join("\n");
}

function _asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function _hasSchemaField(schema: Record<string, unknown>, path: readonly string[]): boolean {
  let current: Record<string, unknown> | undefined = schema;
  for (const segment of path) {
    if (!current) {
      return false;
    }
    if (segment === "items") {
      current = _asRecord(current.items);
      continue;
    }
    const properties = _asRecord(current.properties);
    current = _asRecord(properties?.[segment]);
  }
  return current !== undefined;
}

function _sanitizeLocation(raw: string | null): string | undefined {
  if (!raw) {
    return undefined;
  }
  const parsed = URL.parse(raw);
  if (parsed) {
    return `${parsed.origin}${parsed.pathname}`;
  }
  return raw.split("?")[0]?.trim() || undefined;
}

function _readErrorCode(error: unknown): string | undefined {
  if (!(error instanceof Error)) {
    return undefined;
  }
  const cause = _asRecord(error.cause);
  if (typeof cause?.code === "string") {
    return cause.code;
  }
  const direct = _asRecord(error);
  return typeof direct?.code === "string" ? direct.code : undefined;
}

function _readLocalPiVersion(): string {
  try {
    const pkgPath = join(import.meta.dirname, "..", "node_modules", "@earendil-works", "pi-ai", "package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { version?: string };
    return pkg.version ?? "unknown";
  } catch {
    return "unknown";
  }
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({
      args: process.argv.slice(2),
      options: {
        output: { type: "string" },
        "skip-network": { type: "boolean", default: false },
      },
    });
    const report = await runDriftCheck({ skipNetwork: Boolean(values["skip-network"]) });
    const markdown = formatDriftMarkdown(report);
    if (values.output) {
      writeFileSync(values.output, `${markdown}\n`);
    }
    console.log(markdown);
    process.exitCode = report.exitCode;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
