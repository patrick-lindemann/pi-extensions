# pi-plan

Minimal plan mode for pi. Switch between `build` mode (full access) and `plan` mode (exploration without changes to your files). Plan mode never asks for permission.

The active mode is stored on the session branch, so resuming a session or switching branches with `/tree` keeps its mode.

## Plan mode

In `plan` mode, the agent can read files, run bash commands, and run scripts. It can write only to the OS temp directory and the directories in `sandbox.writable` (by default `/tmp`, `~/.cache`, `~/Library/Caches`, and `~/.npm`).

- The system prompt tells the agent that plan mode is on and what it may change.
- `write` and `edit` are blocked for paths outside these directories. The agent gets the reason and proposes the change instead.
- Bash runs in an OS sandbox when one is available. The sandbox blocks writes outside these directories, also from scripts and child processes:
  - macOS: `sandbox-exec`, which is part of macOS.
  - Linux: [bubblewrap](https://github.com/containers/bubblewrap) (`bwrap`), if it is installed and can start. Install it with your package manager, for example `sudo apt install bubblewrap`.
  - Windows, and Linux without `bwrap`: no sandbox. Only the system prompt keeps bash from changing files. Pi shows a warning when plan mode starts. Set `sandbox.enabled` to `false` to disable the sandbox and the warning.

The sandbox limits writes and, with `sandbox.allowNetwork` set to `false`, outbound network access from bash. Bash can still read any file. Commands you run yourself with `!` are not sandboxed. Subagents start their own sessions and do not inherit plan mode.

## Install

```sh
pi install npm:@patrick-lindemann/pi-plan
```

To try it for one session without loading other extensions:

```sh
pi --no-extensions -e npm:@patrick-lindemann/pi-plan
```

## Usage

- `/mode` or `ctrl+shift+m` toggles between `plan` and `build` modes.
- `/mode plan` enters `plan` mode; `/mode build` enters `build` mode.
- `--plan` starts pi in `plan` mode.

In print mode, place `--plan` after the prompt so pi does not read the prompt as the flag's value:

```sh
pi -p "Propose a refactor for src/index.ts" --plan
```

## Settings

Create `plan.json` in pi's agent directory (`~/.pi/agent/plan.json`, or `$PI_CODING_AGENT_DIR/plan.json`). Trusted projects can override it with `<cwd>/.pi/plan.json` (objects merge key-by-key, arrays replace). All keys are optional. Invalid values or unknown keys (other than `$schema`) fall back to their defaults with a warning.

These are the defaults:

```json
{
  "shortcut": "ctrl+shift+m",
  "defaultMode": "build",
  "sandbox": {
    "enabled": true,
    "allowNetwork": true,
    "writable": ["/tmp", "~/.cache", "~/Library/Caches", "~/.npm"]
  },
  "rules": {
    "blockedTools": [],
    "blockedCommands": [],
    "prompt": null
  },
  "display": {
    "build": { "format": "▶ build", "color": "none" },
    "plan": { "format": "⏸ plan", "color": "warning" }
  }
}
```

- `shortcut`: any pi keybinding string (see pi's `keybindings.md`), or `false` to disable the shortcut. Read from the global `plan.json` at load time; run `/reload` after changing it.
- `defaultMode`: mode of a session that has no stored mode, `build` or `plan`.
- `sandbox.enabled`: set to `false` to never run bash in the OS sandbox (also hides the missing-sandbox warning).
- `sandbox.allowNetwork`: `true` by default; set to `false` to block outbound network access for sandboxed bash commands (local sockets stay open on macOS).
- `sandbox.writable`: directories that plan mode may write to. `~` starts the home directory, and relative paths start at the project directory. The OS temp directory is always writable. Directories that do not exist are skipped.
- `rules.blockedTools`: tool names that plan mode blocks, for example `["subagent"]`.
- `rules.blockedCommands`: bash commands that contain one of these texts are blocked, for example `["git push"]`. This is a simple text match and easy to get around. It stops mistakes, not a determined agent.
- `rules.prompt`: instructions for the model in plan mode, or `null` for the built-in text. Supports `{writable}` for the resolved writable directories.
- `display`: set to `false` to hide the status entry in both modes, or configure `build` and `plan`:
  - `format`: status text for the mode, or `false` to hide the status entry in that mode.
  - `color`: `none` (matches pi's dim footer text), a pi theme color (`warning`, `accent`, `success`, `muted`, `dim`, ...), a CSS color name (`cornflowerblue`), or a hex value (`#3b82f6`).

pi-plan reloads `plan.json` on every new session (run `/reload` to apply changes in the current session or after editing `shortcut`).

## Terminal note

`ctrl+shift+m` requires a terminal that reports shifted control keys (such as VS Code terminal, iTerm2, Ghostty, Kitty, or WezTerm). In terminals that do not support it (such as macOS Terminal.app), set `"shortcut": "ctrl+n"` in `plan.json` and run `/reload`.

## Develop

See [CONTRIBUTING.md](https://github.com/patrick-lindemann/pi-extensions/blob/main/CONTRIBUTING.md) in the repository root.
