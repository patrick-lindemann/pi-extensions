# pi-usage

[![npm](https://img.shields.io/npm/v/%40patrick-lindemann%2Fpi-usage)](https://www.npmjs.com/package/@patrick-lindemann/pi-usage)
[![Pi](https://img.shields.io/badge/pi-1.8%2B-blue)](https://pi.dev)
[![License](https://img.shields.io/npm/l/%40patrick-lindemann%2Fpi-usage)](https://github.com/patrick-lindemann/pi-extensions/blob/main/LICENSE)
[![CI](https://github.com/patrick-lindemann/pi-extensions/actions/workflows/ci.yml/badge.svg)](https://github.com/patrick-lindemann/pi-extensions/actions/workflows/ci.yml)

Track coding-plan quotas, prepaid balances, and output speed in [Pi](https://pi.dev). `pi-usage` adds a live status entry for the active provider and a tabbed `/usage` panel for every provider you have credentials for.

![Screenshot](docs/screenshot.png)

## Features

- Live status line showing 5-hour, weekly, and monthly quota windows with reset countdowns and threshold colors.
- Interactive `/usage` panel with progress bars, reset times, subscription plan names, and balances across 13 built-in providers.
- Optional token output speed (`pi-usage.tps`) measured during streaming and finalized from reported output tokens.
- Uses Pi's existing credentials and status API without replacing the footer, so it composes with footer extensions like `pi-footer`.
- Keeps the last good snapshot if an endpoint fails, so transient errors never blank the display.
- Supports custom HTTPS usage endpoints and per-provider formatting, colors, windows, and group filters.

## Usage

`pi-usage` registers two public status keys that appear on Pi's status line (or anywhere a footer extension places them):

| Key | Value | Example |
| --- | --- | --- |
| `pi-usage.tps` | Output speed of the last response (when `speed.enabled` is `true`) | `TPS58` |
| `pi-usage.quota` | Quota windows of the active model's provider | `16%/5h ↺3h 30%/F ↺4d` |

Run `/usage` to open the tabbed panel for every supported provider that has models in Pi. The panel opens on the active model's provider. Use `/usage <provider>` (exact Pi provider ID or family ID) to jump straight to another provider.

Inside the panel:

- `Tab` or `←`/`→` switches providers (each tab loads on first open).
- `r` refreshes the current tab.
- `Esc` or `q` closes the panel.

## Supported providers

| Provider | Pi provider IDs | Data shown | Source |
| --- | --- | --- | --- |
| OpenAI Codex | `openai-codex`, `openai-codex-<n>` | 5-hour, weekly, model limits, credits | `chatgpt.com/backend-api/wham/usage` |
| Claude Code / Anthropic | `claude-code`, `anthropic` | 5-hour, weekly, Fable, Opus, Sonnet, extra usage | `api.anthropic.com/api/oauth/usage` |
| Antigravity | `antigravity*` | 5-hour and weekly per model group | `agy --print /usage` |
| Grok (SuperGrok) | any ID containing `grok` | weekly or monthly credits, prepaid balance | `cli-chat-proxy.grok.com/v1/billing` |
| OpenCode Go | `opencode`, `opencode-go` | rolling 5-hour, weekly, monthly | `opencode.ai/zen/go/v1/usage` |
| GLM Coding Plan | `zai*`, `glm*` | 5-hour, weekly, monthly (MCP) | `api.z.ai` / `open.bigmodel.cn` `api/monitor/usage/quota/limit` |
| Kimi Code | `kimi*` | 5-hour, weekly, monthly | `api.kimi.com/coding/v1/usages` |
| MiniMax Token Plan | `minimax*` | 5-hour and weekly per model | `api.minimax.io` / `api.minimaxi.com` `v1/token_plan/remains` |
| GitHub Copilot | `copilot`, `github-copilot`, `copilot-*` | monthly per quota | `api.github.com/copilot_internal/user` |
| OpenRouter | `openrouter` | key spending limit, credits | `openrouter.ai/api/v1/key`, `/credits` |
| DeepSeek | `deepseek` | balance | `api.deepseek.com/user/balance` |
| Moonshot | `moonshot*` | balance | `api.moonshot.ai` / `api.moonshot.cn` `v1/users/me/balance` |
| xAI API | `xai` | prepaid balance | `management-api.x.ai` |

Most providers read credentials through Pi's model registry (`getApiKeyAndHeaders`), covering both API keys and OAuth bearer tokens. Five providers read credentials elsewhere:

- `claude-code` reads Claude Code's stored login (macOS Keychain or `~/.claude/.credentials.json`). `anthropic` uses Pi's `/login` OAuth token.
- `github-copilot` OAuth logins read the original GitHub token stored by Pi in `auth.json` (or `COPILOT_GITHUB_TOKEN` for token auth), rather than Pi's exchanged inference token.
- Antigravity runs `agy --print /usage` (uses no tokens). Set `AGY_BIN` if `agy` is not on `PATH`.
- Grok reads `grok login` tokens from `~/.grok/auth.json` (or `$GROK_HOME`).
- xAI inference keys cannot read billing. Set `XAI_MANAGEMENT_API_KEY` and `XAI_TEAM_ID`.

DeepSeek, Moonshot, and xAI report only a balance, so they appear in `/usage` rather than the status line.

## Install

```sh
pi install npm:@patrick-lindemann/pi-usage
```

To try it for one session without other extensions:

```sh
pi --no-extensions -e npm:@patrick-lindemann/pi-usage
```

If you previously installed `@patrick-lindemann/pi-usage-footer`, remove it first so usage is not shown twice.

## Configuration

Create `~/.pi/agent/usage.json` (or `$PI_CODING_AGENT_DIR/usage.json`). All keys are optional. Changes take effect on the next session start, or immediately after `/reload`. Invalid values fall back to defaults and unknown keys produce a warning at session start.

<details>
<summary>Full config example (defaults and per-provider overrides)</summary>

```json
{
  "refreshIntervalSeconds": 60,
  "providerOrder": ["claude-code", "openai-codex", "antigravity"],
  "windows": ["fiveHour", "weekly"],
  "speed": {
    "enabled": false,
    "format": "TPS{value}",
    "color": "dim"
  },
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
  "providers": {
    "claude-code": {
      "enabled": true,
      "windows": ["fiveHour", "weekly", "fable"],
      "display": {
        "barColor": "#d97757"
      }
    },
    "antigravity": {
      "groups": ["gemini", "claude"],
      "display": {
        "barColor": "gold"
      }
    },
    "copilot": {
      "display": {
        "format": "{remaining}% left",
        "colors": false
      }
    },
    "deepseek": {
      "enabled": false
    },
    "my-provider": {
      "endpoints": ["https://quota.example.com/usage"]
    }
  }
}
```

</details>

### Top-level settings

| Key | Default | Description |
| --- | --- | --- |
| `refreshIntervalSeconds` | `60` | Seconds between background refreshes. `0` disables polling (startup, model switch, turn completion, and `/usage` still refresh). |
| `providerOrder` | `[]` | Tab order in `/usage`, by Pi provider ID or family ID. Unlisted providers follow. |
| `windows` | profile default | Global window IDs to show in the status line, in order. Empty list hides status windows. |
| `groups` | provider default | Case-insensitive name fragments of quota groups to show in `/usage`. Empty list shows all groups. |
| `speed` | `false` | `true`, `false`, or `{ enabled, format, color }`. `format` uses `{value}` (default `"TPS{value}"`); `color` defaults to `"dim"`. |
| `display` | see below | Global formatting and colors for the status line and `/usage` panel. |
| `providers` | `{}` | Per-provider overrides keyed by exact Pi provider ID or family ID. |

### `display`

Each provider can override `format`, `separator`, `resetFormat`, `barColor`, and `colors` inside `providers.<id>.display`.

| Key | Default | Description |
| --- | --- | --- |
| `status` | `true` | `false` hides `pi-usage.quota` from the status line while keeping `/usage`. |
| `format` | `"{percent}%/{label} ↺{reset}"` | Template rendered once per status window. |
| `separator` | `" "` | Text inserted between status windows. |
| `resetFormat` | `"compact"` | How `{reset}` formats the reset time: `"compact"` (`1h12m`), `"clock"` (`15:30`, or `Mon 15:30` if >24h away), or `"both"` (`1h12m (15:30)`). |
| `barWidth` | `30` | Width of `/usage` progress bars in characters. |
| `barColor` | `"success"` | Bar color below the warning threshold. Accepts Pi theme colors, CSS color names, or `#hex`. |
| `pinActiveProvider` | `true` | Keeps the active model's provider as the first tab in `/usage`. `false` follows `providerOrder` strictly. |
| `colors` | `dim` / `warning` ≥80% / `error` ≥90% | Threshold colors `{ normal, warning: { at, color }, critical: { at, color } }` for status text and `/usage` bars, or `false` for uncolored output. |

### `format` placeholders

| Placeholder | Expands to | Example |
| --- | --- | --- |
| `{percent}` | Used share, rounded | `42` |
| `{remaining}` | `100` minus `{percent}` | `58` |
| `{label}` | Short window label (`5h`, `D`, `W`, `M`, `F`) | `5h` |
| `{reset}` | Reset time formatted by `resetFormat` | `1h12m` |

When a window has no reset time, `{reset}` and any punctuation directly before it (such as `↺`) are omitted.

### `providers.<id>`

Overrides inherit independently: exact Pi provider ID → family ID → top-level settings → bundled defaults.

| Key | Default | Description |
| --- | --- | --- |
| `enabled` | `true` | `false` disables polling, the status entry, and the `/usage` tab for this provider. |
| `windows` | inherited | Window IDs to show in the status line for this provider. |
| `groups` | inherited | Quota group fragments to show in `/usage` (Antigravity defaults to `["gemini"]`). |
| `display` | inherited | Overrides for `format`, `separator`, `resetFormat`, `barColor`, and `colors`. |
| `endpoints` | bundled | One HTTPS URL or an ordered fallback list of HTTPS URLs. Ignored by Antigravity, OpenRouter, and xAI. |

### Window IDs by provider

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

### Custom endpoints

To add an unsupported provider, configure its exact Pi provider ID with an `endpoints` URL that returns JSON with any subset of `fiveHour`, `daily`, `weekly`, and `monthly`:

```json
{ "fiveHour": { "usedPercent": 42, "resetAt": 1900000000000 } }
```

`usedPercent` must be between `0` and `100`; `resetAt` is optional Unix milliseconds. Pi sends the provider's configured credential as a bearer token and does not follow redirects, so configure only URLs you trust.

## Limits

- Subscription usage endpoints are undocumented and may change shape without notice. Balance endpoints for DeepSeek, OpenRouter, Moonshot, and xAI are documented.
- `pi-usage` is read-only: it never writes credentials or triggers OAuth refreshes, so Kimi Code and Grok CLI tokens go stale until their owning CLI renews them.
- For `speed`, reasoning tokens that a provider counts in `usage.output` without streaming text deltas inflate the final tokens-per-second figure.

## Develop

See [CONTRIBUTING.md](https://github.com/patrick-lindemann/pi-extensions/blob/main/CONTRIBUTING.md) in the repository root.
