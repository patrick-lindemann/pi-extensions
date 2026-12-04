# pi-subagent-tiers

Model tiers for [pi-subagents](https://github.com/tintinweb/pi-subagents). A subagent asks for a tier such as `fast`, `balanced` or `strong`. The extension picks the model and effort for that tier from the provider of the orchestrator, the model you chat with.

Each tier is a Pi virtual model named `tier/<name>`. Pi sends each request of the subagent to the model that the tier names. The transcript, cost and context limits use that model.

## Configure

Create `~/.pi/agent/subagent-tiers.json`:

```json
{
  "tiers": ["fast", "balanced", "strong"],
  "defaultTier": "balanced",
  "providers": {
    "claude-code": {
      "fast": { "model": "claude-code/claude-haiku-5-5", "effort": "low" },
      "balanced": { "model": "opencode-go/glm-5.4", "effort": "high" },
      "strong": { "model": "claude-code/claude-opus-5-5", "effort": "high" }
    },
    "default": {
      "fast": { "model": "opencode-go/glm-5.3-flash", "effort": "low" },
      "balanced": { "model": "opencode-go/glm-5.3" },
      "strong": { "model": "opencode-go/glm-5.4", "effort": "high" }
    }
  }
}
```

- `tiers` lists the tier names. It is optional and defaults to `fast`, `balanced` and `strong`.
- `defaultTier` is the tier for an `Agent` call that names no model and no tier. Without it, such a subagent runs on the orchestrator's model.
- `providers` has one table for each orchestrator provider. The `default` table applies when the orchestrator's provider has no table or its table leaves out the tier.
- `model` is `<provider>/<model id>`. It can name any provider, so an Opus orchestrator can send `balanced` to GLM.
- `effort` is `off`, `minimal`, `low`, `medium`, `high`, `xhigh` or `max`. It is optional. Without it, the subagent uses the thinking level it was started with, else Pi's default. Pi moves an effort that a model does not offer to the nearest level it offers.

Run `/reload` after you change the file. Pi shows an error at session start for an invalid entry and for a model that is not in the catalog.

## Choose a tier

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

## Limits

- The agent file's `tier:` and `defaultTier` apply to calls of the `Agent` tool only. A workflow `agent()` call without a model runs on the orchestrator's model, also when it names an agent type.
- The extension reads `tier:` from the agent folders `~/.pi/agent/agents/`, `.agents/agents/` and `.pi/agents/`. It does not read agents from Pi packages.
- Each subagent request uses the provider of the orchestrator's current model. If you change the model while subagents run, their next new turn uses the new table. Tool follow-ups and retries stay on the model that answered last.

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
