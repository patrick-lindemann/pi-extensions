import assert from "node:assert/strict";
import { test } from "node:test";
import { rgbColor } from "@earendil-works/pi-tui";
import { formatQuota } from "../src/status.ts";

const theme = {
  fg(color, text) {
    return `${color}:${text}`;
  },
  style(text, { fg }) {
    return `${JSON.stringify(fg)}:${text}`;
  },
};
const display = {
  windows: ["fiveHour"],
  format: "{percent}%",
  quotaColors: {
    normal: "lightgray",
    warning: { at: 70, color: "#fe9800" },
    critical: { at: 85, color: "accent" },
  },
};
const profile = [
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
  assert.equal(formatQuota(_snapshot({ fiveHour: 95 }), profile, { ...display, quotaColors: false }, theme), "95%");
});

test("shows the profile's status windows unless the configuration selects windows", () => {
  const plain = { format: "{percent}%/{label}", quotaColors: false };
  const snapshot = _snapshot({ fiveHour: 10, weekly: 20, fable: 30 });
  assert.equal(formatQuota(snapshot, profile, plain, theme), "10%/5h 30%/F");
  assert.equal(formatQuota(snapshot, profile, { ...plain, windows: ["weekly", "fiveHour"] }, theme), "20%/W 10%/5h");
  assert.equal(formatQuota(snapshot, profile, { ...plain, windows: [] }, theme), undefined);
});

function _snapshot(percents) {
  const windows = Object.entries(percents).map(([id, usedPercent]) => ({ id, label: id, usedPercent }));
  return { windows, balances: [] };
}
