# Changelog

## [Unreleased]

## [0.5.0] - 2026-12-14

### Added

- `/model-aliases explain <agent>` shows the configured route. Pi warns when a model pin overrides an agent alias.
- Local `pi-subagents` runs can use `model: alias/strong` and inherit the parent's preset. The setup guide covers both subagent packages and a separate Advisor Flow example.

### Changed

- Corrected the description of missing targets when `onMissingAlias` is `"error"`.
- Changed the license from MIT to GPL-3.0-or-later.

## [0.4.1] - 2026-12-11

### Fixed

- Applied `.pi/model-aliases.json` overrides and project agent files only in trusted sessions instead of reading project config at load time.
- Preserved the physical provider anchor when selecting `alias/<name>` directly, and used Pi's `defaultProvider` setting (then `providerPresets.default`) on fresh `--model alias/<name>` startups.
- Routed `direct` requests (such as summarization and extension calls) fresh from the active preset instead of reusing the previous assistant model. Keep the previous model only for continuations and retries.
- Required Pi 1.0.0 or later as a peer dependency, so project config is never read on a host without project trust.
- Documented that aliases listed only in `.pi/model-aliases.json` are not available to `pi --model`.

## [0.4.0] - 2026-12-10

### Added

- `/model-aliases list` lists all configured presets and their alias targets.

### Changed

- **Breaking:** Renamed `/aliases` to `/model-aliases` with explicit subcommands: `show` (default), `list`, and `use <preset|auto>`.

## [0.3.0] - 2026-12-10

### Added

- Support project-local `.pi/model-aliases.json` overrides, alias descriptions (`{ "name", "description" }`), `prompt` (`true`/`false`/template), `onMissingAlias` (`"session"` | `"error"`), `checkCatalogOnStart`, and unknown-key warnings.

## [0.2.0] - 2026-12-10

### Changed

- The package is renamed from `@patrick-lindemann/pi-subagent-tiers` to `@patrick-lindemann/pi-model-aliases`. Remove the old package and install the new one. Aliases work for any model setting, not only for subagents.
- Tiers are now aliases. Each change below has no fallback to the old name:
  - The models are named `alias/<name>`. They were named `tier/<name>`.
  - The configuration file is `~/.pi/agent/model-aliases.json`. It was `subagent-tiers.json`.
  - The keys `tiers` and `defaultTier` are now `aliases` and `defaultAlias`.
  - Agent files set `alias:` in their frontmatter. They set `tier:`.
  - The `/tiers` command is now `/aliases`.
- A session drops the preset that `/tiers` applied in it. Apply it again with `/aliases <preset>`.
- When no preset sets an alias, the warning names the session's model. It named the orchestrator's model.

## [0.1.1] - 2026-12-07

### Changed

- The npm package lists more keywords (`pi`, `pi-extension`, `subagents`, `tiers`, `model-routing`) and links to its repository, issues and author.
- `peerDependencies` accepts any Pi version, as Pi's package docs recommend. The extension still requires Pi 1.8 or later.

## [0.1.0] - 2026-12-04

### Added

- Route subagents through `tier/<name>` virtual models, with a provider, model and effort per tier, set in `~/.pi/agent/subagent-tiers.json`.
- Give `Agent` calls without a model the agent file's `tier:` or the configured `defaultTier`, and warn at session start about a `tier:` that is not one of the tiers.
- Define named presets of tier models, with `extends` to build on another preset, and map each orchestrator provider to a default preset in `providerPresets`.
- Take a tier that a preset leaves out from its parents, then from the `default` preset, else run the subagent on the orchestrator's model and warn about it.
- Apply a preset to a session with `/tiers <preset>`, return to the provider default with `/tiers auto`, and show the tiers in effect with `/tiers`.
- Tell the orchestrator in its system prompt which tiers exist and which model each uses, so that it picks a tier for `Agent` and workflow `agent()` calls.

[Unreleased]: https://github.com/patrick-lindemann/pi-extensions/commits/main/packages/model-aliases
[0.5.0]: https://github.com/patrick-lindemann/pi-extensions/tree/pi-model-aliases@0.5.0/packages/model-aliases
[0.4.1]: https://github.com/patrick-lindemann/pi-extensions/tree/pi-model-aliases@0.4.1/packages/model-aliases
[0.4.0]: https://github.com/patrick-lindemann/pi-extensions/tree/pi-model-aliases@0.4.0/packages/model-aliases
[0.3.0]: https://github.com/patrick-lindemann/pi-extensions/tree/pi-model-aliases@0.3.0/packages/model-aliases
[0.2.0]: https://github.com/patrick-lindemann/pi-extensions/tree/pi-model-aliases@0.2.0/packages/model-aliases
[0.1.1]: https://github.com/patrick-lindemann/pi-subagent-tiers/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/patrick-lindemann/pi-subagent-tiers/releases/tag/v0.1.0
