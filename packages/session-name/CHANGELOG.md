# Changelog

## [Unreleased]

## [0.2.0] - 2026-12-10

### Added

- `/auto-name` shows a temporary in-view progress block (`auto-name` / `Naming session…`) while the title request runs and clears it when the request finishes.

### Changed

- **Breaking:** Renamed the `/session-name` command to `/auto-name`.

## [0.1.0] - 2026-12-10

### Added

- Name a session automatically from its first prompt with the session's model or a model set in `~/.pi/agent/session-name.json`, with options for `maxWords`, `maxLength`, `maxInputChars`, `notify`, `fallbackToHeuristic`, `renameAfterTurns` and `prompt`.
- `/session-name` writes a new name from the first user message of the current branch.

[Unreleased]: https://github.com/patrick-lindemann/pi-extensions/commits/main/packages/session-name
[0.2.0]: https://github.com/patrick-lindemann/pi-extensions/tree/pi-session-name@0.2.0/packages/session-name
[0.1.0]: https://github.com/patrick-lindemann/pi-extensions/tree/pi-session-name@0.1.0/packages/session-name
