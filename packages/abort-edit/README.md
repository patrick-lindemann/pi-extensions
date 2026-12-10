# pi-abort-edit

[![npm](https://img.shields.io/npm/v/%40patrick-lindemann%2Fpi-abort-edit)](https://www.npmjs.com/package/@patrick-lindemann/pi-abort-edit)
[![Pi](https://img.shields.io/badge/pi-1.6%2B-blue)](https://pi.dev)
[![License](https://img.shields.io/npm/l/%40patrick-lindemann%2Fpi-abort-edit)](https://github.com/patrick-lindemann/pi-extensions/blob/main/LICENSE)
[![CI](https://github.com/patrick-lindemann/pi-extensions/actions/workflows/ci.yml/badge.svg)](https://github.com/patrick-lindemann/pi-extensions/actions/workflows/ci.yml)

Recall an interrupted prompt back into the editor in [Pi](https://pi.dev). When you press `Esc` before reply text or a tool call starts, `pi-abort-edit` puts your prompt back in the editor and removes the turn.

## Features

- Returns an aborted prompt to the editor and removes the interrupted turn from the active chat branch.
- Allows recall while the model is still thinking, before reply text or a tool call begins.
- Preserves any draft already typed in the editor instead of overwriting it.
- Optional rewind when a run ends with an error (`rewindOnError`).
- Optional recall after partial reply text has streamed (`allowAfterPartialText`).
- Appends a branch marker so the aborted turn stays out of context after you quit and resume.

## Usage

Press `Esc` while Pi is waiting on the model or still thinking. If the editor is empty, Pi puts the prompt back into the editor and removes the interrupted turn from the active chat. Edit the prompt and submit it again, or clear the editor and write a new one.

You do not need a slash command or extra keybinding. `pi-abort-edit` registers an internal `/abort-edit-rewind` command and runs it automatically when an eligible turn settles.

## Install

Requires Pi 1.6 or later.

```sh
pi install npm:@patrick-lindemann/pi-abort-edit
```

To try it for one session without loading other extensions:

```sh
pi --no-extensions -e npm:@patrick-lindemann/pi-abort-edit
```

## Configuration

Create `~/.pi/agent/abort-edit.json` (or `$PI_CODING_AGENT_DIR/abort-edit.json`). All keys are optional. Changes take effect on the next session start. Invalid values fall back to defaults and unknown keys show a warning at session start.

```json
{
  "rewindOnError": false,
  "allowAfterPartialText": false
}
```

| Key | Default | Description |
| --- | --- | --- |
| `rewindOnError` | `false` | Also rewind when a run ends with an error before reply text or a tool call. |
| `allowAfterPartialText` | `false` | Allow rewinding even after the assistant has streamed reply text. |

## Limits

- Does not undo file changes or other side effects.
- Active only in Pi's TUI mode.
- Leaves the turn alone if the editor already has text, if the prompt has attached images, if a tool call started, or if a steering or follow-up message was delivered during the run.
- The interrupted turn stays in Pi's session tree and can appear in Up-arrow history. Pi does not send it with the next prompt.

## Develop

See [CONTRIBUTING.md](https://github.com/patrick-lindemann/pi-extensions/blob/main/CONTRIBUTING.md) in the repository root.
