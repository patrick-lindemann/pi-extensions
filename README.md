# pi-subagent-tiers

Model tiers for [pi-subagents](https://github.com/tintinweb/pi-subagents). A subagent asks for a tier such as `fast`, `balanced` or `strong`, and a preset sets the model and effort of each tier. Each tier is a model named `tier/<name>`.

## Configure

Create `~/.pi/agent/subagent-tiers.json`:

```json
{
  "tiers": ["fast", "balanced", "strong"],
  "defaultTier": "balanced",
  "presets": {
    "claude": {
      "fast": { "model": "claude-code/claude-haiku-5-5", "effort": "low" },
      "balanced": { "model": "claude-code/claude-sonnet-5-5" },
      "strong": { "model": "claude-code/claude-opus-5-5", "effort": "high" }
    },
    "claude-glm": { "extends": "claude", "balanced": { "model": "opencode-go/glm-5.4" } },
    "glm": { "...": "..." }
  },
  "providerPresets": { "claude-code": "claude", "default": "glm" }
}
```

- `tiers` is optional and defaults to `fast`, `balanced` and `strong`.
- `defaultTier` is the tier of a subagent that names no model and has no `tier:` in its agent file.
- A preset sets a `model` for each tier, of any provider, and an optional `effort` from `off` to `max`. Without `effort`, the subagent's own thinking level applies. `extends` copies another preset first.
- `providerPresets` gives each orchestrator provider a default preset. `default` applies to the other providers.

Run `/reload` after a change. Pi shows errors in the file at session start.

## Apply a preset

`/tiers <preset>` applies a preset to the session until `/tiers auto`, also after `/model`, `/reload` and resume. `/tiers` shows the tiers in effect.

## Choose a tier

1. The orchestrator passes `model: "tier/strong"` to `Agent` or to a workflow `agent()`. A note in its system prompt lists the tiers.
2. Else the agent file's `tier: strong`. Pi warns at session start about a tier that does not exist and uses `defaultTier`.
3. Else `defaultTier`.

An agent file with `model:` keeps that model.

## Limits

- Steps 2 and 3 apply to `Agent` calls only, not to workflow `agent()` calls.
- Agent files are read from `~/.pi/agent/agents/`, `.agents/agents/` and `.pi/agents/`, not from Pi packages.
- If pi-subagents limits subagents to `enabledModels`, add the `tier/<name>` models there.

## Install

Requires Pi 1.8 or later and pi-subagents. Clone the repository and add its path to `extensions` in `~/.pi/agent/settings.json`.

## Develop

```sh
npm install
npm run check
npm test
```
