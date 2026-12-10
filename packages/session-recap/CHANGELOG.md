# Changelog

## [Unreleased]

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
[0.2.0]: https://github.com/patrick-lindemann/pi-extensions/tree/pi-session-recap@0.2.0/packages/session-recap
[0.1.0]: https://github.com/patrick-lindemann/pi-extensions/tree/pi-session-recap@0.1.0/packages/session-recap
