import assert from "node:assert/strict";
import { test } from "node:test";
import { parseAntigravityUsage } from "../src/providers/antigravity.ts";
import { AnthropicProvider, parseClaudePlan } from "../src/providers/claude.ts";
import { parseGoogleAiUltraUsage } from "../src/providers/google-ai-ultra.ts";
import { parseGrokUsage } from "../src/providers/grok.ts";
import { type ProviderContext, type ResolvedProvider, resolveProvider } from "../src/providers/index.ts";
import { parseRadiusUsage } from "../src/providers/radius.ts";
import { parseVercelGatewayCredits } from "../src/providers/vercel.ts";
import { parseXaiBalance } from "../src/providers/xai.ts";
import { parseXiaomiBalance, parseXiaomiTokenPlan } from "../src/providers/xiaomi.ts";
import type { Snapshot } from "../src/usage.ts";
import { fixedNow, fixtures } from "./fixtures.ts";

const context = (provider: string, apiKey = "test") =>
  ({
    model: { provider },
    modelRegistry: { getApiKeyAndHeaders: async () => ({ ok: true, apiKey }) },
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
  ["google-ai-ultra", { remainingPercentage: 58 }, "monthly"],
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
  [
    "xiaomi-token-plan-ams",
    {
      object: "token_plan",
      period: { start_at: "2026-12-01 00:00:00", end_at: "2027-01-01 00:00:00" },
      quota: { total_credits: 100, used_credits: 42, remaining_credits: 58 },
    },
    "monthly",
  ],
];

for (const [id, payload, windowId] of cases) {
  test(`normalizes ${id} quota windows from its profile and ignores empty or renamed fields`, async (t) => {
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
    body = { renamed_field: { percent: 42 } };
    assert.equal(await provider.fetchUsage(context(id), ["https://quota.example/usage"]), undefined);
  });
}

test("Google AI Ultra parses active, 0%, 100%, absent reset and rejects empty or renamed payloads", () => {
  const active = readSnapshot(parseGoogleAiUltraUsage(fixtures.googleAiUltraActive.payload));
  assert.equal(active.plan, "AI Ultra");
  assert.deepEqual(active.windows, [
    { id: "monthly", label: "Monthly limit", usedPercent: 14.5, resetAt: Date.parse("2027-01-01T00:00:00Z") },
  ]);
  assert.deepEqual(active.details, [
    { label: "Usage share (gemini-4-hydrogen)", value: "62.5%" },
    { label: "Usage share (gemini-4-neon)", value: "37.5%" },
  ]);

  // 0% used omits model shares and handles absent resetTime cleanly.
  const fresh = readSnapshot(parseGoogleAiUltraUsage(fixtures.googleAiUltraFresh.payload));
  assert.deepEqual(fresh.windows, [{ id: "monthly", label: "Monthly limit", usedPercent: 0 }]);
  assert.equal(fresh.details, undefined);

  // 100% used keeps resetTime and shares.
  const exhausted = readSnapshot(parseGoogleAiUltraUsage(fixtures.googleAiUltraExhausted.payload));
  assert.equal(exhausted.windows[0]?.usedPercent, 100);
  assert.equal(exhausted.windows[0]?.resetAt, Date.parse("2027-01-01T00:00:00Z"));

  // HTTP 200 {} or renamed field must NOT produce 0% or 100%.
  assert.equal(parseGoogleAiUltraUsage({}), undefined);
  assert.equal(parseGoogleAiUltraUsage({ remainingPct: 80 }), undefined);
  assert.equal(
    parseGoogleAiUltraUsage({ modelUsages: [{ modelId: "gemini-4-hydrogen", usedPercentage: 100 }] }),
    undefined,
  );
});

test("Codex parses workspace spend_control and unlimited credits alongside rate_limit", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json(fixtures.codexWorkspaceSpend.payload));
  const { provider } = resolveSupported("openai-codex");
  const snapshot = readSnapshot(await provider.fetchUsage(context("openai-codex"), ["https://quota.example/usage"]));
  assert.equal(snapshot.plan, "enterprise");
  assert.deepEqual(snapshot.windows, [
    { id: "spend", label: "Workspace spend limit", usedPercent: 35, resetAt: 1_798_761_600_000 },
  ]);

  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ plan_type: "enterprise", credits: { has_credits: true, unlimited: true } }),
  );
  const unlimited = readSnapshot(await provider.fetchUsage(context("openai-codex"), ["https://quota.example/usage"]));
  assert.deepEqual(unlimited.windows, []);
  assert.deepEqual(unlimited.details, [{ label: "Credits", value: "Unlimited" }]);
});

test("Claude reads legacy extra_usage, newer spend money objects and live non-binding limits", async (t) => {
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
        // Disabled placeholder with no reset time stays skipped.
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
  assert.equal(snapshot.windows[2]?.resetAt, Date.parse("2026-08-18T21:59:59.766338+00:00"));
  assert.deepEqual(snapshot.balances, [
    { label: "Extra usage spent", amount: 12.5, currency: "EUR" },
    { label: "Extra usage limit", amount: 50, currency: "EUR" },
  ]);
  assert.deepEqual(
    provider.windows.filter((spec) => spec.status).map((spec) => spec.id),
    ["fiveHour", "fable"],
  );

  // Newer `spend` block and a non-binding scoped row that carries a live `resets_at` are both preserved.
  t.mock.method(globalThis, "fetch", async () => Response.json(fixtures.claudeSpendAndScoped.payload));
  const newer = readSnapshot(await provider.fetchUsage(context("anthropic"), ["https://quota.example/usage"]));
  assert.deepEqual(
    newer.windows.map(({ id, usedPercent }) => [id, usedPercent]),
    [
      ["fiveHour", 18],
      ["weekly", 44],
      ["fable", 65],
      ["sonnet", 12],
      ["extra", 30],
    ],
  );
  assert.deepEqual(newer.balances, [
    { label: "Extra usage spent", amount: 15, currency: "USD" },
    { label: "Extra usage limit", amount: 50, currency: "USD" },
  ]);
});

test("Copilot distinguishes AI credits, overages, unlimited plans and empty payloads", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json(fixtures.copilotTokenBilling.payload));
  const { provider } = resolveSupported("github-copilot");
  const metered = readSnapshot(await provider.fetchUsage(context("github-copilot"), ["https://quota.example/usage"]));
  assert.deepEqual(metered.windows, [
    { id: "premium", label: "AI credits (monthly)", usedPercent: 30, resetAt: Date.parse("2027-01-01T00:00:00Z") },
  ]);
  assert.deepEqual(metered.details, [{ label: "AI credits (monthly) overage", value: "5 credits" }]);

  // All-unlimited plan reports Unlimited detail instead of returning undefined or 0%.
  t.mock.method(globalThis, "fetch", async () => Response.json(fixtures.copilotUnlimited.payload));
  const unlimited = readSnapshot(await provider.fetchUsage(context("github-copilot"), ["https://quota.example/usage"]));
  assert.deepEqual(unlimited.windows, []);
  assert.deepEqual(unlimited.details, [{ label: "Quota", value: "Unlimited" }]);
  assert.equal(unlimited.plan, "enterprise");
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

test("Z.AI handles daily/monthly units, seconds vs ms resets and rejects success: false", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      success: true,
      data: {
        limits: [
          { unit: 4, number: 1, percentage: 20, nextResetTime: 1_798_761_600 },
          { unit: 5, number: 1, percentage: 55, nextResetTime: 1_798_761_600_000 },
        ],
      },
    }),
  );
  const { provider } = resolveSupported("zai");
  const snapshot = readSnapshot(await provider.fetchUsage(context("zai"), ["https://quota.example/usage"]));
  assert.deepEqual(
    snapshot.windows.map(({ id, usedPercent, resetAt }) => [id, usedPercent, resetAt]),
    [
      ["daily", 20, 1_798_761_600_000],
      ["monthly", 55, 1_798_761_600_000],
    ],
  );

  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ success: false, data: { limits: [{ unit: 3, percentage: 10 }] } }),
  );
  assert.equal(await provider.fetchUsage(context("zai"), ["https://quota.example/usage"]), undefined);
});

test("MiniMax handles status codes 2 (exhausted) and 3 (unlimited), and throws on non-zero base_resp", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      base_resp: { status_code: 0, status_msg: "success" },
      model_remains: [
        {
          model_name: "MiniMax-M2.5",
          start_time: 1_797_076_800_000,
          end_time: 1_797_094_800_000,
          current_interval_status: 2,
          current_weekly_status: 3,
          current_weekly_total_count: 0,
        },
      ],
    }),
  );
  const { provider } = resolveSupported("minimax");
  const snapshot = readSnapshot(await provider.fetchUsage(context("minimax"), ["https://quota.example/usage"]));
  assert.deepEqual(snapshot.windows, [
    {
      id: "fiveHour",
      label: "5-hour limit",
      usedPercent: 100,
      resetAt: 1_797_094_800_000,
      group: "MiniMax-M2.5",
    },
  ]);

  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ base_resp: { status_code: 2049, status_msg: "invalid api key" } }),
  );
  await assert.rejects(
    async () => await provider.fetchUsage(context("minimax"), ["https://quota.example/usage"]),
    /MiniMax API error 2049/u,
  );
});

test("Kimi computes used percentage from remaining and limit when used is omitted", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      limits: [
        {
          window: { duration: 300, timeUnit: "TIME_UNIT_MINUTE" },
          detail: { limit: "200", remaining: "50", reset_at: "2026-12-12T17:00:00Z" },
        },
      ],
    }),
  );
  const { provider } = resolveSupported("kimi-coding");
  const snapshot = readSnapshot(await provider.fetchUsage(context("kimi-coding"), ["https://quota.example/usage"]));
  assert.deepEqual(snapshot.windows, [
    { id: "fiveHour", label: "5-hour limit", usedPercent: 75, resetAt: Date.parse("2026-12-12T17:00:00Z") },
  ]);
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

test("Grok parses weekly, fresh active 0%, unified monthly and rejects expired empty period", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: fixedNow });

  const snapshot = readSnapshot(
    parseGrokUsage({
      config: {
        creditUsagePercent: 42.5,
        currentPeriod: { type: "USAGE_PERIOD_TYPE_WEEKLY", end: "2026-12-19T00:00:00Z" },
        prepaidBalance: {},
      },
      subscription_tier: "SuperGrok",
    }),
  );
  assert.deepEqual(snapshot.windows, [
    { id: "credits", label: "Credits (weekly)", usedPercent: 42.5, resetAt: Date.parse("2026-12-19T00:00:00Z") },
  ]);
  assert.deepEqual(snapshot.balances, [{ label: "Prepaid credits", amount: 0, currency: "USD" }]);
  assert.equal(snapshot.plan, "SuperGrok");

  const fresh = readSnapshot(parseGrokUsage(fixtures.grokFreshActiveWeekly.payload));
  assert.equal(fresh.windows[0]?.usedPercent, 0);
  assert.equal(fresh.plan, "X Premium");

  const unified = readSnapshot(parseGrokUsage(fixtures.grokUnifiedMonthly.payload));
  assert.deepEqual(unified.windows, [
    { id: "credits", label: "Credits (monthly)", usedPercent: 25, resetAt: Date.parse("2027-01-01T00:00:00Z") },
  ]);

  // Expired period with omitted creditUsagePercent must not invent 0%.
  assert.equal(
    parseGrokUsage({
      config: { currentPeriod: { type: "USAGE_PERIOD_TYPE_WEEKLY", end: "2026-12-01T00:00:00Z" } },
    }),
    undefined,
  );
});

test("Xiaomi Token Plan, Xiaomi Balance, Vercel AI Gateway and Radius parse cleanly and reject renamed fields", () => {
  const tokenPlan = readSnapshot(parseXiaomiTokenPlan(fixtures.xiaomiTokenPlan.payload));
  assert.equal(tokenPlan.plan, "PRO");
  assert.deepEqual(tokenPlan.windows, [
    { id: "monthly", label: "Monthly limit", usedPercent: 25, resetAt: Date.parse("2027-01-01T00:00:00Z") },
  ]);
  assert.deepEqual(tokenPlan.balances, [{ label: "Remaining credits", amount: 750, currency: "credits" }]);
  assert.equal(parseXiaomiTokenPlan({ object: "balance" }), undefined);
  assert.equal(parseXiaomiTokenPlan({ renamed: 1 }), undefined);

  const xiaomiBal = readSnapshot(parseXiaomiBalance(fixtures.xiaomiBalance.payload));
  assert.deepEqual(xiaomiBal.balances, [
    { label: "Available", amount: 12.5, currency: "USD" },
    { label: "Cash", amount: 10, currency: "USD" },
    { label: "Gift", amount: 2.5, currency: "USD" },
  ]);
  assert.equal(parseXiaomiBalance({ object: "token_plan" }), undefined);

  const vercel = readSnapshot(parseVercelGatewayCredits(fixtures.vercelGatewayCredits.payload));
  assert.deepEqual(vercel.balances, [
    { label: "Balance", amount: 95.5, currency: "USD" },
    { label: "Total used", amount: 4.5, currency: "USD" },
    { label: "Token Pass remaining", amount: 12.34, currency: "USD" },
  ]);
  assert.deepEqual(vercel.details, [{ label: "Token Pass resets", value: "2027-01-01" }]);
  assert.equal(parseVercelGatewayCredits({ remaining_usd: "10" }), undefined);

  const radiusNoSeat = readSnapshot(parseRadiusUsage(fixtures.radiusBilling.payload, undefined, "usr_example_1"));
  assert.deepEqual(radiusNoSeat.windows, []);
  assert.equal(radiusNoSeat.balances[0]?.amount, 47.5);
  assert.equal(parseRadiusUsage({}, {}, "usr_example_1"), undefined);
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
