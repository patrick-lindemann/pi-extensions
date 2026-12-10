# pi-session-recap

[![npm](https://img.shields.io/npm/v/%40patrick-lindemann%2Fpi-session-recap)](https://www.npmjs.com/package/@patrick-lindemann/pi-session-recap)
[![Pi](https://img.shields.io/badge/pi-1.8%2B-blue)](https://pi.dev)
[![License](https://img.shields.io/npm/l/%40patrick-lindemann%2Fpi-session-recap)](https://github.com/patrick-lindemann/pi-extensions/blob/main/LICENSE)
[![CI](https://github.com/patrick-lindemann/pi-extensions/actions/workflows/ci.yml/badge.svg)](https://github.com/patrick-lindemann/pi-extensions/actions/workflows/ci.yml)

Show a short recap of your [Pi](https://pi.dev) session when you return to it. `pi-session-recap` summarizes the current task and next step in 1 to 3 sentences, displays it in the TUI without adding it to the model's conversation, and clears it as soon as you type or the agent starts work.

## Features

- Triggers on terminal focus loss (`awaySeconds`), post-turn completion while unfocused, idle time (`idleSeconds`) when focus events are unavailable, and session resume (`pi -c`, `/resume`, `/fork`).
- On-demand `/recap` command that runs at any time, even after short replies.
- Saves each recap as a `session-recap` custom entry and restores the session file's modification time, so `pi -c` keeps opening the same session.
- Reuses the saved recap on resume without a model call when no new messages, compactions, branch summaries, or context edits came after it.
- Places the recap at the end of the scrollable transcript in fullscreen mode and above the editor in regular mode, or at a fixed position you choose.
- Supports a dedicated recap model (including `alias/<name>`) with fallback to the session's active model, custom prompts, and configurable context limits.

## Usage

Automatic recaps start in four situations:

- The terminal window stays out of focus for `triggers.awaySeconds` (default `90`).
- The agent finishes a turn while the terminal is out of focus. The recap starts 3 seconds later.
- The terminal does not report focus changes, and `triggers.idleSeconds` (default `120`) pass after a turn with no input.
- You open a session that has history with `pi -c`, `/resume`, or `/fork`. Passing an initial prompt on the command line (such as `pi -c "fix tests"`) skips the recap.

An automatic recap runs only if the agent called a tool or wrote at least `triggers.minAssistantWords` (default `30`) words since your last message. If the agent is still running when the away delay ends, the recap waits until the run finishes unless `triggers.duringActive` is `true`.

Run `/recap` to generate a recap at once, bypassing the activity threshold.

Each recap is stored in the session file as a `session-recap` custom entry with `text` and `model`. When you reopen the session and nothing new was added after that entry, Pi shows the saved text directly without calling a model. Saving the entry restores the file's `atime` and `mtime`, so `pi -c` and the session picker keep their existing order.

The recap disappears when you submit input or the agent starts a new run. The model never sees it.

## Install

```sh
pi install npm:@patrick-lindemann/pi-session-recap
```

To try it for one session without other extensions:

```sh
pi --no-extensions -e npm:@patrick-lindemann/pi-session-recap
```

## Configuration

Create `~/.pi/agent/session-recap.json` (or `$PI_CODING_AGENT_DIR/session-recap.json`). All keys are optional. Changes take effect on the next session start, or after `/reload`. Invalid values fall back to defaults, and invalid or unknown keys show a warning at session start.

<details>
<summary>Full config example</summary>

```json
{
  "model": "alias/fast",
  "maxTokens": 256,
  "prompt": null,
  "triggers": {
    "enabled": true,
    "awaySeconds": 90,
    "idleSeconds": 120,
    "focusReporting": true,
    "onResume": true,
    "duringActive": false,
    "minAssistantWords": 30
  },
  "context": {
    "recentMessages": 30,
    "includeInitialTask": true,
    "includeSummary": true
  },
  "display": {
    "header": "✦ recap",
    "headerColor": "accent",
    "bodyColor": "dim",
    "placement": "auto",
    "showStatus": true
  }
}
```

</details>

### Top-level settings

| Key | Default | Description |
| --- | --- | --- |
| `model` | `null` | `provider/id` of the model that writes recaps (`alias/<name>` works), or `null` to use the session's active model. |
| `maxTokens` | `256` | Maximum output tokens for the recap request. Replies cut off at the token limit are discarded. |
| `prompt` | `null` | Custom instruction prompt, or `null` for the built-in 1 to 3 sentence prompt. |
| `triggers` | see below | Automatic trigger timings, focus reporting, resume behavior, and activity threshold. |
| `context` | see below | Conversation window and broader context included in the recap request. |
| `display` | see below | Header text, colors, TUI placement, and status indicator. |

If the configured `model` is unavailable or fails, `pi-session-recap` falls back to the session's active model and shows a warning once per session. Recap tokens are recorded in the session's usage under the `session-recap` kind.

### `triggers`

| Key | Default | Description |
| --- | --- | --- |
| `enabled` | `true` | `false` disables all automatic triggers while keeping `/recap`. |
| `awaySeconds` | `90` | Seconds the terminal must stay unfocused before drafting a recap. Minimum `5`. |
| `idleSeconds` | `120` | Seconds after a turn with no input when the terminal does not report focus events. Minimum `5`. |
| `focusReporting` | `true` | Enables DECSET 1004 terminal focus reporting (`\x1b[?1004h`). |
| `onResume` | `true` | Shows a saved or generated recap when opening a session with history (`pi -c`, `/resume`, `/fork`). |
| `duringActive` | `false` | `true` allows an away recap to run while the agent is active (shown in the UI without saving mid-run). |
| `minAssistantWords` | `30` | Minimum assistant words since the last user message when no tool call occurred. `0` disables the threshold. |

### `context`

| Key | Default | Description |
| --- | --- | --- |
| `recentMessages` | `30` | Number of recent projected messages included in the recap request. |
| `includeInitialTask` | `true` | Includes the branch's first user request (after context edits) when it falls outside `recentMessages`. |
| `includeSummary` | `true` | Includes the latest active compaction or branch summary. |

### `display`

| Key | Default | Description |
| --- | --- | --- |
| `header` | `"✦ recap"` | Label shown above the recap text. |
| `headerColor` | `"accent"` | Color for `header`. Accepts Pi theme colors or `#rgb` / `#rrggbb` hex. |
| `bodyColor` | `"dim"` | Color for the recap body. Accepts Pi theme colors or `#rgb` / `#rrggbb` hex. |
| `placement` | `"auto"` | Where to render the recap: `"auto"` (transcript in fullscreen, above editor otherwise), `"aboveEditor"`, `"belowEditor"`, or `"transcript"`. |
| `showStatus` | `true` | Shows `✦ drafting recap…` in Pi's status line during manual (`/recap`) and idle recaps. |

## Limits

- Recap requests see only the last `recentMessages` messages, the initial request of the branch, and the latest compaction or branch summary. Pi's system prompt and tool definitions are excluded.
- Tool results longer than 4,000 characters keep only their first and last 2,000 characters; initial requests longer than 8,000 characters keep their first and last 4,000.
- Requests send no reasoning level and use `cacheRetention: "none"`, so they do not write to the prompt cache.
- Focus reporting works in most terminals. Apple Terminal reports focus changes only partially, so the idle fallback applies there. In tmux, add `set -g focus-events on` to `~/.tmux.conf`.

## Credits

Based on `pi-session-recap` by Thomas Mustier (MIT).

## Develop

See [CONTRIBUTING.md](https://github.com/patrick-lindemann/pi-extensions/blob/main/CONTRIBUTING.md) in the repository root.
