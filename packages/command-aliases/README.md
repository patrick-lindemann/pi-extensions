# pi-command-aliases

[![npm](https://img.shields.io/npm/v/%40patrick-lindemann%2Fpi-command-aliases)](https://www.npmjs.com/package/@patrick-lindemann/pi-command-aliases)
[![Pi](https://img.shields.io/badge/pi-1.8%2B-blue)](https://pi.dev)
[![License](https://img.shields.io/npm/l/%40patrick-lindemann%2Fpi-command-aliases)](https://github.com/patrick-lindemann/pi-extensions/blob/main/LICENSE)
[![CI](https://github.com/patrick-lindemann/pi-extensions/actions/workflows/ci.yml/badge.svg)](https://github.com/patrick-lindemann/pi-extensions/actions/workflows/ci.yml)

Define short aliases for [Pi](https://pi.dev) slash commands, including built-in commands like `/thinking`, `/model`, `/new`, and `/quit`. `pi-command-aliases` rewrites aliases on submit in the interactive editor and registers them in the `/` autocomplete menu.

## Features

- Works for both built-in Pi commands and extension commands by rewriting input before Pi dispatches it.
- Supports preset arguments in targets (for example, `/th` to `/thinking high` or `/fast` to `/model alias/fast`).
- Passes through any extra arguments typed after the alias.
- Adds every alias to Pi's `/` autocomplete menu, with a custom `description` or a default `"Alias for /<target>"` label.
- Adds `/command-aliases` (`list`, `set`, `delete`) to inspect and edit global or project aliases without opening the JSON file.
- Merges global aliases from `~/.pi/agent/command-aliases.json` with per-project overrides in `.pi/command-aliases.json` in trusted projects.
- Wraps any editor component registered by an earlier extension.

## Usage

After adding aliases to your config and running `/reload`, type an alias in the editor as you would any slash command. Aliases appear in the `/` command menu alongside built-in and extension commands.

Extra arguments typed after the alias are appended to the target command:

- With `"clear": "new"`, `/clear` runs `/new`.
- With `"effort": "thinking"`, `/effort high` runs `/thinking high`.
- With `"th": "thinking high"`, `/th` runs `/thinking high`.

Manage aliases from inside Pi with `/command-aliases`:

| Command | Effect |
| --- | --- |
| `/command-aliases` or `/command-aliases list` | List active aliases with their scope (`global` or `project`) |
| `/command-aliases set [--project] <alias> <target>` | Save an alias to global or project config and update expansion immediately |
| `/command-aliases delete [--project] <alias>` | Remove an alias from global or project config and update expansion immediately |

Run `/reload` after `set` or `delete` if you want the `/` autocomplete menu updated.

## Install

```sh
pi install npm:@patrick-lindemann/pi-command-aliases
```

To try it for one session without other extensions:

```sh
pi --no-extensions -e npm:@patrick-lindemann/pi-command-aliases
```

## Configuration

Create `~/.pi/agent/command-aliases.json` (or `$PI_CODING_AGENT_DIR/command-aliases.json`). In trusted projects, you can add or override aliases for a single repository in `.pi/command-aliases.json`. Matching keys in the project file override the global file. Changes take effect on the next session start, or immediately after `/reload`. Invalid entries, the reserved `command-aliases` name, and unknown keys are skipped with a warning at session start, and aliases that shadow existing commands produce a warning.

```json
{
  "aliases": {
    "clear": "new",
    "effort": "thinking",
    "th": "thinking high",
    "fast": {
      "target": "model alias/fast",
      "description": "Switch to fast model alias"
    }
  }
}
```

Leading slashes on alias names and targets are optional (`"/clear": "/new"` works the same as `"clear": "new"`).

| Key | Value | Description |
| --- | --- | --- |
| `$schema` | string (optional) | JSON Schema URL for editor validation. |
| `aliases` | object | Map of alias names (no spaces or `/`) to a target string or an entry object. |
| `aliases.<name>` (string) | `"<command> [args]"` | Target command with optional preset arguments. Menu shows `Alias for /<target>`. |
| `aliases.<name>.target` | `"<command> [args]"` | Required in object form. Target command with optional preset arguments. |
| `aliases.<name>.description` | string (optional) | Non-empty label shown in Pi's `/` autocomplete menu. |

## Limits

- Aliases expand only in the interactive terminal editor (`tui` mode), because Pi handles built-in commands inside the editor. Running an alias in print or RPC mode shows a warning instead.
- The extension wraps any editor component installed before it at session start. An extension that replaces the editor later without wrapping the existing one disables alias expansion.
- An alias named like an existing command takes over that name in the editor, and the original command becomes unreachable there. `/command-aliases set` and session start only warn. The check knows Pi's built-in commands and registered extension, prompt and skill commands. It does not detect hidden Pi commands such as `/debug`.
- Aliases expand once per submission. An alias whose target is another alias does not chain.

## Develop

See [CONTRIBUTING.md](https://github.com/patrick-lindemann/pi-extensions/blob/main/CONTRIBUTING.md) in the repository root.
