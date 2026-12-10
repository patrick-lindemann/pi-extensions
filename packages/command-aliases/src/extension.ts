import { CustomEditor, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { type Aliases, loadConfig } from "./config.ts";

export { type AliasEntry, type Aliases, type Config, defaultConfig, loadConfig } from "./config.ts";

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
  const { config, warnings } = loadConfig(paths);
  const { aliases } = config;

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
    if (ctx.mode !== "tui" || aliases.size === 0) {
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
