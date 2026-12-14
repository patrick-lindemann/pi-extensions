# pi-session-name: automatic session titles for Pi

[![npm](https://img.shields.io/npm/v/%40patrick-lindemann%2Fpi-session-name)](https://www.npmjs.com/package/@patrick-lindemann/pi-session-name)
[![Pi](https://img.shields.io/badge/pi-1.8%2B-blue)](https://pi.dev)
[![License](https://img.shields.io/npm/l/%40patrick-lindemann%2Fpi-session-name)](https://github.com/patrick-lindemann/pi-extensions/blob/main/LICENSE)
[![CI](https://github.com/patrick-lindemann/pi-extensions/actions/workflows/ci.yml/badge.svg)](https://github.com/patrick-lindemann/pi-extensions/actions/workflows/ci.yml)

Find “Fix duplicate receipts” in `/resume` instead of scanning the first few lines of a long prompt. [Pi](https://pi.dev) shows the title in the session picker, footer and terminal title.

![Pi names the session Fix duplicate receipts while the first reply is still in progress.](https://raw.githubusercontent.com/patrick-lindemann/pi-extensions/main/packages/session-name/docs/demo.gif)

Pi skips standalone greetings such as “hi” and waits for a task. By default, the first task in an unnamed session starts a separate model request in the background. Pi records the tokens it uses. If you set a name with `/name` while the request runs, your name wins.

## Rename a session

Run `/auto-name` to generate a new name from the active context (starting from the latest compaction when compacted, with context edits applied) and replace the current name. Pass optional instructions to guide that run, for example `/auto-name max 3 words`. To set a custom name yourself, use Pi's built-in `/name`.

## Install

```sh
pi install npm:@patrick-lindemann/pi-session-name
```

To try it for one session without other extensions:

```sh
pi --no-extensions -e npm:@patrick-lindemann/pi-session-name
```

If you have several sessions open in the same directory, [pi-intercom](https://pi.dev/packages/pi-intercom) shows their titles in the `/intercom` picker. Use `"mode": "heuristic"` to name them from the first prompt without a model call.

To see a summary when you reopen the session, [pair titles with pi-session-recap](https://github.com/patrick-lindemann/pi-extensions/blob/main/packages/session-recap/examples/sessions.md).

## Configuration

Create `~/.pi/agent/session-name.json` (or `$PI_CODING_AGENT_DIR/session-name.json`). All keys are optional. Changes take effect on the next session start. Invalid values fall back to defaults and unknown keys produce a warning at session start.

To use a smaller model for titles, set `model` to a `provider/model` from `pi --list-models` or an alias you've configured with [pi-model-aliases](https://pi.dev/packages/@patrick-lindemann/pi-model-aliases).

```json
{
  "mode": "model",
  "model": null,
  "fallbackToSessionModel": true,
  "maxWords": 6,
  "maxLength": 60,
  "maxInputChars": 1000,
  "notify": true,
  "fallbackToHeuristic": true,
  "renameAfterTurns": 0,
  "prompt": null
}
```

| Key | Default | Description |
| --- | --- | --- |
| `mode` | `"model"` | `"heuristic"` takes the first non-empty line of the prompt without a model call. It also keeps `/auto-name` local. Use `/name` for a custom title. |
| `fallbackToSessionModel` | `true` | Set to `false` to skip the second model when a configured model fails. `fallbackToHeuristic` still applies. |
| `model` | `null` | Model that writes the title as `provider/id` (for example `alias/fast`). `null` uses the active session model. |
| `maxWords` | `6` | Maximum words requested in the title instruction via `{maxWords}`. |
| `maxLength` | `60` | Maximum characters in the final title. Longer titles end with `…`. |
| `maxInputChars` | `1000` | Maximum characters of prompt text sent to the model. |
| `notify` | `true` | Show `Session named: …` when the session gets its name. |
| `fallbackToHeuristic` | `true` | Use the first non-empty line of the prompt when no model returns a title. `/auto-name` keeps an existing name instead. |
| `renameAfterTurns` | `0` | Rename once when the branch reaches this many user turns (or on the next prompt of a resumed branch that is already past it), unless you changed the name with `/name`. `0` disables it. |
| `prompt` | `null` | Custom title instruction (supports `{maxWords}`), sent after the conversation snippet. `null` uses the built-in instruction. |

If the configured `model` is missing or its request fails, `pi-session-name` warns once per session. By default it tries the active session model next. Set `"mode": "heuristic"` for local titles even when a model is available. The first line can appear in the terminal title, so keep secrets out of it.

## Limits

- The model receives only active user prompt text from Pi's session projection (starting from the latest compaction when compacted, with context edits applied), bounded to `maxInputChars`. It does not see Pi's system prompt, assistant replies, tool calls, or images.
- Title replies use `cacheRetention: "none"` and are capped at 1,024 output tokens; only the first non-empty line is used.

## Development

See [CONTRIBUTING.md](https://github.com/patrick-lindemann/pi-extensions/blob/main/CONTRIBUTING.md).
