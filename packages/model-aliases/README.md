# pi-subagent-tiers

Model tiers for [pi-subagents](https://github.com/tintinweb/pi-subagents). Without this extension, every subagent runs on the orchestrator's model. With it, a subagent asks for a tier such as `fast`, `balanced` or `strong`, and a preset maps each tier to a model and an effort level. Each tier is a Pi model named `tier/<name>`, so it also appears in `/model`. Cost, context limits and the transcript show the real model that answered.

## Install

Requires Pi 1.8 or later and [pi-subagents](https://github.com/tintinweb/pi-subagents).

```sh
pi install npm:@patrick-lindemann/pi-subagent-tiers
```

## Quick start

Create `~/.pi/agent/subagent-tiers.json`, then run `/reload`. If you set `PI_CODING_AGENT_DIR`, the file goes in that directory.

```json
{
  "defaultTier": "balanced",
  "presets": {
    "claude": {
      "fast": { "provider": "claude-code", "model": "claude-haiku-5-5", "effort": "low" },
      "balanced": { "provider": "claude-code", "model": "claude-sonnet-5-5" },
      "strong": { "provider": "claude-code", "model": "claude-opus-5-5", "effort": "high" }
    },
    "claude-glm": {
      "extends": "claude",
      "balanced": { "provider": "opencode-go", "model": "glm-5.4" }
    },
    "glm": {
      "fast": { "provider": "opencode-go", "model": "glm-5.3-flash", "effort": "low" },
      "balanced": { "provider": "opencode-go", "model": "glm-5.3" },
      "strong": { "provider": "opencode-go", "model": "glm-5.4", "effort": "high" }
    }
  },
  "providerPresets": { "claude-code": "claude", "default": "glm" }
}
```

With this file, a Claude orchestrator uses the `claude` preset and every other provider uses `glm`. `/tiers claude-glm` keeps Claude for `fast` and `strong` but sends `balanced` to GLM.

## Configuration

- `tiers` lists the tier names. It is optional and defaults to `["fast", "balanced", "strong"]`. You can use your own names.
- `defaultTier` is the tier for a subagent whose call names no model and whose agent file sets no tier. It is optional.
- `presets` maps each preset ID to a target per tier: `{ "provider": "<provider>", "model": "<model id>", "effort": "<level>" }`. Use the provider and model ID that `pi --list-models` shows. The tiers of one preset can use different providers. `extends` copies another preset's tiers first.
- `effort` is optional: `off`, `minimal`, `low`, `medium`, `high`, `xhigh` or `max`. Without it, the subagent keeps its own thinking level. If a model does not offer the level, Pi uses the nearest one it offers.
- `providerPresets` maps each orchestrator provider to a preset ID. The key `default` covers all other providers.

A preset does not have to set every tier. For a tier it leaves out, the subagent uses the preset's parents (`extends`), then the `default` preset. If none of them sets the tier, the subagent runs on the orchestrator's model, and Pi shows a warning at session start and each time a subagent uses that tier.

At session start, Pi shows an error for each invalid entry. It warns about a model that is not in the model catalog. The old `providers` key is no longer read, and the error says where to move it. Run `/reload` after each change.

## Presets and `/tiers`

- `/tiers <preset>` applies a preset to the current session. `/tiers auto` goes back to the provider's default preset.
- `/tiers` alone shows the preset in effect and the model and effort of each tier. Preset names autocomplete.
- The session file stores the applied preset, so it stays after `/model`, `/reload`, resume and fork.
- Each new user turn of a subagent takes its model from the preset in effect at that moment. Tool follow-ups and retries stay on the model that answered last, which keeps the prompt cache valid.

## How subagents get a tier

The orchestrator's system prompt gets a short note that lists the tiers and their current models, so the orchestrator can pick a tier on its own. Subagents do not get the note.

A subagent's tier comes from the first of these that applies:

1. The call passes `model: "tier/<name>"` to the `Agent` tool or to a workflow `agent()`. A concrete model such as `opencode-go/glm-5.4` skips the tiers.
2. The agent file sets `tier:` in its frontmatter:

   ```markdown
   ---
   name: reviewer
   tier: strong
   ---
   ```

3. `defaultTier`.

An agent file with `model:` keeps that model, because pi-subagents ranks it above the call. If `tier:` names a tier that does not exist, Pi shows an error at session start that names the agent file, and the agent uses `defaultTier`. If no preset applies, because the provider has no mapping and there is no `default`, calls stay unchanged and run on the orchestrator's model. A call that names a tier then also runs on the orchestrator's model, with a warning.

## Limits

- Steps 2 and 3 apply to `Agent` tool calls only, not to workflow `agent()` calls.
- Agent files are read only from `~/.pi/agent/agents/`, `.agents/agents/` and `.pi/agents/`, not from Pi packages.
- The `/agents` menu of pi-subagents does not show `tier:`.
- If the "Scope models" setting of pi-subagents is on, add the `tier/<name>` models to `enabledModels` in Pi's `settings.json`.

## Develop

```sh
npm install
npm run check
npm test
```

`npm run format` applies Biome fixes.
