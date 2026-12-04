# Changelog

## [Unreleased]

### Added

- Route subagents through `tier/<name>` virtual models, with a model and effort per tier, set in `~/.pi/agent/subagent-tiers.json`.
- Give `Agent` calls without a model the agent file's `tier:` or the configured `defaultTier`, and warn at session start about a `tier:` that is not one of the tiers.
- Define named presets of tier models, with `extends` to build on another preset, and map each orchestrator provider to a default preset in `providerPresets`.
- Apply a preset to a session with `/tiers <preset>`, return to the provider default with `/tiers auto`, and show the tiers in effect with `/tiers`.
- Tell the orchestrator in its system prompt which tiers exist and which model each uses, so that it picks a tier for `Agent` and workflow `agent()` calls.
