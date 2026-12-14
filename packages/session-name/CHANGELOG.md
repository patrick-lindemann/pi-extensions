# Changelog

## [Unreleased]

## [0.4.0] - 2026-12-14

### Added

- Use `mode: "heuristic"` for local titles or `fallbackToSessionModel: false` to avoid retrying with the active model.

### Changed

- Skip standalone greetings when choosing a task for the title.
- Added a demo of automatic naming and instructions for using a smaller model for titles.
- Changed the license from MIT to GPL-3.0-or-later.

## [0.3.0] - 2026-12-11

### Added

- `/auto-name [instructions]` accepts optional extra instructions (for example `/auto-name max 3 words`) for that run.

### Changed

- `/auto-name` and `renameAfterTurns` now read Pi's projected session context starting from the latest compaction (respecting retained messages before the compaction record and `context_edit` deletions/replacements), bounded to `maxInputChars`.
- Naming requests now use `cacheRetention: "none"`, raise the output cap to 1,024 tokens (preventing truncation on reasoning models), and place instructions after the conversation snippet without a conflicting `maxWords` limit when custom instructions are given.
- `/auto-name` progress indicator now uses Pi's widget API (`aboveEditor`) in both regular and fullscreen modes and shows only `Naming session…` without an `auto-name` header.

### Fixed

- Preserved generated name origin on the session branch and checked `renameAfterTurns` before the first-prompt path so resumed sessions rename when the first resumed prompt hits the threshold, while keeping manual `/name` and `/auto-name` titles untouched.
- Reject `length`-truncated titles so `session-name` retries on the fallback model instead of using a cut-off word.
- Keep heuristic fallback titles pointed at real user prompt or summary text rather than structural labels such as `## Goal`.
- `renameAfterTurns` also renames a resumed or compacted branch that is already past the threshold, on its next prompt.
- `/auto-name` keeps the current name and says so when no model returns a title, instead of replacing it with the heuristic title.
- Kept `$&` and `$$` in `/auto-name` instructions as typed.
- Removed control characters from generated titles.
- The warning about a failed configured model no longer promises a fallback when there is none.
- Required Pi 1.8.0 or later as a peer dependency.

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
[0.4.0]: https://github.com/patrick-lindemann/pi-extensions/tree/pi-session-name@0.4.0/packages/session-name
[0.3.0]: https://github.com/patrick-lindemann/pi-extensions/tree/pi-session-name@0.3.0/packages/session-name
[0.2.0]: https://github.com/patrick-lindemann/pi-extensions/tree/pi-session-name@0.2.0/packages/session-name
[0.1.0]: https://github.com/patrick-lindemann/pi-extensions/tree/pi-session-name@0.1.0/packages/session-name
