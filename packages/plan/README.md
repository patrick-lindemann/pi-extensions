# pi-plan: read-only plan mode for Pi

[![npm](https://img.shields.io/npm/v/%40patrick-lindemann%2Fpi-plan)](https://www.npmjs.com/package/@patrick-lindemann/pi-plan)
[![Pi](https://img.shields.io/badge/pi-1.0%2B-blue)](https://pi.dev)
[![License](https://img.shields.io/npm/l/%40patrick-lindemann%2Fpi-plan)](https://github.com/patrick-lindemann/pi-extensions/blob/main/LICENSE)
[![CI](https://github.com/patrick-lindemann/pi-extensions/actions/workflows/ci.yml/badge.svg)](https://github.com/patrick-lindemann/pi-extensions/actions/workflows/ci.yml)

Ask [Pi](https://pi.dev) to investigate a change before it edits the project. Run `/mode plan` to restrict writes to scratch directories. When you've reviewed the proposal, run `/mode build` to allow edits again.

```sh
pi install npm:@patrick-lindemann/pi-plan
pi --plan
```

![Switching between plan and build with /mode changes the indicator in the footer.](https://raw.githubusercontent.com/patrick-lindemann/pi-extensions/main/packages/plan/docs/demo.gif)

Plan mode leaves reads and network access open by default. It doesn't cover your own `!` commands or sessions started by subagents. Check the [sandbox limits](#limits) before relying on it.

## Usage

- `/mode` or `ctrl+shift+m` toggles between `plan` and `build`.
- `/mode plan` enters `plan` mode; `/mode build` enters `build` mode.
- `/mode status` shows the current mode without changing it. In plan mode it also lists writable directories, Bash availability, sandbox and network rules, and blocked tools.
- `--plan` starts Pi in `plan` mode.

For explicit `/plan` and `/build` shortcuts, [add two aliases](https://github.com/patrick-lindemann/pi-extensions/blob/main/packages/command-aliases/examples/shortcuts.md#shortcuts-for-other-extensions) with [pi-command-aliases](https://pi.dev/packages/@patrick-lindemann/pi-command-aliases). They select a mode rather than toggling it.

In print mode, put `--plan` after the prompt so Pi does not treat the prompt as the flag value:

```sh
pi -p "Propose a refactor for src/index.ts" --plan
```

Pi remembers the mode on each session branch, including when you resume or switch branches with `/tree`. Look for `▶ build` or `⏸ plan` in the footer. With [pi-footer](https://pi.dev/packages/@patrick-lindemann/pi-footer), place `status:mode` or `status:*` in your layout to keep it visible.

## How plan mode works

In `plan` mode, the agent can read files, run bash commands, and run scripts. It can write only to the OS temp directory and the existing directories listed in `sandbox.writable` (by default `/tmp`, `~/.cache`, `~/Library/Caches`, and `~/.npm`).

- Pi adds a `plan-mode` section to the system prompt telling the agent not to modify project files.
- `write` and `edit` calls targeting paths outside the writable directories are blocked with a reason.
- With `sandbox.enabled: true`, plan mode substitutes `plan_bash` for `bash` and blocks calls to ordinary `bash`. `plan_bash` runs commands and Pi's `shellCommandPrefix` inside the OS sandbox, blocking writes from scripts and child processes. Build mode leaves `bash` to Pi or an extension like Claude Code UI.
  - macOS: `sandbox-exec` (built into macOS).
  - Linux: [bubblewrap](https://github.com/containers/bubblewrap) (`bwrap`), if installed and allowed to create user namespaces (for example `sudo apt install bubblewrap`).
  - Windows, and Linux without working `bwrap`: no OS sandbox. Both shell tools are blocked and Pi shows a warning. Set `sandbox.enabled` to `false` to allow unsandboxed `bash` and suppress the warning.

If you use an explicit `--tools` allowlist, include both `bash` and `plan_bash` to let Pi switch between them. Plan mode never falls back to unsandboxed `bash` when `plan_bash` is unavailable.

## Try it for one session

To start in plan mode without installing the extension or loading other extensions:

```sh
pi --no-extensions -e npm:@patrick-lindemann/pi-plan --plan
```

## Configuration

Create `~/.pi/agent/plan.json` (or `$PI_CODING_AGENT_DIR/plan.json`). Trusted projects can override it with `<cwd>/.pi/plan.json` (objects merge key-by-key; arrays replace), except `sandbox`, which only the global file sets. All keys are optional. Invalid values fall back to their defaults, and unknown keys (other than `$schema`) produce a warning at session start.

`pi-plan` reloads `plan.json` on every new session. Run `/reload` to apply changes in the current session. `shortcuts` is read once from the global `plan.json` at load time, so changing it always requires `/reload`.

<details>
<summary>Full config example</summary>

```json
{
  "shortcuts": {
    "toggle": "ctrl+shift+m"
  },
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

</details>

### Top-level settings

| Key | Default | Description |
| --- | --- | --- |
| `shortcuts` | see below | Keyboard shortcuts in Pi keybinding syntax (`shortcuts.toggle`, default `"ctrl+shift+m"`, or `false` to disable). Read from the global `plan.json` at load time. |
| `defaultMode` | `"build"` | Initial mode for a session with no stored branch mode (`"build"` or `"plan"`). |
| `sandbox` | see below | OS write sandbox and network settings for `bash` in plan mode. |
| `rules` | see below | Tool blocks, command substring blocks, and system prompt override for plan mode. |
| `display` | see below | Status line formatting for `build` and `plan`, or `false` to hide the status entry in both modes. |

### `sandbox`

| Key | Default | Description |
| --- | --- | --- |
| `enabled` | `true` | `false` disables the OS sandbox, allows unsandboxed `bash` when no sandbox is available, and suppresses the missing-sandbox warning. |
| `allowNetwork` | `true` | `false` blocks outbound network access for sandboxed bash commands (local sockets stay open on macOS). |
| `writable` | `["/tmp", "~/.cache", "~/Library/Caches", "~/.npm"]` | Directories plan mode may write to. `~` expands to the home directory; relative paths resolve from the project directory. The OS temp directory is always writable, and non-existent directories are skipped. |

### `rules`

| Key | Default | Description |
| --- | --- | --- |
| `blockedTools` | `[]` | Tool names to block in plan mode, for example `["subagent"]`. Blocking `bash` also blocks `plan_bash`. |
| `blockedCommands` | `[]` | Substrings that block Bash commands (and PowerShell commands when the sandbox is off), for example `["git push"]`. |
| `prompt` | `null` | Custom instructions injected in plan mode, or `null` for the built-in text. Supports `{writable}` for the resolved writable directories. |

### `display`

Set `display` to `false` to hide the status entry in both modes, or configure `display.build` and `display.plan` with:

| Key | Default (`build` / `plan`) | Description |
| --- | --- | --- |
| `format` | `"▶ build"` / `"⏸ plan"` | Status text for the mode, or `false` to hide the status entry in that mode. |
| `color` | `"none"` / `"warning"` | `"none"` (matches Pi's dim footer text), a Pi theme color (`warning`, `accent`, `success`, `muted`, `dim`), a CSS color name (`cornflowerblue`), or a hex value (`#3b82f6`). |

## Terminal note

`ctrl+shift+m` requires a terminal that reports shifted control keys (such as VS Code terminal, iTerm2, Ghostty, Kitty, or WezTerm). In terminals that do not support it (such as macOS Terminal.app), set `"shortcuts": { "toggle": "ctrl+n" }` in `~/.pi/agent/plan.json` and run `/reload`.

## Limits

- The sandbox restricts writes (and outbound network access when `sandbox.allowNetwork` is `false`). Bash can still read any file your user account can read.
- The `powershell` tool cannot run in the OS sandbox, so plan mode blocks it. With `sandbox.enabled` set to `false`, it runs unsandboxed like `bash`.
- `rules.blockedCommands` is a plain substring check. It catches mistakes, and a command can easily work around it.
- Commands you run yourself with `!` are not sandboxed.
- Subagents start their own sessions and do not inherit plan mode.

## Development

See [CONTRIBUTING.md](https://github.com/patrick-lindemann/pi-extensions/blob/main/CONTRIBUTING.md).
