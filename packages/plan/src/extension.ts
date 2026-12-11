import { join } from "node:path";
import {
  type BashOperations,
  createBashToolDefinition,
  type ExtensionAPI,
  type ExtensionContext,
  getAgentDir,
} from "@earendil-works/pi-coding-agent";
import type { KeyId } from "@earendil-works/pi-tui";
import { formatStatus, loadConfig } from "./config.ts";
import { detectSandbox, isWritablePath, type SandboxKind, wrapCommand, writableRoots } from "./sandbox.ts";

const ENTRY_TYPE = "plan-mode";
const FILE_TOOLS = new Set(["write", "edit"]);
const NO_SANDBOX_REASON =
  "bash requires an OS sandbox (macOS sandbox-exec or Linux bwrap), and none is available. Set sandbox.enabled to false in plan.json to allow unsandboxed bash";
const POWERSHELL_REASON =
  "powershell cannot run in the OS sandbox. Set sandbox.enabled to false in plan.json to allow unsandboxed powershell";

/** Dependencies that tests replace. */
export interface ExtensionOptions {
  /** Path to the global `plan.json`. Defaults to the file in pi's agent directory. */
  configPath?: string;
  /** Finds the OS sandbox. Defaults to `detectSandbox`. */
  detectSandbox?: () => SandboxKind | undefined;
  /** Custom bash operations for tests. Defaults to pi's local shell backend. */
  bashOperations?: BashOperations;
}

/**
 * Registers the plan-mode extension with pi.
 * @param pi Pi's extension API.
 * @param options Optional dependencies for tests.
 * @returns Nothing.
 */
export function registerExtension(pi: ExtensionAPI, options: ExtensionOptions = {}): void {
  const globalConfigPath = options.configPath ?? join(getAgentDir(), "plan.json");
  let config = loadConfig([globalConfigPath]).config;
  let plan = false;
  let fallbackPlan = false;
  let warned = false;
  let roots: string[] = [];
  let detected: { kind: SandboxKind | undefined } | undefined;

  // Detection starts a process, so it runs once, when plan mode first needs it.
  function getSandbox(): SandboxKind | undefined {
    if (!config.sandbox.enabled) {
      return undefined;
    }
    detected ??= { kind: (options.detectSandbox ?? detectSandbox)() };
    return detected.kind;
  }

  function warnIfUnsandboxed(ctx: ExtensionContext): void {
    if (!plan || warned || !config.sandbox.enabled || !ctx.hasUI || getSandbox()) {
      return;
    }
    warned = true;
    ctx.ui.notify(
      "Plan mode: no OS sandbox found (macOS sandbox-exec or Linux bwrap). Bash is blocked in plan mode. Set sandbox.enabled to false in plan.json to allow unsandboxed bash.",
      "warning",
    );
  }

  function showStatus(ctx: ExtensionContext): void {
    ctx.ui.setStatus("mode", formatStatus(config, plan, ctx.ui.theme));
  }

  function setMode(ctx: ExtensionContext, next: boolean): void {
    if (next !== plan) {
      plan = next;
      pi.appendEntry(ENTRY_TYPE, { enabled: plan });
    }
    showStatus(ctx);
    warnIfUnsandboxed(ctx);
  }

  pi.registerFlag("plan", { description: "Start in plan mode", type: "boolean", default: false });
  pi.registerCommand("mode", {
    description: "Toggle mode or switch directly (/mode [plan|build])",
    getArgumentCompletions(prefix) {
      const lower = prefix.trim().toLowerCase();
      const items = ["plan", "build"]
        .filter((name) => name.startsWith(lower))
        .map((name) => ({ value: name, label: name }));
      return items.length ? items : null;
    },
    handler: async (args, ctx) => {
      const target = args.trim().toLowerCase();
      if (!target) {
        setMode(ctx, !plan);
        return;
      }
      if (target === "plan") {
        setMode(ctx, true);
        return;
      }
      if (target === "build") {
        setMode(ctx, false);
        return;
      }
      if (ctx.hasUI) {
        ctx.ui.notify("Usage: /mode [plan|build]", "warning");
      }
    },
  });
  if (config.shortcuts.toggle !== false) {
    pi.registerShortcut(config.shortcuts.toggle as KeyId, {
      description: "Toggle plan mode",
      handler: async (ctx) => setMode(ctx, !plan),
    });
  }

  // Wrapping in spawnHook ensures `shellCommandPrefix` from Pi settings also runs inside the sandbox.
  const baseBash = createBashToolDefinition(process.cwd());
  pi.registerTool({
    ...baseBash,
    defaultActive: false,
    execute: async (toolCallId, params, signal, onUpdate, ctx) => {
      const settings = pi.getSettings();
      const delegate = createBashToolDefinition(ctx.cwd, {
        operations: options.bashOperations,
        commandPrefix: settings.shellCommandPrefix,
        shellPath: settings.shellPath,
        spawnHook: (spawn) => {
          if (!plan || !config.sandbox.enabled) {
            return spawn;
          }
          const sandbox = getSandbox();
          if (!sandbox) {
            throw new Error(_blockReason(NO_SANDBOX_REASON));
          }
          return {
            ...spawn,
            command: wrapCommand(sandbox, spawn.command, roots, config.sandbox.allowNetwork),
          };
        },
      });
      return delegate.execute(toolCallId, params, signal, onUpdate, ctx);
    },
  });

  pi.on("session_start", async (_event, ctx) => {
    // A cloned repository must not weaken the write sandbox, so `.pi/plan.json` ignores `sandbox`.
    const loaded = loadConfig(
      ctx.isProjectTrusted()
        ? [globalConfigPath, { path: join(ctx.cwd, ".pi", "plan.json"), ignoreSandbox: true }]
        : [globalConfigPath],
    );
    config = loaded.config;
    if (ctx.hasUI) {
      for (const warning of loaded.warnings) {
        ctx.ui.notify(`pi-plan: ${warning}`, "warning");
      }
    }
    roots = writableRoots(config.sandbox.writable, ctx.cwd);
    const planFlag = pi.getFlag("plan") === true;
    fallbackPlan = planFlag || config.defaultMode === "plan";
    plan = planFlag ? true : (_readBranchMode(ctx) ?? fallbackPlan);
    showStatus(ctx);
    warnIfUnsandboxed(ctx);
  });

  pi.on("session_tree", async (_event, ctx) => {
    plan = _readBranchMode(ctx) ?? fallbackPlan;
    showStatus(ctx);
    warnIfUnsandboxed(ctx);
  });

  // Pi diffs prompt sections between runs, so adding or removing this one tells the model about each switch.
  pi.on("before_agent_start", async (event) => {
    const { sections } = event.systemPromptOptions;
    if (plan) {
      sections["plan-mode"] =
        config.rules.prompt !== null
          ? config.rules.prompt.replaceAll("{writable}", roots.join(", "))
          : _planPrompt(getSandbox(), roots, config.sandbox.enabled);
    } else {
      delete sections["plan-mode"];
    }
  });

  pi.on("tool_call", async (event, ctx) => {
    if (!plan) {
      return;
    }
    const { blockedTools, blockedCommands } = config.rules;
    if (blockedTools.includes(event.toolName)) {
      return _block(`the ${event.toolName} tool is blocked`);
    }
    if (event.toolName === "powershell" && config.sandbox.enabled) {
      return _block(POWERSHELL_REASON);
    }
    if (event.toolName === "bash" || event.toolName === "powershell") {
      if (typeof event.input.command !== "string") {
        return _block(`the ${event.toolName} command could not be verified`);
      }
      const command = event.input.command;
      const match = blockedCommands.find((text) => command.includes(text));
      if (match) {
        return _block(`commands that contain "${match}" are blocked`);
      }
      if (event.toolName === "bash" && config.sandbox.enabled && !getSandbox()) {
        return _block(NO_SANDBOX_REASON);
      }
      return;
    }
    if (FILE_TOOLS.has(event.toolName)) {
      const path = (event.input as { path?: unknown }).path;
      if (typeof path !== "string" || !isWritablePath(path, ctx.cwd, roots)) {
        return _block(`${event.toolName} works only in these directories: ${roots.join(", ")}`);
      }
    }
  });
}

function _blockReason(detail: string): string {
  return `Plan mode is on: ${detail}. Propose the change and wait for the user to switch to build mode.`;
}

function _block(detail: string): { block: true; reason: string } {
  return { block: true, reason: _blockReason(detail) };
}

function _planPrompt(sandbox: SandboxKind | undefined, roots: string[], sandboxEnabled: boolean): string {
  const dirs = roots.join(", ");
  const canRunCommands = sandbox !== undefined || !sandboxEnabled;
  let shellLine: string;
  if (sandbox) {
    shellLine =
      "Bash runs in an OS sandbox that blocks writes outside these directories. " +
      "If a command fails with `Operation not permitted` or `Read-only file system`, it tried to write elsewhere. " +
      "Do not try to work around this.";
  } else if (sandboxEnabled) {
    shellLine = "Bash is blocked because no OS sandbox is available. Do not try to run bash commands.";
  } else {
    shellLine = "Bash is not sandboxed. Do not run commands that change files outside these directories.";
  }
  const lines = [
    "Plan mode is on. Explore, ask questions and propose a plan. " +
      "Do not change the user's files, data or other state. " +
      "Make changes only after the user switches back to build mode.",
    canRunCommands
      ? `You can read files, run bash commands and run scripts. Put scratch files and scripts only in these directories: ${dirs}.`
      : `You can read files, search the codebase and put scratch files only in these directories: ${dirs}.`,
    "The write and edit tools work only in these directories.",
    shellLine,
  ];
  if (sandboxEnabled) {
    lines.push("The powershell tool is blocked because it cannot run in the OS sandbox.");
  }
  return lines.join("\n");
}

function _readBranchMode(ctx: ExtensionContext): boolean | undefined {
  const branch = ctx.sessionManager.getBranch();
  for (let i = branch.length - 1; i >= 0; i -= 1) {
    const entry = branch[i];
    if (entry.type === "custom" && entry.customType === ENTRY_TYPE) {
      const data = entry.data as { enabled?: unknown } | undefined;
      if (typeof data?.enabled === "boolean") {
        return data.enabled;
      }
    }
  }
  return undefined;
}
