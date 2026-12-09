import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { KeyId } from "@earendil-works/pi-tui";
import { formatStatus, loadConfig } from "./config.ts";

const ENTRY_TYPE = "plan-mode";

const READ_ONLY_TOOLS = new Set([
  "read",
  "grep",
  "find",
  "ls",
  "web_search",
  "fetch_content",
  "get_search_content",
  "source_check",
  "document_parse",
  "document_search",
  "document_screenshot",
  "ask_user_question",
  "questionnaire",
  "get_subagent_result",
]);

const READ_ONLY_COMMANDS = new Set([
  "cat",
  "head",
  "tail",
  "less",
  "wc",
  "ls",
  "tree",
  "pwd",
  "file",
  "stat",
  "du",
  "df",
  "grep",
  "rg",
  "find",
  "fd",
  "which",
  "type",
  "echo",
  "date",
  "uname",
  "whoami",
  "env",
  "sort",
  "uniq",
  "cut",
  "diff",
  "jq",
  "realpath",
  "dirname",
  "basename",
]);

const READ_ONLY_GIT = new Set(["status", "log", "diff", "show", "branch", "blame", "remote", "rev-parse", "ls-files"]);

/**
 * Checks whether a shell command only runs read-only inspection utilities.
 * @param command The shell command string to inspect.
 * @returns True if every pipeline segment is on the read-only allowlist and no write syntax is present.
 */
export function isReadOnlyCommand(command: string): boolean {
  // Redirection, in-place edits, and command substitution can write, so they always need approval.
  if (/>|\bsed\s+-i|\$\(|`|\bfind\b.*-(delete|exec)/.test(command)) {
    return false;
  }
  return command.split(/&&|\|\||[;|\n]/).every((segment) => {
    const [name, sub] = segment.trim().split(/\s+/);
    if (!name) {
      return true;
    }
    if (name === "git") {
      return READ_ONLY_GIT.has(sub ?? "");
    }
    return READ_ONLY_COMMANDS.has(name);
  });
}

/**
 * Registers the plan-mode extension with pi.
 * @param pi Pi's extension API.
 * @param configPath Optional path to `plan.json` for tests.
 * @returns Nothing.
 */
export function registerExtension(pi: ExtensionAPI, configPath?: string): void {
  let config = loadConfig(configPath);
  let plan = false;

  function showStatus(ctx: ExtensionContext): void {
    ctx.ui.setStatus("mode", formatStatus(config, plan, ctx.ui.theme));
  }

  function setMode(ctx: ExtensionContext, next: boolean): void {
    if (next !== plan) {
      plan = next;
      pi.appendEntry(ENTRY_TYPE, { enabled: plan });
    }
    showStatus(ctx);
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
    config = loadConfig(configPath);
    const persisted = _readBranchMode(ctx);
    plan = pi.getFlag("plan") === true ? true : (persisted ?? false);
    showStatus(ctx);
  });

  pi.on("session_tree", async (_event, ctx) => {
    plan = _readBranchMode(ctx) ?? false;
    showStatus(ctx);
  });

  // Pi diffs prompt sections between runs, so adding or removing this one tells the model about each switch.
  pi.on("before_agent_start", async (event) => {
    const { sections } = event.systemPromptOptions;
    if (plan) {
      sections["plan-mode"] =
        "Plan mode is on. Do not change files or state. Explore, ask questions and propose a plan. " +
        "Make changes only after the user switches back to build mode.";
    } else {
      delete sections["plan-mode"];
    }
  });

  pi.on("tool_call", async (event, ctx) => {
    if (!plan || READ_ONLY_TOOLS.has(event.toolName)) {
      return;
    }
    if (event.toolName === "bash" && isReadOnlyCommand(String(event.input.command ?? ""))) {
      return;
    }
    const detail = event.toolName === "bash" ? String(event.input.command) : JSON.stringify(event.input).slice(0, 300);
    if (ctx.hasUI && (await ctx.ui.confirm(`Plan mode: allow ${event.toolName}?`, detail))) {
      return;
    }
    return {
      block: true,
      reason: "Plan mode is on. Propose the change and wait for the user to switch to build mode.",
    };
  });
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
