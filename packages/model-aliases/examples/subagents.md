# Choose a model for each Pi subagent

Use a small model to trace a request and a stronger one to check your fix. You can change the reviewer later without editing the agent files.

```sh
pi install npm:@patrick-lindemann/pi-model-aliases
pi --list-models
```

## Set the two targets

Save [model-aliases.json](model-aliases.json) as `~/.pi/agent/model-aliases.json`, or merge it with your existing settings. Replace the provider and model IDs with ones you can use. The provider determines which account gets the request.

| Preset | `fast` | `strong` |
| --- | --- | --- |
| `daily` (default) | Claude Haiku | Claude Sonnet |
| `review` | Inherits Haiku from `daily` | GPT via Codex, high thinking |

Run `/reload`, then `/model-aliases`. Try `/model-aliases use review` and check that only `strong` changes. `/model-aliases use auto` returns to provider selection. Pi remembers an explicit preset when you resume the session.

![Switching to the review preset changes strong to Codex and leaves fast on Haiku.](../docs/demo.gif)

Choose the section for your subagent package. You only need one.

## pi-subagents

If you use `/run` or the `subagent` tool from [pi-subagents](https://pi.dev/packages/pi-subagents), set `model: alias/strong`. The `alias:` field gives the agent another name.

```sh
pi install npm:pi-subagents
```

Foreground agents start with a separate model registry. Merge this into `~/.pi/agent/settings.json` so they can look up aliases. The path assumes a personal npm install. If you installed elsewhere, point it at `src/subagent.ts` inside `pi-model-aliases`.

```json
{
  "subagents": {
    "defaultSubagentOnlyExtensions": [
      "~/.pi/agent/npm/node_modules/@patrick-lindemann/pi-model-aliases/src/subagent.ts"
    ]
  }
}
```

If an agent already sets `subagentOnlyExtensions`, add the path to its own list. Keep alias names in the global `model-aliases.json`: background runners choose the model before loading trusted project overrides. Local Pi children take the parent's preset at launch. A detached runner reads the targets from its own configuration.

Restart Pi and try the built-in agents:

```text
/run scout[model=alias/fast] Trace an order from the handler to the receipt sender.
/model-aliases use review
/run reviewer[model=alias/strong] Can two retries send two receipts for one order?
```

For a regular reviewer, copy [review-retry.md](agents/review-retry.md) to `~/.pi/agent/agents/` and **replace** `alias: strong` with `model: alias/strong`. Run `/reload`, then `/run review-retry Check concurrent requests`. A per-run model takes precedence over the file. `defaultAlias` doesn't apply here.

The [delegation shortcuts](../../command-aliases/examples/shortcuts.md#delegate-a-task) let you type `/audit` instead of the full `/run` command.

## @tintinweb/pi-subagents

If you use the `Agent` tool from [@tintinweb/pi-subagents](https://pi.dev/packages/@tintinweb/pi-subagents), use `alias: fast` or `alias: strong` in the agent file.

```sh
pi install npm:@tintinweb/pi-subagents
```

Copy [trace-order.md](agents/trace-order.md) and [review-retry.md](agents/review-retry.md) into `.pi/agents/` in a trusted project, or `~/.pi/agent/agents/` for all projects. Remove any `model:` pin if you're adapting an existing agent. A pinned model takes precedence over `alias:`.

Run `/reload`, then `/model-aliases explain review-retry` to check the file and target. In a project that processes orders, try this request:

> Ask trace-order to find where a retry can send a second receipt. Have review-retry check whether two simultaneous requests can both pass the guard.

An explicit model in the `Agent` call overrides `alias:`. In a workflow, pass `model: "alias/fast"` or `model: "alias/strong"` to `agent()` yourself. If you use **Scope models**, include both aliases in `enabledModels`.
