import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import { applyColor, defaultConfig, formatStatus, loadConfig, parseConfig } from "../src/config.ts";
import { isReadOnlyCommand, registerExtension } from "../src/extension.ts";

function makeTheme(validColors = new Set(["dim", "warning", "accent", "success"])) {
  return {
    fg(color, text) {
      if (!validColors.has(color)) {
        throw new Error(`Unknown color: ${color}`);
      }
      return `<${color}>${text}</${color}>`;
    },
    style(text, styles) {
      return `<style:${JSON.stringify(styles.fg)}>${text}</style>`;
    },
  };
}

function setupExtension({ config, planFlag = false, branch = [], hasUI = true, confirmResult = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "pi-plan-test-"));
  const configPath = join(dir, "plan.json");
  if (config !== undefined) {
    writeFileSync(configPath, typeof config === "string" ? config : JSON.stringify(config));
  }

  const handlers = new Map();
  const flags = new Map();
  const commands = new Map();
  const shortcuts = new Map();
  const statuses = [];
  const appendEntry = mock.fn((customType, data) => {
    branch.push({ type: "custom", customType, data });
  });
  const confirm = mock.fn(async () => confirmResult);
  const notify = mock.fn();
  const theme = makeTheme();
  const ctx = {
    hasUI,
    ui: {
      theme,
      setStatus: (key, text) => statuses.push([key, text]),
      confirm,
      notify,
    },
    sessionManager: {
      getBranch: () => branch,
    },
  };

  registerExtension(
    {
      on: (name, handler) => handlers.set(name, handler),
      registerFlag: (name, options) => flags.set(name, options),
      getFlag: (name) => (name === "plan" ? planFlag : undefined),
      registerCommand: (name, options) => commands.set(name, options),
      registerShortcut: (key, options) => shortcuts.set(key, options),
      appendEntry,
    },
    configPath,
  );

  return {
    ctx,
    branch,
    flags,
    commands,
    shortcuts,
    statuses,
    appendEntry,
    confirm,
    notify,
    emit: (name, event = {}) => handlers.get(name)(event, ctx),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

test("loadConfig falls back to defaults for missing or invalid files and merges valid fields", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-plan-cfg-"));
  try {
    assert.deepEqual(loadConfig(join(dir, "missing.json")), defaultConfig);

    const invalid = join(dir, "invalid.json");
    writeFileSync(invalid, "{not json");
    assert.deepEqual(loadConfig(invalid), defaultConfig);

    const valid = join(dir, "plan.json");
    writeFileSync(
      valid,
      JSON.stringify({
        shortcut: "ctrl+n",
        footer: false,
        plan: { format: "PLAN", color: "#3b82f6" },
        build: { format: false },
      }),
    );
    assert.deepEqual(loadConfig(valid), {
      shortcut: "ctrl+n",
      footer: false,
      plan: { format: "PLAN", color: "#3b82f6" },
      build: { format: false, color: "none" },
    });

    assert.equal(parseConfig({ shortcut: false }).shortcut, false);
    assert.equal(parseConfig({ shortcut: "  " }).shortcut, "ctrl+shift+m");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("applyColor and formatStatus handle none, theme colors, hex, CSS names, unknown colors, and hidden footer", () => {
  const theme = makeTheme();
  assert.equal(applyColor(theme, "▶ build", "none", "dim"), "<dim>▶ build</dim>");
  assert.equal(applyColor(theme, "⏸ plan", "warning", "dim"), "<warning>⏸ plan</warning>");
  assert.match(applyColor(theme, "⏸ plan", "#3b82f6", "dim"), /^<style:.*>⏸ plan<\/style>$/);
  assert.match(applyColor(theme, "⏸ plan", "CornflowerBlue", "dim"), /^<style:.*>⏸ plan<\/style>$/);
  assert.equal(applyColor(theme, "⏸ plan", "not-a-color", "dim"), "<dim>⏸ plan</dim>");

  assert.equal(formatStatus(defaultConfig, false, theme), "<dim>▶ build</dim>");
  assert.equal(formatStatus(defaultConfig, true, theme), "<warning>⏸ plan</warning>");
  assert.equal(formatStatus({ ...defaultConfig, footer: false }, true, theme), undefined);
  assert.equal(formatStatus({ ...defaultConfig, build: { format: false, color: "none" } }, false, theme), undefined);
});

test("isReadOnlyCommand allows read-only pipelines and rejects write commands or syntax", () => {
  for (const cmd of [
    "ls -la",
    "cat README.md | head -n 5",
    "rg foo src && git status",
    "git log --oneline -n 5",
    "find src -name '*.ts'",
  ]) {
    assert.equal(isReadOnlyCommand(cmd), true, cmd);
  }

  for (const cmd of [
    "touch planprobe.txt",
    "rm -rf tmp",
    "git commit -m 'msg'",
    "echo hi > out.txt",
    "sed -i '' 's/a/b/' file.txt",
    "echo $(touch x)",
    "echo `touch x`",
    "find . -name '*.tmp' -delete",
    "find . -exec rm {} +",
  ]) {
    assert.equal(isReadOnlyCommand(cmd), false, cmd);
  }
});

test("extension registers default ctrl+shift+m shortcut and respects shortcut: false or custom key", () => {
  const def = setupExtension();
  try {
    assert.equal(def.shortcuts.has("ctrl+shift+m"), true);
    assert.equal(def.flags.has("plan"), true);
    assert.equal(def.commands.has("mode"), true);
    assert.deepEqual(def.commands.get("mode").getArgumentCompletions("p"), [{ value: "plan", label: "plan" }]);
  } finally {
    def.cleanup();
  }

  const disabled = setupExtension({ config: { shortcut: false } });
  try {
    assert.equal(disabled.shortcuts.size, 0);
  } finally {
    disabled.cleanup();
  }

  const custom = setupExtension({ config: { shortcut: "ctrl+n" } });
  try {
    assert.equal(custom.shortcuts.has("ctrl+n"), true);
  } finally {
    custom.cleanup();
  }
});

test("toggling and explicit /mode args update footer, system prompt, and persist mode across resume and tree switch", async () => {
  const run = setupExtension();
  try {
    await run.emit("session_start");
    assert.deepEqual(run.statuses.at(-1), ["mode", "<dim>▶ build</dim>"]);

    const modeCommand = run.commands.get("mode");

    // `/mode` toggles into plan mode.
    await modeCommand.handler("", run.ctx);
    assert.deepEqual(run.statuses.at(-1), ["mode", "<warning>⏸ plan</warning>"]);
    assert.equal(run.appendEntry.mock.callCount(), 1);
    assert.deepEqual(run.appendEntry.mock.calls[0].arguments, ["plan-mode", { enabled: true }]);

    // `/mode plan` is idempotent when already in plan mode.
    await modeCommand.handler("plan", run.ctx);
    assert.equal(run.appendEntry.mock.callCount(), 1);
    assert.deepEqual(run.statuses.at(-1), ["mode", "<warning>⏸ plan</warning>"]);

    // Unknown arguments warn without changing mode.
    await modeCommand.handler("unknown", run.ctx);
    assert.equal(run.notify.mock.callCount(), 1);
    assert.equal(run.appendEntry.mock.callCount(), 1);

    const sections = {};
    await run.emit("before_agent_start", { systemPromptOptions: { sections } });
    assert.match(sections["plan-mode"], /build mode/);

    // Resuming on the same branch restores plan mode.
    await run.emit("session_start");
    assert.deepEqual(run.statuses.at(-1), ["mode", "<warning>⏸ plan</warning>"]);

    // `/mode build` switches explicitly to build mode and is idempotent.
    await modeCommand.handler("build", run.ctx);
    assert.deepEqual(run.statuses.at(-1), ["mode", "<dim>▶ build</dim>"]);
    assert.equal(run.appendEntry.mock.callCount(), 2);
    await modeCommand.handler("build", run.ctx);
    assert.equal(run.appendEntry.mock.callCount(), 2);

    // `/mode plan` enters plan mode explicitly.
    await modeCommand.handler("plan", run.ctx);
    assert.deepEqual(run.statuses.at(-1), ["mode", "<warning>⏸ plan</warning>"]);

    // Switching to an empty branch via /tree resets to build mode.
    run.branch.length = 0;
    await run.emit("session_tree");
    assert.deepEqual(run.statuses.at(-1), ["mode", "<dim>▶ build</dim>"]);

    await run.emit("before_agent_start", { systemPromptOptions: { sections } });
    assert.equal("plan-mode" in sections, false);

    // Toggling via shortcut turns plan mode back on.
    await run.shortcuts.get("ctrl+shift+m").handler(run.ctx);
    assert.deepEqual(run.statuses.at(-1), ["mode", "<warning>⏸ plan</warning>"]);
  } finally {
    run.cleanup();
  }
});

test("--plan flag starts in plan mode even when branch persisted build mode", async () => {
  const run = setupExtension({
    planFlag: true,
    branch: [{ type: "custom", customType: "plan-mode", data: { enabled: false } }],
  });
  try {
    await run.emit("session_start");
    assert.deepEqual(run.statuses.at(-1), ["mode", "<warning>⏸ plan</warning>"]);
  } finally {
    run.cleanup();
  }
});

test("tool_call allows read-only tools, confirms mutating tools in UI, and blocks when denied or headless", async () => {
  const denied = setupExtension({ planFlag: true, hasUI: true, confirmResult: false });
  try {
    await denied.emit("session_start");
    assert.equal(await denied.emit("tool_call", { toolName: "read", input: { path: "a.ts" } }), undefined);
    assert.equal(await denied.emit("tool_call", { toolName: "bash", input: { command: "git status" } }), undefined);

    const blocked = await denied.emit("tool_call", { toolName: "write", input: { path: "a.ts" } });
    assert.equal(denied.confirm.mock.callCount(), 1);
    assert.equal(blocked.block, true);
    assert.match(blocked.reason, /build mode/);
  } finally {
    denied.cleanup();
  }

  const allowed = setupExtension({ planFlag: true, hasUI: true, confirmResult: true });
  try {
    await allowed.emit("session_start");
    assert.equal(
      await allowed.emit("tool_call", { toolName: "bash", input: { command: "touch planprobe.txt" } }),
      undefined,
    );
    assert.equal(allowed.confirm.mock.callCount(), 1);
  } finally {
    allowed.cleanup();
  }

  const headless = setupExtension({ planFlag: true, hasUI: false });
  try {
    await headless.emit("session_start");
    const blocked = await headless.emit("tool_call", {
      toolName: "bash",
      input: { command: "touch planprobe.txt" },
    });
    assert.equal(headless.confirm.mock.callCount(), 0);
    assert.equal(blocked.block, true);
  } finally {
    headless.cleanup();
  }
});
