import type { TestContext } from "node:test";

/** A minimal sanitized upstream fixture annotated with its source, version/schema and verification date. */
export interface ProviderFixture<T = unknown> {
  source: string;
  version: string;
  date: string;
  payload: T;
}

/** Fixed reference clock used across deterministic offline parser and extension tests (2026-12-12T12:00:00Z). */
export const fixedNow = Date.UTC(2026, 11, 12, 12, 0, 0);

/**
 * Installs a failing default `globalThis.fetch` mock for the duration of a test so unexpected network calls fail fast.
 */
export function blockNetwork(t: TestContext) {
  return t.mock.method(globalThis, "fetch", async (input: unknown) => {
    throw new Error(`Unexpected network request in offline test: ${String(input)}`);
  });
}

/**
 * Temporarily overrides environment variables and restores them when the test finishes.
 * Pass `undefined` to delete a variable for the test.
 */
export function stubEnv(t: TestContext, values: Record<string, string | undefined>): void {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(values)) {
    previous.set(key, process.env[key]);
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  t.after(() => {
    for (const [key, value] of previous) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });
}

/** Builds a minimal unsigned JWT with the given claims for offline account-extraction tests. */
export function createFakeJwt(claims: Record<string, unknown>): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "none", typ: "JWT" })}.${encode(claims)}.sig`;
}

/** Minimal sanitized upstream fixtures annotated with primary source, schema/Pi version and capture date. */
export const fixtures = {
  googleAiUltraActive: {
    source:
      "generativelanguage.googleapis.com/v1alpha:getUsagePerUserQuota (ai.dev/connect, Hermes #827, oh-my-pi #22634)",
    version: "pi 1.10.0 / v1alpha",
    date: "2026-12-12",
    payload: {
      remainingPercentage: 85.5,
      resetTime: "2027-01-01T00:00:00Z",
      modelUsages: [
        { modelId: "gemini-4-neon", usedPercentage: 37.5 },
        { modelId: "gemini-4-hydrogen", usedPercentage: 62.5 },
      ],
    },
  },
  googleAiUltraFresh: {
    source: "generativelanguage.googleapis.com/v1alpha:getUsagePerUserQuota (oh-my-pi #22634)",
    version: "pi 1.10.0 / v1alpha",
    date: "2026-12-12",
    payload: {
      remainingPercentage: 100,
      modelUsages: [{ modelId: "gemini-4-hydrogen", usedPercentage: 0 }],
    },
  },
  googleAiUltraExhausted: {
    source: "generativelanguage.googleapis.com/v1alpha:getUsagePerUserQuota (ai.dev/connect)",
    version: "pi 1.10.0 / v1alpha",
    date: "2026-12-12",
    payload: {
      remainingPercentage: 0,
      resetTime: "2027-01-01T00:00:00Z",
      modelUsages: [{ modelId: "gemini-4-hydrogen", usedPercentage: 100 }],
    },
  },
  codexWorkspaceSpend: {
    source: "chatgpt.com/backend-api/wham/usage (oh-my-pi openai-codex.ts)",
    version: "pi 1.10.0 / wham",
    date: "2026-12-12",
    payload: {
      plan_type: "enterprise",
      spend_control: {
        reached: false,
        individual_limit: {
          used: 35,
          limit: 100,
          remaining: 65,
          reset_at: 1_798_761_600,
        },
      },
    },
  },
  claudeSpendAndScoped: {
    source: "api.anthropic.com/api/oauth/usage (oh-my-pi claude.ts)",
    version: "pi 1.10.0 / oauth-2025-04-20",
    date: "2026-12-12",
    payload: {
      five_hour: { utilization: 18, resets_at: "2026-12-12T17:00:00Z" },
      seven_day: { utilization: 44, resets_at: "2026-12-19T00:00:00Z" },
      limits: [
        {
          kind: "weekly_scoped",
          percent: 65,
          resets_at: "2026-12-19T00:00:00Z",
          scope: { model: { display_name: "Fable" } },
          is_active: true,
        },
        {
          kind: "weekly_scoped",
          percent: 12,
          resets_at: "2026-12-19T00:00:00Z",
          scope: { model: { display_name: "Sonnet" } },
          is_active: false,
        },
      ],
      spend: {
        enabled: true,
        used: { amount_minor: 1500, exponent: 2, currency: "USD" },
        limit: { amount_minor: 5000, exponent: 2, currency: "USD" },
      },
    },
  },
  copilotTokenBilling: {
    source: "api.github.com/copilot_internal/user (oh-my-pi github-copilot.ts)",
    version: "pi 1.10.0 / copilot_internal",
    date: "2026-12-12",
    payload: {
      copilot_plan: "individual_pro",
      token_based_billing: true,
      quota_reset_date_utc: "2027-01-01T00:00:00Z",
      quota_snapshots: {
        premium_interactions: {
          entitlement: 300,
          remaining: 210,
          overage_count: 5,
        },
        chat: { unlimited: true },
      },
    },
  },
  copilotUnlimited: {
    source: "api.github.com/copilot_internal/user (oh-my-pi github-copilot.ts)",
    version: "pi 1.10.0 / copilot_internal",
    date: "2026-12-12",
    payload: {
      copilot_plan: "enterprise",
      quota_snapshots: {
        premium_interactions: { unlimited: true },
        chat: { unlimited: true },
        completions: { unlimited: true },
      },
    },
  },
  grokUnifiedCreditsProbe: {
    source: "cli-chat-proxy.grok.com/v1/billing?format=credits (oh-my-pi xai.ts)",
    version: "pi 1.10.0 / v1/billing",
    date: "2026-12-12",
    payload: {
      config: {
        isUnifiedBillingUser: true,
        prepaidBalance: { val: "500" },
      },
      subscription_tier: "SuperGrok",
    },
  },
  grokUnifiedMonthly: {
    source: "cli-chat-proxy.grok.com/v1/billing (oh-my-pi xai.ts)",
    version: "pi 1.10.0 / v1/billing",
    date: "2026-12-12",
    payload: {
      config: {
        isUnifiedBillingUser: true,
        monthlyLimit: { val: "2000" },
        used: { val: "500" },
        billingPeriodEnd: "2027-01-01T00:00:00Z",
        prepaidBalance: { val: "1500" },
      },
      subscription_tier: "SuperGrok",
    },
  },
  grokFreshActiveWeekly: {
    source: "cli-chat-proxy.grok.com/v1/billing?format=credits (oh-my-pi xai.ts)",
    version: "pi 1.10.0 / v1/billing",
    date: "2026-12-12",
    payload: {
      config: {
        currentPeriod: {
          type: "USAGE_PERIOD_TYPE_WEEKLY",
          end: "2026-12-19T00:00:00Z",
        },
      },
      subscription_tier: "X Premium",
    },
  },
  opencodeGoUsage: {
    source: "opencode.ai/inference/go/v1/usage (opencode.ai/docs/go/#usage)",
    version: "pi 1.10.0 / go v1",
    date: "2026-12-12",
    payload: {
      usage: {
        rolling: { status: "ok", percent: 12, resetsAt: "2026-12-12T17:00:00Z" },
        weekly: { status: "ok", percent: 25, resetsAt: "2026-12-19T00:00:00Z" },
        monthly: { status: "ok", percent: 40, resetsAt: "2027-01-01T00:00:00Z" },
      },
    },
  },
  xiaomiTokenPlan: {
    source: "token-plan-ams.xiaomimimo.com/v1/platform/token_plan (mimo.mi.com/docs/en-US/api/asset/credits-get)",
    version: "pi 1.10.0 / v1/platform",
    date: "2026-12-12",
    payload: {
      object: "token_plan",
      plan_code: "MIMO_TOKEN_PLAN_PRO",
      period: {
        start_at: "2026-12-01 00:00:00",
        end_at: "2027-01-01 00:00:00",
      },
      quota: {
        total_credits: 1000,
        used_credits: 250,
        remaining_credits: 750,
      },
      auto_renew: true,
    },
  },
  xiaomiBalance: {
    source: "api.xiaomimimo.com/v1/platform/balance (mimo.mi.com/docs/en-US/api/asset/balance-get)",
    version: "pi 1.10.0 / v1/platform",
    date: "2026-12-12",
    payload: {
      object: "balance",
      is_available: true,
      balance_infos: [
        {
          currency: "USD",
          cash_balance: "10.00",
          gift_balance: "2.50",
          total_available: "12.50",
        },
      ],
    },
  },
  vercelGatewayCredits: {
    source: "ai-gateway.vercel.sh/v1/credits (vercel.com/docs/ai-gateway/sdks-and-apis/rest-api)",
    version: "pi 1.10.0 / v1",
    date: "2026-12-12",
    payload: {
      balance: "95.50",
      total_used: "4.50",
      token_pass: {
        remaining: "12.34",
        resets_at: "2027-01-01T00:00:00Z",
      },
    },
  },
  radiusContext: {
    source: "radius.pi.dev/v1/context (radius.pi.dev/v1/openapi.json)",
    version: "pi 1.10.0 / OpenAPI 1.0.0",
    date: "2026-12-12",
    payload: {
      ok: true,
      actor: { principal_id: "usr_example_1", principal_kind: "user", features: [] },
      organization: { id: "org_example_1", name: "Example Org", slug: "example", role: "member" },
      scopes: ["gateway"],
    },
  },
  radiusBilling: {
    source: "radius.pi.dev/v1/organizations/{id}/billing (radius.pi.dev/v1/openapi.json)",
    version: "pi 1.10.0 / OpenAPI 1.0.0",
    date: "2026-12-12",
    payload: {
      ok: true,
      currency: "USD",
      balance: { credit_balance: 50, reserved: 2.5, available: 47.5, updated_at: "2026-12-12T12:00:00Z" },
      current_period: {
        starts_at: "2026-12-01T00:00:00Z",
        ends_at: "2027-01-01T00:00:00Z",
        actual_charged: 12.25,
        actual_charge_count: 8,
      },
    },
  },
  radiusMembership: {
    source: "radius.pi.dev/v1/organizations/{id}/billing/membership (radius.pi.dev/v1/openapi.json)",
    version: "pi 1.10.0 / OpenAPI 1.0.0",
    date: "2026-12-12",
    payload: {
      ok: true,
      currency: "USD",
      tiers: [{ id: "pro", label: "Radius Pro", monthly_price: 20, monthly_allowance: 25 }],
      membership: {
        id: "mem_1",
        status: "active",
        current_period_start: "2026-12-01T00:00:00Z",
        current_period_end: "2027-01-01T00:00:00Z",
        cancel_at_period_end: false,
      },
      seats: [
        { principal_id: "usr_other", tier: "pro", allowance: 25, used: 20 },
        { principal_id: "usr_example_1", tier: "pro", allowance: 25, used: 10 },
      ],
    },
  },
} as const satisfies Record<string, ProviderFixture>;
