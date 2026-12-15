# Changelog

## [Unreleased]

## [0.4.1] - 2026-12-15

### Changed

- Rename the sandboxed shell tool from `plan_bash` to `sandbox`.

## [0.4.0] - 2026-12-14

### Added

- `/mode status` reports the current mode and its restrictions without toggling it.
- Added a demo of `/mode plan` and `/mode build` and an example for starting Pi in plan mode.

### Changed

- Changed the license from MIT to GPL-3.0-or-later.

## [0.3.1] - 2026-12-12

### Fixed

- Use a separate sandboxed `plan_bash` tool so `pi-plan` loads alongside Claude Code UI and other `bash` overrides. Build mode keeps the original `bash`; sandboxed plan mode blocks it.

## [0.3.0] - 2026-12-11

### Changed

- **Breaking:** Moved `shortcut` into `"shortcuts": { "toggle": "ctrl+shift+m" }` in `plan.json`.
- Plan mode now blocks `bash` when `sandbox.enabled` is `true` and no OS sandbox is available. Set `sandbox.enabled` to `false` to allow unsandboxed `bash`.
- **Breaking:** `sandbox` is read only from the global `plan.json`. A project's `.pi/plan.json` can no longer turn off the sandbox, open the network, or add writable directories, and setting it there gives a warning.
- Required Pi 1.0.0 or later as a peer dependency.

### Fixed

- Plan mode now blocks the `powershell` tool while `sandbox.enabled` is `true`. It ran without the OS sandbox. With `sandbox.enabled` set to `false`, it behaves like `bash`.
- Normalized `write` and `edit` paths with the same `@`, `~`, `file://`, and Unicode-space rules as Pi's tools, and followed dangling symlinks, so paths outside writable roots cannot slip past the guard.
- Wrapped `bash` in a tool spawn hook so Pi's `shellCommandPrefix` runs inside the OS sandbox along with the command.
- Kept the `--plan` startup mode as the fallback during `/tree` navigation (including `pi-abort-edit` rewinds) on branches without a saved mode.

## [0.2.0] - 2026-12-10

### Changed

- Plan mode no longer asks for permission. Bash runs freely, in an OS sandbox (`sandbox-exec` on macOS, `bwrap` on Linux) that blocks writes outside temp and cache directories. `write` and `edit` work only in these directories.
- Moved footer settings (`build`, `plan`) under `display` in `plan.json`, and replaced `footer: false` with `display: false`.

### Added

- Warn when plan mode starts without an OS sandbox (disable with `sandbox.enabled: false`).
- Configure plan mode in `plan.json`: `defaultMode`, `sandbox` (`enabled`, `allowNetwork`, `writable`), and `rules` (`blockedTools`, `blockedCommands`, `prompt`).
- Support project overrides in `<cwd>/.pi/plan.json` for trusted projects, and notify on invalid JSON, invalid values, or unknown keys in `plan.json`.

## [0.1.0] - 2026-12-09

### Added

- Switch between `plan` and `build` modes with `/mode` (or `/mode plan` / `/mode build`), `ctrl+shift+m`, or `--plan`.
- Persist the active mode per session branch across resumes and `/tree` switches.
- Configure shortcut, footer visibility, mode labels, and colors in `<agent-dir>/plan.json`.

[Unreleased]: https://github.com/patrick-lindemann/pi-extensions/commits/main/packages/plan
[0.4.1]: https://github.com/patrick-lindemann/pi-extensions/tree/pi-plan@0.4.1/packages/plan
[0.4.0]: https://github.com/patrick-lindemann/pi-extensions/tree/pi-plan@0.4.0/packages/plan
[0.3.1]: https://github.com/patrick-lindemann/pi-extensions/tree/pi-plan@0.3.1/packages/plan
[0.3.0]: https://github.com/patrick-lindemann/pi-extensions/tree/pi-plan@0.3.0/packages/plan
[0.2.0]: https://github.com/patrick-lindemann/pi-extensions/tree/pi-plan@0.2.0/packages/plan
[0.1.0]: https://github.com/patrick-lindemann/pi-plan/releases/tag/v0.1.0
