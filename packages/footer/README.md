# pi-footer: customize Pi's status line

[![npm](https://img.shields.io/npm/v/%40patrick-lindemann%2Fpi-footer)](https://www.npmjs.com/package/@patrick-lindemann/pi-footer)
[![Pi](https://img.shields.io/badge/pi-1.0%2B-blue)](https://pi.dev)
[![License](https://img.shields.io/npm/l/%40patrick-lindemann%2Fpi-footer)](https://github.com/patrick-lindemann/pi-extensions/blob/main/LICENSE)
[![CI](https://github.com/patrick-lindemann/pi-extensions/actions/workflows/ci.yml/badge.svg)](https://github.com/patrick-lindemann/pi-extensions/actions/workflows/ci.yml)

Put the branch on the left and the model on the right, or give subscription limits their own row. You can decide what disappears first when you split the terminal.

![Five Pi footer layouts for a narrow terminal, quotas, session titles, API cost and model routing](https://raw.githubusercontent.com/patrick-lindemann/pi-extensions/main/packages/footer/docs/demo.gif)

[Compare the layouts and copy the JSON](https://github.com/patrick-lindemann/pi-extensions/tree/main/packages/footer/examples). The quota comes from [pi-usage](https://pi.dev/packages/@patrick-lindemann/pi-usage). Without a config file, the extension follows [Pi](https://pi.dev)'s default layout.

## Install

```sh
pi install npm:@patrick-lindemann/pi-footer
```

To try it for one session without other extensions:

```sh
pi --no-extensions -e npm:@patrick-lindemann/pi-footer
```

Only one extension can replace Pi's footer at a time. Remove other footer extensions before enabling `pi-footer`.

## Configuration

Create `~/.pi/agent/footer.json` (or `$PI_CODING_AGENT_DIR/footer.json`). All keys are optional, and a `$schema` key is allowed. Changes take effect on the next session start, or immediately after `/reload`. Invalid settings are skipped and reported in a startup warning.

For a single row with room below it for extension messages, start with:

```json
{
  "lines": [[["cwd", "branch"], ["model"]], [["status:*"]]],
  "items": { "cwd": { "style": "name" }, "branch": { "priority": 0 } }
}
```

The branch disappears first if the row gets too wide. An empty `status:*` takes up no space.

<details>
<summary>Full config example</summary>

```json
{
  "separator": " ",
  "gap": 2,
  "color": "dim",
  "lines": [
    [["cwd", "branch", "sessionName"]],
    [
      [
        "input",
        "output",
        "context",
        "auto",
        "text:│",
        "status:pi-usage.tps",
        "status:pi-usage.quota"
      ],
      ["provider", "model", "thinking", "route"]
    ],
    [["status:*"]]
  ],
  "items": {
    "cwd": { "style": "name" },
    "branch": { "format": "⎇ {value}", "color": "accent" },
    "cost": { "decimals": 2, "priority": 1 },
    "context": { "decimals": 0 },
    "provider": { "alwaysShow": true, "priority": 0 },
    "text:│": { "color": "dim" },
    "status:pi-usage.tps": { "separator": " " },
    "status:pi-usage.quota": { "separator": "  " },
    "status:*": { "color": "none" }
  },
  "contextColors": {
    "normal": "dim",
    "warning": { "at": 70, "color": "warning" },
    "critical": { "at": 90, "color": "error" }
  },
  "excludeStatuses": ["noisy-extension"]
}
```

</details>

### Top-level settings

| Key | Default | Description |
| --- | --- | --- |
| `separator` | `" "` | Default text inserted between adjacent items in the same column. |
| `gap` | `2` | Minimum number of spaces between columns on a line (`0` or higher). |
| `color` | `"dim"` | Default color for built-in items, `text:` items, and all separators. |
| `lines` | Pi default | Array of lines; each line is an array of columns, and each column is an array of item names. |
| `items` | `{}` | Per-item style overrides keyed by item name, merged over built-in defaults. |
| `contextColors` | `warning` >70%, `critical` >90% | Threshold colors for `context` and `auto`, or `false` to color them like other items. |
| `excludeStatuses` | `[]` | Extension status keys omitted by `status:*`. Placing `status:<key>` directly still shows them. |

### Layout (`lines`)

Columns on a line are justified across the terminal width:

| Columns | Alignment |
| --- | --- |
| 1 | Left-aligned |
| 2 | First on the left, second on the right |
| 3 or more | First on the left, last on the right, remaining columns spaced evenly between them |

For example:

```json
[["cwd", "branch"], ["sessionName"], ["status:pi-usage.quota"], ["model", "thinking"]]
```

```
~/work/project (main)      Fix login      16%/5h ↺3h 30%/F ↺4d      claude-opus-5-5 • high
```

Items with no current value are omitted. A column with no visible items takes no gap, and a line with no visible items is skipped.

On narrow terminals, column gaps shrink down to `gap` first. If the line still overflows, items with a numeric `priority` drop in ascending order (lowest first). Items without a priority stay, and any remaining overflow is clipped from the right. When the first column alone exceeds the terminal width, it is truncated with `...`.

<details>
<summary>Pi's default footer as JSON</summary>

```json
{
  "lines": [
    [["cwd", "branch", "sessionName"]],
    [
      [
        "input",
        "output",
        "cacheRead",
        "cacheWrite",
        "cacheHit",
        "cost",
        "subscription",
        "context",
        "auto",
        "experimental"
      ],
      ["provider", "model", "thinking", "route"]
    ],
    [["status:*"]]
  ]
}
```

</details>

### Items

| Item | Description | Default output |
| --- | --- | --- |
| `cwd` | Working directory | `~/work/project` |
| `branch` | Current git branch | `(main)` |
| `sessionName` | Active session name | `• Fix login` |
| `input` | Total session input tokens | `↑12k` |
| `output` | Total session output tokens | `↓3.0k` |
| `cacheRead` | Total session cache read tokens | `R40k` |
| `cacheWrite` | Total session cache write tokens | `W1.0k` |
| `cacheHit` | Cache hit rate of the latest assistant response | `CH75.5%` |
| `cost` | Total session cost (shown when non-zero or on a subscription) | `$0.511` |
| `subscription` | Marker for subscription-backed providers | `(sub)` |
| `context` | Context usage share and window size | `25.0%/200k` |
| `auto` | Marker shown when auto-compaction is enabled | `(auto)` |
| `experimental` | Marker shown when `PI_EXPERIMENTAL=1` | `• xp` |
| `provider` | Active provider ID (hidden when only one provider is configured, unless `alwaysShow` is `true`) | `(claude-code)` |
| `model` | Active model ID (or `no-model`) | `claude-opus-5-5` |
| `thinking` | Thinking level for reasoning models (`thinking off` when disabled) | `• high` |
| `route` | Physical model routed to by a virtual model | `→ gpt-6.1-terra` |
| `status:<key>` | Status entry published by an extension under `<key>` (for example `status:pi-usage.quota`) | `16%/5h ↺3h` |
| `status:*` | All remaining status entries not placed by `status:<key>` or listed in `excludeStatuses`, sorted by key | |
| `text:<text>` | Literal text after the `text:` prefix (for example `text:│`) | `│` |

To track [pi-advisor-flow](https://pi.dev/packages/pi-advisor-flow) calls separately from the main model, put `status:advisor-usage` on [its own row](https://github.com/patrick-lindemann/pi-extensions/blob/main/packages/model-aliases/examples/advisor.md#show-advisor-usage).

Keep `status:*` on one of your lines if you want status entries from other extensions to appear automatically. Style a static item in `items` under its full name, such as `"text:│"`.

### Item styles (`items`)

Each key in `items` configures that item wherever it appears in `lines`. User fields override built-in defaults field by field.

| Key | Applies to | Description |
| --- | --- | --- |
| `format` | Any item | Template wrapping the value; must include `{value}` (for example `"⎇ {value}"`). |
| `color` | Any item | Pi theme color, CSS color name, `#rgb`/`#rrggbb` hex, or `"none"`. |
| `separator` | Any item | Text inserted before the item when another item precedes it in the same column. |
| `priority` | Any item | Drop order on narrow terminals; lower numbers disappear first. Built-in `provider` defaults to `0`. |
| `style` | `cwd` | Path format: `"home"` (`~/work/project`, default), `"full"`, or `"name"` (`project`). |
| `style` | `model` | `"id"` (default) or `"name"` for the model's display name, falling back to the ID. |
| `style` | `context` | `"percent"` (default, `25.0%/200k`), `"compact"` (`25.0%`), `"tokens"` (`50k/200k`) or `"remaining"` (`150k left`). Unknown counts show `?`. |
| `maxLines` | `status:*` | Set to `2` or more to wrap a single column of status items containing `status:*`. Default `1` clips as before. |
| `decimals` | `cost`, `cacheHit`, `context` | Whole number of decimal places from `0` to `100` (`3` for `cost`, `1` for `cacheHit` and `context`). |
| `alwaysShow` | `provider` | `true` shows the provider even when Pi has only one configured provider. |

Status entries (`status:<key>` and `status:*`) preserve the colors set by their extension by default (`"none"`). Setting another `color` strips their ANSI codes and applies the configured color. A style on `"status:*"` acts as a fallback for any status entry without its own entry in `items`.

For example, to keep a short model name and the remaining context above up to two rows of extension messages:

```json
{
  "lines": [[["model"], ["context"]], [["status:*"]]],
  "items": {
    "model": { "style": "name" },
    "context": { "style": "remaining" },
    "status:*": { "maxLines": 2 }
  }
}
```

Pi keeps each status together if it fits on a row. A longer status wraps within the available width. Wrapping takes precedence over dropping statuses by priority. Mixed or multi-column rows keep their usual layout.

### Context threshold colors (`contextColors`)

`contextColors` colors both `context` and `auto` based on context window usage and overrides their `items.*.color` setting. Set `"contextColors": false` to disable threshold coloring and use the normal item or footer color instead.

| Key | Default | Description |
| --- | --- | --- |
| `normal` | unset (inherits item or footer color) | Color at or below `warning.at`. |
| `warning` | `{ "at": 70, "color": "warning" }` | Applied when usage percentage is greater than `at` (`0` to `100`). |
| `critical` | `{ "at": 90, "color": "error" }` | Applied when usage percentage is greater than `at` (`0` to `100`). |

Every color field accepts a Pi theme color name, a CSS color name, a 3- or 6-digit hex code, or `"none"`.

## Limits

- `pi-footer` rebuilds Pi's built-in footer items from Pi's public extension API. Automated tests compare the default output against Pi's built-in footer so upstream changes fail the test suite.
- The default layout differs from Pi's built-in footer in two minor details: empty status entries are omitted rather than leaving a blank space or empty line, and the `...` truncation marker on an overflowing first column is rendered in `dim` rather than uncolored.
- Extensions control only the footer. Widgets above and below the editor, the editor itself, and the terminal title remain managed by Pi and the extensions that set them.

## Development

See [CONTRIBUTING.md](https://github.com/patrick-lindemann/pi-extensions/blob/main/CONTRIBUTING.md).
