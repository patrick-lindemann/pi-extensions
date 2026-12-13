import assert from "node:assert/strict";
import { test } from "node:test";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { rgbColor } from "@earendil-works/pi-tui";
import type { Display } from "../src/config/config.ts";
import { formatQuota, formatReset } from "../src/status.ts";
import type { Snapshot, WindowSpec } from "../src/usage.ts";

const theme: Pick<Theme, "fg" | "style"> = {
  fg(color, text) {
    return `${color}:${text}`;
  },
  style(text, { fg }) {
    return `${JSON.stringify(fg)}:${text}`;
  },
};
const display: Display = {
  barColor: "accent",
  barWidth: 30,
  separator: " ",
  resetFormat: "compact",
  windows: ["fiveHour"],
  format: "{percent}%",
  colors: {
    normal: "lightgray",
    warning: { at: 70, color: "#fe9800" },
    critical: { at: 85, color: "accent" },
  },
};
const profile: WindowSpec[] = [
  { id: "fiveHour", label: "5-hour limit", short: "5h", status: true },
  { id: "weekly", label: "Weekly limit", short: "W" },
  { id: "fable", label: "Weekly limit (Fable)", short: "F", status: true },
];

test("applies named, hex and Pi theme colors at the configured thresholds", () => {
  assert.equal(
    formatQuota(_snapshot({ fiveHour: 69 }), profile, display, theme),
    `${JSON.stringify(rgbColor(211, 211, 211))}:69%`,
  );
  assert.equal(
    formatQuota(_snapshot({ fiveHour: 70 }), profile, display, theme),
    `${JSON.stringify(rgbColor(254, 152, 0))}:70%`,
  );
  assert.equal(formatQuota(_snapshot({ fiveHour: 85 }), profile, display, theme), "accent:85%");
});

test("renders quota text without coloring when colors are disabled", () => {
  assert.equal(formatQuota(_snapshot({ fiveHour: 95 }), profile, { ...display, colors: false }, theme), "95%");
});

test("shows the profile's status windows unless the configuration selects windows, joined by the separator", () => {
  const plain: Display = {
    barColor: "accent",
    barWidth: 30,
    separator: " ",
    resetFormat: "compact",
    format: "{percent}%/{label}",
    colors: false,
  };
  const snapshot = _snapshot({ fiveHour: 10, weekly: 20, fable: 30 });
  assert.equal(formatQuota(snapshot, profile, plain, theme), "10%/5h 30%/F");
  assert.equal(formatQuota(snapshot, profile, { ...plain, windows: ["weekly", "fiveHour"] }, theme), "20%/W 10%/5h");
  assert.equal(formatQuota(snapshot, profile, { ...plain, windows: [] }, theme), undefined);
  assert.equal(formatQuota(snapshot, profile, { ...plain, separator: " · " }, theme), "10%/5h · 30%/F");
});

test("stale markers append once, can be placed per window and disappear on fresh reads", () => {
  const snapshot = _snapshot({ fiveHour: 10, weekly: 20 });
  const both: Display = { ...display, windows: ["fiveHour", "weekly"], colors: false, staleMarker: "cached" };
  assert.equal(formatQuota(snapshot, profile, both, theme, true), "10% 20% cached");
  const placed = { ...both, format: "{stale} {remaining}%" };
  assert.equal(formatQuota(snapshot, profile, placed, theme, true), "cached 90% cached 80%");
  assert.equal(formatQuota(snapshot, profile, placed, theme), "90% 80%");
  assert.equal(formatQuota(snapshot, profile, { ...placed, staleMarker: false }, theme, true), "90% 80%");
  assert.equal(formatQuota(undefined, profile, both, theme, true), undefined);
  for (const format of ["{percent}% {stale} {reset}", "{percent}% {reset} {stale}"]) {
    assert.equal(formatQuota(snapshot, profile, { ...both, format }, theme, true), "10% cached 20% cached");
    assert.equal(formatQuota(snapshot, profile, { ...both, format }, theme), "10% 20%");
  }
});

test("formats the reset time as a countdown, a clock time, or both", (t) => {
  const now = Date.UTC(2026, 11, 7, 14, 0);
  t.mock.timers.enable({ apis: ["Date"], now });
  const soon = { resetAt: now + (1 * 3_600 + 12 * 60) * 1_000 };
  assert.equal(formatReset(soon, "compact"), "1h12m");
  assert.equal(
    formatReset(soon, "clock"),
    new Date(soon.resetAt).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }),
  );
  assert.equal(formatReset(soon, "both"), `1h12m (${formatReset(soon, "clock")})`);
  // A reset more than a day away names its weekday, because the time alone would be ambiguous.
  const later = { resetAt: now + (3 * 86_400 + 4 * 3_600) * 1_000 };
  assert.equal(
    formatReset(later, "clock"),
    new Date(later.resetAt).toLocaleTimeString(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" }),
  );
  assert.equal(formatReset(later, "both"), `3d4h (${formatReset(later, "clock")})`);
  assert.equal(formatReset({}, "both"), undefined);
});

test("distinguishes 0%, 100%, unlimited/details-only snapshots and absent reset times", () => {
  const plain: Display = {
    barColor: "accent",
    barWidth: 30,
    separator: " ",
    resetFormat: "compact",
    format: "{percent}%/{label} ↺{reset}",
    colors: false,
  };
  const monthlyProfile: WindowSpec[] = [{ id: "monthly", label: "Monthly quota", short: "M", status: true }];
  assert.equal(formatQuota(_snapshot({ monthly: 0 }), monthlyProfile, plain, theme), "0%/M");
  assert.equal(formatQuota(_snapshot({ monthly: 100 }), monthlyProfile, plain, theme), "100%/M");

  // Unlimited or detail-only snapshots must omit the status entry instead of inventing 0%.
  const unlimitedSnapshot: Snapshot = {
    fetchedAt: 0,
    windows: [],
    balances: [],
    details: [{ label: "Quota", value: "Unlimited" }],
  };
  assert.equal(formatQuota(unlimitedSnapshot, monthlyProfile, plain, theme), undefined);
  assert.equal(formatQuota(undefined, monthlyProfile, plain, theme), undefined);
});

function _snapshot(percents: Record<string, number>): Snapshot {
  const windows = Object.entries(percents).map(([id, usedPercent]) => ({ id, label: id, usedPercent }));
  return { fetchedAt: 0, windows, balances: [] };
}
