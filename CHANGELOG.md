# Changelog

## [Unreleased]

### Added

- Route subagents through `tier/<name>` virtual models, with a model and effort per tier and per orchestrator provider, set in `~/.pi/agent/subagent-tiers.json`.
- Give `Agent` calls without a model the agent file's `tier:` or the configured `defaultTier`.
