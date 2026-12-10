import { join } from "node:path";
import { type ExtensionAPI, type ExtensionContext, getAgentDir } from "@earendil-works/pi-coding-agent";
import type { KeyId } from "@earendil-works/pi-tui";
import { formatStatus, loadConfig } from "./config.ts";
import { detectSandbox, isWritablePath, type SandboxKind, wrapCommand, writableRoots } from "./sandbox.ts";

const ENTRY_TYPE = "plan-mode";
const FILE_TOOLS = new Set(["write", "edit"]);

/** Dependencies that tests replace. */
export interface ExtensionOptions {
  /** Path to the global `plan.json`. Defaults to the file in pi's agent directory. */
  configPath?: string;
  /** Finds the OS sandbox. Defaults to `detectSandbox`. */
  detectSandbox?: () => SandboxKind | undefined;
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
      "Plan mode: no OS sandbox found (macOS sandbox-exec or Linux bwrap). Only the instructions keep bash from changing files.",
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
  if (config.shortcut !== false) {
    pi.registerShortcut(config.shortcut as KeyId, {
      description: "Toggle plan mode",
      handler: async (ctx) => setMode(ctx, !plan),
    });
  }

  pi.on("session_start", async (_event, ctx) => {
    const paths = ctx.isProjectTrusted() ? [globalConfigPath, join(ctx.cwd, ".pi", "plan.json")] : [globalConfigPath];
    const loaded = loadConfig(paths);
    config = loaded.config;
    if (ctx.hasUI) {
      for (const warning of loaded.warnings) {
        ctx.ui.notify(`pi-plan: ${warning}`, "warning");
      }
    }
    roots = writableRoots(config.sandbox.writable, ctx.cwd);
    plan = pi.getFlag("plan") === true || (_readBranchMode(ctx) ?? config.defaultMode === "plan");
    showStatus(ctx);
    warnIfUnsandboxed(ctx);
  });

  pi.on("session_tree", async (_event, ctx) => {
    plan = _readBranchMode(ctx) ?? config.defaultMode === "plan";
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
          : _planPrompt(getSandbox(), roots);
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
    if (event.toolName === "bash" && typeof event.input.command === "string") {
      const command = event.input.command;
      const match = blockedCommands.find((text) => command.includes(text));
      if (match) {
        return _block(`commands that contain "${match}" are blocked`);
      }
      const sandbox = getSandbox();
      if (sandbox) {
        // Pi runs a copy of the arguments, so the transcript keeps the command the model wrote.
        event.input.command = wrapCommand(sandbox, command, roots, config.sandbox.allowNetwork);
      }
      return;
    }
    if (
      FILE_TOOLS.has(event.toolName) &&
      !isWritablePath(String((event.input as { path?: unknown }).path ?? ""), ctx.cwd, roots)
    ) {
      return _block(`${event.toolName} works only in these directories: ${roots.join(", ")}`);
    }
  });
}

function _block(detail: string): { block: true; reason: string } {
  return {
    block: true,
    reason: `Plan mode is on: ${detail}. Propose the change and wait for the user to switch to build mode.`,
  };
}

function _planPrompt(sandbox: SandboxKind | undefined, roots: string[]): string {
  const lines = [
    "Plan mode is on. Explore, ask questions and propose a plan. " +
      "Do not change the user's files, data or other state. " +
      "Make changes only after the user switches back to build mode.",
    "You can read files, run bash commands and run scripts. " +
      `Put scratch files and scripts only in these directories: ${roots.join(", ")}.`,
    "The write and edit tools work only in these directories.",
  ];
  if (sandbox) {
    lines.push(
      "Bash runs in an OS sandbox that blocks writes outside these directories. " +
        "If a command fails with `Operation not permitted` or `Read-only file system`, it tried to write elsewhere. " +
        "Do not try to work around this.",
    );
  } else {
    lines.push("Bash is not sandboxed. Do not run commands that change files outside these directories.");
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
