# pi-usage: subscription limits and balances in Pi

[![npm](https://img.shields.io/npm/v/%40patrick-lindemann%2Fpi-usage)](https://www.npmjs.com/package/@patrick-lindemann/pi-usage)
[![Pi](https://img.shields.io/badge/pi-1.0%2B-blue)](https://pi.dev)
[![License](https://img.shields.io/npm/l/%40patrick-lindemann%2Fpi-usage)](https://github.com/patrick-lindemann/pi-extensions/blob/main/LICENSE)
[![CI](https://github.com/patrick-lindemann/pi-extensions/actions/workflows/ci.yml/badge.svg)](https://github.com/patrick-lindemann/pi-extensions/actions/workflows/ci.yml)

See how much of your quota you've used and when it resets in [Pi](https://pi.dev)'s footer. Open `/usage` to compare plans or check a prepaid balance.

[Supported providers](#supported-providers) include Codex, Claude Code, Google AI Ultra, Gemini via Antigravity, OpenCode Go and GitHub Copilot.

```sh
pi install npm:@patrick-lindemann/pi-usage
```

Run `/reload` in Pi, then `/usage`. The extension uses your [existing provider credentials](#supported-providers). If a refresh fails, the footer marks the last reading `(stale)`. Check `/usage` for the update time and error. Press `r` to retry.

![The /usage panel cycles through example quotas for Codex, Claude, Gemini via Antigravity, OpenCode Go and GitHub Copilot.](https://raw.githubusercontent.com/patrick-lindemann/pi-extensions/main/packages/usage/docs/demo.gif)

## Show limits in the footer

The standard footer works as is. To see the five-hour and weekly windows together or move them to their own row with [pi-footer](https://pi.dev/packages/@patrick-lindemann/pi-footer), [copy the layout and provider settings](https://github.com/patrick-lindemann/pi-extensions/blob/main/packages/footer/examples/README.md#subscription-limits).

`pi-usage` registers two public status keys that appear on Pi's status line (or anywhere a footer extension places them):

| Key | Value | Example |
| --- | --- | --- |
| `pi-usage.tps` | Output tokens per second (when `speed.enabled` is `true`) | `TPS58` |
| `pi-usage.quota` | Quota windows of the active model's provider | `16%/5h ↺3h 30%/F ↺4d` |

### Show token throughput in the status bar

To see `58 tok/s` instead of `TPS58`, add this setting to `~/.pi/agent/usage.json` and run `/reload`:

```json
{
  "speed": { "enabled": true, "format": "{value} tok/s" }
}
```

Pi estimates the speed while the reply streams. When the reply ends, it uses the provider's output token count if available. The timer starts at the first output, so time spent waiting for the reply doesn't lower the rate.

### Get a warning before you hit a limit

To see a warning in the conversation at 75% and 90% usage, merge this into `~/.pi/agent/usage.json` and run `/reload`:

```json
{
  "display": {
    "notify": true,
    "colors": { "warning": { "at": 75 }, "critical": { "at": 90 } },
    "staleMarker": "cached",
    "format": "{stale} {percent}%/{label} ↺{reset}"
  }
}
```

The first successful reading for each account sets the baseline. Switching accounts or logging out clears the previous account's cached reading. Pi warns when a subsequent reading for the active provider crosses a threshold from below. A jump past both thresholds produces one notice. The notice appears in the terminal chat, never in the saved session or model input.

## Compare providers with /usage

The panel opens on the active model's provider. To open another tab directly, pass the Pi provider ID or family ID, for example `/usage openai-codex`.

- `Tab` or `←`/`→` switches providers (each tab loads on first open).
- `r` refreshes the current tab.
- `Esc` or `q` closes the panel.

## Supported providers

| Provider | Pi provider IDs | Data shown | Source |
| --- | --- | --- | --- |
| Google AI Ultra | `google-ai-ultra`, `google-ai-ultra-*` | monthly pooled allowance, per-model usage share | `generativelanguage.googleapis.com/v1alpha:getUsagePerUserQuota` |
| OpenAI Codex | `openai-codex`, `openai-codex-*` | 5-hour, weekly, model limits, workspace spend, credits | `chatgpt.com/backend-api/wham/usage` |
| Claude Code / Anthropic | `claude-code`, `claude-bridge`, `anthropic` (and `*-*` variants) | 5-hour, weekly, Fable, Opus, Sonnet, extra usage / spend | `api.anthropic.com/api/oauth/usage` |
| Antigravity | `antigravity*`, `agy`, `agy-*` | 5-hour and weekly per model group | `agy --print /usage` |
| Grok (SuperGrok CLI) | any ID containing `grok` | weekly or monthly credits, prepaid balance | `cli-chat-proxy.grok.com/v1/billing` |
| xAI (SuperGrok & API) | `xai`, `xai-*` | weekly or monthly credits (`/login xai`) or prepaid balance | `cli-chat-proxy.grok.com/v1/billing` / `management-api.x.ai` |
| [OpenCode Go](https://opencode.ai/docs/go/#usage) | `opencode-go`, `opencode-go-*`, `opencode` (with a Go key) | rolling 5-hour, weekly, monthly | `opencode.ai/inference/go/v1/usage` (fallback `/zen/go/v1/usage`) |
| GLM Coding Plan | `zai*`, `glm*` | 5-hour, weekly, monthly (MCP) | `api.z.ai` (`zai`) / `open.bigmodel.cn` (`zai-coding-cn`) |
| Kimi Code | `kimi*` | 5-hour, weekly, monthly | `api.kimi.com/coding/v1/usages` |
| MiniMax Token Plan | `minimax*` | 5-hour and weekly per model | `api.minimax.io` (`minimax`) / `api.minimaxi.com` (`minimax-cn`) |
| GitHub Copilot | `copilot`, `github-copilot`, `copilot-*`, `github-copilot-*` | monthly premium requests / AI credits, overages, unlimited status | `api.github.com/copilot_internal/user` |
| Xiaomi MiMo Token Plan | `xiaomi-token-plan-ams`, `xiaomi-token-plan-sgp`, `xiaomi-token-plan-cn` | period credits, remaining credits | `token-plan-{ams,sgp,cn}.xiaomimimo.com/v1/platform/token_plan` |
| Xiaomi MiMo API | `xiaomi` | cash, gift, and total available balance | `api.xiaomimimo.com/v1/platform/balance` |
| Radius | `radius`, `radius-*` | monthly seat allowance, org credit balance, spend | `radius.pi.dev/v1/context`, `/v1/organizations/{id}/billing` |
| Vercel AI Gateway | `vercel-ai-gateway`, `vercel-ai-gateway-*` | credit balance, total used, Token Pass | `ai-gateway.vercel.sh/v1/credits` |
| OpenRouter | `openrouter` | key spending limit, credits | `openrouter.ai/api/v1/key`, `/credits` |
| DeepSeek | `deepseek` | balance | `api.deepseek.com/user/balance` |
| Moonshot | `moonshot*` | balance | `api.moonshot.ai` (`moonshotai`) / `api.moonshot.cn` (`moonshotai-cn`) |

Most providers read credentials through Pi's model registry (`getApiKeyAndHeaders`), covering both API keys and OAuth bearer tokens. Route-specific rules:

- `google-ai-ultra` requires Pi's `/login google-ai-ultra` OAuth token (Pi 1.10.0+). It stays isolated from `antigravity`, `google` (`GEMINI_API_KEY`), and `google-vertex`. Google expires these OAuth sign-ins after 7 days; when expired, `/usage` keeps the last reading for that account and reports Pi's reauthentication error.
- With [pi-claude-bridge](https://pi.dev/packages/pi-claude-bridge), select a `claude-bridge` model and run `/usage` to check your five-hour and weekly limits. Both `claude-bridge` and `claude-code` read Claude Code's stored login (macOS Keychain or `~/.claude/.credentials.json`). `anthropic` requires Pi's `/login` OAuth token and ignores pay-as-you-go `ANTHROPIC_API_KEY` keys.
- `openai-codex` requires Pi's ChatGPT OAuth token and ignores pay-as-you-go `OPENAI_API_KEY` keys.
- `github-copilot` OAuth logins read the original GitHub token stored by Pi in `auth.json` (or `COPILOT_GITHUB_TOKEN` for token auth), rather than Pi's exchanged inference token.
- `antigravity` (also the `agy` and `agy-<alias>` providers of [pi-agy-bridge](https://pi.dev/packages/@timmyjl12/pi-agy-bridge)) runs `agy --print /usage` (uses no tokens). Set `AGY_BIN` if `agy` is not on `PATH`. The panel shows Gemini groups by default. These are [Antigravity quotas](https://antigravity.google/docs/plans), separate from Google AI Ultra and Gemini API billing.
- `grok` reads `grok login` tokens from `~/.grok/auth.json` (or `$GROK_HOME`).
- `xai` uses Pi's `/login xai` OAuth token for SuperGrok credit billing when logged in with OAuth. For API teams without OAuth, inference keys cannot read billing; set `XAI_MANAGEMENT_API_KEY` and `XAI_TEAM_ID`.
- Regional providers (`zai` vs `zai-coding-cn`, `minimax` vs `minimax-cn`, `moonshotai` vs `moonshotai-cn`, and `xiaomi-token-plan-{ams,sgp,cn}`) route strictly to their matching regional host and never fall back across regions.
- `radius` uses the HTTPS origin of the active model's `baseUrl` (or `providers.radius.endpoints[0]`), defaulting to `https://radius.pi.dev`.
- Virtual models (`api: "pi-virtual"`, such as `pi-model-aliases`) show no quota until a non-error assistant response confirms the physical backing provider.

DeepSeek, Moonshot, Xiaomi MiMo API, Vercel AI Gateway, and xAI Management API report only balances, so they appear in `/usage` rather than the status line.

### Tested providers

I checked these providers against a real account with `/usage` or the live check on 2026-12-15 (Pi 1.10.0):

- Claude Code (`claude-code`)
- OpenAI Codex (`openai-codex`)
- Antigravity (`agy`, through pi-agy-bridge)

The other providers pass offline tests with sample responses only.

## Try it for one session

To load only this extension:

```sh
pi --no-extensions -e npm:@patrick-lindemann/pi-usage
```

## Migrating from pi-usage-footer

The old extension combined quota tracking and footer layout. Remove it before installing `pi-usage` so you don't get duplicate readings:

```sh
pi remove npm:@patrick-lindemann/pi-usage-footer
pi install npm:@patrick-lindemann/pi-usage
```

Restart Pi. If you want a custom layout, install `@patrick-lindemann/pi-footer` separately. It reads `footer.json`; provider settings go in `usage.json`.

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

Each provider can override `notify`, `staleMarker`, `format`, `separator`, `resetFormat`, `barColor`, and `colors` inside `providers.<id>.display`.

| Key | Default | Description |
| --- | --- | --- |
| `status` | `true` | `false` hides `pi-usage.quota` from the status line while keeping `/usage`. |
| `format` | `"{percent}%/{label} ↺{reset}"` | Template rendered once per status window. |
| `staleMarker` | `"(stale)"` | Appended once after failed refreshes unless you place `{stale}` in the template. Use `false` to hide it. |
| `notify` | `false` | `true` warns at both color thresholds. `"critical"` warns only at the critical threshold. With colors disabled the thresholds are 80% and 90%. |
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
| `{stale}` | `staleMarker` per window after a failed refresh, empty after success | `(stale)` |

When a window has no reset time, `{reset}` and any punctuation directly before it (such as `↺`) are omitted.

### `providers.<id>`

Overrides inherit independently: exact Pi provider ID → family ID → top-level settings → bundled defaults.

| Key | Default | Description |
| --- | --- | --- |
| `enabled` | `true` | `false` disables polling, the status entry, and the `/usage` tab for this provider. |
| `windows` | inherited | Window IDs to show in the status line for this provider. |
| `groups` | inherited | Quota group fragments to show in `/usage` (Antigravity defaults to `["gemini"]`). |
| `display` | inherited | Overrides for `notify`, `staleMarker`, `format`, `separator`, `resetFormat`, `barColor`, and `colors`. |
| `endpoints` | bundled | One HTTPS URL or an ordered fallback list of HTTPS URLs. Ignored by Antigravity, OpenRouter, and xAI Management API. For Radius, the first URL sets the gateway origin. |

### Window IDs by provider

| Provider | Window IDs | Status line default |
| --- | --- | --- |
| Google AI Ultra, Radius | `monthly` | `monthly` |
| Claude | `fiveHour`, `weekly`, `fable`, `opus`, `sonnet`, `extra` | `fiveHour`, `fable` |
| Codex | `fiveHour`, `weekly`, `spend` | `fiveHour`, `spend` (when present) |
| Antigravity, MiniMax | `fiveHour`, `weekly` | `fiveHour` |
| OpenCode Go, Kimi Code | `fiveHour`, `weekly`, `monthly` | `fiveHour` |
| GLM Coding Plan | `fiveHour`, `weekly`, `monthly`, `mcp` | `fiveHour` |
| Xiaomi MiMo Token Plan | `monthly`, `weekly`, `daily` | `monthly` |
| GitHub Copilot | `premium`, `chat`, `completions`, `code` | `premium` |
| Grok, xAI (OAuth) | `credits` | `credits` |
| OpenRouter | `key` | `key` |
| Custom providers | `fiveHour`, `daily`, `weekly`, `monthly` | `fiveHour` |

### Custom endpoints

To add an unsupported provider, configure its exact Pi provider ID with an `endpoints` URL that returns JSON with any subset of `fiveHour`, `daily`, `weekly`, and `monthly`:

```json
{ "fiveHour": { "usedPercent": 42, "resetAt": 1900000000000 } }
```

`usedPercent` must be between `0` and `100`; `resetAt` is optional Unix milliseconds. Pi sends the provider's configured credential as a bearer token and does not follow redirects, so configure only URLs you trust.

## Limits

- Documented endpoints (Tier 1) cover OpenCode Go, Xiaomi MiMo, Radius, Vercel AI Gateway, DeepSeek, OpenRouter, Moonshot, and xAI Management API. Undocumented subscription endpoints (Tier 2: Google AI Ultra, Codex, Claude, Antigravity, Copilot, SuperGrok, Z.AI, Kimi Code, MiniMax Token Plan) are best-effort and may change shape without notice.
- `pi-usage` is read-only: it never writes credentials or sends paid prompts. Standalone CLI logins (Claude Code, Grok CLI) and 7-day Google AI Ultra OAuth sign-ins go stale until their owning CLI or Pi `/login` renews them.
- Some Pi providers expose no read-only quota or balance API for their inference credentials and are intentionally not guessed: `openai` (Sign in with ChatGPT and API keys), `anthropic` API keys, `google` API keys and `google-vertex`, `qwen-token-plan*` (requires browser cookies), `meta` (key endpoint mints a new key instead of reading), and inference-only cloud/API providers.
- For `speed`, reasoning tokens that a provider counts in `usage.output` without streaming text deltas inflate the final tokens-per-second figure.

## Development

See [CONTRIBUTING.md](https://github.com/patrick-lindemann/pi-extensions/blob/main/CONTRIBUTING.md).
