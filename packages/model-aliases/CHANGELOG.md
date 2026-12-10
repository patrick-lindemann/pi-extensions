# Changelog

## [Unreleased]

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

[Unreleased]: https://github.com/patrick-lindemann/pi-subagent-tiers/compare/v0.1.1...HEAD
[0.1.1]: https://github.com/patrick-lindemann/pi-subagent-tiers/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/patrick-lindemann/pi-subagent-tiers/releases/tag/v0.1.0
