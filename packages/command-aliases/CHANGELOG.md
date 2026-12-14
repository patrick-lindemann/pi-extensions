# Changelog

## [Unreleased]

## [0.4.0] - 2026-12-14

### Changed

- Added eight default shortcuts including `/exit`, `/clear` and `/effort`. Existing commands take precedence. Set `defaults` or individual alias values to `false` to disable them.
- Warn when a configured alias targets an unknown command.
- Added a demo and examples for plan mode, model switching, usage, subagent tasks and Advisor Flow.
- Changed the license from MIT to GPL-3.0-or-later.

## [0.3.1] - 2026-12-11

### Fixed

- Applied `.pi/command-aliases.json` overrides and `--project` edits only in trusted sessions instead of reading project config at load time.
- Reserved `command-aliases` so an alias cannot hide the management command, and warned when an alias shadows an existing built-in or extension command without overwriting its registration.
- Rejected the alias name `__proto__`, which `/command-aliases set` reported as saved without writing it.
- Required Pi 1.0.0 or later as a peer dependency, so project config is never read on a host without project trust.

## [0.3.0] - 2026-12-10

### Added

- `/command-aliases` command with `list` (default), `set [--project] <alias> <target>`, and `delete [--project] <alias>` subcommands, tab completion, and immediate live expansion updates.

## [0.2.0] - 2026-12-10

### Added

- Target commands can include preset arguments (for example `"th": "thinking high"`).
- Alias entries accept an object form `{ "target": "...", "description": "..." }` for custom autocomplete descriptions.
- Project-local `.pi/command-aliases.json` overrides and unknown-key warnings.

## [0.1.2] - 2026-12-10

### Changed

- The package is renamed from `@patrick-lindemann/pi-aliases` to `@patrick-lindemann/pi-command-aliases`. Remove the old package and install the new one. `command-aliases.json` stays the same.

## [0.1.1] - 2026-12-07

### Changed

- The npm package lists more keywords (`pi`, `pi-extension`, `aliases`, `slash-commands`, `commands`) and links to its repository, issues and author.
- `peerDependencies` accepts any Pi version, as Pi's package docs recommend. The extension still requires Pi 1.8 or later.
- The README installs the package from npm.

## [0.1.0] - 2026-12-06

### Added

- Run slash commands, including built-in commands, through aliases set in `~/.pi/agent/command-aliases.json`.

[Unreleased]: https://github.com/patrick-lindemann/pi-extensions/commits/main/packages/command-aliases
[0.4.0]: https://github.com/patrick-lindemann/pi-extensions/tree/pi-command-aliases@0.4.0/packages/command-aliases
[0.3.1]: https://github.com/patrick-lindemann/pi-extensions/tree/pi-command-aliases@0.3.1/packages/command-aliases
[0.3.0]: https://github.com/patrick-lindemann/pi-extensions/tree/pi-command-aliases@0.3.0/packages/command-aliases
[0.2.0]: https://github.com/patrick-lindemann/pi-extensions/tree/pi-command-aliases@0.2.0/packages/command-aliases
[0.1.2]: https://github.com/patrick-lindemann/pi-extensions/tree/pi-command-aliases@0.1.2/packages/command-aliases
[0.1.1]: https://github.com/patrick-lindemann/pi-aliases/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/patrick-lindemann/pi-aliases/releases/tag/v0.1.0
