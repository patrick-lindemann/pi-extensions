# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.4.1] - 2026-12-11

### Fixed

- Stopped the Claude plan cache from keeping every refreshed OAuth token in memory. It now keeps one entry per provider ID and stores only a hash of the token.
- Keyed usage caches, requests, and `/usage` tabs by exact Pi provider ID so distinct accounts in the same family (such as `openai-codex` and `openai-codex-2`) stay separate, and matched exact provider IDs before family names in `providerOrder` and `/usage <provider>`.
- Read GitHub Copilot's original stored GitHub OAuth token from Pi's credential store instead of sending the exchanged inference token to GitHub's quota endpoint, and reported an error when no GitHub token is available.
- Handled OpenRouter's `/key` and `/credits` responses independently so a failure on `/key` no longer hides a successful `/credits` balance.
- Printed `/usage` directly to stdout in print mode (and warnings to stderr), kept RPC notifications separate, and declined `/usage` in JSON mode before fetching so JSONL output stays valid.
- Sent the stored GitHub token only to a Copilot enterprise URL that is a plain host name.
- Required Pi 1.0.0 or later as a peer dependency.

## [0.4.0] - 2026-12-10

### Added

- `display.status: false` hides the usage from the status line. `/usage` still works.
- `display.separator` sets the text between two status windows, `display.resetFormat` shows `{reset}` as a countdown (`compact`), the local clock time (`clock`) or both (`both`), and `display.barWidth` sets the width of the `/usage` bars.
- `display.pinActiveProvider: false` orders the `/usage` tabs by `providerOrder` without the provider of the active model first.
- `speed` accepts an object with `enabled`, `format` (default `TPS{value}`) and `color` (default `dim`) next to `true` and `false`.
- At the start of a session, pi shows a warning for each unknown key and each invalid value of `usage.json`. An invalid value falls back to its default.

### Changed

- **Breaking:** the quota status key is renamed from `pi-usage.usage` to `pi-usage.quota`. Update any `footer.json` reference from `status:pi-usage.usage` to `status:pi-usage.quota`.
- **Breaking:** the settings of the status entry moved into `display`: `format`, `barColor` and `quotaColors` (now `colors`) are keys of `display`, and `tokenSpeed` is now `speed`. The root keys `format`, `barColor`, `quotaColors` and `tokenSpeed` are no longer read. Under `providers`, the settings `format`, `separator`, `resetFormat`, `barColor` and `colors` are keys of a `display` object. `windows` and `groups` stay where they were. See the README for the new structure.

### Removed

- The `usage-footer.json` of earlier versions as a fallback file. The extension reads only `usage.json`.

## [0.3.1] - 2026-12-07

### Added

- A screenshot in the README and on the pi.dev package page.

### Changed

- The npm package lists more keywords (`pi`, `pi-extension`, `usage`, `quota`, `rate-limits`, `subscription`, `balances`, `statusline`) and links to its repository, issues and author.

## [0.3.0] - 2026-12-04

### Added

- The `/usage` command opens a panel with a bar and reset time for every window and the balances of a provider. It has a tab for each provider that pi has models for and starts on the provider of the active model. `/usage <provider>` starts on another provider.
- Providers: Antigravity (through the `agy` CLI), Grok (SuperGrok, through the Grok CLI login), MiniMax Token Plan, OpenRouter, DeepSeek, Moonshot and xAI API.
- The Claude weekly Fable limit, shown in the status line next to the 5-hour limit by default.
- Claude weekly Opus and Sonnet limits and extra usage, Codex model limits and credits, and every metered Copilot quota appear in `/usage`.
- A `daily` window for providers with daily limits.
- `barColor` sets the color of the `/usage` bars, globally or for each provider.
- `tokenSpeed: true` shows the output speed of the last response, such as `TPS58` or `TPS1.2k`, as the status entry `pi-usage.tps`.
- `providerOrder` sets the order of the `/usage` tabs. The provider of the active model stays first.
- `enabled: false` under `providers` turns a provider off in the status line and in `/usage`.
- `groups` selects the quota groups that `/usage` shows. Antigravity shows only its Gemini group by default.
- `/usage` names the subscription, such as "Max 5x", for Claude, Codex, Kimi Code, GLM Coding Plan, GitHub Copilot and Grok.

### Changed

- The usage is the status entry `pi-usage.usage` and the extension no longer replaces pi's footer, so it works with other footer extensions. It drew its own footer with the usage after the model.
- Without `windows` in the configuration, the status line shows the default windows of each provider. It showed only the 5-hour window. The `windows` setting accepts the window IDs of each provider, such as `fable` and `premium`. Copilot's `monthly` window is now `premium`.
- Renamed the package to `@patrick-lindemann/pi-usage` and the configuration file to `usage.json`. `usage-footer.json` is still read when `usage.json` does not exist.

### Removed

- The `/usage-footer` command. Use `/usage`.
- The `statusPlacement` option, because pi's footer now places the status entries of other extensions.

### Fixed

- Starting a session and switching models no longer wait for the usage request.
- Switching sessions while the first usage request runs no longer leaves a refresh timer running.
- A slow usage request that ends after a newer one no longer replaces the newer usage.

## [0.2.1] - 2026-11-23

### Changed

- Releases publish to npm with trusted publishing.

## [0.2.0] - 2026-11-23

### Added

- Footer status text from other extensions appears between the model name and subscription usage when space permits.
- Override quota windows, templates, colors, and endpoints under `providers`, or add a provider through a normalized JSON endpoint.
- Customize quota colors and thresholds, or turn quota coloring off.
- Set the quota polling interval or disable periodic polling.
- Choose whether other extensions’ status text appears inline or on a separate row.
- Publish releases to npm as `@patrick-lindemann/pi-usage-footer`.

### Removed

- The `windowOverrides` and root-level `endpoints` maps. Put these settings under `providers` instead.
- Unused `footerPosition` and `standardFooter` options, and migration of `chatgpt-limit.json`, `quotaWindow` and `displayMode`.

## [0.1.0] - 2026-11-18

### Added

- Subscription usage in the pi footer with the 5-hour, weekly and monthly
  quota windows and reset countdowns.
- Providers: OpenAI Codex, Claude Code, Anthropic (pi `/login` OAuth), OpenCode
  Go, GLM Coding Plan, Kimi Code and GitHub Copilot, matched by pi provider id.
- A failed or unparseable fetch keeps the last good snapshot, so transient
  endpoint errors never blank the footer.
- Configurable window selection: a global `windows` list with per-provider
  `windowOverrides`, filtered by what each provider reports.
- Configurable formatting via the `format` template with `{percent}`,
  `{remaining}`, `{label}` and `{reset}` placeholders.
- `/usage-footer` command to force a refresh and show every reported window.
- Migrates the legacy `chatgpt-limit.json` configuration and the old
  `quotaWindow`/`displayMode` keys automatically.

[Unreleased]: https://github.com/patrick-lindemann/pi-extensions/commits/main/packages/usage
[0.4.1]: https://github.com/patrick-lindemann/pi-extensions/tree/pi-usage@0.4.1/packages/usage
[0.4.0]: https://github.com/patrick-lindemann/pi-extensions/tree/pi-usage@0.4.0/packages/usage
[0.3.1]: https://github.com/patrick-lindemann/pi-usage/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/patrick-lindemann/pi-usage/compare/v0.2.1...v0.3.0
[0.2.1]: https://github.com/patrick-lindemann/pi-usage/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/patrick-lindemann/pi-usage/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/patrick-lindemann/pi-usage/releases/tag/v0.1.0
