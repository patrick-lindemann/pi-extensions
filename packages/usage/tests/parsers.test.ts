import assert from "node:assert/strict";
import { test } from "node:test";
import { parseAntigravityUsage } from "../src/providers/antigravity.ts";
import { AnthropicProvider, parseClaudePlan } from "../src/providers/claude.ts";
import { parseGrokUsage } from "../src/providers/grok.ts";
import { type ProviderContext, type ResolvedProvider, resolveProvider } from "../src/providers/index.ts";
import { parseXaiBalance } from "../src/providers/xai.ts";
import type { Snapshot } from "../src/usage.ts";

const context = (provider: string) =>
  ({
    model: { provider },
    modelRegistry: { getApiKeyAndHeaders: async () => ({ ok: true, apiKey: "test" }) },
  }) as unknown as ProviderContext;

function resolveSupported(id: string): ResolvedProvider {
  const resolved = resolveProvider(id, new Map());
  assert.ok(resolved, id);
  return resolved;
}

function readSnapshot(snapshot: Snapshot | undefined): Snapshot {
  assert.ok(snapshot);
  return snapshot;
}

const cases: [string, unknown, string][] = [
  ["openai-codex", { rate_limit: { primary_window: { used_percent: 42, limit_window_seconds: 18_000 } } }, "fiveHour"],
  ["anthropic", { seven_day: { utilization: 42 } }, "weekly"],
  ["opencode-go", { usage: { monthly: { percent: 42 } } }, "monthly"],
  ["zai", { data: { limits: [{ unit: 6, number: 7, usage: "100", currentValue: "42" }] } }, "weekly"],
  ["kimi-coding", { usage: { limit: "100", used: "42" }, limit7d: { usedRatio: 0 } }, "weekly"],
  [
    "github-copilot",
    { quota_snapshots: { code: { unlimited: true }, premium_interactions: { percent_remaining: 58 } } },
    "premium",
  ],
  [
    "minimax",
    {
      model_remains: [
        {
          model_name: "MiniMax-M*",
          start_time: 0,
          end_time: 18_000_000,
          current_interval_total_count: 100,
          current_interval_usage_count: 42,
        },
      ],
    },
    "fiveHour",
  ],
];

for (const [id, payload, windowId] of cases) {
  test(`normalizes ${id} quota windows from its profile and ignores unrelated responses`, async (t) => {
    let body: unknown = payload;
    t.mock.method(globalThis, "fetch", async () => Response.json(body));
    const { provider } = resolveSupported(id);
    const snapshot = readSnapshot(await provider.fetchUsage(context(id), ["https://quota.example/usage"]));
    assert.equal(snapshot.windows.find((window) => window.id === windowId)?.usedPercent, 42);
    const profileIds = provider.windows.map((spec) => spec.id);
    for (const window of snapshot.windows.filter((item) => item.id)) {
      assert.ok(profileIds.includes(window.id ?? ""), `${window.id} is in the profile of ${id}`);
    }
    body = {};
    assert.equal(await provider.fetchUsage(context(id), ["https://quota.example/usage"]), undefined);
  });
}

test("reads the Claude Fable limit from `limits` and shows it in the status entry by default", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      five_hour: { utilization: 10 },
      seven_day: { utilization: 20 },
      seven_day_opus: null,
      limits: [
        {
          kind: "weekly_scoped",
          percent: 30,
          resets_at: "2026-08-18T21:59:59.766338+00:00",
          scope: { model: { id: null, display_name: "Fable" } },
          is_active: true,
        },
        { kind: "weekly_scoped", percent: 99, scope: { model: { display_name: "Opus" } }, is_active: false },
      ],
      extra_usage: { is_enabled: true, monthly_limit: 5000, used_credits: 1250, currency: "EUR" },
    }),
  );
  const { provider } = resolveSupported("anthropic");
  const snapshot = readSnapshot(await provider.fetchUsage(context("anthropic")));
  assert.deepEqual(
    snapshot.windows.map(({ id, label, usedPercent }) => [id, label, usedPercent]),
    [
      ["fiveHour", "5-hour limit", 10],
      ["weekly", "Weekly limit", 20],
      ["fable", "Weekly limit (Fable)", 30],
      ["extra", "Extra usage (monthly)", 25],
    ],
  );
  assert.equal(snapshot.windows[2].resetAt, Date.parse("2026-08-18T21:59:59.766338+00:00"));
  assert.deepEqual(snapshot.balances, [
    { label: "Extra usage spent", amount: 12.5, currency: "EUR" },
    { label: "Extra usage limit", amount: 50, currency: "EUR" },
  ]);
  assert.deepEqual(
    provider.windows.filter((spec) => spec.status).map((spec) => spec.id),
    ["fiveHour", "fable"],
  );
});

test("names the Claude plan with its multiplier when the tier has one", () => {
  assert.equal(
    parseClaudePlan({ rate_limit_tier: "default_claude_max_5x", organization_type: "claude_max" }),
    "max_5x",
  );
  assert.equal(parseClaudePlan({ organization_type: "claude_pro" }), "pro");
  assert.equal(parseClaudePlan({}), undefined);
});

test("reads the plans of Kimi, GLM, Copilot and Codex from their usage responses", async (t) => {
  const payloads = {
    "kimi-coding": { usage: { limit: 100, used: 1 }, user: { membership: { level: "LEVEL_INTERMEDIATE" } } },
    zai: { data: { planName: "GLM Coding Pro", limits: [{ unit: 3, number: 5, percentage: 1 }] } },
    "github-copilot": { copilot_plan: "individual_pro", quota_snapshots: { chat: { percent_remaining: 99 } } },
    "openai-codex": {
      plan_type: "plus",
      rate_limit: { primary_window: { used_percent: 1, limit_window_seconds: 18_000 } },
    },
  };
  const plans: Record<string, string> = {
    "kimi-coding": "INTERMEDIATE",
    zai: "GLM Coding Pro",
    "github-copilot": "individual_pro",
    "openai-codex": "plus",
  };
  for (const [id, payload] of Object.entries(payloads)) {
    t.mock.method(globalThis, "fetch", async () => Response.json(payload));
    const { provider } = resolveSupported(id);
    const snapshot = readSnapshot(await provider.fetchUsage(context(id), ["https://quota.example/usage"]));
    assert.equal(snapshot.plan, plans[id], id);
    t.mock.restoreAll();
  }
});

test("shows the Antigravity group of the active model in the status entry", () => {
  const payload = {
    command: {
      name: "usage",
      data: {
        groups: [
          {
            name: "Gemini Models",
            buckets: [
              { window: "weekly", remaining_fraction: 0.875, reset_time: "2026-12-10T20:06:54Z" },
              { window: "5h", remaining_fraction: 0.75, reset_time: "2026-12-04T01:06:54Z" },
            ],
          },
          {
            name: "Claude and GPT models",
            description: "Models within this group: Claude Opus 5.5",
            buckets: [{ window: "5h", remaining_fraction: 0.5, reset_time: "1970-01-01T00:00:00Z" }],
          },
        ],
      },
    },
  };
  const snapshot = readSnapshot(parseAntigravityUsage(payload, "claude-sonnet-5-5"));
  assert.deepEqual(
    snapshot.windows.map(({ group, id, label, usedPercent, resetAt }) => [group, id, label, usedPercent, resetAt]),
    [
      ["Gemini Models", undefined, "5-hour limit", 25, Date.parse("2026-12-04T01:06:54Z")],
      ["Gemini Models", undefined, "Weekly limit", 12.5, Date.parse("2026-12-10T20:06:54Z")],
      ["Claude and GPT models", "fiveHour", "5-hour limit", 50, undefined],
    ],
  );
  assert.equal(parseAntigravityUsage({ status: "SUCCESS" }), undefined);
});

test("reads Grok credits and a prepaid balance that proto3 left empty", () => {
  const snapshot = readSnapshot(
    parseGrokUsage({
      config: {
        creditUsagePercent: 42.5,
        currentPeriod: { type: "USAGE_PERIOD_TYPE_WEEKLY", end: "2026-06-08T00:00:00Z" },
        prepaidBalance: {},
      },
      subscription_tier: "SuperGrok",
    }),
  );
  assert.deepEqual(snapshot.windows, [
    { id: "credits", label: "Credits (weekly)", usedPercent: 42.5, resetAt: Date.parse("2026-06-08T00:00:00Z") },
  ]);
  assert.deepEqual(snapshot.balances, [{ label: "Prepaid credits", amount: 0, currency: "USD" }]);
  assert.equal(snapshot.plan, "SuperGrok");
});

test("reads balances from DeepSeek and the negated xAI ledger", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ balance_infos: [{ currency: "CNY", total_balance: "110.00" }] }),
  );
  const { provider } = resolveSupported("deepseek");
  const snapshot = readSnapshot(await provider.fetchUsage(context("deepseek")));
  assert.deepEqual(snapshot.balances, [{ label: "Balance", amount: 110, currency: "CNY" }]);
  assert.deepEqual(readSnapshot(parseXaiBalance({ total: { val: "-1000" } })).balances, [
    { label: "Prepaid credits", amount: 10, currency: "USD" },
  ]);
});

test("keeps one Claude plan entry per provider ID and holds no token as a key", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ organization: { organization_type: "claude_pro" } }));
  const provider = new AnthropicProvider();
  const plans = (provider as unknown as { plans: Map<string, unknown> }).plans;
  for (const token of ["first-token", "second-token"]) {
    const ctx = {
      model: { provider: "anthropic" },
      modelRegistry: { getApiKeyAndHeaders: async () => ({ ok: true, apiKey: token }) },
    } as unknown as ProviderContext;
    await provider.fetchUsage(ctx, ["https://quota.example/usage"]);
  }
  assert.deepEqual([...plans.keys()], ["anthropic"]);
});
