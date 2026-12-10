import assert from "node:assert/strict";
import { test } from "node:test";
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
  assert.equal(resolveSupported("openai-codex-3", new Map()).endpoints, undefined);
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
