# Changelog

## [Unreleased]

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

[Unreleased]: https://github.com/patrick-lindemann/pi-command-aliases/compare/v0.1.1...HEAD
[0.1.1]: https://github.com/patrick-lindemann/pi-command-aliases/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/patrick-lindemann/pi-command-aliases/releases/tag/v0.1.0
