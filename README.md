# pi-plan

Minimal plan mode for pi. Switch between `build` mode (full access) and `plan` mode (read-only exploration; mutating tools ask for confirmation).

In `plan` mode, read-only tools and read-only shell commands run without prompts. Any other tool call asks for confirmation in the TUI and is blocked in non-interactive runs. The active mode is stored on the session branch, so resuming a session or switching branches with `/tree` keeps its mode.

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

Create `plan.json` in pi's agent directory (`~/.pi/agent/plan.json`, or `$PI_CODING_AGENT_DIR/plan.json`). All keys are optional:

```json
{
  "shortcut": "ctrl+shift+m",
  "footer": true,
  "plan": { "format": "⏸ plan", "color": "warning" },
  "build": { "format": "▶ build", "color": "none" }
}
```

- `shortcut`: any pi keybinding string (see pi's `keybindings.md`), or `false` to disable the shortcut. Run `/reload` after changing the shortcut.
- `footer`: set to `false` to hide the status entry in both modes.
- `plan.format` / `build.format`: status text for each mode, or `false` to hide the status entry in that mode.
- `plan.color` / `build.color`: `none` (matches pi's dim footer text), a pi theme color (`warning`, `accent`, `success`, `muted`, `dim`, ...), a CSS color name (`cornflowerblue`), or a hex value (`#3b82f6`).

## Terminal note

`ctrl+shift+m` requires a terminal that reports shifted control keys (such as VS Code terminal, iTerm2, Ghostty, Kitty, or WezTerm). In terminals that do not support it (such as macOS Terminal.app), set `"shortcut": "ctrl+n"` in `plan.json` and run `/reload`.

## Develop

```sh
npm ci
npm run check
npm test
```

Use `npm run format` to apply Biome fixes.
