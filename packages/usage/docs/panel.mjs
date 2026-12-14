import { theme } from "../../../scripts/demos/theme.mjs";
import { loadConfig, resolveDisplay } from "../src/config/config.ts";
import { createPanel } from "../src/panel.ts";
import { parseAntigravityUsage } from "../src/providers/antigravity.ts";
import { resolveProvider } from "../src/providers/index.ts";

Date.now = () => Date.parse("2026-12-10T10:24:00Z");
const iso = (minutes) => new Date(Date.now() + minutes * 60000).toISOString();
const { config, warnings } = await loadConfig("examples/usage.json");
if (warnings.length) {
  throw Error(warnings.join("\n"));
}

function entry(providerId, payload, plan) {
  const { provider } = resolveProvider(providerId, config.providers);
  const snapshot =
    providerId === "antigravity" ? parseAntigravityUsage(payload, "gemini-4-neon") : provider.parse(payload);
  if (plan) {
    snapshot.plan = plan;
  }
  return { name: provider.name, providerId, snapshot, display: resolveDisplay(config, providerId, provider.id) };
}

const tabs = [
  entry("openai-codex", {
    plan_type: "plus",
    rate_limit: {
      primary_window: { limit_window_seconds: 18000, used_percent: 38, reset_after_seconds: 8580 },
      secondary_window: { limit_window_seconds: 604800, used_percent: 61, reset_after_seconds: 278400 },
    },
  }),
  entry(
    "claude-code",
    { five_hour: { utilization: 83, resets_at: iso(48) }, seven_day: { utilization: 31, resets_at: iso(6156) } },
    "pro",
  ),
  entry("antigravity", {
    command: {
      data: {
        groups: [
          {
            name: "Gemini Models",
            buckets: [
              { window: "5h", remaining_fraction: 0.75, reset_time: iso(212) },
              { window: "weekly", remaining_fraction: 0.53, reset_time: iso(1928) },
            ],
          },
        ],
      },
    },
  }),
  entry("opencode-go", {
    usage: {
      rolling: { percent: 30, resetsAt: iso(105) },
      weekly: { percent: 64, resetsAt: iso(2280) },
      monthly: { percent: 51, resetsAt: iso(18600) },
    },
  }),
  entry("github-copilot", {
    copilot_plan: "pro",
    quota_reset_date: "2027-01-01T00:00:00Z",
    quota_snapshots: {
      premium_interactions: { percent_remaining: 58 },
      chat: { unlimited: true },
      completions: { unlimited: true },
    },
  }),
];

const panel = createPanel(
  tabs.length,
  0,
  () => tabs,
  () => {},
  theme,
  { matches: () => false },
  () => {},
);
const screens = tabs.map(() => {
  const screen = panel.render(72);
  panel.handleInput("\t");
  return screen;
});
console.log(JSON.stringify(screens));
