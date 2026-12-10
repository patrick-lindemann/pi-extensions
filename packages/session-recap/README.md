# pi-session-recap

Show a short recap of a Pi session when you come back to it. The recap gives the high-level task and the next step in 1 to 3 sentences. In fullscreen mode it appears at the end of the transcript, in regular mode above the editor. It disappears when you send a message or the agent starts work. The model never sees it.

A recap starts in these cases:

- The terminal window is out of focus for `awaySeconds`.
- The agent ends a turn while the terminal window is out of focus. The recap starts 3 seconds later.
- The terminal does not report focus changes, and `idleSeconds` go by after a turn with no input.
- You open a session that has history, for example with `pi -c`, `/resume` or `/fork`. A prompt on the command line prevents it.

An automatic recap starts only if the agent called a tool or wrote at least 30 words since your last message. If the agent runs when the delay ends, the recap waits for the run to end.

Each recap is saved in the session as a `session-recap` custom entry with `text` and `model`. When you open the session again and no message, compaction, branch summary or context edit came after it, Pi shows the saved recap without a model request. A saved recap keeps the modification time of the session file, so `pi -c` opens the same session as before.

Based on pi-session-recap by Thomas Mustier, MIT.

## Configure

Create `~/.pi/agent/session-recap.json`. All keys are optional:

```json
{
  "model": "alias/fast",
  "awaySeconds": 90,
  "idleSeconds": 120
}
```

| Key | Default | Description |
| --- | --- | --- |
| `model` | `null` | The model that writes the recap, as `provider/id`. `null` uses the session's model. |
| `awaySeconds` | `90` | Seconds out of focus before a recap starts. At least 5. |
| `idleSeconds` | `120` | Seconds after a turn before a recap starts, if the terminal does not report focus changes. At least 5. |
| `focusReporting` | `true` | Ask the terminal to report focus changes. With `false`, only the idle delay starts a recap. |
| `duringActive` | `false` | Write the recap while the agent runs. Such a recap is shown but not saved. |
| `enabled` | `true` | Write recaps automatically. With `false`, only `/recap` writes one. |

The `alias/<name>` models of [pi-model-aliases](https://www.npmjs.com/package/@patrick-lindemann/pi-model-aliases) work for `model`. If the model is not available or its request fails, the session's model writes the recap, and Pi shows a warning once per session. Pi counts the tokens of the request in the session's usage.

Run `/reload` after you change the file. Pi shows an error at session start if the file is not valid.

## Commands

`/recap` writes a recap at once, also when the agent did little since your last message.

## Limits

The model sees the last 30 messages of the context, the first request of the branch and the latest compaction or branch summary. Long tool results and long first requests keep only their start and end. The model does not see Pi's system prompt or the tools. The request asks for no reasoning level and writes nothing to the prompt cache.

Focus reporting works in most terminals. Apple Terminal reports focus changes only partly, so the idle delay applies there. In tmux, add `set -g focus-events on` to `~/.tmux.conf`.

## Install

Requires Pi 1.8 or later.

```sh
pi install npm:@patrick-lindemann/pi-session-recap
```

## Develop

See [CONTRIBUTING.md](https://github.com/patrick-lindemann/pi-extensions/blob/main/CONTRIBUTING.md) in the repository root.
