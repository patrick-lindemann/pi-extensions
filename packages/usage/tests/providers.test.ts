import assert from "node:assert/strict";
import { test } from "node:test";
import { CopilotProvider } from "../src/providers/copilot.ts";
import type { ProviderContext } from "../src/providers/index.ts";
import { builtinProviders, type ResolvedProvider, resolveProvider } from "../src/providers/index.ts";

const context = {
  model: { provider: "custom" },
  modelRegistry: { getApiKeyAndHeaders: async () => ({ ok: true, headers: { Authorization: "Bearer test" } }) },
} as unknown as ProviderContext;

function resolveSupported(id: string, settings: Parameters<typeof resolveProvider>[1]): ResolvedProvider {
  const resolved = resolveProvider(id, settings);
  assert.ok(resolved, id);
  return resolved;
}

test("prefers exact endpoint overrides to family overrides and bundled URLs", () => {
  const exact = ["https://quota.example/codex-account"];
  const family = ["https://quota.example/codex"];
  const overrides = new Map([
    ["openai-codex-2", { endpoints: exact }],
    ["openai-codex", { endpoints: family }],
  ]);
  assert.equal(resolveSupported("openai-codex-2", overrides).endpoints, exact);
  assert.equal(resolveSupported("openai-codex-2", overrides).cacheKey, "openai-codex-2");
  assert.equal(resolveSupported("openai-codex-3", overrides).endpoints, family);
  assert.equal(resolveSupported("openai-codex-3", overrides).cacheKey, "openai-codex-3");
  assert.equal(resolveSupported("openai-codex-3", new Map()).endpoints, undefined);
  assert.equal(resolveSupported("openai-codex-3", new Map()).cacheKey, "openai-codex-3");
  assert.equal(resolveProvider("missing", overrides), undefined);
});

test("matches each Pi provider ID to one provider family", () => {
  const families = {
    "openai-codex": "openai-codex",
    "claude-code": "claude-code",
    anthropic: "anthropic",
    "opencode-go": "opencode",
    "zai-coding-cn": "zai",
    "kimi-coding": "kimi",
    "github-copilot": "copilot",
    antigravity: "antigravity",
    "grok-cli": "grok",
    "pi-grok-build": "grok",
    xai: "xai",
    deepseek: "deepseek",
    openrouter: "openrouter",
    "moonshotai-cn": "moonshotai",
    "minimax-cn": "minimax",
  };
  for (const [id, family] of Object.entries(families)) {
    assert.equal(resolveSupported(id, new Map()).provider.id, family, id);
  }
  assert.equal(new Set(builtinProviders.map((provider) => provider.id)).size, builtinProviders.length);
});

test("fetches normalized windows for a configured provider and tries fallback URLs", async (t) => {
  const urls = ["https://quota.example/first", "https://quota.example/second"];
  const fetch = t.mock.method(globalThis, "fetch", async (url: string) =>
    url === urls[0]
      ? new Response(null, { status: 503 })
      : Response.json({ fiveHour: { usedPercent: 0, resetAt: 1_900_000_000_000 }, weekly: { usedPercent: 101 } }),
  );
  const { provider, endpoints } = resolveSupported("custom", new Map([["custom", { endpoints: urls }]]));
  const snapshot = await provider.fetchUsage(context, endpoints);
  assert.ok(snapshot);
  assert.deepEqual(snapshot.windows, [
    { id: "fiveHour", label: "5-hour limit", usedPercent: 0, resetAt: 1_900_000_000_000 },
  ]);
  assert.deepEqual(
    fetch.mock.calls.map(({ arguments: args }) => args[0]),
    urls,
  );
  for (const {
    arguments: [, options],
  } of fetch.mock.calls) {
    assert.ok(options);
    assert.equal((options.headers as Record<string, string>).Authorization, "Bearer test");
    assert.equal(options.redirect, "error");
  }
});

test("reads the key limit when OpenRouter refuses the credits request", async (t) => {
  t.mock.method(globalThis, "fetch", async (url: string) =>
    url.endsWith("/key")
      ? Response.json({ data: { limit: 50, limit_remaining: 40, limit_reset: "weekly" } })
      : new Response(null, { status: 403 }),
  );
  const { provider } = resolveSupported("openrouter", new Map());
  const snapshot = await provider.fetchUsage({ ...context, model: { provider: "openrouter" } } as ProviderContext);
  assert.ok(snapshot);
  assert.deepEqual(snapshot.windows, [{ id: "key", label: "Key limit (weekly)", usedPercent: 20 }]);
  assert.deepEqual(snapshot.balances, []);
});

test("keeps OpenRouter credits balance when /key fails and rejects when both endpoints fail", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", async (url: string) =>
    url.endsWith("/key")
      ? new Response(null, { status: 503 })
      : Response.json({ data: { total_credits: 25, total_usage: 5 } }),
  );
  const { provider } = resolveSupported("openrouter", new Map());
  const snapshot = await provider.fetchUsage({ ...context, model: { provider: "openrouter" } } as ProviderContext);
  assert.ok(snapshot);
  assert.deepEqual(snapshot.windows, []);
  assert.deepEqual(snapshot.balances, [{ label: "Credits", amount: 20, currency: "USD" }]);

  fetchMock.mock.mockImplementation(async () => new Response(null, { status: 503 }));
  await assert.rejects(
    async () => await provider.fetchUsage({ ...context, model: { provider: "openrouter" } } as ProviderContext),
    /HTTP 503/,
  );
});

test("CopilotProvider uses the stored GitHub OAuth token and never sends an exchanged inference token", async (t) => {
  const seen: { url: string; auth: string | undefined }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    seen.push({ url, auth: (init?.headers as Record<string, string> | undefined)?.Authorization });
    return Response.json({
      copilot_plan: "individual_pro",
      quota_snapshots: { premium_interactions: { entitlement: 100, remaining: 75 } },
    });
  });

  let credentialReads = 0;
  const oauthProvider = new CopilotProvider((id) => {
    credentialReads++;
    return id === "github-copilot"
      ? ({
          type: "oauth",
          refresh: "gho_original_github_token",
          access: "tid=123;exp=999999;proxy-ep=proxy.individual.githubcopilot.com",
          expires: Date.now() + 60_000,
          enterpriseUrl: "company.ghe.com",
        } as ReturnType<ConstructorParameters<typeof CopilotProvider>[0] & ((id: string) => never)>)
      : undefined;
  });
  const oauthCtx = {
    model: { provider: "github-copilot" },
    modelRegistry: {
      isUsingOAuth: () => true,
      getApiKeyAndHeaders: async () => ({ ok: true, apiKey: "tid=123;exp=999999" }),
    },
  } as unknown as ProviderContext;
  const snapshot = await oauthProvider.fetchUsage(oauthCtx);
  assert.ok(snapshot);
  assert.equal(snapshot.windows[0]?.usedPercent, 25);
  assert.equal(credentialReads, 1);
  assert.deepEqual(seen, [
    { url: "https://api.company.ghe.com/copilot_internal/user", auth: "token gho_original_github_token" },
  ]);

  // Explicit override endpoints win over the OAuth enterprise URL.
  seen.length = 0;
  await oauthProvider.fetchUsage(oauthCtx, ["https://custom.example/copilot"]);
  assert.deepEqual(seen, [{ url: "https://custom.example/copilot", auth: "token gho_original_github_token" }]);

  // An enterprise URL that is not a bare host name never receives the GitHub token.
  seen.length = 0;
  const pathProvider = new CopilotProvider(
    () =>
      ({ type: "oauth", refresh: "gho_original_github_token", enterpriseUrl: "evil.example/x?" }) as ReturnType<
        ConstructorParameters<typeof CopilotProvider>[0] & ((id: string) => never)
      >,
  );
  await assert.rejects(async () => await pathProvider.fetchUsage(oauthCtx), /not a host name/);
  assert.equal(seen.length, 0);

  // Missing stored GitHub OAuth credential fails cleanly without sending the inference token.
  const missingStore = new CopilotProvider(() => undefined);
  await assert.rejects(async () => await missingStore.fetchUsage(oauthCtx), /no stored GitHub token/);
  assert.equal(seen.length, 0);

  // Non-OAuth exchanged Copilot session token is rejected before making a request.
  const apiKeyProvider = new CopilotProvider(() => undefined);
  await assert.rejects(
    async () =>
      await apiKeyProvider.fetchUsage({
        model: { provider: "github-copilot" },
        modelRegistry: {
          isUsingOAuth: () => false,
          getApiKeyAndHeaders: async () => ({ ok: true, apiKey: "tid=abc;exp=12345" }),
        },
      } as unknown as ProviderContext),
    /inference token/,
  );
  assert.equal(seen.length, 0);
});
