# pi-model-aliases

[![npm](https://img.shields.io/npm/v/%40patrick-lindemann%2Fpi-model-aliases)](https://www.npmjs.com/package/@patrick-lindemann/pi-model-aliases)
[![Pi](https://img.shields.io/badge/pi-1.8%2B-blue)](https://pi.dev)
[![License](https://img.shields.io/npm/l/%40patrick-lindemann%2Fpi-model-aliases)](https://github.com/patrick-lindemann/pi-extensions/blob/main/LICENSE)
[![CI](https://github.com/patrick-lindemann/pi-extensions/actions/workflows/ci.yml/badge.svg)](https://github.com/patrick-lindemann/pi-extensions/actions/workflows/ci.yml)

Define provider-aware model aliases (`alias/fast`, `alias/balanced`, `alias/strong`, or your own names) in [Pi](https://pi.dev). Presets map each alias to a real model and optional thinking effort, and Pi picks the preset from the active session's provider. Cost, context limits, and transcripts show the real model that answered.

## Features

- Registers each alias as a virtual Pi model (`alias/<name>`) that works with `/model`, `--model`, subagents, and extensions.
- Maps each session provider to a preset through `providerPresets`, with preset inheritance (`extends`) and mixed providers inside one preset.
- Adds `/model-aliases` to inspect active mappings, list presets, switch presets for the current session, or return to automatic selection (`/model-aliases use auto`).
- Integrates with [pi-subagents](https://github.com/tintinweb/pi-subagents) through call parameters, agent frontmatter (`alias:`), `defaultAlias`, and an optional system prompt note.
- Merges project-level `.pi/model-aliases.json` overrides over global `~/.pi/agent/model-aliases.json` settings in trusted projects.
- Checks configured targets against the model catalog at startup and keeps tool follow-ups and retries on the same model so prompt caches and thinking signatures stay valid.

## Usage

Use `alias/<name>` anywhere Pi or a compatible extension accepts a model, including `--model alias/balanced` and `/model`.

Run `/model-aliases` to see the active preset and the resolved model and effort for each alias. Use subcommands to list presets, override the provider default for the current session, or return to automatic selection:

| Command | Effect |
| --- | --- |
| `/model-aliases` or `/model-aliases show` | Show the preset in effect and each alias target |
| `/model-aliases list` | List all configured presets and their alias targets |
| `/model-aliases use <preset>` | Apply `<preset>` for this session (autocompletes preset names) |
| `/model-aliases use auto` | Clear the session override and use `providerPresets` again |

Pi saves the applied preset in the session file, so it persists across `/model`, `/reload`, resume, and fork.

Each new user turn and each direct request (such as summarization or extension calls) resolves its alias from the preset in effect at that moment. Tool follow-ups and retries stay on the model that answered last, so prompt caches and thinking signatures stay valid.

When you select `alias/<name>` directly with `/model`, preset selection keeps the previous physical provider as its anchor. When you start a fresh session with `--model alias/<name>`, preset selection uses `defaultProvider` from Pi's settings (when it is a physical provider), else `providerPresets.default`, unless you apply a preset with `/model-aliases use <preset>`.

## Subagents

The orchestrator's system prompt receives a short note listing the active aliases, their current targets, and any configured descriptions so it can pick an alias on its own. Subagents do not receive this note.

For an `Agent` tool call, the subagent's alias comes from the first rule that matches:

1. The call passes `model: "alias/<name>"` to `Agent` or a workflow `agent()`. Passing a concrete model such as `opencode-go/glm-5.4` bypasses aliases.
2. The agent file sets `alias:` in its frontmatter:

   ```markdown
   ---
   name: reviewer
   alias: strong
   ---
   ```

3. The `defaultAlias` setting.

If an agent file sets `model:`, that model stays because `pi-subagents` ranks it above the tool call. If `alias:` names an unknown alias, Pi warns at session start with the agent file path and falls back to `defaultAlias`. When no preset applies to the session's provider, `Agent` calls run unchanged on the orchestrator's model, and explicit `alias/<name>` calls follow `onMissingAlias`.

## Other extensions

Extensions can use `alias/<name>` when they look up the model in Pi's model registry and send requests through `ctx.modelRegistry.streamSimple()` or `ctx.modelRegistry.completeSimple()`. Pi does not resolve aliases for `complete()`, `stream()`, or direct `@earendil-works/pi-ai` calls; those fall back to the session's model or skip the request.

For example, [pi-session-name](https://www.npmjs.com/package/@patrick-lindemann/pi-session-name) and [pi-session-recap](https://www.npmjs.com/package/@patrick-lindemann/pi-session-recap) accept `"model": "alias/fast"` in their config files.

## Install

Requires Pi 1.8 or later. [pi-subagents](https://github.com/tintinweb/pi-subagents) is optional.

```sh
pi install npm:@patrick-lindemann/pi-model-aliases
```

To try it for one session without other extensions:

```sh
pi --no-extensions -e npm:@patrick-lindemann/pi-model-aliases
```

## Configuration

Create `~/.pi/agent/model-aliases.json` (or `$PI_CODING_AGENT_DIR/model-aliases.json`), then run `/reload`. In trusted projects, an optional `.pi/model-aliases.json` merges over the global file: top-level keys override, `providerPresets` merges by provider, and `presets` merges by preset ID and alias key.

Pi skips invalid entries and unknown keys and warns about them at session start. The old `providers` key is no longer read; Pi warns and points you to `presets` and `providerPresets`.

<details>
<summary>Full config example</summary>

```json
{
  "aliases": [
    { "name": "fast", "description": "quick lookups and summaries" },
    "balanced",
    { "name": "strong", "description": "complex reasoning and reviews" }
  ],
  "defaultAlias": "balanced",
  "prompt": true,
  "onMissingAlias": "session",
  "checkCatalogOnStart": true,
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
  "providerPresets": {
    "claude-code": "claude",
    "default": "glm"
  }
}
```

</details>

### Top-level settings

| Key | Default | Description |
| --- | --- | --- |
| `aliases` | `["fast", "balanced", "strong"]` | List of alias names (`string`) or `{ "name", "description" }` objects. Names use letters, digits, `.`, `-`, and `_`. Descriptions appear in the orchestrator's system prompt note. |
| `defaultAlias` | none | Fallback alias for `Agent` subagent calls with no model and no frontmatter `alias:`. Must be listed in `aliases`. |
| `prompt` | `true` | Controls the orchestrator's system prompt note: `true` for the built-in note, `false` to disable it, or a custom template string using `{aliases}` and `{defaultAlias}`. |
| `onMissingAlias` | `"session"` | Behavior when no preset maps the requested alias: `"session"` falls back to the session's model with a warning; `"error"` throws an error. |
| `checkCatalogOnStart` | `true` | Refreshes configured providers at session start and warns about targets missing from the model catalog. |
| `presets` | `{}` | Map of preset IDs (any valid name except `"auto"`) to alias target tables. |
| `providerPresets` | `{}` | Map of Pi provider IDs to preset IDs. Use `"default"` as the fallback for unmapped providers. |

### Preset entries

Each preset object can inherit from another preset and define targets for any subset of `aliases`. Aliases inside one preset can point to different providers.

| Key | Required | Description |
| --- | --- | --- |
| `extends` | no | Parent preset ID to copy targets from before applying this preset's overrides. |
| `<alias>.provider` | yes | Real Pi provider ID from `pi --list-models` (cannot be `"alias"`). |
| `<alias>.model` | yes | Model ID from `pi --list-models`. |
| `<alias>.effort` | no | Thinking level: `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, or `max`. If omitted, the request keeps its requested thinking level; if unsupported by the model, Pi picks the nearest supported level. |

### Resolution order

When a request uses `alias/<name>`, Pi looks for a target in this order:

1. The active preset (from `/model-aliases use <preset>`, else `providerPresets[<session-provider>]`, else `providerPresets.default`).
2. Parent presets listed via `extends`.
3. The preset named by `providerPresets.default`.

If none of these defines the alias, `onMissingAlias` applies. Pi also warns at session start about presets that leave any alias unmapped.

## Limits

- Agent frontmatter `alias:` and `defaultAlias` apply to `Agent` tool calls only, not to workflow `agent()` calls.
- Pi reads agent files only from `~/.pi/agent/agents/`, `.agents/agents/`, and `.pi/agents/`, not from Pi packages.
- The `/agents` menu of `pi-subagents` does not display `alias:`.
- Aliases that only the project's `.pi/model-aliases.json` lists register at session start, after Pi has chosen the startup model. `pi --model alias/<name>` finds only aliases of the global file. A resumed session whose model was such an alias starts on the physical model that answered last; select the alias again with `/model`. A project `aliases` list that leaves out a global alias removes that alias for the session.
- If the "Scope models" setting in `pi-subagents` is enabled, add the `alias/<name>` models to `enabledModels` in Pi's `settings.json`.

## Develop

See [CONTRIBUTING.md](https://github.com/patrick-lindemann/pi-extensions/blob/main/CONTRIBUTING.md) in the repository root.
