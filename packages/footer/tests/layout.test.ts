import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { FooterComponent, initTheme, type Theme } from "@earendil-works/pi-coding-agent";
import { parseColor, visibleWidth } from "@earendil-works/pi-tui";
import { defaultConfig, parseConfig } from "../src/config.ts";
import type { FooterState } from "../src/items.ts";
import { isKnownColor, renderLayout } from "../src/layout.ts";

initTheme("dark", false);
const theme = _readTheme();

interface MockModel {
  id: string;
  provider: string;
  api?: string;
  reasoning: boolean;
  contextWindow?: number;
}

interface Scenario {
  entries: unknown[];
  branchEntries?: unknown[];
  model: MockModel | undefined;
  context: { percent: number | null; contextWindow: number } | undefined;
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
    "`items.cwd`.style is only for cwd, with one of home, full, name. It is skipped.",
    "`items.model`.format must contain {value}. It is skipped.",
    '`items.model`.color has the unknown color "#12345". It is skipped.',
    "`items.model`.priority must be a number. It is skipped.",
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
  const sessionManager = {
    getCwd: () => scenario.cwd ?? `${process.env.HOME}/work/project`,
    getSessionName: () => scenario.sessionName,
    getSessionId: () => "session",
    getLeafId: () => String(scenario.entries.length),
    getEntryCount: () => scenario.entries.length,
    getEntries: () => scenario.entries,
    getBranch: () => scenario.branchEntries ?? scenario.entries,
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
    autoCompact: scenario.autoCompact !== false,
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
