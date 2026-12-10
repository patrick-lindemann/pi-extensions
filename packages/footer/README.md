# pi-footer

A [pi](https://github.com/earendil-works/pi-coding-agent) extension that lets you
lay out pi's footer. Place each part of the footer and each extension's status
entry in any column of any line, give it a format, color and separator, or leave
it out.

![Screenshot](docs/screenshot.png)

Without a configuration, the footer looks exactly like pi's own footer.

## Install

```bash
pi install npm:@patrick-lindemann/pi-footer
```

Only one extension can replace pi's footer. Do not combine this extension with
another footer extension.

## Configuration

Create `~/.pi/agent/footer.json` and run `/reload` after each change. Invalid
parts are skipped, and pi shows a warning that names them. The file may have a
`$schema` key.

```json
{
  "lines": [
    [["cwd", "branch", "sessionName"]],
    [
      ["input", "output", "context", "status:pi-usage.tps", "status:pi-usage.usage"],
      ["model", "thinking"]
    ],
    [["status:*"]]
  ],
  "items": {
    "branch": { "format": "⎇ {value}", "color": "accent" },
    "status:pi-usage.tps": { "separator": " │ " }
  }
}
```

### `lines`

A line is a list of columns, and a column is a list of items. The columns spread
across the line like justified text:

| Columns | Result |
| --- | --- |
| 1 | left-aligned |
| 2 | one on the left, one on the right |
| 3 or more | first on the left, last on the right, the rest spread evenly between them |

```json
[["cwd", "branch"], ["sessionName"], ["status:pi-usage.usage"], ["model", "thinking"]]
```

```
~/work/project (main)      Fix login      16%/5h ↺3h 30%/F ↺4d      claude-opus-5-5 • high
```

Items without a value are left out. A column without visible items disappears,
and a line without visible items is skipped.

### Items

| Item | Value | Pi shows |
| --- | --- | --- |
| `cwd` | working directory | `~/work/project` |
| `branch` | git branch | `(main)` |
| `sessionName` | session name | `• Fix login` |
| `input` | input tokens of the session | `↑12k` |
| `output` | output tokens | `↓3.0k` |
| `cacheRead` | cache read tokens | `R40k` |
| `cacheWrite` | cache write tokens | `W1.0k` |
| `cacheHit` | cache hit rate of the last response | `CH75.5%` |
| `cost` | session cost | `$0.511` |
| `subscription` | marker for a subscription | `(sub)` |
| `context` | context use, colored near the limit | `25.0%/200k` |
| `auto` | marker for auto-compaction | `(auto)` |
| `experimental` | marker for `PI_EXPERIMENTAL=1` | `• xp` |
| `provider` | provider, when pi knows more than one | `(claude-code)` |
| `model` | model | `claude-opus-5-5` |
| `thinking` | thinking level of a reasoning model | `• high` |
| `route` | model that a virtual model routed to | `→ gpt-6.1-terra` |
| `status:<key>` | the status entry an extension set with this key | `TPS58` |
| `status:*` | every status entry that no other item places, sorted by key | |
| `text:<text>` | the text after `text:` | `│` |

Keep `status:*` on some line. Without it, status entries of extensions you did
not list do not appear. `status:*` also leaves out the entries whose key is in
`excludeStatuses`. An item `status:<key>` shows them again.

A `text:` item shows fixed text, for example `│`. Style it in `items` by its
full name, `"text:│"`.

### `items`

Sets the style of an item once, by name. The style applies wherever the item
appears.

| Setting | Meaning |
| --- | --- |
| `format` | template around the value, for example `"⎇ {value}"` |
| `color` | pi theme color, CSS color name, hex value, or `"none"` |
| `separator` | text before the item when an item precedes it in the same column |
| `priority` | on a narrow terminal, items with a priority disappear, lowest first |
| `style` | only for `cwd`: `"home"` (`~/work/project`), `"full"` or `"name"` (`project`) |
| `decimals` | digits after the decimal point, only for `cost` (`3`), `cacheHit` and `context` (`1`) |
| `alwaysShow` | only for `provider`: `true` shows the provider although pi knows a single provider |

Built-in items start with pi's formats and separators, for example `branch` with
`"({value})"` and `thinking` with `" • "`. Your settings replace them field by
field. `provider` has priority `0`, so it disappears first, as in pi.

Status entries keep the colors their extension set. A `color` replaces them. Set
a style on `status:*` to style every status entry that has no style of its own.

### Global settings

| Setting | Meaning | Default |
| --- | --- | --- |
| `separator` | text between two items of a column | `" "` |
| `gap` | smallest number of spaces between two columns | `2` |
| `color` | color of pi's items and of all separators | `"dim"` |
| `contextColors` | colors of `context` and `auto` by context share, or `false` to color them like the other items | see below |
| `excludeStatuses` | keys of the status entries that `status:*` leaves out | `[]` |

`contextColors` colors the context value and `(auto)`. A share above the
`critical` threshold gets the `critical` color, a share above the `warning`
threshold gets the `warning` color, and a lower share gets the `normal` color.
These colors win over a configured `color`. The default is pi's footer:

```json
"contextColors": {
  "normal": "dim",
  "warning": { "at": 70, "color": "warning" },
  "critical": { "at": 90, "color": "error" }
}
```

Each color is a pi theme color, CSS color name, hex value or `"none"`.

### Narrow terminals

When a line does not fit, the gaps between columns shrink to `gap` first. Then
items with a priority disappear, lowest first. Then the line is clipped from the
right, as in pi. When the first column alone is too wide, it is clipped with
`...`.

### Pi's footer as a configuration

```json
{
  "lines": [
    [["cwd", "branch", "sessionName"]],
    [
      ["input", "output", "cacheRead", "cacheWrite", "cacheHit", "cost", "subscription", "context", "auto", "experimental"],
      ["provider", "model", "thinking", "route"]
    ],
    [["status:*"]]
  ]
}
```

## Caveats

The extension recomputes pi's footer items from pi's public extension API. The
tests compare the default layout with pi's own footer, text and colors, so a
change in a new pi version shows up as a failing test.

The default layout differs from pi's footer in two details. Empty status
entries are left out, where pi shows an extra space or an empty line. When the
stats are clipped, the `...` is dim, where pi leaves it uncolored.

Extensions only get pi's footer. Widgets above and below the editor, the editor
and the terminal title stay with pi and the extensions that set them.
