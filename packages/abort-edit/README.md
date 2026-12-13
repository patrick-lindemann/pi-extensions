# pi-abort-edit: restore your last prompt with Esc

[![npm](https://img.shields.io/npm/v/%40patrick-lindemann%2Fpi-abort-edit)](https://www.npmjs.com/package/@patrick-lindemann/pi-abort-edit)
[![Pi](https://img.shields.io/badge/pi-1.2%2B-blue)](https://pi.dev)
[![License](https://img.shields.io/npm/l/%40patrick-lindemann%2Fpi-abort-edit)](https://github.com/patrick-lindemann/pi-extensions/blob/main/LICENSE)
[![CI](https://github.com/patrick-lindemann/pi-extensions/actions/workflows/ci.yml/badge.svg)](https://github.com/patrick-lindemann/pi-extensions/actions/workflows/ci.yml)

Forgot a constraint right after hitting Enter? Press Esc to interrupt [Pi](https://pi.dev) while it's still thinking. You can edit and resend your last message without retyping it.

![Esc restores a migration request. The user adds a constraint before resending.](https://raw.githubusercontent.com/patrick-lindemann/pi-extensions/main/packages/abort-edit/docs/demo.gif)

By default, this works until Pi starts a reply or calls a tool. If you've already started typing a new draft, Pi leaves it alone.

## Install

Requires Pi 1.2 or later.

```sh
pi install npm:@patrick-lindemann/pi-abort-edit
```

To try it for one session without loading other extensions:

```sh
pi --no-extensions -e npm:@patrick-lindemann/pi-abort-edit
```

The extension runs `/abort-edit-rewind` internally after cancellation. It marks the branch so the interrupted turn stays out of context even after you resume. You don't need to bind a key.

For `/clear` and `/exit` too, see [shortcuts for people switching to Pi](https://github.com/patrick-lindemann/pi-extensions/blob/main/packages/command-aliases/examples/shortcuts.md).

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

## Development

See [CONTRIBUTING.md](https://github.com/patrick-lindemann/pi-extensions/blob/main/CONTRIBUTING.md).
