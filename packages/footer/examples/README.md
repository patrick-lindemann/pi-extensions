# Five layouts for Pi's status line

![Five Pi footer layouts comparing branch and context, subscription limits, session title, API cost and model routing](layouts.png)

Install [pi-footer](..), choose a JSON file below and save it as `~/.pi/agent/footer.json`. Back up any existing layout first. Only one extension can replace the footer, so disable other footer replacements before you run `/reload`.

```sh
pi install npm:@patrick-lindemann/pi-footer
```

| Layout | When to use it |
| --- | --- |
| [Compact](compact.json) | In a split terminal, the branch drops out first, then the directory. The model and context stay visible. Plan mode and quota come before other statuses. |
| [Subscription limits](limits.json) | Put the quota and reset countdown on their own line with context usage. Requires [pi-usage](../../usage) for quota data. |
| [Session title](session.json) | Keep the task visible when several terminals have the same working directory. Use `/name` or [automatic titles](../../session-recap/examples/sessions.md). |
| [API cost and cache hits](cost.json) | Compare the latest reply's cache hit rate with session totals for tokens and cost. Items appear once Pi has usage data. |
| [Model routing](routing.json) | Show which model answered a [virtual model alias](../../model-aliases/examples/subagents.md). The route appears after a successful reply. |

Each layout leaves room for messages from other extensions with `status:*`. Pi skips empty lines. To change the layout, edit `lines`: each row contains columns, and each column lists the items that sit together. See [item names and formatting](..#items).

## Subscription limits

To check a subscription without changing the layout, use [pi-usage](../../usage) on its own. Try it for one session first:

```sh
pi -e npm:@patrick-lindemann/pi-usage
```

Run `/usage`. Press Tab to switch providers, `r` to refresh or Esc to close. The numbers below are examples.

![The Codex tab shows five-hour and weekly limits. Other tabs include Claude, Antigravity, OpenCode Go and GitHub Copilot.](../../usage/examples/limits.png)

To keep it, run `pi install npm:@patrick-lindemann/pi-usage`. Merge the provider settings from [usage.json](../../usage/examples/usage.json) into `~/.pi/agent/usage.json`. This shows both five-hour and weekly limits for Codex, Claude Code, Gemini via Antigravity and OpenCode Go.

OpenCode Go also reports a monthly limit. To show it in the footer, add `"monthly"` to the `opencode-go` windows list. GitHub Copilot uses monthly quotas and keeps its own defaults.

For the two-line layout below, also install `pi-footer` and use [limits.json](limits.json) as `footer.json`. Run `/reload`.

![The active provider's quota appears under the branch. Context usage sits on the right.](limits.png)

`38%/5h ↺2h23m` means you've used 38% of your five-hour allowance and it resets in 2 hours and 23 minutes. `W` is the weekly window. The percentage on the right is how much of the model's context the conversation occupies.

### Why is the quota missing?

1. Open `/usage` with the relevant model active. For Claude, `anthropic` reads Pi's OAuth login and `claude-code` reads Claude Code's stored login. For Codex, use `openai-codex`. For Google AI Ultra, use `/login google-ai-ultra` in Pi 1.10.0 or later. For Gemini via Antigravity, check that `agy --print /usage` works and you're using an Antigravity provider. OpenCode Go needs a Go plan key. See [providers and credentials](../../usage#supported-providers).
2. If the panel has data but the footer doesn't, check that `display.status` is on and your layout includes `status:pi-usage.quota` or `status:*`.
3. If you used `@patrick-lindemann/pi-usage-footer`, [remove the old extension](../../usage#migrating-from-pi-usage-footer) to avoid duplicate status entries.
