import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { applyColor, defaultConfig, formatStatus, loadConfig, parseConfig } from "../src/config.ts";
import { registerExtension } from "../src/extension.ts";
import type { SandboxKind } from "../src/sandbox.ts";

type Handler = (event: unknown, ctx: ExtensionContext) => unknown;
type RegisteredCommand = {
  getArgumentCompletions?: (prefix: string) => { value: string; label: string }[] | null;
  handler: (args: string, ctx: ExtensionContext) => Promise<void>;
};
type RegisteredShortcut = { handler: (ctx: ExtensionContext) => Promise<void> };
type BranchEntry = { type: string; customType?: string; data?: unknown };
type SetupOptions = {
  config?: unknown;
  projectConfig?: unknown;
  trusted?: boolean;
  planFlag?: boolean;
  branch?: BranchEntry[];
  hasUI?: boolean;
  sandbox?: SandboxKind | null;
};

function makeTheme(validColors = new Set(["dim", "warning", "accent", "success"])): Pick<Theme, "fg" | "style"> {
  return {
    fg(color: string, text: string) {
      if (!validColors.has(color)) {
        throw new Error(`Unknown color: ${color}`);
      }
      return `<${color}>${text}</${color}>`;
    },
    style(text: string, styles: { fg?: unknown }) {
      return `<style:${JSON.stringify(styles.fg)}>${text}</style>`;
    },
  } as unknown as Pick<Theme, "fg" | "style">;
}

function setupExtension({
  config,
  projectConfig,
  trusted = true,
  planFlag = false,
  branch = [],
  hasUI = true,
  sandbox = "seatbelt",
}: SetupOptions = {}) {
  const dir = mkdtempSync(join(tmpdir(), "pi-plan-test-"));
  const configPath = join(dir, "plan.json");
  let cwd = "/project";
  if (config !== undefined) {
    writeFileSync(configPath, typeof config === "string" ? config : JSON.stringify(config));
  }
  if (projectConfig !== undefined) {
    cwd = join(dir, "project");
    mkdirSync(join(cwd, ".pi"), { recursive: true });
    writeFileSync(
      join(cwd, ".pi", "plan.json"),
      typeof projectConfig === "string" ? projectConfig : JSON.stringify(projectConfig),
    );
  }

  const handlers = new Map<string, Handler>();
  const flags = new Map<string, unknown>();
  const commands = new Map<string, RegisteredCommand>();
  const shortcuts = new Map<string, RegisteredShortcut>();
  const statuses: [string, string | undefined][] = [];
  const appendEntry = mock.fn((customType: string, data: unknown) => {
    branch.push({ type: "custom", customType, data });
  });
  const notify = mock.fn();
  const theme = makeTheme();
  const ctx = {
    hasUI,
    ui: {
      theme,
      setStatus: (key: string, text: string | undefined) => statuses.push([key, text]),
      notify,
    },
    cwd,
    isProjectTrusted: () => trusted,
    sessionManager: {
      getBranch: () => branch,
    },
  } as unknown as ExtensionContext;

  registerExtension(
    {
      on: (name: string, handler: Handler) => {
        handlers.set(name, handler);
      },
      registerFlag: (name: string, options: unknown) => {
        flags.set(name, options);
      },
      getFlag: (name: string) => (name === "plan" ? planFlag : undefined),
      registerCommand: (name: string, options: RegisteredCommand) => {
        commands.set(name, options);
      },
      registerShortcut: (key: string, options: RegisteredShortcut) => {
        shortcuts.set(key, options);
      },
      appendEntry,
    } as unknown as ExtensionAPI,
    { configPath, detectSandbox: () => sandbox ?? undefined },
  );

  return {
    ctx,
    branch,
    flags,
    commands,
    shortcuts,
    statuses,
    appendEntry,
    notify,
    emit: (name: string, event: unknown = {}) => handlers.get(name)?.(event, ctx),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

test("loadConfig returns defaults without warnings for missing files, merges files, and warns on bad input", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-plan-cfg-"));
  try {
    assert.deepEqual(loadConfig([join(dir, "missing.json")]), { config: defaultConfig, warnings: [] });

    const invalid = join(dir, "invalid.json");
    writeFileSync(invalid, "{not json");
    const badJson = loadConfig([invalid]);
    assert.deepEqual(badJson.config, defaultConfig);
    assert.equal(badJson.warnings.length, 1);
    assert.match(badJson.warnings[0], /not valid JSON/);

    const globalPath = join(dir, "global.json");
    writeFileSync(
      globalPath,
      JSON.stringify({
        $schema: "https://example.com/plan.schema.json",
        shortcut: "ctrl+n",
        defaultMode: "plan",
        sandbox: { allowNetwork: false, writable: ["./a", 3] },
        rules: { prompt: "Plan only." },
        display: { build: { format: false }, plan: { format: "PLAN", color: "#3b82f6" } },
      }),
    );
    const loadedGlobal = loadConfig([globalPath]);
    assert.deepEqual(loadedGlobal.config, {
      shortcut: "ctrl+n",
      defaultMode: "plan",
      sandbox: {
        ...defaultConfig.sandbox,
        allowNetwork: false,
        writable: ["./a"],
      },
      rules: {
        ...defaultConfig.rules,
        prompt: "Plan only.",
      },
      display: {
        build: { format: false, color: "none" },
        plan: { format: "PLAN", color: "#3b82f6" },
      },
    });
    assert.equal(loadedGlobal.warnings.length, 1);
    assert.match(loadedGlobal.warnings[0], /sandbox\.writable/);

    // Project file merges objects key-by-key and replaces arrays.
    const projectPath = join(dir, "project.json");
    writeFileSync(
      projectPath,
      JSON.stringify({
        sandbox: { writable: ["./plans"] },
        rules: { blockedTools: ["subagent"] },
        display: false,
        extra: 1,
      }),
    );
    const merged = loadConfig([globalPath, projectPath]);
    assert.equal(merged.config.sandbox.allowNetwork, false);
    assert.deepEqual(merged.config.sandbox.writable, ["./plans"]);
    assert.deepEqual(merged.config.rules.blockedTools, ["subagent"]);
    assert.equal(merged.config.display, false);
    assert.ok(merged.warnings.some((w) => w.includes('Unknown setting "extra"')));

    const badFields = parseConfig({
      defaultMode: "other",
      shortcut: "  ",
      sandbox: { writable: "x" },
      rules: { prompt: 42 },
    });
    assert.equal(badFields.config.defaultMode, "build");
    assert.equal(badFields.config.shortcut, "ctrl+shift+m");
    assert.deepEqual(badFields.config.sandbox.writable, defaultConfig.sandbox.writable);
    assert.equal(badFields.config.rules.prompt, null);
    assert.equal(badFields.warnings.length, 4);

    assert.equal(parseConfig({ shortcut: false }).config.shortcut, false);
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
  assert.equal(formatStatus({ ...defaultConfig, display: false }, true, theme), undefined);
  assert.ok(defaultConfig.display !== false);
  assert.equal(
    formatStatus(
      { ...defaultConfig, display: { ...defaultConfig.display, build: { format: false, color: "none" } } },
      false,
      theme,
    ),
    undefined,
  );
});

test("extension registers default ctrl+shift+m shortcut and respects shortcut: false or custom key", () => {
  const def = setupExtension();
  try {
    assert.equal(def.shortcuts.has("ctrl+shift+m"), true);
    assert.equal(def.flags.has("plan"), true);
    assert.equal(def.commands.has("mode"), true);
    assert.deepEqual(def.commands.get("mode")?.getArgumentCompletions?.("p"), [{ value: "plan", label: "plan" }]);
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
    assert.ok(modeCommand);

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

    const sections: Record<string, string> = {};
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
    await run.shortcuts.get("ctrl+shift+m")?.handler(run.ctx);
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

test("plan mode runs bash in the sandbox without prompts and limits write and edit to writable directories", async () => {
  const run = setupExtension({ planFlag: true, config: { sandbox: { writable: ["/usr"] } } });
  try {
    await run.emit("session_start");
    const bash = { toolName: "bash", input: { command: "touch planprobe.txt" } };
    assert.equal(await run.emit("tool_call", bash), undefined);
    assert.match(
      bash.input.command,
      /^exec sandbox-exec -p '.*\(subpath "\/usr"\).*' "\$\{BASH:-bash\}" -c 'touch planprobe.txt'$/,
    );
    assert.doesNotMatch(bash.input.command, /network-outbound/);

    assert.equal(await run.emit("tool_call", { toolName: "read", input: { path: "a.ts" } }), undefined);
    assert.equal(await run.emit("tool_call", { toolName: "write", input: { path: "/usr/plan.md" } }), undefined);
    for (const input of [{ path: "a.ts" }, { path: "/usr/../etc/hosts" }, { path: "/usrfoo/a.ts" }]) {
      const blocked = (await run.emit("tool_call", { toolName: "edit", input })) as { block: boolean; reason: string };
      assert.equal(blocked.block, true, input.path);
      assert.match(blocked.reason, /build mode/);
    }

    const sections: Record<string, string> = {};
    await run.emit("before_agent_start", { systemPromptOptions: { sections } });
    assert.match(sections["plan-mode"], /OS sandbox/);
    assert.match(sections["plan-mode"], /\/usr/);
    assert.equal(run.notify.mock.callCount(), 0);
  } finally {
    run.cleanup();
  }

  const build = setupExtension();
  try {
    await build.emit("session_start");
    const bash = { toolName: "bash", input: { command: "touch planprobe.txt" } };
    assert.equal(await build.emit("tool_call", bash), undefined);
    assert.equal(bash.input.command, "touch planprobe.txt");
    assert.equal(await build.emit("tool_call", { toolName: "write", input: { path: "a.ts" } }), undefined);
  } finally {
    build.cleanup();
  }
});

test("plan config blocks tools and commands, cuts the network, replaces the prompt, and sets the default mode", async () => {
  const run = setupExtension({
    config: {
      defaultMode: "plan",
      sandbox: { allowNetwork: false, writable: ["/usr"] },
      rules: {
        blockedTools: ["subagent"],
        blockedCommands: ["git push"],
        prompt: "Custom plan. Writable: {writable}",
      },
    },
  });
  try {
    await run.emit("session_start");
    assert.deepEqual(run.statuses.at(-1), ["mode", "<warning>⏸ plan</warning>"]);

    const tool = (await run.emit("tool_call", { toolName: "subagent", input: {} })) as { reason: string };
    assert.match(tool.reason, /subagent tool is blocked/);
    const command = (await run.emit("tool_call", { toolName: "bash", input: { command: "git push origin x" } })) as {
      reason: string;
    };
    assert.match(command.reason, /"git push"/);

    const bash = { toolName: "bash", input: { command: "ls" } };
    assert.equal(await run.emit("tool_call", bash), undefined);
    assert.match(bash.input.command, /\(deny network-outbound \(remote ip\)\)/);

    const sections: Record<string, string> = {};
    await run.emit("before_agent_start", { systemPromptOptions: { sections } });
    assert.match(sections["plan-mode"], /^Custom plan\. Writable: .*\/usr/);

    await run.commands.get("mode")?.handler("build", run.ctx);
    assert.equal(await run.emit("tool_call", { toolName: "subagent", input: {} }), undefined);
  } finally {
    run.cleanup();
  }
});

test("project config overrides global config when trusted and config warnings notify at session_start", async () => {
  const trusted = setupExtension({
    config: { defaultMode: "plan", sandbox: { allowNetwork: false }, bogus: true },
    projectConfig: { rules: { blockedTools: ["subagent"] } },
  });
  try {
    await trusted.emit("session_start");
    assert.equal(trusted.notify.mock.callCount(), 1);
    assert.equal(trusted.notify.mock.calls[0].arguments[1], "warning");
    assert.match(trusted.notify.mock.calls[0].arguments[0], /^pi-plan: Unknown setting "bogus"/);

    const tool = (await trusted.emit("tool_call", { toolName: "subagent", input: {} })) as { reason: string };
    assert.match(tool.reason, /subagent tool is blocked/);
    const bash = { toolName: "bash", input: { command: "ls" } };
    await trusted.emit("tool_call", bash);
    assert.match(bash.input.command, /\(deny network-outbound \(remote ip\)\)/);
  } finally {
    trusted.cleanup();
  }

  const untrusted = setupExtension({
    trusted: false,
    planFlag: true,
    projectConfig: { rules: { blockedTools: ["subagent"] } },
  });
  try {
    await untrusted.emit("session_start");
    assert.equal(await untrusted.emit("tool_call", { toolName: "subagent", input: {} }), undefined);
  } finally {
    untrusted.cleanup();
  }
});

test("without a sandbox, plan mode leaves bash unchanged, says so in the prompt, and warns once unless disabled", async () => {
  const run = setupExtension({ sandbox: null });
  try {
    await run.emit("session_start");
    assert.equal(run.notify.mock.callCount(), 0);

    await run.commands.get("mode")?.handler("plan", run.ctx);
    await run.commands.get("mode")?.handler("build", run.ctx);
    await run.commands.get("mode")?.handler("plan", run.ctx);
    assert.equal(run.notify.mock.callCount(), 1);
    assert.match(run.notify.mock.calls[0].arguments[0], /no OS sandbox/);

    const bash = { toolName: "bash", input: { command: "touch planprobe.txt" } };
    assert.equal(await run.emit("tool_call", bash), undefined);
    assert.equal(bash.input.command, "touch planprobe.txt");

    const sections: Record<string, string> = {};
    await run.emit("before_agent_start", { systemPromptOptions: { sections } });
    assert.match(sections["plan-mode"], /not sandboxed/);
  } finally {
    run.cleanup();
  }

  const quiet = setupExtension({ sandbox: null, planFlag: true, config: { sandbox: { enabled: false } } });
  try {
    await quiet.emit("session_start");
    const bash = { toolName: "bash", input: { command: "ls" } };
    await quiet.emit("tool_call", bash);
    assert.equal(bash.input.command, "ls");
    assert.equal(quiet.notify.mock.callCount(), 0);
  } finally {
    quiet.cleanup();
  }
});
