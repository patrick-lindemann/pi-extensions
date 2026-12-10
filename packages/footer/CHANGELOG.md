# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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
[0.1.1]: https://github.com/patrick-lindemann/pi-footer/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/patrick-lindemann/pi-footer/commits/v0.1.0
