import { CustomEditor, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  type Aliases,
  deleteAlias,
  loadConfig,
  MANAGEMENT_COMMAND,
  normalizeAliasName,
  resolveConfigPaths,
  saveAlias,
} from "./config.ts";

export {
  type AliasEntry,
  type Aliases,
  type Config,
  defaultConfig,
  deleteAlias,
  loadConfig,
  MANAGEMENT_COMMAND,
  saveAlias,
} from "./config.ts";

const DEFAULT_ALIASES = {
  exit: "quit",
  bye: "quit",
  clear: "new",
  config: "settings",
  effort: "thinking",
  models: "model",
  sessions: "resume",
  rename: "name",
};

const SUBCOMMANDS = ["list", "set", "delete"] as const;
const USAGE = `/${MANAGEMENT_COMMAND} [list | set [--project] <alias> <target> | delete [--project] <alias>]`;
// Pi neither exports its built-in command list nor includes built-ins in `pi.getCommands()`.
const BUILTIN_COMMANDS = new Set([
  "settings",
  "model",
  "tree",
  "thinking",
  "scoped-models",
  "export",
  "import",
  "share",
  "bug",
  "copy",
  "name",
  "session",
  "changelog",
  "hotkeys",
  "fork",
  "clone",
  "trust",
  "login",
  "logout",
  "new",
  "compact",
  "resume",
  "reload",
  "quit",
]);
// Pi does not export `EditorFactory` from its package root.
type EditorFactory = NonNullable<Parameters<ExtensionContext["ui"]["setEditorComponent"]>[0]>;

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
  const explicitFiles = paths !== undefined ? resolveConfigPaths(paths) : undefined;
  const aliases: Aliases = new Map();
  const registeredAliasCommands = new Set<string>();
  const defaults = new Set<string>();
  let wrappedEditor: EditorFactory | undefined;

  function activeFiles(ctx: ExtensionContext): string[] {
    if (explicitFiles !== undefined) {
      return explicitFiles;
    }
    return resolveConfigPaths(undefined, ctx.cwd, ctx.isProjectTrusted());
  }

  function selectTargetFile(ctx: ExtensionContext, files: readonly string[], project: boolean): string | undefined {
    if (project && explicitFiles === undefined && !ctx.isProjectTrusted()) {
      ctx.ui.notify("pi-command-aliases: project config is disabled because this project is not trusted.", "error");
      return undefined;
    }
    const targetFile = project ? files[1] : files[0];
    if (!targetFile) {
      ctx.ui.notify("Project config path is not available.", "error");
    }
    return targetFile;
  }

  function reloadAliases(files: readonly string[]): string[] {
    const loaded = loadConfig(files);
    aliases.clear();
    defaults.clear();
    for (const [key, entry] of loaded.config.aliases) {
      aliases.set(key, entry);
    }
    if (loaded.config.defaults) {
      const existing = getExistingCommandNames();
      for (const [name, target] of Object.entries(DEFAULT_ALIASES)) {
        if (existing.has(name) || aliases.has(name) || loaded.config.disabled.has(name)) {
          continue;
        }
        aliases.set(name, { target });
        defaults.add(name);
      }
    }
    return loaded.warnings;
  }

  function getExistingCommandNames(): Set<string> {
    const names = new Set<string>(BUILTIN_COMMANDS);
    for (const command of pi.getCommands()) {
      if (!registeredAliasCommands.has(command.name)) {
        names.add(command.name);
      }
    }
    names.add(MANAGEMENT_COMMAND);
    return names;
  }

  function warnIfMissing(ctx: ExtensionContext, alias: string, target: string, existing: ReadonlySet<string>): void {
    const command = target.split(/\s+/)[0];
    if (!existing.has(command)) {
      ctx.ui.notify(
        `pi-command-aliases: /${alias} targets /${command}, which isn't registered. Check the spelling or load the command.`,
        "warning",
      );
    }
  }

  function warnIfShadowing(ctx: ExtensionContext, alias: string, existing: ReadonlySet<string>): boolean {
    if (!existing.has(alias)) {
      return false;
    }
    ctx.ui.notify(`pi-command-aliases: alias /${alias} shadows existing command /${alias}`, "warning");
    return true;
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
      const scope = defaults.has(alias) ? "default" : projectAliases?.has(alias) ? "project" : "global";
      const label = ` (${scope})`;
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
    const targetFile = selectTargetFile(ctx, files, project);
    if (!targetFile) {
      return;
    }
    try {
      const saved = saveAlias(targetFile, match[1], match[2]);
      reloadAliases(files);
      const existing = getExistingCommandNames();
      warnIfShadowing(ctx, saved.alias, existing);
      warnIfMissing(ctx, saved.alias, saved.target, existing);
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
    const targetFile = selectTargetFile(ctx, files, project);
    if (!targetFile) {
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

  pi.registerCommand(MANAGEMENT_COMMAND, {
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
        const candidates = [...aliases.keys()].filter((name) => !defaults.has(name));
        if (!flag) {
          candidates.unshift("--project");
        }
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

  pi.on("session_start", (_event, ctx) => {
    const warnings = reloadAliases(activeFiles(ctx));
    for (const warning of warnings) {
      ctx.ui.notify(`pi-command-aliases: ${warning}`, "warning");
    }
    const existing = getExistingCommandNames();
    // Register non-shadowing aliases here so project trust is enforced before autocomplete is built.
    for (const [alias, entry] of aliases) {
      warnIfMissing(ctx, alias, entry.target, existing);
      if (warnIfShadowing(ctx, alias, existing)) {
        continue;
      }
      if (!registeredAliasCommands.has(alias)) {
        registeredAliasCommands.add(alias);
        pi.registerCommand(alias, {
          description: entry.description ?? `Alias for /${entry.target}`,
          handler: async (_args, commandCtx) => {
            const current = aliases.get(alias);
            const detail = current
              ? `/${alias} is an alias for /${current.target} and works only in the interactive editor`
              : `/${alias} is no longer configured`;
            commandCtx.ui.notify(detail, "warning");
          },
        });
      }
    }
    if (ctx.mode !== "tui") {
      return;
    }
    // Built-in commands such as /thinking and /new are matched inside the editor's submit handler,
    // before any extension event fires. Wrapping that handler is the only place to rewrite them.
    const previous = ctx.ui.getEditorComponent();
    if (previous && previous === wrappedEditor) {
      return;
    }
    const wrapped: EditorFactory = (tui, theme, keybindings) => {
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
    };
    wrappedEditor = wrapped;
    ctx.ui.setEditorComponent(wrapped);
  });
}
