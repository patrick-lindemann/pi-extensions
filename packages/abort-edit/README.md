# pi-abort-edit

Press Esc before Pi produces reply text or calls a tool. If the editor is empty, Pi returns the prompt to the editor and removes the interrupted turn from the active chat. Edit the prompt and submit it again, or clear it and write a new one.

Thinking alone does not prevent recall. The extension leaves the turn alone after reply text or a tool call, or if the editor has a draft or the prompt has images. It does not undo file changes.

The interrupted turn stays in Pi's session tree and can still appear in the editor's Up-arrow history. It is not sent with the next prompt, even if you quit and resume first.

## Configure

Create `~/.pi/agent/abort-edit.json`. All keys are optional:

```json
{
  "rewindOnError": false,
  "allowAfterPartialText": false
}
```

| Key | Default | Description |
| --- | --- | --- |
| `rewindOnError` | `false` | Also rewind when a run ends with an error before any tool call. |
| `allowAfterPartialText` | `false` | Allow rewinding even after the assistant has streamed reply text. |

Changes take effect on the next session start. Pi shows a warning at session start if the file has invalid or unknown settings.

## Install

Requires Pi 1.6 or later.

```sh
pi install npm:@patrick-lindemann/pi-abort-edit
```

To try it for one session without loading other extensions:

```sh
pi --no-extensions -e npm:@patrick-lindemann/pi-abort-edit
```

## Develop

See [CONTRIBUTING.md](https://github.com/patrick-lindemann/pi-extensions/blob/main/CONTRIBUTING.md) in the repository root.
