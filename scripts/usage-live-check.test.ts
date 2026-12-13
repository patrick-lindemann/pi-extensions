import assert from "node:assert/strict";
import { test } from "node:test";
import { blockNetwork, fixtures } from "../packages/usage/tests/fixtures.ts";
import {
  createGuardedFetch,
  formatLiveCheckReport,
  parseLiveCheckArgs,
  runLiveCheck,
  sanitizeOutput,
} from "./usage-live-check.ts";

test("parseLiveCheckArgs enforces a single route and valid HTTPS URLs", () => {
  assert.equal(parseLiveCheckArgs(["--route", "google-ai-ultra"]).route, "google-ai-ultra");
  assert.throws(() => parseLiveCheckArgs(["--route", "openai-codex,anthropic"]), /one exact Pi provider ID/u);
  assert.throws(() => parseLiveCheckArgs(["--route", "google-ai-ultra", "extra"]), /Unexpected positional/u);
  assert.throws(
    () => parseLiveCheckArgs(["--route", "google-ai-ultra", "--auth-mode", "cookie"]),
    /Invalid --auth-mode/u,
  );
  assert.throws(
    () => parseLiveCheckArgs(["--route", "radius", "--base-url", "http://radius.pi.dev"]),
    /Rejected --base-url/u,
  );
  assert.throws(
    () => parseLiveCheckArgs(["--route", "google-ai-ultra", "--endpoint", "https://user:pass@example.com/u"]),
    /Rejected --endpoint/u,
  );
});

test("skips cleanly without network calls when credentials or explicit CLI opt-in are missing", async (t) => {
  const fetchMock = blockNetwork(t);

  const missingToken = await runLiveCheck(parseLiveCheckArgs(["--route", "google-ai-ultra"]), {
    env: {},
    fetchImpl: globalThis.fetch,
    piVersion: "1.10.0",
    now: () => new Date("2026-12-12T12:00:00Z"),
  });
  assert.equal(missingToken.outcome, "SKIP");
  assert.equal(missingToken.exitCode, 0);
  assert.equal(missingToken.requests, 0);

  const unsetEnv = await runLiveCheck(
    parseLiveCheckArgs(["--route", "google-ai-ultra", "--token-env", "MY_ULTRA_TOKEN"]),
    { env: {}, fetchImpl: globalThis.fetch, piVersion: "1.10.0" },
  );
  assert.equal(unsetEnv.outcome, "SKIP");
  assert.equal(unsetEnv.exitCode, 0);

  const cliWithoutOptIn = await runLiveCheck(parseLiveCheckArgs(["--route", "antigravity"]), {
    env: {},
    fetchImpl: globalThis.fetch,
    piVersion: "1.10.0",
  });
  assert.equal(cliWithoutOptIn.outcome, "SKIP");
  assert.match(cliWithoutOptIn.summary, /--use-cli/u);
  assert.equal(fetchMock.mock.callCount(), 0);
});

test("fails when HTTP 200 returns no meaningful quota or balance data", async () => {
  const fakeFetch: typeof fetch = async () => Response.json({});
  const report = await runLiveCheck(
    parseLiveCheckArgs(["--route", "google-ai-ultra", "--token-env", "TEST_ULTRA_TOKEN"]),
    {
      env: { TEST_ULTRA_TOKEN: "secret-ultra-token-1234" },
      fetchImpl: fakeFetch,
      piVersion: "1.10.0",
      now: () => new Date("2026-12-12T12:00:00Z"),
    },
  );
  assert.equal(report.outcome, "FAIL");
  assert.equal(report.exitCode, 1);
  assert.equal(report.requests, 1);
  assert.match(report.summary, /without meaningful quota/u);
});

test("passes on valid production adapter response and redacts secrets, tokens and emails from output", async () => {
  const secretToken = "eyJhbGciOiJub25lIn0.eyJzdWIiOiJ1c2VyXzEyMyJ9.signature";
  let seenRedirect: RequestRedirect | undefined;
  let seenAuthHeader: string | undefined;
  const fakeFetch: typeof fetch = async (_input, init) => {
    seenRedirect = init?.redirect;
    seenAuthHeader = (init?.headers as Record<string, string> | undefined)?.Authorization;
    return Response.json(fixtures.googleAiUltraActive.payload);
  };
  const report = await runLiveCheck(
    parseLiveCheckArgs(["--route", "google-ai-ultra", "--token-env", "TEST_ULTRA_TOKEN"]),
    {
      env: { TEST_ULTRA_TOKEN: secretToken },
      fetchImpl: fakeFetch,
      piVersion: "1.10.0",
      now: () => new Date("2026-12-12T12:00:00Z"),
    },
  );
  assert.equal(report.outcome, "PASS");
  assert.equal(report.exitCode, 0);
  assert.equal(report.requests, 1);
  assert.equal(seenRedirect, "error");
  assert.equal(seenAuthHeader, `Bearer ${secretToken}`);

  const formatted = formatLiveCheckReport(report);
  assert.match(formatted, /outcome:\s+PASS/u);
  assert.match(formatted, /monthly:15%\(reset\)/u);
  assert.ok(!formatted.includes(secretToken));

  const redacted = sanitizeOutput(
    `Bearer ${secretToken} failed for alice@example.com with sk-secret123456 and raw ${secretToken}`,
    [secretToken],
  );
  assert.ok(!redacted.includes(secretToken));
  assert.ok(!redacted.includes("alice@example.com"));
  assert.ok(!redacted.includes("sk-secret123456"));
});

test("createGuardedFetch enforces HTTPS, redirect error mode and max request cap", async () => {
  const guarded = createGuardedFetch(
    async (_input, init) => {
      assert.equal(init?.redirect, "error");
      return Response.json({ ok: true });
    },
    { maxRequests: 2, timeoutMs: 5_000 },
  );
  await assert.rejects(() => guarded.fetch("http://example.com/quota"), /Rejected request URL/u);
  await guarded.fetch("https://example.com/1");
  await guarded.fetch("https://example.com/2");
  await assert.rejects(() => guarded.fetch("https://example.com/3"), /Request cap \(2\) exceeded/u);
  assert.equal(guarded.getCount(), 2);
});

test("reads only the single requested route when --use-pi-auth is passed explicitly", async () => {
  const queriedRoutes: string[] = [];
  const fakeFetch: typeof fetch = async () => Response.json(fixtures.googleAiUltraFresh.payload);
  const report = await runLiveCheck(parseLiveCheckArgs(["--route", "google-ai-ultra", "--use-pi-auth"]), {
    fetchImpl: fakeFetch,
    readStored: (route) => {
      queriedRoutes.push(route);
      return { type: "oauth", access: "pi-stored-token", refresh: "pi-stored-refresh", expires: Date.now() + 60_000 };
    },
    piVersion: "1.10.0",
  });
  assert.deepEqual(queriedRoutes, ["google-ai-ultra"]);
  assert.equal(report.outcome, "PASS");
  assert.match(report.summary, /monthly:0%/u);
});

test("isolates xAI OAuth checks from ambient management API env vars and supports explicit management env vars", async () => {
  const seenUrls: string[] = [];
  const fakeFetch: typeof fetch = async (input) => {
    const url = String(input);
    seenUrls.push(url);
    if (url.includes("management-api.x.ai")) {
      return Response.json({ total: { val: "-4200" } });
    }
    return Response.json(fixtures.grokFreshActiveWeekly.payload);
  };
  const previousKey = process.env.XAI_MANAGEMENT_API_KEY;
  const previousTeam = process.env.XAI_TEAM_ID;
  process.env.XAI_MANAGEMENT_API_KEY = "ambient-mgmt-secret";
  process.env.XAI_TEAM_ID = "ambient-team-id";
  try {
    const oauthReport = await runLiveCheck(
      parseLiveCheckArgs(["--route", "xai", "--auth-mode", "oauth", "--token-env", "TEST_XAI_OAUTH"]),
      {
        env: { TEST_XAI_OAUTH: "oauth-xai-secret" },
        fetchImpl: fakeFetch,
        piVersion: "1.10.0",
      },
    );
    assert.equal(oauthReport.outcome, "PASS");
    assert.ok(seenUrls.every((url) => url.includes("cli-chat-proxy.grok.com")));

    seenUrls.length = 0;
    const mgmtReport = await runLiveCheck(
      parseLiveCheckArgs(["--route", "xai", "--mgmt-key-env", "MY_XAI_MGMT", "--team-env", "MY_XAI_TEAM"]),
      {
        env: { MY_XAI_MGMT: "explicit-mgmt-secret", MY_XAI_TEAM: "team-123" },
        fetchImpl: fakeFetch,
        piVersion: "1.10.0",
      },
    );
    assert.equal(mgmtReport.outcome, "PASS");
    assert.ok(seenUrls.some((url) => url.includes("management-api.x.ai/v1/billing/teams/team-123/")));
    assert.ok(!mgmtReport.summary.includes("explicit-mgmt-secret"));
    assert.ok(!mgmtReport.summary.includes("team-123"));
  } finally {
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
  }
});
