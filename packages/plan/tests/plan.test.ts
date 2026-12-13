import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import type { ExtensionAPI, ExtensionContext, ExtensionToolContext, Theme } from "@earendil-works/pi-coding-agent";
import { applyColor, defaultConfig, formatStatus, loadConfig, parseConfig } from "../src/config.ts";
import { registerExtension } from "../src/extension.ts";
import type { SandboxKind } from "../src/sandbox.ts";

type Handler = (event: unknown, ctx: ExtensionContext) => unknown;
type RegisteredCommand = {
  getArgumentCompletions?: (prefix: string) => { value: string; label: string }[] | null;
  handler: (args: string, ctx: ExtensionContext) => Promise<void>;
};
type RegisteredShortcut = { handler: (ctx: ExtensionContext) => Promise<void> };
type RegisteredTool = {
  name: string;
  execute: (
    toolCallId: string,
    params: { command: string },
    signal: AbortSignal | undefined,
    onUpdate: unknown,
    ctx: ExtensionToolContext,
  ) => Promise<unknown>;
};
type BranchEntry = { type: string; customType?: string; data?: unknown };
type SetupOptions = {
  config?: unknown;
  projectConfig?: unknown;
  trusted?: boolean;
  planFlag?: boolean;
  branch?: BranchEntry[];
  hasUI?: boolean;
  sandbox?: SandboxKind | null;
  activeTools?: string[];
  allowPlanBash?: boolean;
  settings?: Partial<ReturnType<ExtensionAPI["getSettings"]>>;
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
  activeTools = ["read", "bash", "edit", "write"],
  allowPlanBash = true,
  settings = {},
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
  const tools = new Map<string, RegisteredTool>();
  const executedCommands: string[] = [];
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
      getSessionId: () => "test-session",
      getSessionFile: () => undefined,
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
      registerTool: (tool: RegisteredTool) => {
        tools.set(tool.name, tool);
      },
      getSettings: () => settings as ReturnType<ExtensionAPI["getSettings"]>,
      getActiveTools: () => activeTools,
      getAllTools: () => (allowPlanBash ? [...tools.values()] : []),
      setActiveTools: (names: string[]) => {
        activeTools = [...new Set(names)];
      },
      appendEntry,
    } as unknown as ExtensionAPI,
    {
      configPath,
      detectSandbox: () => sandbox ?? undefined,
      bashOperations: {
        exec: async (command) => {
          executedCommands.push(command);
          return { exitCode: 0 };
        },
      },
    },
  );

  async function runPlanBash(command: string) {
    const event = { toolName: "plan_bash", input: { command } };
    const decision = await handlers.get("tool_call")?.(event, ctx);
    if (decision && typeof decision === "object" && "block" in decision) {
      return { blocked: decision as { block: true; reason: string } };
    }
    const tool = tools.get("plan_bash");
    assert.ok(tool);
    const result = await tool.execute(
      "call-1",
      event.input,
      undefined,
      undefined,
      ctx as unknown as ExtensionToolContext,
    );
    return { result, executed: executedCommands.at(-1) };
  }

  return {
    ctx,
    branch,
    flags,
    commands,
    shortcuts,
    tools,
    executedCommands,
    statuses,
    appendEntry,
    notify,
    activeTools: () => activeTools,
    runPlanBash,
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
        shortcuts: { toggle: "ctrl+n" },
        defaultMode: "plan",
        sandbox: { allowNetwork: false, writable: ["./a", 3] },
        rules: { prompt: "Plan only." },
        display: { build: { format: false }, plan: { format: "PLAN", color: "#3b82f6" } },
      }),
    );
    const loadedGlobal = loadConfig([globalPath]);
    assert.deepEqual(loadedGlobal.config, {
      shortcuts: { toggle: "ctrl+n" },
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
      shortcuts: { toggle: "  " },
      sandbox: { writable: "x" },
      rules: { prompt: 42 },
    });
    assert.equal(badFields.config.defaultMode, "build");
    assert.equal(badFields.config.shortcuts.toggle, "ctrl+shift+m");
    assert.deepEqual(badFields.config.sandbox.writable, defaultConfig.sandbox.writable);
    assert.equal(badFields.config.rules.prompt, null);
    assert.equal(badFields.warnings.length, 4);

    assert.equal(parseConfig({ shortcuts: { toggle: false } }).config.shortcuts.toggle, false);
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

test("extension registers default ctrl+shift+m shortcut and respects shortcuts.toggle: false or custom key", () => {
  const def = setupExtension();
  try {
    assert.equal(def.shortcuts.has("ctrl+shift+m"), true);
    assert.equal(def.flags.has("plan"), true);
    assert.equal(def.commands.has("mode"), true);
    assert.deepEqual([...def.tools.keys()], ["plan_bash"]);
    assert.deepEqual(def.commands.get("mode")?.getArgumentCompletions?.("p"), [{ value: "plan", label: "plan" }]);
  } finally {
    def.cleanup();
  }

  const disabled = setupExtension({ config: { shortcuts: { toggle: false } } });
  try {
    assert.equal(disabled.shortcuts.size, 0);
  } finally {
    disabled.cleanup();
  }

  const custom = setupExtension({ config: { shortcuts: { toggle: "ctrl+n" } } });
  try {
    assert.equal(custom.shortcuts.has("ctrl+n"), true);
  } finally {
    custom.cleanup();
  }
});

test("/mode status reports effective Bash restrictions without changing the branch", async (t) => {
  const run = setupExtension({ config: { sandbox: { allowNetwork: false } }, sandbox: "bwrap" });
  t.after(run.cleanup);
  await run.emit("session_start");
  const mode = run.commands.get("mode");
  assert.ok(mode);
  await mode.handler("status", run.ctx);
  assert.match(run.notify.mock.calls.at(-1)?.arguments[0], /Mode: build/);
  await mode.handler("plan", run.ctx);
  await mode.handler("status", run.ctx);
  assert.match(
    run.notify.mock.calls.at(-1)?.arguments[0],
    /Mode: plan.*Writable.*bubblewrap.*outbound blocked.*Subagents/s,
  );
  assert.equal(run.appendEntry.mock.callCount(), 1);
});

test("toggling and explicit /mode args update footer, system prompt, and persist mode across resume and tree switch", async () => {
  const run = setupExtension();
  try {
    await run.emit("session_start");
    assert.deepEqual(run.statuses.at(-1), ["mode", "<dim>▶ build</dim>"]);
    assert.deepEqual(run.activeTools(), ["read", "bash", "edit", "write"]);

    const modeCommand = run.commands.get("mode");
    assert.ok(modeCommand);

    // `/mode` toggles into plan mode.
    await modeCommand.handler("", run.ctx);
    assert.deepEqual(run.statuses.at(-1), ["mode", "<warning>⏸ plan</warning>"]);
    assert.deepEqual(run.activeTools(), ["read", "plan_bash", "edit", "write"]);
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
    assert.deepEqual(run.activeTools(), ["read", "bash", "edit", "write"]);

    await run.emit("before_agent_start", { systemPromptOptions: { sections } });
    assert.equal("plan-mode" in sections, false);

    // Toggling via shortcut turns plan mode back on.
    await run.shortcuts.get("ctrl+shift+m")?.handler(run.ctx);
    assert.deepEqual(run.statuses.at(-1), ["mode", "<warning>⏸ plan</warning>"]);
  } finally {
    run.cleanup();
  }
});

test("--plan flag starts in plan mode and survives tree navigation to a branch without a saved mode", async () => {
  const run = setupExtension({
    planFlag: true,
    branch: [{ type: "custom", customType: "plan-mode", data: { enabled: false } }],
  });
  try {
    await run.emit("session_start");
    assert.deepEqual(run.statuses.at(-1), ["mode", "<warning>⏸ plan</warning>"]);

    // Rewinding or navigating to a branch without a saved mode keeps the --plan startup fallback.
    run.branch.length = 0;
    await run.emit("session_tree");
    assert.deepEqual(run.statuses.at(-1), ["mode", "<warning>⏸ plan</warning>"]);

    // An explicit saved build mode on another branch still wins on tree navigation.
    run.branch.push({ type: "custom", customType: "plan-mode", data: { enabled: false } });
    await run.emit("session_tree");
    assert.deepEqual(run.statuses.at(-1), ["mode", "<dim>▶ build</dim>"]);
  } finally {
    run.cleanup();
  }
});

test("plan mode runs bash and shellCommandPrefix inside the sandbox and limits write and edit to writable directories", async () => {
  const run = setupExtension({
    planFlag: true,
    config: { sandbox: { writable: ["/usr"] } },
    settings: { shellCommandPrefix: "export FOO=1" },
  });
  try {
    await run.emit("session_start");
    const bash = (await run.emit("tool_call", { toolName: "bash", input: { command: "ls" } })) as { reason: string };
    assert.match(bash.reason, /ordinary bash is blocked.*plan_bash/);
    const { blocked, executed } = await run.runPlanBash("touch planprobe.txt");
    assert.equal(blocked, undefined);
    assert.ok(executed);
    assert.match(
      executed,
      /^exec sandbox-exec -p '.*\(subpath "\/usr"\).*' "\$\{BASH:-bash\}" -c 'export FOO=1\ntouch planprobe\.txt'$/,
    );
    assert.doesNotMatch(executed, /network-outbound/);

    assert.equal(await run.emit("tool_call", { toolName: "read", input: { path: "a.ts" } }), undefined);
    assert.equal(await run.emit("tool_call", { toolName: "write", input: { path: "/usr/plan.md" } }), undefined);
    for (const input of [
      { path: "a.ts" },
      { path: "/usr/../etc/hosts" },
      { path: "/usrfoo/a.ts" },
      { path: "@/etc/hosts" },
      { path: "~/secret.txt" },
      { path: "file:///etc/hosts" },
      {},
    ]) {
      const decision = (await run.emit("tool_call", { toolName: "edit", input })) as { block: boolean; reason: string };
      assert.equal(decision.block, true, JSON.stringify(input));
      assert.match(decision.reason, /build mode/);
    }

    const sections: Record<string, string> = {};
    await run.emit("before_agent_start", { systemPromptOptions: { sections } });
    assert.match(sections["plan-mode"], /OS sandbox/);
    assert.match(sections["plan-mode"], /\/usr/);
    assert.equal(run.notify.mock.callCount(), 0);
  } finally {
    run.cleanup();
  }

  const build = setupExtension({ settings: { shellCommandPrefix: "export FOO=1" } });
  try {
    await build.emit("session_start");
    assert.equal(await build.emit("tool_call", { toolName: "bash", input: { command: "ls" } }), undefined);
    await assert.rejects(() => build.runPlanBash("ls"), /only available in sandboxed plan mode/);
    assert.deepEqual(build.executedCommands, []);
    assert.equal(await build.emit("tool_call", { toolName: "write", input: { path: "a.ts" } }), undefined);
  } finally {
    build.cleanup();
  }
});

test("plan mode does not enable Bash on a read-only tool selection or bypass a tool allowlist", async (t) => {
  const readOnly = setupExtension({ planFlag: true, activeTools: ["read"] });
  t.after(readOnly.cleanup);
  await readOnly.emit("session_start");
  await readOnly.commands.get("mode")?.handler("build", readOnly.ctx);
  assert.deepEqual(readOnly.activeTools(), ["read"]);

  const filtered = setupExtension({ planFlag: true, allowPlanBash: false });
  t.after(filtered.cleanup);
  await filtered.emit("session_start");
  assert.ok(!filtered.activeTools().includes("plan_bash"));
  const bash = (await filtered.emit("tool_call", { toolName: "bash", input: { command: "ls" } })) as {
    block: boolean;
  };
  assert.equal(bash.block, true);
});

test('blockedTools: ["bash"] still blocks plan_bash', async (t) => {
  const run = setupExtension({ planFlag: true, config: { rules: { blockedTools: ["bash"] } } });
  t.after(run.cleanup);
  await run.emit("session_start");
  const { blocked } = await run.runPlanBash("ls");
  assert.match(blocked?.reason ?? "", /plan_bash tool is blocked/);
  assert.deepEqual(run.executedCommands, []);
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
    const { blocked } = await run.runPlanBash("git push origin x");
    assert.match(blocked?.reason ?? "", /"git push"/);

    const { executed } = await run.runPlanBash("ls");
    assert.ok(executed);
    assert.match(executed, /\(deny network-outbound \(remote ip\)\)/);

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
    const { executed } = await trusted.runPlanBash("ls");
    assert.ok(executed);
    assert.match(executed, /\(deny network-outbound \(remote ip\)\)/);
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

test("a trusted project's plan.json cannot change the sandbox", async () => {
  const run = setupExtension({
    planFlag: true,
    config: { sandbox: { allowNetwork: false } },
    projectConfig: { sandbox: { enabled: false, allowNetwork: true, unknownKey: 1 } },
  });
  try {
    await run.emit("session_start");
    assert.equal(run.notify.mock.callCount(), 1);
    assert.match(run.notify.mock.calls[0].arguments[0], /`sandbox` in the project's \.pi\/plan\.json is ignored/);
    const { executed } = await run.runPlanBash("ls");
    assert.ok(executed);
    assert.match(executed, /sandbox-exec/);
    assert.match(executed, /\(deny network-outbound \(remote ip\)\)/);
  } finally {
    run.cleanup();
  }

  // Setting `sandbox` to values matching the global config still emits one warning and no nested sandbox warnings.
  const matching = setupExtension({
    planFlag: true,
    config: { sandbox: { enabled: true } },
    projectConfig: { sandbox: { enabled: true } },
  });
  try {
    await matching.emit("session_start");
    assert.equal(matching.notify.mock.callCount(), 1);
    assert.match(matching.notify.mock.calls[0].arguments[0], /`sandbox` in the project's \.pi\/plan\.json is ignored/);
  } finally {
    matching.cleanup();
  }
});

test("without a sandbox, plan mode blocks bash when sandbox is enabled and allows it only when disabled", async () => {
  const run = setupExtension({ sandbox: null });
  try {
    await run.emit("session_start");
    assert.equal(run.notify.mock.callCount(), 0);

    await run.commands.get("mode")?.handler("plan", run.ctx);
    await run.commands.get("mode")?.handler("build", run.ctx);
    await run.commands.get("mode")?.handler("plan", run.ctx);
    assert.equal(run.notify.mock.callCount(), 1);
    assert.match(run.notify.mock.calls[0].arguments[0], /no OS sandbox.*Bash is blocked/);

    const { blocked } = await run.runPlanBash("touch planprobe.txt");
    assert.ok(blocked);
    assert.equal(blocked.block, true);
    assert.match(blocked.reason, /requires an OS sandbox/);
    assert.equal(run.executedCommands.length, 0);

    const sections: Record<string, string> = {};
    await run.emit("before_agent_start", { systemPromptOptions: { sections } });
    assert.match(sections["plan-mode"], /Bash is blocked/);
  } finally {
    run.cleanup();
  }

  const quiet = setupExtension({ sandbox: null, planFlag: true, config: { sandbox: { enabled: false } } });
  try {
    await quiet.emit("session_start");
    assert.ok(quiet.activeTools().includes("bash"));
    assert.ok(!quiet.activeTools().includes("plan_bash"));
    assert.equal(await quiet.emit("tool_call", { toolName: "bash", input: { command: "ls" } }), undefined);
    await assert.rejects(() => quiet.runPlanBash("ls"), /only available in sandboxed plan mode/);
    assert.equal(quiet.notify.mock.callCount(), 0);
    const sections: Record<string, string> = {};
    await quiet.emit("before_agent_start", { systemPromptOptions: { sections } });
    assert.match(sections["plan-mode"], /not sandboxed/);
  } finally {
    quiet.cleanup();
  }
});

test("plan mode blocks powershell while the sandbox is enabled and treats it like bash when disabled", async () => {
  const sandboxed = setupExtension({ planFlag: true });
  try {
    await sandboxed.emit("session_start");
    const decision = (await sandboxed.emit("tool_call", {
      toolName: "powershell",
      input: { command: "Get-Date" },
    })) as { block: true; reason: string };
    assert.equal(decision.block, true);
    assert.match(decision.reason, /powershell cannot run in the OS sandbox/);
    const sections: Record<string, string> = {};
    await sandboxed.emit("before_agent_start", { systemPromptOptions: { sections } });
    assert.match(sections["plan-mode"], /powershell tool is blocked/);
  } finally {
    sandboxed.cleanup();
  }

  const open = setupExtension({
    sandbox: null,
    planFlag: true,
    config: { sandbox: { enabled: false }, rules: { blockedCommands: ["rm "] } },
  });
  try {
    await open.emit("session_start");
    assert.equal(await open.emit("tool_call", { toolName: "powershell", input: { command: "Get-Date" } }), undefined);
    const blocked = (await open.emit("tool_call", { toolName: "powershell", input: { command: "rm x" } })) as {
      reason: string;
    };
    assert.match(blocked.reason, /commands that contain "rm " are blocked/);
  } finally {
    open.cleanup();
  }
});
