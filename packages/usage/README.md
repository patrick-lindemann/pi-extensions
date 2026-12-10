# pi-usage

A [pi](https://github.com/earendil-works/pi-coding-agent) extension that shows
subscription usage in pi's status line — the 5-hour, weekly and monthly quota
windows of coding-plan subscriptions, with reset countdowns and warning colors —
and a `/usage` panel with every limit and balance a provider reports.

![Screenshot](docs/screenshot.png)

## Supported providers

| Provider | pi provider ids | Usage | Source |
| --- | --- | --- | --- |
| OpenAI Codex | `openai-codex`, `openai-codex-<n>` | 5-hour, weekly, model limits, credits | `chatgpt.com/backend-api/wham/usage` |
| Claude Code / Anthropic | `claude-code`, `anthropic` | 5-hour, weekly, weekly Fable, Opus and Sonnet, extra usage | `api.anthropic.com/api/oauth/usage` |
| Antigravity | `antigravity*` | 5-hour and weekly per model group | `agy --print /usage` |
| Grok (SuperGrok) | any id containing `grok` | weekly or monthly credits, prepaid balance | `cli-chat-proxy.grok.com/v1/billing` |
| OpenCode Go | `opencode`, `opencode-go` | rolling 5-hour, weekly, monthly | `opencode.ai/zen/go/v1/usage` |
| GLM Coding Plan | `zai*`, `glm*` | 5-hour, weekly, monthly (MCP) | `api.z.ai` / `open.bigmodel.cn` `api/monitor/usage/quota/limit` |
| Kimi Code | `kimi*` | 5-hour, weekly, monthly | `api.kimi.com/coding/v1/usages` |
| MiniMax Token Plan | `minimax*` | 5-hour and weekly per model | `api.minimax.io` / `api.minimaxi.com` `v1/token_plan/remains` |
| GitHub Copilot | `copilot`, `github-copilot`, `copilot-*` | monthly per quota | `api.github.com/copilot_internal/user` |
| OpenRouter | `openrouter` | key spending limit, credits | `openrouter.ai/api/v1/key`, `/credits` |
| DeepSeek | `deepseek` | balance | `api.deepseek.com/user/balance` |
| Moonshot | `moonshot*` | balance | `api.moonshot.ai` / `api.moonshot.cn` `v1/users/me/balance` |
| xAI API | `xai` | prepaid balance | `management-api.x.ai` |

Most providers read credentials through pi's model registry (`getApiKeyAndHeaders`),
so the extension works with whatever auth the provider already has configured — API
keys as well as headers-only OAuth bearer tokens. Some providers use another login:

- `claude-code` reads the credentials your Claude Code login stored (macOS Keychain or
  `~/.claude/.credentials.json`). `anthropic` uses the Claude Pro/Max OAuth login
  from pi's `/login`.
- Antigravity runs the `agy` CLI that
  [pi-antigravity-bridge](https://github.com/EstebanForge/pi-extensions) uses. The
  `/usage` command of `agy` uses no tokens. Set `AGY_BIN` if `agy` is not on the
  `PATH`. The status line shows the quota group of the active model.
- Grok reads the token of `grok login` from `~/.grok/auth.json` (or `$GROK_HOME`), so
  it works with Grok bridges that use the Grok CLI.
- The xAI inference key cannot read billing. Set `XAI_MANAGEMENT_API_KEY` to a
  Management API key and `XAI_TEAM_ID` to your team ID.

DeepSeek, Moonshot and xAI report only a balance, so the status line has nothing
to show for them. Use `/usage` instead.

A failed or unparseable fetch keeps the last good snapshot, so a transient
endpoint error or an undocumented API change never blanks the usage.

## Install

```bash
pi install npm:@patrick-lindemann/pi-usage
```

To install a specific release:

```bash
pi install npm:@patrick-lindemann/pi-usage@0.3.1
```

If you used `@patrick-lindemann/pi-usage-footer`, remove it first, because it
replaces pi's footer and shows the usage a second time. `pi-usage` reads only `usage.json`. It ignores the
`usage-footer.json` of the old package.

## Usage

The extension shows its data as status entries and never replaces pi's footer, so
it works with any other extension. pi shows status entries on the status line below
the stats, sorted by key. A footer extension can place each entry by its key:

| Key | Text | Example |
| --- | --- | --- |
| `pi-usage.tps` | output speed of the last response, with `speed.enabled` | `TPS58` |
| `pi-usage.usage` | usage of the active model | `16%/5h ↺3h 30%/F ↺4d` |

The keys are part of the public interface. Their shared prefix keeps both entries
next to each other in pi's order, with the speed first. An entry disappears when
it has no value, for example when the active provider reports no usage.

The `/usage` command opens a panel with a bar for every window and every balance
the provider reports, including ones not selected for the status line, and the name of
your subscription when the provider reports one. It has one tab
for each supported provider that pi has models for, and starts on the provider of
the active model. Press `Tab` or the arrow keys to switch providers, `r` to
refresh, and `Esc` to close. A tab loads its usage when you open it.
`/usage <provider>` starts on another provider, by pi provider id or family id.

## Configuration

Create `~/.pi/agent/usage.json` to override the defaults. This example shows every key:

```json
{
  "refreshIntervalSeconds": 60,
  "providerOrder": ["claude-code", "openai-codex", "antigravity"],
  "speed": { "enabled": false, "format": "TPS{value}", "color": "dim" },
  "display": {
    "status": true,
    "format": "{percent}%/{label} ↺{reset}",
    "separator": " ",
    "resetFormat": "compact",
    "barWidth": 30,
    "barColor": "success",
    "pinActiveProvider": true,
    "colors": {
      "normal": "dim",
      "warning": { "at": 80, "color": "warning" },
      "critical": { "at": 90, "color": "error" }
    }
  },
  "windows": ["fiveHour", "weekly"],
  "providers": {
    "opencode": { "display": { "barColor": "green" }, "windows": ["fiveHour", "weekly", "monthly"] },
    "claude-code": { "display": { "barColor": "#d97757" }, "windows": ["fiveHour", "weekly", "fable"] },
    "antigravity": { "display": { "barColor": "gold" }, "groups": ["gemini", "claude"] },
    "copilot": { "display": { "format": "{remaining}% left", "colors": false } },
    "deepseek": { "enabled": false },
    "my-provider": { "endpoints": "https://quota.example.com/usage" }
  }
}
```

At the start of a session, pi shows a warning for each unknown key and each invalid value of the file, with the key
and the value it expects. An invalid value falls back to its default.

### `speed`

`true` shows the output speed of the last response as the status entry
`pi-usage.tps`, for example `TPS58`. `false` turns it off. An object sets the
speed in detail: `enabled` turns it on, `format` is a template with `{value}` for
the tokens per second, and `color` colors the entry like the colors below.
Large speeds are shortened like pi's token counts, for example `TPS1.2k`. While a
response streams, the speed is an estimate from the streamed text. When it ends,
the speed comes from the output tokens the provider reports, and stays until the
next response. The clock starts at the first output, so waiting for the model
does not count. Reasoning tokens that the provider counts but does not stream
make the final speed too high. Default: `false`.

### `display`

The status entry and the `/usage` bars take these settings, and each provider
can override `format`, `separator`, `resetFormat`, `barColor` and `colors` in its
own `display`.

| Key | Default | Meaning |
| --- | --- | --- |
| `status` | `true` | `false` hides the usage from the status line. `/usage` still works. |
| `format` | `"{percent}%/{label} ↺{reset}"` | The template of one window. See `format` below. |
| `separator` | `" "` | The text between two windows of the status entry. |
| `resetFormat` | `"compact"` | How `{reset}` shows the reset time. See `format` below. |
| `barWidth` | `30` | The width of the `/usage` bars in characters. |
| `barColor` | `"success"` | The color of the `/usage` bars below the warning threshold. |
| `pinActiveProvider` | `true` | `false` orders the `/usage` tabs by `providerOrder` alone, without the provider of the active model first. |
| `colors` | see above | The colors of the quota text and bars by used share, or `false`. See `colors` below. |

### `refreshIntervalSeconds`

Seconds between periodic quota refreshes. The default is `60`. Set it to `0`
to stop polling. Startup, model changes, completed runs, and `/usage` still
refresh usage.

### `windows`

Each provider has a profile: the windows it can report, each with an ID. `windows`
selects windows by ID, in display order. Without `windows`, each provider shows the
windows its profile marks for the status line:

| Provider | Window IDs | Status line default |
| --- | --- | --- |
| Claude | `fiveHour`, `weekly`, `fable`, `opus`, `sonnet`, `extra` | `fiveHour`, `fable` |
| Codex, Antigravity, MiniMax | `fiveHour`, `weekly` | `fiveHour` |
| OpenCode Go, Kimi Code | `fiveHour`, `weekly`, `monthly` | `fiveHour` |
| GLM Coding Plan | `fiveHour`, `weekly`, `monthly`, `mcp` | `fiveHour` |
| GitHub Copilot | `premium`, `chat`, `completions`, `code` | `premium` |
| Grok | `credits` | `credits` |
| OpenRouter | `key` | `key` |
| Custom providers | `fiveHour`, `daily`, `weekly`, `monthly` | `fiveHour` |

A provider skips selected windows it does not report. An empty list hides the usage.
Set `windows` under `providers` to choose per provider, for example
`"claude-code": { "windows": ["fiveHour", "weekly", "fable"] }`.

### `format`

A template rendered once per displayed window:

| Placeholder | Expands to | Example |
| --- | --- | --- |
| `{percent}` | used percent, rounded | `42` |
| `{remaining}` | 100 minus used percent | `58` |
| `{label}` | short window label: `5h`, `D`, `W`, `M`, `F` (Fable) | `5h` |
| `{reset}` | time until reset, in the `resetFormat` | `1h12m` |

`resetFormat` sets the text of `{reset}`:

| Value | Example | Meaning |
| --- | --- | --- |
| `compact` | `1h12m`, `3d4h` | The time until the reset. |
| `clock` | `15:30`, `Mon 15:30` | The local time of the reset. It names the weekday when the reset is more than a day away. |
| `both` | `1h12m (15:30)` | Both. |

When the reset time is unknown, `{reset}` together with any decoration directly
before it (like `↺`) is removed. Default: `"{percent}%/{label} ↺{reset}"`.

### `colors`

By default, quota text uses `dim` below 80% used, `warning` from 80%, and
`error` from 90%. Set `colors` to `false` for plain quota text and uncolored
bars. Use Pi theme names, CSS color names such as `lightgray`, or hex values
such as `#ff5555`. Set `warning.at` and `critical.at` to change the thresholds.
They use the rounded used percentage, and `critical` takes priority. The `/usage`
bars use the same thresholds and colors.

### `barColor`

The color of the `/usage` bars below the warning threshold. Use the same color
formats as `colors`. Set it under `providers` to give each provider its own
color. Default: `success`.

### `groups`

Some providers split their quota into groups, such as the model groups of
Antigravity and MiniMax. `groups` lists name fragments of the groups that `/usage`
shows, case-insensitive. An empty list shows all groups. Antigravity shows only
`["gemini"]` by default. Set `groups` under `providers` to choose per provider.

### `providerOrder`

The order of the `/usage` tabs, by Pi provider ID or family ID. With
`display.pinActiveProvider`, which is on by default, the provider of the active
model always comes first. Providers not in the list follow in their usual order.

### `providers`

Set `enabled` to `false` to turn a provider off. It then has no status entry and
no `/usage` tab. Each provider can also override `windows`, `groups`, and the
`display` settings `format`, `separator`, `resetFormat`, `barColor` and `colors`
in its own `display` object. Fields inherit independently: exact Pi provider ID,
then family ID, then root settings, then bundled defaults. A `colors` object
re-enables colors after `false`, starting from the bundled palette. Use the
family IDs from the `id` field of the [provider classes](src/providers) for
family overrides.

Set `endpoints` inside a provider to one HTTPS URL or an ordered list of fallback
URLs. If neither the exact nor the family override has a valid URL, built-in
providers use their bundled endpoints. Built-in providers keep their response
format and authentication. Antigravity, OpenRouter and xAI ignore `endpoints`.

To add a provider, use its exact Pi provider ID and point it at an endpoint that
returns quota windows in this format:

```json
{"fiveHour": {"usedPercent": 42, "resetAt": 1900000000000}}
```

Use `fiveHour`, `daily`, `weekly`, or `monthly`. `usedPercent` must be between 0 and 100.
`resetAt` is optional and uses Unix milliseconds. If the provider returns a
different JSON format, use an adapter endpoint that converts it to this format.

Pi must already have credentials for the model. The extension sends the
provider credential as a bearer token, so configure only URLs you trust.
Requests do not follow redirects. Run `/reload` after changing the config.

## Caveats

The subscription usage endpoints are undocumented; expect occasional shape drift.
The balance endpoints of DeepSeek, OpenRouter, Moonshot and xAI are documented.
The extension is read-only: it never writes credentials and never triggers OAuth
refreshes — Kimi Code and Grok CLI tokens therefore go stale until the owning CLI
renews them.
