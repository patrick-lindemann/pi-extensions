import { CustomEditor, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { type Aliases, deleteAlias, loadConfig, normalizeAliasName, resolveConfigPaths, saveAlias } from "./config.ts";

export {
  type AliasEntry,
  type Aliases,
  type Config,
  defaultConfig,
  deleteAlias,
  loadConfig,
  saveAlias,
} from "./config.ts";

const SUBCOMMANDS = ["list", "set", "delete"] as const;
const USAGE = "/command-aliases [list | set [--project] <alias> <target> | delete [--project] <alias>]";

/** Returns `text` with a leading `/alias` replaced by `/target`, or `text` unchanged. */
export function expandAlias(text: string, aliases: Aliases): string {
  const match = /^\s*\/(\S+)([\s\S]*)$/.exec(text);
  const entry = match ? aliases.get(match[1]) : undefined;
  if (!match || entry === undefined) {
    return text;
  }
  return `/${entry.target}${match[2]}`;
}

export function registerExtension(pi: ExtensionAPI, paths?: string | readonly string[]): void {
  const initialFiles = resolveConfigPaths(paths);
  const { config, warnings } = loadConfig(initialFiles);
  const { aliases } = config;

  function activeFiles(ctx: ExtensionContext): string[] {
    return paths === undefined ? resolveConfigPaths(undefined, ctx.cwd) : initialFiles;
  }

  function reloadAliases(files: readonly string[]): void {
    const reloaded = loadConfig(files).config.aliases;
    aliases.clear();
    for (const [key, entry] of reloaded) {
      aliases.set(key, entry);
    }
  }

  function listAliases(ctx: ExtensionContext): void {
    const files = activeFiles(ctx);
    reloadAliases(files);
    if (aliases.size === 0) {
      ctx.ui.notify("No command aliases configured.", "info");
      return;
    }
    const projectAliases = files[1] ? loadConfig(files[1]).config.aliases : undefined;
    const lines = [...aliases].map(([alias, entry]) => {
      const scope = projectAliases?.has(alias) ? "project" : "global";
      const label = files.length > 1 ? ` (${scope})` : "";
      const desc = entry.description ? ` — ${entry.description}` : "";
      return `  /${alias} -> /${entry.target}${label}${desc}`;
    });
    ctx.ui.notify(["Command aliases:", ...lines].join("\n"), "info");
  }

  function handleSet(args: string, ctx: ExtensionContext): void {
    let rest = args.trim();
    let project = false;
    if (rest === "--project" || rest.startsWith("--project ")) {
      project = true;
      rest = rest.slice("--project".length).trim();
    }
    const match = /^(\S+)\s+([\s\S]+)$/.exec(rest);
    if (!match) {
      ctx.ui.notify("Usage: /command-aliases set [--project] <alias> <target>", "error");
      return;
    }
    const files = activeFiles(ctx);
    const targetFile = project ? files[1] : files[0];
    if (!targetFile) {
      ctx.ui.notify("Project config path is not available.", "error");
      return;
    }
    try {
      const saved = saveAlias(targetFile, match[1], match[2]);
      reloadAliases(files);
      const scope = project ? "project" : "global";
      ctx.ui.notify(
        `Saved /${saved.alias} -> /${saved.target} (${scope}). Run /reload to refresh slash autocomplete.`,
        "info",
      );
    } catch (error) {
      ctx.ui.notify(`pi-command-aliases: ${(error as Error).message}`, "error");
    }
  }

  function handleDelete(args: string, ctx: ExtensionContext): void {
    let rest = args.trim();
    let project = false;
    if (rest === "--project" || rest.startsWith("--project ")) {
      project = true;
      rest = rest.slice("--project".length).trim();
    }
    if (!rest || /\s/.test(rest)) {
      ctx.ui.notify("Usage: /command-aliases delete [--project] <alias>", "error");
      return;
    }
    const alias = normalizeAliasName(rest);
    if (!alias) {
      ctx.ui.notify(`Invalid alias name ${JSON.stringify(rest)}.`, "error");
      return;
    }
    const files = activeFiles(ctx);
    const targetFile = project ? files[1] : files[0];
    if (!targetFile) {
      ctx.ui.notify("Project config path is not available.", "error");
      return;
    }
    try {
      const removed = deleteAlias(targetFile, alias);
      if (!removed) {
        if (!project && files[1] && loadConfig(files[1]).config.aliases.has(alias)) {
          ctx.ui.notify(
            `/${alias} is defined in project config. Run /command-aliases delete --project ${alias}.`,
            "warning",
          );
          return;
        }
        ctx.ui.notify(`Alias /${alias} is not defined in ${project ? "project" : "global"} config.`, "warning");
        return;
      }
      reloadAliases(files);
      const scope = project ? "project" : "global";
      ctx.ui.notify(`Deleted /${alias} (${scope}). Run /reload to refresh slash autocomplete.`, "info");
    } catch (error) {
      ctx.ui.notify(`pi-command-aliases: ${(error as Error).message}`, "error");
    }
  }

  pi.registerCommand("command-aliases", {
    description: `Manage command aliases: ${USAGE}`,
    getArgumentCompletions: (prefix) => {
      const trimmed = prefix.trimStart();
      if (!trimmed.includes(" ")) {
        const items = SUBCOMMANDS.filter((sub) => sub.startsWith(trimmed)).map((sub) => ({ value: sub, label: sub }));
        return items.length > 0 ? items : null;
      }
      const setMatch = /^set\s+(\S*)$/.exec(trimmed);
      if (setMatch) {
        const query = setMatch[1];
        if ("--project".startsWith(query)) {
          return [{ value: "set --project", label: "--project" }];
        }
        return null;
      }
      const delMatch = /^delete\s+(--project\s+)?(\S*)$/.exec(trimmed);
      if (delMatch) {
        const flag = delMatch[1] ? "--project " : "";
        const query = delMatch[2];
        const candidates = flag ? [...aliases.keys()] : ["--project", ...aliases.keys()];
        const items = candidates
          .filter((item) => item.startsWith(query))
          .map((item) => ({ value: `delete ${flag}${item}`, label: item }));
        return items.length > 0 ? items : null;
      }
      return null;
    },
    handler: async (args, ctx) => {
      const trimmed = args.trim();
      if (trimmed === "" || trimmed === "list") {
        listAliases(ctx);
        return;
      }
      const match = /^(\S+)(?:\s+([\s\S]*))?$/.exec(trimmed);
      const sub = match?.[1] ?? "";
      const rest = match?.[2] ?? "";
      if (sub === "set") {
        handleSet(rest, ctx);
        return;
      }
      if (sub === "delete") {
        handleDelete(rest, ctx);
        return;
      }
      ctx.ui.notify(`Unknown subcommand "${sub}". Usage: ${USAGE}`, "error");
    },
  });

  // The registered commands put the aliases into autocomplete. In the TUI the editor rewrites the
  // text before Pi dispatches it, so these handlers run only where that rewrite does not apply.
  for (const [alias, entry] of aliases) {
    pi.registerCommand(alias, {
      description: entry.description ?? `Alias for /${entry.target}`,
      handler: async (_args, ctx) => {
        ctx.ui.notify(`/${alias} is an alias for /${entry.target} and works only in the interactive editor`, "warning");
      },
    });
  }

  pi.on("session_start", (_event, ctx) => {
    for (const warning of warnings) {
      ctx.ui.notify(`pi-command-aliases: ${warning}`, "warning");
    }
    if (ctx.mode !== "tui") {
      return;
    }
    // Built-in commands such as /thinking and /new are matched inside the editor's submit handler,
    // before any extension event fires. Wrapping that handler is the only place to rewrite them.
    const previous = ctx.ui.getEditorComponent();
    ctx.ui.setEditorComponent((tui, theme, keybindings) => {
      const editor =
        previous?.(tui, theme, keybindings) ?? new CustomEditor(tui, theme, keybindings, { embedWorkingStatus: true });
      let submit: ((text: string) => void) | undefined;
      Object.defineProperty(editor, "onSubmit", {
        configurable: true,
        get: () => submit && ((text: string) => submit?.(expandAlias(text, aliases))),
        set: (handler: ((text: string) => void) | undefined) => {
          submit = handler;
        },
      });
      return editor;
    });
  });
}
