# Changelog

## [Unreleased]

## [0.4.0] - 2026-12-14

### Added

- Use `{project}` in the recap format to show the working directory name.
- Set `fallbackToSessionModel: false` to skip the recap when the configured model fails.

### Changed

- The default prompt asks for a recap in the user's language.
- Added a `/recap` demo and a config for disabling automatic summaries.
- Changed the package license from MIT to GPL-3.0-or-later. The portions adapted from Thomas Mustier's code retain their MIT notices.

## [0.3.0] - 2026-12-11

### Changed

- **Breaking:** Replaced `display.header`, `display.headerColor`, and `display.bodyColor` with `display.format` (default `"Recap: {text}"`, must include `{text}`) and `display.color` (default `"dim"`), rendering recaps as a single plain inline line.
- **Breaking:** Removed private transcript mounting (`display.placement` values `"auto"` and `"transcript"`); recaps now render as Pi widgets (`"aboveEditor"` by default, or `"belowEditor"`) in both regular and fullscreen modes.
- Raised default `maxTokens` from `256` to `1024` so reasoning models do not hit the output token cap while thinking.
- When a configured model hits `maxTokens`, fall back to the session model; if manual `/recap` still hits `maxTokens`, show a hint to increase `maxTokens` instead of disappearing silently.
- `Drafting recap…` and empty-session messages render without the `Recap:` prefix.

### Fixed

- Started `initialTask` lookup from Pi's compacted session projection instead of the raw branch, so compacted sessions do not pull pre-compaction prompts into recaps.
- Cleared the recap widget on `/tree` navigation and compaction so stale recaps cannot stay visible on another branch.
- Rejected `display.format` values that omit `{text}` and fell back to the default with a warning.
- Kept `$&` and `$$` in recaps as written, and removed control characters from recap text.
- Left focus reporting on at session end in fullscreen mode, which uses it itself.
- Showed the recap even when the session file times cannot be read or restored.
- Required Pi 1.8.0 or later as a peer dependency.

## [0.2.0] - 2026-12-10

### Changed

- Show `Drafting recap…` in the recap view instead of Pi's footer status line during manual and idle recaps.
- Default `display.header` is `"recap"` instead of `"✦ recap"`.
- Add vertical spacing around recaps in the transcript and above the editor.
- `/recap` on an empty session shows `Nothing to recap yet — no messages in this session.` instead of staying silent.

## [0.1.0] - 2026-12-10

### Added

- Show a recap of 1 to 3 sentences when you come back to a Pi session after you were away, when the agent ends a turn while you are away, and when you open a session that has history. The recap is saved in the session and shown again without a model request while nothing changes.
- `/recap` writes a recap at once.
- Set the model, prompt, triggers, context window and display options in `~/.pi/agent/session-recap.json`.

[Unreleased]: https://github.com/patrick-lindemann/pi-extensions/commits/main/packages/session-recap
[0.4.0]: https://github.com/patrick-lindemann/pi-extensions/tree/pi-session-recap@0.4.0/packages/session-recap
[0.3.0]: https://github.com/patrick-lindemann/pi-extensions/tree/pi-session-recap@0.3.0/packages/session-recap
[0.2.0]: https://github.com/patrick-lindemann/pi-extensions/tree/pi-session-recap@0.2.0/packages/session-recap
[0.1.0]: https://github.com/patrick-lindemann/pi-extensions/tree/pi-session-recap@0.1.0/packages/session-recap
