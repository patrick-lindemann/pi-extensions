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

- `model` (`null`): `provider/id` that writes the recap, or `null` for the session's model. `alias/<name>` works.
- `maxTokens` (`256`): maximum output tokens for the recap.
- `prompt` (`null`): custom instruction prompt, or `null` for the built-in prompt.
- `triggers`: `enabled` (`true`, `false` keeps `/recap` only), `awaySeconds` (`90`, min 5), `idleSeconds` (`120`, min 5), `focusReporting` (`true`), `onResume` (`true`), `duringActive` (`false`), `minAssistantWords` (`30`, `0` disables threshold).
- `context`: `recentMessages` (`30`), `includeInitialTask` (`true`), `includeSummary` (`true`).
- `display`: `header` (`"✦ recap"`), `headerColor` (`"accent"`), `bodyColor` (`"dim"`), `placement` (`"auto"`, `"aboveEditor"`, `"belowEditor"`, `"transcript"`), `showStatus` (`true`).

If the configured model is not available or its request fails, the session's model writes the recap, and Pi shows a warning once per session. Pi counts the tokens of the request in the session's usage.

Changes take effect on the next session start. Pi shows a warning at session start if the file has invalid or unknown settings.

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
