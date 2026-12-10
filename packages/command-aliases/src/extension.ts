import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CustomEditor, type ExtensionAPI, getAgentDir } from "@earendil-works/pi-coding-agent";

const COMMAND_NAME = /^[^\s/]+$/;

export type Aliases = Map<string, string>;

/**
 * Reads the alias map from a JSON file.
 *
 * The file holds `{ "aliases": { "<alias>": "<target>" } }`. Names may carry a leading slash.
 * A missing file yields no aliases. Invalid entries are skipped and reported in `errors`.
 *
 * @param path Path to the JSON file. Defaults to `command-aliases.json` in Pi's agent directory.
 */
export function loadAliases(path = join(getAgentDir(), "command-aliases.json")): {
  aliases: Aliases;
  errors: string[];
} {
  const aliases: Aliases = new Map();
  const errors: string[] = [];
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      errors.push(`cannot read ${path}: ${(error as Error).message}`);
    }
    return { aliases, errors };
  }
  let config: unknown;
  try {
    config = JSON.parse(raw);
  } catch (error) {
    errors.push(`invalid JSON in ${path}: ${(error as Error).message}`);
    return { aliases, errors };
  }
  const entries = (config as { aliases?: unknown } | null)?.aliases;
  if (typeof entries !== "object" || entries === null || Array.isArray(entries)) {
    errors.push(`${path} must contain an "aliases" object`);
    return { aliases, errors };
  }
  for (const [key, value] of Object.entries(entries)) {
    const alias = key.replace(/^\//, "");
    const target = typeof value === "string" ? value.replace(/^\//, "") : "";
    if (!COMMAND_NAME.test(alias) || !COMMAND_NAME.test(target)) {
      errors.push(`skipped alias ${JSON.stringify(key)} -> ${JSON.stringify(value)}`);
      continue;
    }
    aliases.set(alias, target);
  }
  return { aliases, errors };
}

/** Returns `text` with a leading `/alias` replaced by `/target`, or `text` unchanged. */
export function expandAlias(text: string, aliases: Aliases): string {
  const match = /^\s*\/(\S+)([\s\S]*)$/.exec(text);
  const target = match ? aliases.get(match[1]) : undefined;
  if (!match || target === undefined) {
    return text;
  }
  return `/${target}${match[2]}`;
}

export function registerExtension(pi: ExtensionAPI, path?: string): void {
  const { aliases, errors } = loadAliases(path);

  // The registered commands put the aliases into autocomplete. In the TUI the editor rewrites the
  // text before Pi dispatches it, so these handlers run only where that rewrite does not apply.
  for (const [alias, target] of aliases) {
    pi.registerCommand(alias, {
      description: `Alias for /${target}`,
      handler: async (_args, ctx) => {
        ctx.ui.notify(`/${alias} is an alias for /${target} and works only in the interactive editor`, "warning");
      },
    });
  }

  pi.on("session_start", (_event, ctx) => {
    for (const error of errors) {
      ctx.ui.notify(`pi-command-aliases: ${error}`, "error");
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
