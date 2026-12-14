# pi-session-recap: a session summary when you return to Pi

[![npm](https://img.shields.io/npm/v/%40patrick-lindemann%2Fpi-session-recap)](https://www.npmjs.com/package/@patrick-lindemann/pi-session-recap)
[![Pi](https://img.shields.io/badge/pi-1.8%2B-blue)](https://pi.dev)
[![License](https://img.shields.io/npm/l/%40patrick-lindemann%2Fpi-session-recap)](https://github.com/patrick-lindemann/pi-extensions/blob/main/LICENSE)
[![CI](https://github.com/patrick-lindemann/pi-extensions/actions/workflows/ci.yml/badge.svg)](https://github.com/patrick-lindemann/pi-extensions/actions/workflows/ci.yml)

Return to a [Pi](https://pi.dev) session and see what you were working on and what to try next. Run `/recap` to get a summary above the editor at any time.

```sh
pi install npm:@patrick-lindemann/pi-session-recap
```

![After /recap, Pi suggests testing two requests with the same order ID.](https://raw.githubusercontent.com/patrick-lindemann/pi-extensions/main/packages/session-recap/docs/demo.gif)

Each new recap uses a separate model request that can include tool results. To turn off automatic requests, set `triggers.enabled` to `false`. [See the manual setup and how to pair it with session titles](https://github.com/patrick-lindemann/pi-extensions/blob/main/packages/session-recap/examples/sessions.md).

## When does Pi write a recap?

Automatic recaps start in four situations:

- The terminal window stays out of focus for `triggers.awaySeconds` (default `90`).
- The agent finishes a turn while the terminal is out of focus. The recap starts 3 seconds later.
- The terminal does not report focus changes, and `triggers.idleSeconds` (default `120`) pass after a turn with no input.
- You open a session that has history with `pi -c`, `/resume`, or `/fork`. Passing an initial prompt on the command line (such as `pi -c "fix tests"`) skips the recap.

An automatic recap runs only if the agent called a tool or wrote at least `triggers.minAssistantWords` (default `30`) words since your last message. If the agent is still running when the away delay ends, the recap waits until the run finishes unless `triggers.duringActive` is `true`.

Run `/recap` to generate a recap at once, bypassing the activity threshold.

Each recap is stored in the session file as a `session-recap` custom entry with `text` and `model`. When you reopen the session and nothing new was added after that entry, Pi shows the saved text directly without calling a model. Saving the entry restores the file's `atime` and `mtime`, so `pi -c` and the session picker keep their existing order.

The widget disappears when you submit input, start a run, compact the session or navigate with `/tree`. It works in both regular and fullscreen mode. Pi doesn't add the recap to the model's conversation.

## Try it for one session

To load only this extension:

```sh
pi --no-extensions -e npm:@patrick-lindemann/pi-session-recap
```

## Configuration

Create `~/.pi/agent/session-recap.json` (or `$PI_CODING_AGENT_DIR/session-recap.json`). All keys are optional. Changes take effect on the next session start, or after `/reload`. Invalid values fall back to defaults, and invalid or unknown keys show a warning at session start.

<details>
<summary>Full config example</summary>

```json
{
  "model": null,
  "fallbackToSessionModel": true,
  "maxTokens": 1024,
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
    "format": "Recap: {text}",
    "color": "dim",
    "placement": "aboveEditor",
    "showStatus": true
  }
}
```

</details>

### Top-level settings

| Key | Default | Description |
| --- | --- | --- |
| `model` | `null` | Use a `provider/id`, a role such as `alias/fast` from [pi-model-aliases](https://pi.dev/packages/@patrick-lindemann/pi-model-aliases), or `null` for the session's active model. |
| `fallbackToSessionModel` | `true` | Set to `false` to skip a recap if the configured model is missing or fails. |
| `maxTokens` | `1024` | Maximum output tokens for the recap request. Replies cut off at the token limit are discarded. |
| `prompt` | `null` | Custom instruction prompt, or `null` to ask for 1 to 3 sentences in your language. |
| `triggers` | see below | Automatic trigger timings, focus reporting, resume behavior, and activity threshold. |
| `context` | see below | Conversation window and broader context included in the recap request. |
| `display` | see below | Header text, colors, TUI placement, and status indicator. |

By default, if the configured `model` is unavailable or fails, `pi-session-recap` falls back to the session's active model and shows a warning once per session. Recap tokens are recorded in the session's usage under the `session-recap` kind.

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
| `includeInitialTask` | `true` | Includes the first active user request (starting from compaction when compacted, after context edits) when it falls outside `recentMessages`. |
| `includeSummary` | `true` | Includes the latest active compaction or branch summary. |

### `display`

| Key | Default | Description |
| --- | --- | --- |
| `format` | `"Recap: {text}"` | Must include `{text}`. Try `"{project}: {text}"` to show the working directory's name. Pi inserts it locally after generating the recap. |
| `color` | `"dim"` | Text color for the recap and status messages. Accepts Pi theme colors or `#rgb` / `#rrggbb` hex. |
| `placement` | `"aboveEditor"` | Widget placement in both regular and fullscreen modes: `"aboveEditor"` or `"belowEditor"`. |
| `showStatus` | `true` | Shows `Drafting recap…` in the recap view during manual (`/recap`) and idle recaps. |

## Limits

- Recap requests see only the last `recentMessages` messages, the initial request of the branch, and the latest compaction or branch summary. Pi's system prompt and tool definitions are excluded.
- Tool results longer than 4,000 characters keep only their first and last 2,000 characters; initial requests longer than 8,000 characters keep their first and last 4,000.
- Requests send no reasoning level and use `cacheRetention: "none"`, so they do not write to the prompt cache.
- Focus reporting works in most terminals. Apple Terminal reports focus changes only partially, so the idle fallback applies there. In tmux, add `set -g focus-events on` to `~/.tmux.conf`.

## Credits

Parts of the code derive from [`@tmustier/pi-session-recap`](https://github.com/tmustier/pi-extensions) by Thomas Mustier, used under the MIT License. The notice is in the header of `src/context.ts` and `src/extension.ts`.

## Development

See [CONTRIBUTING.md](https://github.com/patrick-lindemann/pi-extensions/blob/main/CONTRIBUTING.md).
