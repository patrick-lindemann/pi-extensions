# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.3.0] - 2026-12-14

### Added

- Show model display names, a compact context percentage, or used or remaining context tokens.
- Wrap extension statuses across a limited number of rows with `items["status:*"].maxLines`.

### Changed

- Added five example layouts with previews and a setup guide for subscription limits.
- Changed the license from MIT to GPL-3.0-or-later.

## [0.2.1] - 2026-12-11

### Fixed

- Read the auto-compaction setting only when the layout shows the `auto` item, instead of copying all Pi settings on every redraw.
- Rejected `items.*.decimals` values above `100` with a config warning instead of crashing `toFixed` at render time.
- Skipped scanning session entries and context usage when a layout does not render those items, cached session stats across redraws, and derived virtual model routes from active projected context instead of raw branch history so compacted routes disappear.
- Looked up the virtual model route in the model catalog on each render, so a provider refresh shows at once.
- Required Pi 1.0.0 or later as a peer dependency.

## [0.2.0] - 2026-12-10

### Added

- `contextColors` in `footer.json`: the colors of the context value and `(auto)` by context share, with a threshold for each. The thresholds were fixed at 70% and 90%. `false` colors both items like the other items.
- `excludeStatuses` in `footer.json`: the status entries that `status:*` leaves out.
- The `items` settings `decimals` for `cost`, `cacheHit` and `context`, and `alwaysShow` for `provider`.
- Fixed text in `lines`, with an item that starts with `text:`, for example `"text:│"`.
- A `$schema` key in `footer.json`.

### Changed

- The warning about an invalid `footer.json` starts with `pi-footer: `.

## [0.1.1] - 2026-12-07

### Added

- A screenshot in the README and on the pi.dev package page.

### Changed

- The npm package lists more keywords (`pi`, `pi-extension`, `footer`, `statusline`, `layout`) and links to its repository, issues and author.

## [0.1.0] - 2026-12-04

### Added

- A footer layout in `footer.json`: lines of columns of items, with each part of pi's footer and each extension status entry as an item.
- Per-item formats, colors, separators and priorities, and global separator, gap and color settings.
- Columns spread evenly across the line, so a line can have any number of columns.
- Without a configuration, the footer matches pi's own footer.

[Unreleased]: https://github.com/patrick-lindemann/pi-extensions/commits/main/packages/footer
[0.3.0]: https://github.com/patrick-lindemann/pi-extensions/tree/pi-footer@0.3.0/packages/footer
[0.2.1]: https://github.com/patrick-lindemann/pi-extensions/tree/pi-footer@0.2.1/packages/footer
[0.2.0]: https://github.com/patrick-lindemann/pi-extensions/tree/pi-footer@0.2.0/packages/footer
[0.1.1]: https://github.com/patrick-lindemann/pi-footer/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/patrick-lindemann/pi-footer/commits/v0.1.0
