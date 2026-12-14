# Changelog

## [Unreleased]

## [0.2.3] - 2026-12-14

### Changed

- Clear Pi's “Navigated to selected point” notice when an interrupted prompt returns to the editor.

## [0.2.2] - 2026-12-14

### Changed

- Added a demo showing how to restore a prompt with Esc and edit it before resending. The extension's behavior is unchanged.
- Changed the license from MIT to GPL-3.0-or-later.

## [0.2.1] - 2026-12-11

### Changed

- Required Pi 1.2.0 or later as a peer dependency.

## [0.2.0] - 2026-12-10

### Added

- Configure `rewindOnError` and `allowAfterPartialText` in `~/.pi/agent/abort-edit.json`.

## [0.1.3] - 2026-12-09

### Changed

- The README no longer mentions `pi-abort-recall` in the install steps.

## [0.1.2] - 2026-12-07

### Changed

- The npm package lists more keywords (`pi`, `pi-extension`, `abort`, `recall`, `prompt`) and links to its repository, issues and author.
- `peerDependencies` accepts any Pi version, as Pi's package docs recommend. The extension still requires Pi 1.6 or later.

## [0.1.1] - 2026-11-23

### Changed

- Publish and install the package as `@patrick-lindemann/pi-abort-edit`.

### Added

- Recall early-aborted prompts in the editor and remove the interrupted turn from the active chat.

[Unreleased]: https://github.com/patrick-lindemann/pi-extensions/commits/main/packages/abort-edit
[0.2.3]: https://github.com/patrick-lindemann/pi-extensions/tree/pi-abort-edit@0.2.3/packages/abort-edit
[0.2.2]: https://github.com/patrick-lindemann/pi-extensions/tree/pi-abort-edit@0.2.2/packages/abort-edit
[0.2.1]: https://github.com/patrick-lindemann/pi-extensions/tree/pi-abort-edit@0.2.1/packages/abort-edit
[0.2.0]: https://github.com/patrick-lindemann/pi-extensions/tree/pi-abort-edit@0.2.0/packages/abort-edit
[0.1.3]: https://github.com/patrick-lindemann/pi-abort-edit/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/patrick-lindemann/pi-abort-edit/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/patrick-lindemann/pi-abort-edit/releases/tag/v0.1.1
