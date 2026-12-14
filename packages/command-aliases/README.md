# pi-command-aliases: shortcuts for Pi slash commands

[![npm](https://img.shields.io/npm/v/%40patrick-lindemann%2Fpi-command-aliases)](https://www.npmjs.com/package/@patrick-lindemann/pi-command-aliases)
[![Pi](https://img.shields.io/badge/pi-1.0%2B-blue)](https://pi.dev)
[![License](https://img.shields.io/npm/l/%40patrick-lindemann%2Fpi-command-aliases)](https://github.com/patrick-lindemann/pi-extensions/blob/main/LICENSE)
[![CI](https://github.com/patrick-lindemann/pi-extensions/actions/workflows/ci.yml/badge.svg)](https://github.com/patrick-lindemann/pi-extensions/actions/workflows/ci.yml)

Keep typing `/exit`, `/clear` and `/config` in [Pi](https://pi.dev). The editor expands these shortcuts when you submit them. You can also add your own shortcuts for built-in commands and commands from extensions.

```sh
pi install npm:@patrick-lindemann/pi-command-aliases
```

Run `/reload` in Pi. These shortcuts work without a config file:

| Shortcut | Pi command |
| --- | --- |
| `/exit`, `/bye` | `/quit` |
| `/clear` | `/new` |
| `/config` | `/settings` |
| `/effort high` | `/thinking high` (accepts any supported level) |
| `/models` | `/model` |
| `/sessions` | `/resume` |
| `/rename Fix retries` | `/name Fix retries` |

`/clear` starts a new session with Pi's defaults. Your old session stays in `/resume`. Defaults never replace commands already registered by other extensions.

![The alias list maps /clear to /new and /th to /thinking high. Running /th changes the thinking level.](https://raw.githubusercontent.com/patrick-lindemann/pi-extensions/main/packages/command-aliases/docs/demo.gif)

[Add shortcuts for plan mode, models and usage](https://github.com/patrick-lindemann/pi-extensions/blob/main/packages/command-aliases/examples/shortcuts.md) or choose your own below.

## Manage slash command aliases

If you always use high effort, enter `/command-aliases set th thinking high`. Now `/th` sets the level in one step.

| Command | Effect |
| --- | --- |
| `/command-aliases` or `/command-aliases list` | List active aliases with their scope (`default`, `global` or `project`) |
| `/command-aliases set [--project] <alias> <target>` | Save an alias to global or project config and update expansion immediately |
| `/command-aliases delete [--project] <alias>` | Remove an alias from global or project config and update expansion immediately |

Run `/reload` after `set` or `delete` if you want the `/` autocomplete menu updated.

To try it for one session without other extensions:

```sh
pi --no-extensions -e npm:@patrick-lindemann/pi-command-aliases
```

## Configuration

Create `~/.pi/agent/command-aliases.json` (or `$PI_CODING_AGENT_DIR/command-aliases.json`). In trusted projects, you can add or override aliases for a single repository in `.pi/command-aliases.json`. Matching keys in the project file override the global file. Changes take effect on the next session start, or immediately after `/reload`. Invalid entries, the reserved `command-aliases` name, and unknown keys are skipped with a warning at session start, and aliases that shadow existing commands produce a warning.

```json
{
  "aliases": {
    "clear": false,
    "th": "thinking high",
    "fast": {
      "target": "model alias/fast",
      "description": "Switch to fast model alias"
    }
  }
}
```

The `fast` example needs a model named `alias/fast`. You can [define one with pi-model-aliases](https://github.com/patrick-lindemann/pi-extensions/blob/main/packages/model-aliases/examples/subagents.md#set-the-two-targets), or replace it with a model from `pi --list-models`.

Leading slashes on alias names and targets are optional (`"/clear": "/new"` works the same as `"clear": "new"`).

| Key | Value | Description |
| --- | --- | --- |
| `$schema` | string (optional) | JSON Schema URL for editor validation. |
| `defaults` | `true` | Set to `false` to disable all bundled shortcuts. Explicit mappings still work. |
| `aliases` | object | Map names to targets. Set an entry to `false` to turn off that shortcut. Deleting an override restores the lower-priority mapping. |
| `aliases.<name>` (string) | `"<command> [args]"` | Target command with optional preset arguments. Menu shows `Alias for /<target>`. |
| `aliases.<name>.target` | `"<command> [args]"` | Required in object form. Target command with optional preset arguments. |
| `aliases.<name>.description` | string (optional) | Non-empty label shown in Pi's `/` autocomplete menu. |

## Works with

- [pi-plan](https://pi.dev/packages/@patrick-lindemann/pi-plan): use `/plan` and `/build` to select a mode even if you don't remember which one is active.
- [pi-subagents](https://pi.dev/packages/pi-subagents): [send a task to a reviewer](https://github.com/patrick-lindemann/pi-extensions/blob/main/packages/command-aliases/examples/shortcuts.md#delegate-a-task) with `/audit Check the retry logic`.
- [pi-advisor-flow](https://pi.dev/packages/pi-advisor-flow): [start your usual executor and advisor](https://github.com/patrick-lindemann/pi-extensions/blob/main/packages/model-aliases/examples/advisor.md) with `/pair`.

## Limits

- Aliases expand only in the interactive terminal editor (`tui` mode), because Pi handles built-in commands inside the editor. Running an alias in print or RPC mode shows a warning instead.
- The extension wraps any editor component installed before it at session start. An extension that replaces the editor later without wrapping the existing one disables alias expansion.
- A shortcut you explicitly configure with the name of an existing command takes over that name in the editor, and the original command becomes unreachable there. `/command-aliases set` and session start only warn. The check knows Pi's built-in commands and registered extension, prompt and skill commands. It does not detect hidden Pi commands such as `/debug`.
- A warning at startup or on `set` means the target command wasn't found. Check the spelling and installed extensions before using it. Pi can send unknown commands as prompts.
- Aliases expand once per submission. An alias whose target is another alias does not chain.

## Development

See [CONTRIBUTING.md](https://github.com/patrick-lindemann/pi-extensions/blob/main/CONTRIBUTING.md).
