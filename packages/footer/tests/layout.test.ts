import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { FooterComponent, initTheme, type Theme } from "@earendil-works/pi-coding-agent";
import { parseColor, visibleWidth } from "@earendil-works/pi-tui";
import { defaultConfig, parseConfig } from "../src/config.ts";
import { registerExtension } from "../src/extension.ts";
import type { FooterState } from "../src/items.ts";
import { isKnownColor, renderLayout } from "../src/layout.ts";

initTheme("dark", false);
const theme = _readTheme();

interface MockModel {
  id: string;
  name?: string;
  provider: string;
  api?: string;
  reasoning: boolean;
  contextWindow?: number;
}

interface Scenario {
  entries: unknown[];
  branchEntries?: unknown[];
  projectedMessages?: unknown[];
  model: MockModel | undefined;
  context: { percent: number | null; contextWindow: number; tokens?: number | null } | undefined;
  thinkingLevel?: string;
  autoCompact?: boolean;
  subscription?: boolean;
  experimental?: boolean;
  gitBranch: string | null;
  sessionName?: string;
  cwd?: string;
  providers: number;
  statuses: [string, string][];
}

interface SgrState {
  fg: string;
  bold: boolean;
  dim: boolean;
}

type PiSession = ConstructorParameters<typeof FooterComponent>[0];
type PiFooterData = ConstructorParameters<typeof FooterComponent>[1];

const usage = (input: number, output: number, cacheRead: number, cacheWrite: number, cost: number) => ({
  input,
  output,
  cacheRead,
  cacheWrite,
  totalTokens: 0,
  cost: { total: cost },
});
const reasoningModel: MockModel = {
  id: "claude-opus-5-5",
  provider: "claude-code",
  reasoning: true,
  contextWindow: 200_000,
};
const virtualModel: MockModel = {
  id: "auto",
  provider: "router",
  api: "pi-virtual",
  reasoning: false,
  contextWindow: 400_000,
};
const physicalModel: MockModel = {
  id: "gpt-6.1-terra",
  provider: "openai-codex",
  api: "openai-responses",
  reasoning: true,
};
const response = (model: string, stopReason: string, thinkingLevel: string | undefined) => ({
  type: "message",
  message: {
    role: "assistant",
    provider: "openai-codex",
    model,
    stopReason,
    thinkingLevel,
    usage: usage(10, 5, 0, 0, 0),
  },
});

/** Scenarios for the branches of pi's footer. */
const scenarios = {
  "busy session": {
    entries: [
      { type: "message", message: { role: "assistant", usage: usage(12_000, 3_000, 40_000, 1_000, 0.5) } },
      { type: "message", message: { role: "toolResult", usage: usage(500, 0, 0, 0, 0.01) } },
      { type: "usage", usage: usage(100, 50, 0, 0, 0.001) },
    ],
    model: reasoningModel,
    context: { percent: 25, contextWindow: 200_000 },
    gitBranch: "main",
    sessionName: "Fix login",
    providers: 2,
    statuses: [
      ["zz-other", "Ready\nnow"],
      ["pi-usage.usage", "\x1b[31m42%\x1b[39m/5h"],
      ["pi-usage.tps", "TPS58"],
    ],
  },
  "new session without reasoning": {
    entries: [],
    model: { id: "gpt-6.1-terra", provider: "openai-codex", reasoning: false, contextWindow: 500_000 },
    context: { percent: null, contextWindow: 500_000 },
    gitBranch: null,
    providers: 1,
    statuses: [],
  },
  "context near its limit, thinking off, no auto-compaction": {
    entries: [{ type: "message", message: { role: "assistant", usage: usage(950, 12, 0, 0, 0) } }],
    model: reasoningModel,
    context: { percent: 95, contextWindow: 200_000 },
    thinkingLevel: "off",
    autoCompact: false,
    gitBranch: "feature/a",
    providers: 3,
    statuses: [["a", "first"]],
  },
  "context above 70% with auto-compaction": {
    entries: [{ type: "message", message: { role: "assistant", usage: usage(950, 12, 0, 0, 0) } }],
    model: reasoningModel,
    context: { percent: 80, contextWindow: 200_000 },
    gitBranch: null,
    providers: 1,
    statuses: [],
  },
  "subscription with the experimental flag": {
    entries: [],
    model: reasoningModel,
    context: { percent: 1, contextWindow: 200_000 },
    subscription: true,
    experimental: true,
    gitBranch: "main",
    cwd: "/srv/build",
    providers: 2,
    statuses: [],
  },
  "virtual model with a route": {
    // The latest response of the current branch decides. Failed responses and other branches do not count.
    entries: [response("gpt-6.1-terra", "stop", "low"), response("other-model", "stop", undefined)],
    branchEntries: [response("gpt-6.1-terra", "stop", "low"), response("other-model", "error", undefined)],
    model: virtualModel,
    context: { percent: 3, contextWindow: 400_000 },
    gitBranch: null,
    providers: 1,
    statuses: [],
  },
  "no model": {
    entries: [],
    model: undefined,
    context: undefined,
    gitBranch: null,
    providers: 0,
    statuses: [],
  },
} satisfies Record<string, Scenario>;

const scenarioEntries: [string, Scenario][] = Object.entries(scenarios);
for (const [name, scenario] of scenarioEntries) {
  for (const width of [160, 90, 45, 20]) {
    test(`matches pi's own footer with the default layout: ${name}, ${width} columns`, () => {
      _withExperimental(scenario.experimental, () => {
        const { state, statuses, piSession, footerData } = _build(scenario);
        const pi = new FooterComponent(piSession, footerData);
        pi.setAutoCompactEnabled(scenario.autoCompact !== false);
        const expected = pi.render(width);
        const actual = renderLayout(defaultConfig, state, statuses, theme, width);
        assert.deepEqual(actual.map(stripVTControlCharacters), expected.map(stripVTControlCharacters));
        // Spaces carry no color, so the colors are compared per visible character. Pi clips its stats with an
        // uncolored `...` but its other lines with a dim one. The layout always uses the dim one.
        const dimEllipsis = `.|${_readColors(theme.fg("dim", ".")).split("|").slice(1).join("|")}`;
        const expectedColors = expected.map(_readColors);
        expectedColors[1] = expectedColors[1]?.replace(
          /(?: \.\|\|){3}$/u,
          ` ${dimEllipsis} ${dimEllipsis} ${dimEllipsis}`,
        );
        assert.deepEqual(actual.map(_readColors), expectedColors);
      });
    });
  }
}

test("places status entries by key and hides items the layout leaves out", () => {
  const lines = _render(
    {
      lines: [
        [["cwd", "branch"]],
        [
          ["input", "output", "context", "status:pi-usage.tps", "status:pi-usage.usage"],
          ["model", "thinking"],
        ],
        [["status:*"]],
      ],
    },
    80,
  );
  assert.deepEqual(lines, [
    "~/work/project (main)",
    `↑13k ↓3.0k 25.0%/200k TPS58 42%/5h${" ".repeat(24)}claude-opus-5-5 • high`,
    "Ready now",
  ]);
});

test("spreads any number of columns evenly across the width", () => {
  const config = { lines: [[["cwd"], ["branch"], ["status:pi-usage.tps"], ["model"]]] };
  // 14 + 6 + 5 + 15 columns of text leave 40 free columns, so each of the 3 gaps gets 13, the first one 14.
  assert.deepEqual(_render(config, 80), [
    `~/work/project${" ".repeat(14)}(main)${" ".repeat(13)}TPS58${" ".repeat(13)}claude-opus-5-5`,
  ]);
  // A column without visible items disappears, and the others spread out.
  const sparse = { lines: [[["cwd"], ["status:missing"], ["model"]]] };
  assert.deepEqual(_render(sparse, 40), [`~/work/project${" ".repeat(11)}claude-opus-5-5`]);
  // A larger gap is the smallest distance between columns.
  assert.deepEqual(_render({ gap: 6, lines: [[["cwd"], ["model"]]] }, 34), ["~/work/project      claude-opus-5-"]);
});

test("applies formats, colors and separators, and drops an empty item with its separator", () => {
  const config = {
    separator: " | ",
    color: "accent",
    lines: [[["cwd", "branch", "sessionName", "status:pi-usage.tps"]]],
    items: {
      cwd: { style: "name" },
      branch: { format: "⎇ {value}", color: "#ff0000" },
      "status:pi-usage.tps": { separator: " • ", format: "[{value}]" },
    },
  };
  const colored = _render(config, 80, { raw: true })[0];
  assert.ok(colored !== undefined);
  // The session name keeps its built-in separator, which wins over the global one.
  assert.equal(stripVTControlCharacters(colored), "project | ⎇ main • Fix login • [TPS58]");
  assert.ok(colored.includes(theme.style("⎇ main", { fg: parseColor("#ff0000") })));
  assert.ok(colored.includes(theme.fg("accent", "project")));
  const withoutName = _render(config, 80, { scenario: { ...scenarios["busy session"], sessionName: undefined } });
  assert.deepEqual(withoutName, ["project | ⎇ main • [TPS58]"]);
});

test("formats the working directory by its style", () => {
  const render = (style: string) => _render({ lines: [[["cwd"]]], items: { cwd: { style } } }, 80)[0];
  assert.deepEqual(
    [render("home"), render("full"), render("name")],
    ["~/work/project", `${process.env.HOME}/work/project`, "project"],
  );
});

test("keeps the text of values with $ patterns", () => {
  const scenario: Scenario = { ...scenarios["busy session"], sessionName: "fix $$ and $& bug" };
  assert.deepEqual(_render({ lines: [[["sessionName"]]] }, 80, { scenario }), ["fix $$ and $& bug"]);
});

test("keeps the colors an extension set unless the configuration names one", () => {
  const keep = _render({ lines: [[["status:pi-usage.usage"]]] }, 80, { raw: true })[0];
  assert.equal(keep, "\x1b[31m42%\x1b[39m/5h");
  // A style on status:* applies to every status entry without a style of its own.
  const recolor = _render({ lines: [[["status:pi-usage.usage"]]], items: { "status:*": { color: "accent" } } }, 80, {
    raw: true,
  })[0];
  assert.equal(recolor, theme.fg("accent", "42%/5h"));
});

test("leaves out empty status entries, unlike pi", () => {
  const scenario: Scenario = {
    ...scenarios["busy session"],
    statuses: [
      ["a", "x"],
      ["b", "  "],
      ["c", "y"],
    ],
  };
  assert.deepEqual(_render({ lines: [[["status:*"]]] }, 80, { scenario }), ["x y"]);
  const onlyEmpty: Scenario = { ...scenarios["busy session"], statuses: [["a", "\n"]] };
  assert.deepEqual(_render({ lines: [[["cwd"]], [["status:*"]]] }, 80, { scenario: onlyEmpty }), ["~/work/project"]);
});

test("drops items by priority, then clips from the right on a narrow terminal", () => {
  const config = {
    lines: [
      [
        ["cwd", "branch", "sessionName"],
        ["model", "thinking"],
      ],
    ],
    items: { branch: { priority: 1 }, sessionName: { priority: 0 } },
  };
  assert.deepEqual(_render(config, 70), [`~/work/project (main) • Fix login${" ".repeat(15)}claude-opus-5-5 • high`]);
  // The session name has the lowest priority, so it goes first, then the branch.
  assert.deepEqual(_render(config, 50), [`~/work/project (main)${" ".repeat(7)}claude-opus-5-5 • high`]);
  assert.deepEqual(_render(config, 40), [`~/work/project${" ".repeat(4)}claude-opus-5-5 • high`]);
  // Without more items to drop, the right column is clipped.
  assert.deepEqual(_render(config, 30), ["~/work/project  claude-opus-5-"]);
});

test("gives a column that lost all its items no gap, and skips a line that lost all its items", () => {
  const config = {
    lines: [[["cwd"], ["status:pi-usage.tps"], ["status:zz-other"]]],
    items: { "status:pi-usage.tps": { priority: 0 }, "status:zz-other": { priority: 1 } },
  };
  // Without TPS58, "~/work/project  Ready now" needs 25 columns.
  assert.deepEqual(_render(config, 25), ["~/work/project  Ready now"]);
  const droppable = { lines: [[["status:pi-usage.tps"]]], items: { "status:pi-usage.tps": { priority: 0 } } };
  assert.deepEqual(_render(droppable, 3), []);
});

test("falls back to pi's footer for a missing configuration and skips invalid parts with a warning", () => {
  assert.deepEqual(parseConfig(undefined).config, defaultConfig);
  const isColor = (color: string) => isKnownColor(theme, color);
  const { config, warnings } = parseConfig(
    {
      $schema: "https://example.com/pi-footer.schema.json",
      gap: -1,
      colour: "red",
      color: "nonsense",
      lines: [[["model", 3, "nope"]], ["cwd"], [["status:pi-usage.usage", "status:"]]],
      items: {
        nope: {},
        cwd: { style: "tiny", color: "accent" },
        branch: { color: "rebeccapurple" },
        model: { format: "no placeholder", priority: "high", color: "#12345" },
      },
    },
    isColor,
  );
  assert.equal(config.gap, 2);
  assert.equal(config.color, "dim");
  assert.deepEqual(config.lines, [[["model"]], [["status:pi-usage.usage"]]]);
  assert.deepEqual(config.items, { cwd: { color: "accent" }, branch: { color: "rebeccapurple" }, model: {} });
  assert.deepEqual(warnings, [
    'Unknown setting "colour" in the configuration. It is skipped.',
    "`gap` must be a whole number of 0 or more.",
    '`color` has the unknown color "nonsense". It is skipped.',
    "Line 1 has an unknown item 3. It is skipped.",
    'Line 1 has an unknown item "nope". It is skipped.',
    'Line 2 must be a list of columns, for example [["cwd", "branch"]]. It is skipped.',
    'Line 3 has an unknown item "status:". It is skipped.',
    '`items` has an unknown item "nope". It is skipped.',
    "`items.cwd`.style must be one of home, full, name. It is skipped.",
    "`items.model`.format must contain {value}. It is skipped.",
    '`items.model`.color has the unknown color "#12345". It is skipped.',
    "`items.model`.priority must be a number. It is skipped.",
  ]);
});

test("formats used and remaining context tokens, compact percent and model display names", () => {
  const scenario: Scenario = {
    ...scenarios["busy session"],
    model: { ...reasoningModel, name: "My model" },
    context: { tokens: 50000, percent: 25, contextWindow: 200000 },
  };
  const render = (style: string) =>
    _render(
      { lines: [[["model", "context"]]], items: { model: { style: "name" }, context: { style, decimals: 0 } } },
      60,
      { scenario },
    );
  assert.deepEqual(render("tokens"), ["My model 50k/200k"]);
  assert.deepEqual(render("remaining"), ["My model 150k left"]);
  assert.deepEqual(render("compact"), ["My model 25%"]);
  scenario.context = { tokens: null, percent: null, contextWindow: 200000 };
  scenario.model = reasoningModel;
  assert.deepEqual(render("tokens"), ["claude-opus-5-5 ?/200k"]);
  assert.deepEqual(render("remaining"), ["claude-opus-5-5 ? left"]);
});

test("wraps whole statuses, then long colored readings within the configured row limit", () => {
  const scenario: Scenario = {
    ...scenarios["busy session"],
    statuses: [
      ["a", "one"],
      ["b", "two"],
      ["c", "three"],
    ],
  };
  const layout = { lines: [[["status:*"]]], items: { "status:*": { maxLines: 2 } } };
  assert.deepEqual(_render(layout, 7, { scenario }), ["one two", "three"]);
  scenario.statuses = [["a", theme.fg("accent", "one two three four five")]];
  const rows = _render(layout, 7, { scenario });
  assert.equal(rows.length, 2);
  assert.match(rows[1], /\.\.\.$/);
  assert.equal(parseConfig({ items: { "status:*": { maxLines: 0 } } }).warnings.length, 1);
});

test("the compact example keeps model, context, mode and limits in narrow panes", async () => {
  const layout = JSON.parse(await readFile(new URL("../../../examples/footer/compact.json", import.meta.url), "utf8"));
  const scenario: Scenario = {
    ...scenarios["busy session"],
    cwd: "/work/subscription-reporting",
    gitBranch: "fix/duplicate-receipts",
    model: reasoningModel,
    context: { percent: 14, contextWindow: 200000 },
    statuses: [
      ["mode", "⏸ plan"],
      ["pi-usage.quota", "38%/5h ↺2h 61%/wk ↺3d"],
      ["pi-usage.tps", "58 tok/s"],
      ["other", "2 subagents"],
    ],
  };
  for (const width of [40, 60, 80]) {
    const rows = _render(layout, width, { scenario });
    assert.match(rows[0] ?? "", /14%\/200k claude-opus-5-5/);
    assert.match(rows[1] ?? "", /plan 38%\/5h ↺2h 61%\/wk ↺3d/);
  }
});

test("colors the context value and the auto marker by contextColors", () => {
  const line = (percent: number, contextColors?: unknown, color?: string) =>
    _render({ lines: [[["context", "auto"]]], contextColors, color }, 80, {
      raw: true,
      scenario: { ...scenarios["busy session"], context: { percent, contextWindow: 200_000 } },
    })[0] ?? "";
  // The thresholds match pi's footer: 70% and 90% themselves still count as normal and warning.
  assert.ok(line(70).includes(theme.fg("dim", "70.0%/200k")) && line(70).includes(theme.fg("dim", "(auto)")));
  assert.ok(!line(70).includes(theme.fg("warning", "70.0%/200k")));
  assert.ok(line(90).includes(theme.fg("warning", "90.0%/200k")) && line(90).includes(theme.fg("warning", "(auto)")));
  assert.ok(!line(90).includes(theme.fg("error", "90.0%/200k")));
  assert.ok(line(91).includes(theme.fg("error", "91.0%/200k")) && line(91).includes(theme.fg("error", "(auto)")));
  const custom = { warning: { at: 50, color: "accent" }, critical: { at: 80, color: "#ff0000" } };
  assert.ok(line(50, custom).includes(theme.fg("dim", "50.0%/200k")));
  assert.ok(line(60, custom).includes(theme.fg("accent", "60.0%/200k")));
  assert.ok(line(85, custom).includes(theme.style("85.0%/200k", { fg: parseColor("#ff0000") })));
  assert.ok(!line(85, custom).includes(theme.fg("warning", "85.0%/200k")));
  assert.ok(line(10, { normal: "accent" }).includes(theme.fg("accent", "10.0%/200k")));
  assert.ok(line(10, { normal: "accent" }).includes(theme.fg("accent", "(auto)")));
  // Without contextColors.normal, both items inherit the configured footer color below the warning threshold.
  assert.ok(line(10, undefined, "accent").includes(theme.fg("accent", "10.0%/200k")));
  // Without threshold colors, both items take the configured color like every other item.
  assert.ok(
    line(95, false).includes(theme.fg("dim", "95.0%/200k")) && line(95, false).includes(theme.fg("dim", "(auto)")),
  );
  assert.ok(!line(95, false).includes(theme.fg("error", "95.0%/200k")));
  assert.ok(line(95, false, "accent").includes(theme.fg("accent", "95.0%/200k")));
  assert.ok(line(95, false, "accent").includes(theme.fg("accent", "(auto)")));
  assert.ok(
    _render({ lines: [[["auto"]]], contextColors: false, items: { auto: { color: "accent" } } }, 80, {
      raw: true,
    })[0]?.includes(theme.fg("accent", "(auto)")),
  );
});

test("validates contextColors and falls back to its defaults", () => {
  const isColor = (color: string) => isKnownColor(theme, color);
  assert.deepEqual(parseConfig({}).config.contextColors, defaultConfig.contextColors);
  assert.deepEqual(defaultConfig.contextColors, {
    warning: { at: 70, color: "warning" },
    critical: { at: 90, color: "error" },
  });
  assert.equal(parseConfig({ contextColors: false }, isColor).config.contextColors, false);
  // A missing level or color takes its default without a warning.
  assert.deepEqual(parseConfig({ contextColors: {} }, isColor).config.contextColors, defaultConfig.contextColors);
  assert.deepEqual(parseConfig({ contextColors: { normal: "accent" } }, isColor).warnings, []);
  const partial = parseConfig({ contextColors: { warning: { at: 0 }, critical: { color: "accent" } } }, isColor);
  assert.deepEqual(partial.warnings, []);
  assert.deepEqual(partial.config.contextColors, {
    warning: { at: 0, color: "warning" },
    critical: { at: 90, color: "accent" },
  });
  const invalid = parseConfig(
    {
      contextColors: {
        normal: 3,
        warning: { at: 101, color: "nope" },
        critical: { at: "90", colour: "error" },
        unknown: 1,
      },
    },
    isColor,
  );
  assert.deepEqual(invalid.config.contextColors, defaultConfig.contextColors);
  assert.deepEqual(invalid.warnings, [
    'Unknown setting "unknown" in `contextColors`. It is skipped.',
    "`contextColors`.normal must be a string. It is skipped.",
    "`contextColors.warning`.at must be a number from 0 to 100. It is skipped.",
    '`contextColors.warning`.color has the unknown color "nope". It is skipped.',
    'Unknown setting "colour" in `contextColors.critical`. It is skipped.',
    "`contextColors.critical`.at must be a number from 0 to 100. It is skipped.",
  ]);
  const notAnObject = parseConfig({ contextColors: "yes" }, isColor);
  assert.deepEqual(notAnObject.config.contextColors, defaultConfig.contextColors);
  assert.deepEqual(notAnObject.warnings, ["`contextColors` must be an object. It is skipped."]);
  const notAThreshold = parseConfig({ contextColors: { warning: 70, critical: [] } }, isColor);
  assert.deepEqual(notAThreshold.config.contextColors, defaultConfig.contextColors);
  assert.deepEqual(notAThreshold.warnings, [
    "`contextColors.warning` must be an object. It is skipped.",
    "`contextColors.critical` must be an object. It is skipped.",
  ]);
});

test("leaves excluded status entries out of status:* but shows the ones an item places by key", () => {
  const config = { excludeStatuses: ["pi-usage.usage", "zz-other"] };
  assert.deepEqual(_render({ ...config, lines: [[["status:*"]]] }, 80), ["TPS58"]);
  assert.deepEqual(_render({ ...config, lines: [[["status:pi-usage.usage"]]] }, 80), ["42%/5h"]);
  // An item by key shows an excluded entry next to the ones that status:* still places.
  assert.deepEqual(_render({ excludeStatuses: ["pi-usage.tps"], lines: [[["status:*", "status:pi-usage.tps"]]] }, 80), [
    "42%/5h Ready now TPS58",
  ]);
  // Without a visible item, the line disappears.
  assert.deepEqual(
    _render({ excludeStatuses: ["zz-other", "pi-usage.usage", "pi-usage.tps"], lines: [[["status:*"]]] }, 80),
    [],
  );
  assert.deepEqual(parseConfig({}).config.excludeStatuses, []);
  const mixed = parseConfig({ excludeStatuses: ["a", 3] });
  assert.deepEqual(mixed.config.excludeStatuses, ["a"]);
  assert.deepEqual(mixed.warnings, ["`excludeStatuses` has an entry 3 that is not a string. It is skipped."]);
  const notAList = parseConfig({ excludeStatuses: "pi-usage.tps" });
  assert.deepEqual(notAList.config.excludeStatuses, []);
  assert.deepEqual(notAList.warnings, ["`excludeStatuses` must be a list of status keys. It is skipped."]);
});

test("formats cost, cacheHit and context with their decimals", () => {
  const lines = [[["cacheHit", "cost", "context"]]];
  assert.deepEqual(_render({ lines }, 80), ["CH75.5% $0.511 25.0%/200k"]);
  const items = { cacheHit: { decimals: 0 }, cost: { decimals: 1 }, context: { decimals: 3 } };
  assert.deepEqual(_render({ lines, items }, 80), ["CH75% $0.5 25.000%/200k"]);
  const invalid = parseConfig({
    items: {
      cwd: { decimals: 2 },
      cost: { decimals: -1 },
      cacheHit: { decimals: 1.5 },
      context: { decimals: 101 },
    },
  });
  assert.deepEqual(invalid.config.items, { cwd: {}, cost: {}, cacheHit: {}, context: {} });
  assert.deepEqual(invalid.warnings, [
    "`items.cwd`.decimals is only for cost, cacheHit, context. It is skipped.",
    "`items.cost`.decimals must be a whole number from 0 to 100. It is skipped.",
    "`items.cacheHit`.decimals must be a whole number from 0 to 100. It is skipped.",
    "`items.context`.decimals must be a whole number from 0 to 100. It is skipped.",
  ]);
  // Boundary value 100 is accepted and does not throw in rendering.
  const maxValid = parseConfig({ items: { cost: { decimals: 100 } } });
  assert.deepEqual(maxValid.warnings, []);
  assert.equal(maxValid.config.items.cost?.decimals, 100);
});

test("skips session scans when layout omits stats, caches totals across redraws, and drops compacted routes", () => {
  let getEntriesCalls = 0;
  let getContextCalls = 0;
  const entries: unknown[] = [{ type: "message", message: { role: "assistant", usage: usage(100, 50, 0, 0, 0.01) } }];
  let leafId = "e1";
  const sessionManager = {
    getCwd: () => "/project",
    getSessionName: () => undefined,
    getSessionId: () => "s-cache",
    getLeafId: () => leafId,
    getEntryCount: () => entries.length,
    getEntries: () => {
      getEntriesCalls++;
      return entries;
    },
    getBranch: () => entries,
    buildSessionProjection: () => ({ messages: [] }),
  };
  const state = {
    ctx: {
      model: reasoningModel,
      modelRegistry: { isUsingOAuth: () => false, getProvider: () => undefined, find: () => undefined },
      sessionManager,
      getContextUsage: () => {
        getContextCalls++;
        return { percent: 10, contextWindow: 200_000 };
      },
    },
    footerData: { getGitBranch: () => null, getAvailableProviderCount: () => 1 },
    thinkingLevel: "high",
    isAutoCompact: () => false,
  } as unknown as FooterState;
  const statuses = new Map([["mode", "plan"]]);

  // Status-only layout does not scan entries or read context usage.
  const statusOnly = parseConfig({ lines: [[["status:*"]]] }).config;
  assert.deepEqual(renderLayout(statusOnly, state, statuses, theme, 80).map(stripVTControlCharacters), ["plan"]);
  assert.equal(getEntriesCalls, 0);
  assert.equal(getContextCalls, 0);

  // Repeated renders with unchanged session reuse cached totals and context usage.
  const withStats = parseConfig({ lines: [[["input", "context"]]] }).config;
  renderLayout(withStats, state, statuses, theme, 80);
  renderLayout(withStats, state, statuses, theme, 80);
  assert.equal(getEntriesCalls, 1);
  assert.equal(getContextCalls, 1);

  // Appending a new entry invalidates the cache.
  entries.push({ type: "message", message: { role: "assistant", usage: usage(200, 50, 0, 0, 0.02) } });
  leafId = "e2";
  const updated = renderLayout(withStats, state, statuses, theme, 80).map(stripVTControlCharacters);
  assert.equal(getEntriesCalls, 2);
  assert.equal(getContextCalls, 2);
  assert.match(updated[0] ?? "", /↑300/);

  // A route removed by compaction (still in raw branch, absent from projection) is not displayed.
  const compactedScenario: Scenario = {
    ...scenarios["virtual model with a route"],
    projectedMessages: [],
  };
  const routeOnly = _render({ lines: [[["model", "route"]]] }, 80, { scenario: compactedScenario });
  assert.deepEqual(routeOnly, ["auto"]);

  // Under a virtual model, context usage refreshes when a catalog refresh resolves the routed model
  // even though no new session entry was appended.
  let virtualContext: { percent: number; contextWindow: number } | undefined;
  const virtualState = {
    ctx: {
      model: { ...virtualModel, contextWindow: 0 },
      modelRegistry: { isUsingOAuth: () => false, getProvider: () => undefined, find: () => undefined },
      sessionManager,
      getContextUsage: () => virtualContext,
    },
    footerData: { getGitBranch: () => null, getAvailableProviderCount: () => 1 },
    thinkingLevel: "high",
    isAutoCompact: () => false,
  } as unknown as FooterState;
  const contextOnly = parseConfig({ lines: [[["context"]]] }).config;
  assert.deepEqual(renderLayout(contextOnly, virtualState, statuses, theme, 80).map(stripVTControlCharacters), [
    "0.0%/0",
  ]);
  virtualContext = { percent: 25, contextWindow: 200_000 };
  assert.deepEqual(renderLayout(contextOnly, virtualState, statuses, theme, 80).map(stripVTControlCharacters), [
    "25.0%/200k",
  ]);
});

test("reads Pi settings only when the layout renders auto", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pi-footer-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = directory;
  try {
    const { state, statuses } = _build(scenarios["new session without reasoning"]);
    for (const [item, expected] of [
      ["cwd", 0],
      ["auto", 1],
    ] as const) {
      await writeFile(join(directory, "footer.json"), JSON.stringify({ lines: [[[item]]] }));
      let reads = 0;
      let handler: ((event: unknown, ctx: unknown) => Promise<void>) | undefined;
      let factory: ((tui: unknown, theme: unknown, data: unknown) => { render(width: number): string[] }) | undefined;
      const pi = {
        on: (_name: string, callback: typeof handler) => {
          handler = callback;
        },
        getThinkingLevel: () => "off",
        getSettings: () => {
          reads++;
          return {};
        },
      };
      registerExtension(pi as unknown as Parameters<typeof registerExtension>[0]);
      const ctx = {
        ...state.ctx,
        mode: "tui",
        ui: { theme, notify() {}, setFooter: (made: typeof factory) => (factory = made) },
      };
      await handler?.({}, ctx);
      const footer = factory?.({ requestRender() {} }, theme, {
        ...state.footerData,
        getExtensionStatuses: () => statuses,
        onBranchChange: () => () => {},
      });
      footer?.render(80);
      assert.equal(reads, expected, item);
    }
  } finally {
    if (previous === undefined) {
      delete process.env.PI_CODING_AGENT_DIR;
    } else {
      process.env.PI_CODING_AGENT_DIR = previous;
    }
    await rm(directory, { recursive: true });
  }
});

test("shows the provider with alwaysShow although pi knows a single provider", () => {
  const single = scenarios["new session without reasoning"];
  assert.deepEqual(_render({ lines: [[["provider"]]] }, 80, { scenario: single }), []);
  const always = { lines: [[["provider"]]], items: { provider: { alwaysShow: true } } };
  assert.deepEqual(_render(always, 80, { scenario: single }), ["(openai-codex)"]);
  assert.deepEqual(_render(always, 80), ["(claude-code)"]);
  // Without a model there is no provider to show.
  assert.deepEqual(_render(always, 80, { scenario: scenarios["no model"] }), []);
  const invalid = parseConfig({ items: { model: { alwaysShow: true }, provider: { alwaysShow: "yes" } } });
  assert.deepEqual(invalid.config.items, { model: {}, provider: {} });
  assert.deepEqual(invalid.warnings, [
    "`items.model`.alwaysShow is only for provider. It is skipped.",
    "`items.provider`.alwaysShow must be true or false. It is skipped.",
  ]);
});

test("shows static text items, styled like other items", () => {
  const lines = [[["cwd", "text:│", "model"]]];
  // Like every item, a text item follows its separator.
  assert.deepEqual(_render({ lines }, 80), ["~/work/project │ claude-opus-5-5"]);
  const colored = _render({ lines, color: "accent" }, 80, { raw: true })[0];
  assert.ok(colored?.includes(theme.fg("accent", "│")));
  const styled = _render({ lines, items: { "text:│": { separator: "", color: "#ff0000" } } }, 80, {
    raw: true,
  })[0];
  assert.ok(styled?.includes(theme.style("│", { fg: parseColor("#ff0000") })));
  assert.equal(stripVTControlCharacters(styled ?? ""), "~/work/project│ claude-opus-5-5");
  const parsed = parseConfig({ lines: [[["text:│"]]], items: { "text:│": { color: "accent" } } });
  assert.deepEqual(parsed.config.items, { "text:│": { color: "accent" } });
  assert.deepEqual(parsed.warnings, []);
  // A bare prefix names no text.
  const bare = parseConfig({ lines: [[["text:"]]], items: { "text:": {} } });
  assert.deepEqual(bare.config.lines, [[[]]]);
  assert.deepEqual(bare.warnings, [
    'Line 1 has an unknown item "text:". It is skipped.',
    '`items` has an unknown item "text:". It is skipped.',
  ]);
});

function _render(
  raw: unknown,
  width: number,
  { raw: keepColors = false, scenario = scenarios["busy session"] }: { raw?: boolean; scenario?: Scenario } = {},
): string[] {
  const { state, statuses } = _build(scenario);
  const { config, warnings } = parseConfig(raw, (color: string) => isKnownColor(theme, color));
  assert.deepEqual(warnings, []);
  const lines = renderLayout(config, state, statuses, theme, width);
  assert.ok(lines.every((line) => visibleWidth(line) <= width));
  return keepColors ? lines : lines.map(stripVTControlCharacters);
}

function _build(scenario: Scenario) {
  const branchEntries = scenario.branchEntries ?? scenario.entries;
  const projectedMessages =
    scenario.projectedMessages ??
    branchEntries.flatMap((entry) => {
      const record = entry as { type?: string; message?: unknown };
      return record.type === "message" && record.message ? [record.message] : [];
    });
  const sessionManager = {
    getCwd: () => scenario.cwd ?? `${process.env.HOME}/work/project`,
    getSessionName: () => scenario.sessionName,
    getSessionId: () => "session",
    getLeafId: () => String(scenario.entries.length),
    getEntryCount: () => scenario.entries.length,
    getEntries: () => scenario.entries,
    getBranch: () => branchEntries,
    buildSessionProjection: () => ({ messages: projectedMessages }),
  };
  const getContextUsage = () => scenario.context;
  const footerData = {
    getGitBranch: () => scenario.gitBranch,
    getExtensionStatuses: () => new Map(scenario.statuses),
    getAvailableProviderCount: () => scenario.providers,
    onBranchChange: () => () => {},
  };
  const catalog = [physicalModel, virtualModel];
  const modelRegistry = {
    isUsingOAuth: () => scenario.subscription === true,
    getProvider: () => ({ auth: { oauth: { isSubscription: true } } }),
    find: (provider: string, id: string) => catalog.find((model) => model.provider === provider && model.id === id),
  };
  const thinkingLevel = scenario.thinkingLevel ?? "high";
  const piSession = {
    state: { model: scenario.model, thinkingLevel },
    model: scenario.model,
    routedModel: scenario.model === virtualModel ? { model: physicalModel, thinkingLevel: "low" } : undefined,
    sessionManager,
    modelRuntime: { isUsingSubscription: () => scenario.subscription === true },
    getContextUsage,
  };
  const state = {
    ctx: { model: scenario.model, modelRegistry, sessionManager, getContextUsage },
    footerData,
    thinkingLevel,
    isAutoCompact: () => scenario.autoCompact !== false,
  } as unknown as FooterState;
  return {
    state,
    statuses: footerData.getExtensionStatuses(),
    piSession: piSession as unknown as PiSession,
    footerData: footerData as unknown as PiFooterData,
  };
}

function _withExperimental(enabled: boolean | undefined, run: () => void) {
  const previous = process.env.PI_EXPERIMENTAL;
  if (enabled) {
    process.env.PI_EXPERIMENTAL = "1";
  }
  try {
    run();
  } finally {
    if (previous === undefined) {
      delete process.env.PI_EXPERIMENTAL;
    } else {
      process.env.PI_EXPERIMENTAL = previous;
    }
  }
}

/**
 * Lists each visible character that is not a space with its foreground color, bold and dim state.
 * Two lines with the same list look the same, whatever escape codes produce them.
 */
function _readColors(line: string) {
  const state: SgrState = { fg: "", bold: false, dim: false };
  const result: string[] = [];
  const escapeCharacter = String.fromCharCode(27);
  for (let index = 0; index < line.length; index++) {
    if (line[index] === escapeCharacter && line[index + 1] === "[") {
      const end = line.indexOf("m", index);
      _applySgr(
        state,
        line
          .slice(index + 2, end)
          .split(";")
          .map(Number),
      );
      index = end;
    } else if (line[index] !== " ") {
      result.push(`${line[index]}|${state.fg}|${state.bold ? "b" : ""}${state.dim ? "d" : ""}`);
    }
  }
  return result.join(" ");
}

function _applySgr(state: SgrState, codes: number[]) {
  for (let index = 0; index < codes.length; index++) {
    const code = codes[index] as number;
    if (code === 0) {
      Object.assign(state, { fg: "", bold: false, dim: false });
    } else if (code === 1) {
      state.bold = true;
    } else if (code === 2) {
      state.dim = true;
    } else if (code === 22) {
      Object.assign(state, { bold: false, dim: false });
    } else if (code === 39) {
      state.fg = "";
    } else if (code === 38) {
      const length = codes[index + 1] === 2 ? 4 : 2;
      state.fg = codes.slice(index + 1, index + 1 + length).join(";");
      index += length;
    } else if ((code >= 30 && code <= 37) || (code >= 90 && code <= 97)) {
      state.fg = String(code);
    }
  }
}

/** Pi's footer imports the global theme, so the layout must render with the same instance. */
function _readTheme(): Theme {
  return new Proxy({} as Theme, {
    get: (_target, key) => {
      const current = (globalThis as Record<symbol, Record<PropertyKey, unknown> | undefined>)[
        Symbol.for("@earendil-works/pi-coding-agent:theme")
      ];
      const value = current?.[key];
      return typeof value === "function" ? value.bind(current) : value;
    },
  });
}
