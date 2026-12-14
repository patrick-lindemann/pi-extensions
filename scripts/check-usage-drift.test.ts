import assert from "node:assert/strict";
import { test } from "node:test";
import { blockNetwork } from "../packages/usage/tests/fixtures.ts";
import {
  checkRadiusOpenApi,
  comparePiCatalog,
  DRIFT_ENDPOINTS,
  formatDriftMarkdown,
  KNOWN_PI_OAUTH_PROVIDERS,
  KNOWN_PI_PROVIDERS,
  probeEndpointLiveness,
  RADIUS_OPENAPI_URL,
  runDriftCheck,
} from "./check-usage-drift.ts";

const validRadiusOpenApi = {
  paths: {
    "/v1/context": {
      get: {
        "x-radius-auth": { type: "bearer", scopes: ["gateway"] },
        responses: {
          "200": {
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    actor: { type: "object", properties: { principal_id: { type: "string" } } },
                    organization: { type: "object", properties: { id: { type: "string" } } },
                  },
                },
              },
            },
          },
        },
      },
    },
    "/v1/organizations/{organizationId}/billing": {
      get: {
        "x-radius-auth": { type: "bearer", scopes: ["gateway"] },
        responses: {
          "200": {
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    currency: { type: "string" },
                    balance: {
                      type: "object",
                      properties: {
                        available: { type: "number" },
                        credit_balance: { type: "number" },
                        reserved: { type: "number" },
                      },
                    },
                    current_period: {
                      type: "object",
                      properties: { actual_charged: { type: "number" } },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    "/v1/organizations/{organizationId}/billing/membership": {
      get: {
        "x-radius-auth": { type: "bearer", scopes: ["gateway"] },
        responses: {
          "200": {
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    tiers: { type: "array" },
                    membership: { type: "object" },
                    seats: {
                      type: "array",
                      items: {
                        type: "object",
                        properties: {
                          principal_id: { type: "string" },
                          tier: { type: "string" },
                          allowance: { type: "number" },
                          used: { type: "number" },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  },
};

test("KNOWN_PI_PROVIDERS stays aligned with production resolveProvider", () => {
  const findings = comparePiCatalog(Object.keys(KNOWN_PI_PROVIDERS), KNOWN_PI_OAUTH_PROVIDERS);
  assert.deepEqual(
    findings.filter((item) => item.severity === "DRIFT"),
    [],
  );
  assert.equal(findings[0]?.severity, "OK");
});

test("comparePiCatalog flags new providers, removed providers and newly added OAuth routes", () => {
  const providers = [...Object.keys(KNOWN_PI_PROVIDERS).filter((id) => id !== "groq"), "new-upstream-provider"];
  const oauth = [...KNOWN_PI_OAUTH_PROVIDERS, "google"];
  const findings = comparePiCatalog(providers, oauth);
  const targets = findings.map((item) => `${item.severity}:${item.target}`);
  assert.ok(targets.includes("DRIFT:new-upstream-provider"));
  assert.ok(targets.includes("DRIFT:groq"));
  assert.ok(targets.includes("DRIFT:google"));
});

test("checkRadiusOpenApi validates expected paths, gateway scope and schema fields", () => {
  const okFindings = checkRadiusOpenApi(validRadiusOpenApi);
  assert.equal(okFindings.length, 1);
  assert.equal(okFindings[0]?.severity, "OK");

  const broken = structuredClone(validRadiusOpenApi);
  broken.paths["/v1/context"].get["x-radius-auth"].scopes = ["admin"];
  delete (
    broken.paths["/v1/organizations/{organizationId}/billing"].get.responses["200"].content["application/json"].schema
      .properties.balance.properties as Record<string, unknown>
  ).available;
  const driftFindings = checkRadiusOpenApi(broken);
  assert.equal(driftFindings.length, 2);
  assert.ok(driftFindings.every((item) => item.severity === "DRIFT"));
  assert.ok(driftFindings.some((item) => item.message.includes("gateway")));
  assert.ok(driftFindings.some((item) => item.message.includes("balance.available")));
});

test("probeEndpointLiveness distinguishes auth-gated OK, moved 404/redirect/DNS DRIFT and transient WARN", async () => {
  const ok401 = await probeEndpointLiveness(
    { name: "google-ai-ultra", url: "https://example.com/quota" },
    async () => new Response("{}", { status: 401 }),
  );
  assert.equal(ok401.severity, "OK");

  const okEnvelope = await probeEndpointLiveness(
    { name: "zai", url: "https://example.com/quota", expectJsonEnvelope: true },
    async () => Response.json({ success: false }),
  );
  assert.equal(okEnvelope.severity, "OK");

  const warn200 = await probeEndpointLiveness(
    { name: "google-ai-ultra", url: "https://example.com/quota" },
    async () => new Response("<html>login</html>", { status: 200 }),
  );
  assert.equal(warn200.severity, "WARN");

  const drift404 = await probeEndpointLiveness(
    { name: "old", url: "https://example.com/old" },
    async () => new Response("Not Found", { status: 404 }),
  );
  assert.equal(drift404.severity, "DRIFT");

  const driftRedirect = await probeEndpointLiveness(
    { name: "moved", url: "https://example.com/moved" },
    async () => new Response(null, { status: 301, headers: { location: "https://new.example.com/v2?token=secret" } }),
  );
  assert.equal(driftRedirect.severity, "DRIFT");
  assert.match(driftRedirect.message, /https:\/\/new\.example\.com\/v2/u);
  assert.ok(!driftRedirect.message.includes("secret"));

  const driftDns = await probeEndpointLiveness({ name: "gone", url: "https://gone.example.com/u" }, async () => {
    throw new TypeError("fetch failed", { cause: { code: "ENOTFOUND" } });
  });
  assert.equal(driftDns.severity, "DRIFT");

  const warn503 = await probeEndpointLiveness(
    { name: "flaky", url: "https://example.com/flaky" },
    async () => new Response("down", { status: 503 }),
  );
  assert.equal(warn503.severity, "WARN");
});

test("runDriftCheck returns exitCode 0 when clean and exitCode 2 with Markdown summary when drift occurs", async (t) => {
  blockNetwork(t);
  const envelopeUrls = new Set(DRIFT_ENDPOINTS.filter((entry) => entry.expectJsonEnvelope).map((entry) => entry.url));
  const cleanFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url === RADIUS_OPENAPI_URL) {
      return Response.json(validRadiusOpenApi);
    }
    return new Response("{}", { status: envelopeUrls.has(url) ? 200 : 401 });
  };
  const clean = await runDriftCheck({
    now: () => new Date("2026-12-12T12:00:00Z"),
    fetchImpl: cleanFetch,
    loadPiCatalog: async () => ({
      version: "1.10.0",
      providers: Object.keys(KNOWN_PI_PROVIDERS),
      oauthProviders: [...KNOWN_PI_OAUTH_PROVIDERS],
    }),
  });
  assert.equal(clean.exitCode, 0);
  assert.equal(clean.driftCount, 0);
  assert.equal(clean.warnCount, 0);
  assert.match(formatDriftMarkdown(clean), /All automated catalog, OpenAPI, and endpoint liveness checks passed\./u);

  const drifted = await runDriftCheck({
    now: () => new Date("2026-12-12T12:00:00Z"),
    fetchImpl: async (input) => {
      const url = String(input);
      if (url === RADIUS_OPENAPI_URL) {
        return Response.json(validRadiusOpenApi);
      }
      if (url.includes("getUsagePerUserQuota")) {
        return new Response("Not Found", { status: 404 });
      }
      return new Response("{}", { status: envelopeUrls.has(url) ? 200 : 401 });
    },
    loadPiCatalog: async () => ({
      version: "1.11.0",
      providers: [...Object.keys(KNOWN_PI_PROVIDERS), "brand-new-provider"],
      oauthProviders: [...KNOWN_PI_OAUTH_PROVIDERS],
    }),
  });
  assert.equal(drifted.exitCode, 2);
  assert.equal(drifted.driftCount, 2);
  const markdown = formatDriftMarkdown(drifted);
  assert.match(markdown, /brand-new-provider/u);
  assert.match(markdown, /google-ai-ultra/u);
  assert.match(markdown, /HTTP 404/u);
});
