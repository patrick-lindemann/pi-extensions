# Choose a model for each Pi subagent

Suppose you want a small model to trace a request through the code and a stronger one to check your fix. Give the agents roles once. When you change providers, edit the model choices in one place.

```sh
pi install npm:@tintinweb/pi-subagents
pi install npm:@patrick-lindemann/pi-model-aliases
pi --list-models
```

Skip the first command if you already use [pi-subagents](https://github.com/tintinweb/pi-subagents). Check the provider and model IDs in `pi --list-models` before copying the example. A provider ID selects the account that receives the request.

## Set the two targets

Save [model-aliases.json](model-aliases.json) as `~/.pi/agent/model-aliases.json`, or merge it with your existing settings. Replace any models you don't have access to. The example uses these mappings:

| Preset | `fast` | `strong` |
| --- | --- | --- |
| `daily` (default) | Claude Haiku | Claude Sonnet |
| `review` | Inherits Haiku from `daily` | GPT via Codex, high thinking |

If you use only one provider, keep `daily` and omit `review`. If you want Pi to pick a preset based on the parent session, add a provider ID to `providerPresets`, for example `"openai-codex": "review"` alongside `"default": "daily"`.

## Assign an alias to each agent

Copy [trace-order.md](agents/trace-order.md) and [review-retry.md](agents/review-retry.md) into `.pi/agents/` in a trusted project. For agents you use everywhere, put the files in `~/.pi/agent/agents/` instead.

The difference is one line in the frontmatter:

```yaml
name: trace-order
alias: fast
```

```yaml
name: review-retry
alias: strong
```

If you're converting an existing agent, remove its `model:` pin first. A pinned model takes precedence over an alias.

## Check the mapping before sending work

Run `/reload`, then `/model-aliases`. You should see `daily` and both targets. Check `/model-aliases explain review-retry` to see which agent file and alias Pi selected. Try `/model-aliases use review` and check that only `strong` changes. `/model-aliases use auto` returns to provider selection. Pi remembers an explicit preset when you resume the session.

![Switching to the review preset changes strong to Codex and leaves fast on Haiku.](../packages/model-aliases/docs/demo.gif)

In a project that processes orders, try this request:

> Ask trace-order to find where a retry can send a second receipt. Have review-retry check whether two simultaneous requests can both pass the guard.

The `alias:` field supplies a default for the `Agent` tool. If the caller explicitly requests a model, that choice wins over `alias:`. In a workflow, pass `model: "alias/fast"` or `model: "alias/strong"` to `agent()` yourself. If you use **Scope models**, include both aliases in `enabledModels`.

For full precedence and fallback rules, see [pi-model-aliases](../packages/model-aliases#subagents).
