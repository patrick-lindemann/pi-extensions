# pi-model-aliases

Model aliases for Pi that resolve to a different model for each provider. An alias such as `fast`, `balanced` or `strong` is a Pi model named `alias/<name>`. A preset maps each alias to a model and an effort level, and the provider of the session's model selects the preset. Cost, context limits and the transcript show the real model that answered.

Use an alias wherever Pi or an extension takes a model:

- [pi-subagents](https://github.com/tintinweb/pi-subagents): subagents get an alias from the call, their agent file or `defaultAlias`. See [Subagents](#subagents).
- Extensions that make their own model calls, such as a session namer or a recap, when they accept `alias/<name>` as a model. See [Other extensions](#other-extensions).
- `--model alias/<name>` and `/model`.

## Install

Requires Pi 1.8 or later. [pi-subagents](https://github.com/tintinweb/pi-subagents) is optional.

```sh
pi install npm:@patrick-lindemann/pi-model-aliases
```

## Quick start

Create `~/.pi/agent/model-aliases.json`, then run `/reload`. If you set `PI_CODING_AGENT_DIR`, the file goes in that directory.

```json
{
  "defaultAlias": "balanced",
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

With this file, a Claude session uses the `claude` preset and every other provider uses `glm`. `/aliases claude-glm` keeps Claude for `fast` and `strong` but sends `balanced` to GLM.

## Configuration

`~/.pi/agent/model-aliases.json` holds the global configuration. An optional `.pi/model-aliases.json` in a project merges over it (top-level keys override; `presets` and `providerPresets` merge by key).

- `aliases` lists the alias names (default `["fast", "balanced", "strong"]`). Each item is a name string or `{ "name": "fast", "description": "quick lookups" }`. Descriptions appear in the orchestrator's system prompt note.
- `defaultAlias` is the alias for a subagent whose call names no model and whose agent file sets no alias. It is optional and applies to subagents only.
- `prompt` controls the orchestrator's system prompt note: `true` (default), `false` to disable, or a custom template string supporting `{aliases}` and `{defaultAlias}`.
- `onMissingAlias` is `"session"` (default, fall back to the session's model with a warning) or `"error"` (throw when no preset sets the alias).
- `checkCatalogOnStart` (`true` by default) refreshes configured providers at session start and warns about models not in the catalog.
- `presets` maps each preset ID to a target per alias: `{ "provider": "<provider>", "model": "<model id>", "effort": "<level>" }`. Use the provider and model ID that `pi --list-models` shows. The aliases of one preset can use different providers. `extends` copies another preset's aliases first.
- `effort` is optional: `off`, `minimal`, `low`, `medium`, `high`, `xhigh` or `max`. Without it, the request keeps the thinking level it asked for. If a model does not offer the level, Pi uses the nearest one it offers.
- `providerPresets` maps the provider of the session's model to a preset ID. The key `default` covers all other providers.

A preset does not have to set every alias. For an alias it leaves out, Pi uses the preset's parents (`extends`), then the `default` preset. If none of them sets the alias, the request runs on the session's model. Pi shows a warning at session start and each time a request uses that alias.

At session start, Pi shows an error for each invalid entry. It warns about a model that is not in the model catalog. The old `providers` key is no longer read, and the error says where to move it. Run `/reload` after each change.

## Presets and `/aliases`

- `/aliases <preset>` applies a preset to the current session. `/aliases auto` goes back to the provider's default preset.
- `/aliases` alone shows the preset in effect and the model and effort of each alias. Preset names autocomplete.
- The session file stores the applied preset, so it stays after `/model`, `/reload`, resume and fork.
- Each new user turn takes its model from the preset in effect at that moment. Tool follow-ups and retries stay on the model that answered last, which keeps the prompt cache valid.

## Subagents

The orchestrator's system prompt gets a short note that lists the aliases and their current models, so the orchestrator can pick an alias on its own. Subagents do not get the note.

A subagent's alias comes from the first of these that applies:

1. The call passes `model: "alias/<name>"` to the `Agent` tool or to a workflow `agent()`. A concrete model such as `opencode-go/glm-5.4` skips the aliases.
2. The agent file sets `alias:` in its frontmatter:

   ```markdown
   ---
   name: reviewer
   alias: strong
   ---
   ```

3. `defaultAlias`.

An agent file with `model:` keeps that model, because pi-subagents ranks it above the call. If `alias:` names an alias that does not exist, Pi shows an error at session start that names the agent file, and the agent uses `defaultAlias`. If no preset applies, because the provider has no mapping and there is no `default`, calls stay unchanged and run on the orchestrator's model. A call that names an alias then also runs on the orchestrator's model, with a warning.

## Other extensions

An extension can use an alias when it looks up the model in Pi's model registry and sends the request with `ctx.modelRegistry.streamSimple()` or `completeSimple()`. Pi resolves the alias for these calls. It does not resolve an alias for `complete()` or `stream()`, or for requests sent with `@earendil-works/pi-ai` directly. Such an extension falls back to the session's model or makes no request.

For example, [pi-session-name](https://www.npmjs.com/package/@patrick-lindemann/pi-session-name) and [pi-session-recap](https://www.npmjs.com/package/@patrick-lindemann/pi-session-recap) accept `"model": "alias/fast"` in their config files. Check each extension's documentation for its setting.

## Limits

- Steps 2 and 3 apply to `Agent` tool calls only, not to workflow `agent()` calls.
- Agent files are read only from `~/.pi/agent/agents/`, `.agents/agents/` and `.pi/agents/`, not from Pi packages.
- The `/agents` menu of pi-subagents does not show `alias:`.
- If the "Scope models" setting of pi-subagents is on, add the `alias/<name>` models to `enabledModels` in Pi's `settings.json`.

## Develop

See [CONTRIBUTING.md](https://github.com/patrick-lindemann/pi-extensions/blob/main/CONTRIBUTING.md) in the repository root.
