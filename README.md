# pi-subagent-tiers

Model tiers for [pi-subagents](https://github.com/tintinweb/pi-subagents). A subagent asks for a tier such as `fast`, `balanced` or `strong`. A preset sets the model and effort of each tier. The `/tiers` command applies a preset to the session, and each orchestrator provider has a default preset.

Each tier is a Pi virtual model named `tier/<name>`. Pi sends each request of the subagent to the model that the tier names. The transcript, cost and context limits use that model.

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
    "claude-glm": {
      "extends": "claude",
      "balanced": { "model": "opencode-go/glm-5.4", "effort": "high" }
    },
    "glm": {
      "fast": { "model": "opencode-go/glm-5.3-flash", "effort": "low" },
      "balanced": { "model": "opencode-go/glm-5.3" },
      "strong": { "model": "opencode-go/glm-5.4", "effort": "high" }
    }
  },
  "providerPresets": {
    "claude-code": "claude",
    "default": "glm"
  }
}
```

- `tiers` lists the tier names. It is optional and defaults to `fast`, `balanced` and `strong`.
- `defaultTier` is the tier for an `Agent` call that names no model and no tier. Without it, such a subagent runs on the orchestrator's model.
- `presets` maps a unique preset ID to a model for each tier. A preset can name any provider for each tier, so an Opus orchestrator can send `balanced` to GLM.
- `extends` copies the tiers of another preset first.
- `model` is `<provider>/<model id>`.
- `effort` is `off`, `minimal`, `low`, `medium`, `high`, `xhigh` or `max`. It is optional. Without it, the subagent uses the thinking level it was started with, else Pi's default. Pi moves an effort that a model does not offer to the nearest level it offers.
- `providerPresets` maps an orchestrator provider to its default preset. The key `default` applies to providers that are not in the list.

Run `/reload` after you change the file. Pi shows an error at session start for an invalid entry, and a warning for a preset without a model for a tier and for a model that is not in the catalog.

## Apply a preset

- `/tiers <preset>` applies a preset to the current session. It stays when you change the model with `/model`.
- `/tiers auto` goes back to the default preset of the orchestrator's provider.
- `/tiers` shows the preset in effect and the model and effort of each tier.

The session file stores the applied preset, so it stays after `/reload`, when you resume the session and in a fork.

## Choose a tier

The extension adds a short note to the orchestrator's system prompt. It lists the tiers with the model and effort of the preset in effect, and tells the orchestrator to pass `model: "tier/<name>"`. Subagents do not get the note. When the preset changes, Pi updates only this part of the prompt.

From highest to lowest priority:

1. The `Agent` call or a workflow `agent()` call names the tier as its model: `model: "tier/strong"`. A concrete model such as `opencode-go/glm-5.4` also works and skips the tiers.
2. The agent file sets `tier:` in its frontmatter:

   ```markdown
   ---
   name: reviewer-strong
   tier: strong
   ---
   ```

3. `defaultTier`.

A `model:` line in an agent file has priority over the call in pi-subagents, so the extension leaves such an agent alone. Use `tier:` instead of `model: tier/<name>` when the orchestrator must be able to choose another tier.

## Model scope

pi-subagents can limit subagent models to Pi's `enabledModels` (`/agents → Settings → Scope models`). If you turn that on, add the tier models to `enabledModels` in `~/.pi/agent/settings.json`, for example `"tier/fast"`. Otherwise a call with `model: "tier/fast"` fails.

## Limits

- The agent file's `tier:` and `defaultTier` apply to calls of the `Agent` tool only. A workflow `agent()` call without a model runs on the orchestrator's model, also when it names an agent type. The system prompt note asks the orchestrator to set a tier in workflows too.
- pi-subagents does not read `tier:`, so `/agents` shows these agents as running on the parent's model.
- The extension reads `tier:` from the agent folders `~/.pi/agent/agents/`, `.agents/agents/` and `.pi/agents/`. It does not read agents from Pi packages.
- A subagent picks its model when a new turn starts. If you apply a preset or change the model while subagents run, their next turn uses the new preset. Tool follow-ups and retries stay on the model that answered last.

## Install

Requires Pi 1.8 or later and pi-subagents. The package is not on npm yet. Clone the repository and add its path to `extensions` in `~/.pi/agent/settings.json`:

```json
{
  "extensions": ["/path/to/pi-subagent-tiers"]
}
```

## Develop

```sh
npm install
npm run check
npm test
```

Use `npm run format` to apply Biome fixes.
