# pi-session-name

Name Pi sessions automatically. When you send the first prompt of a session that has no name, a model writes a short title for it. The title becomes the session name, which the session selector, the footer and the terminal title show.

The turn does not wait for the title. If no model gives a title, the first line of the prompt becomes the name. A session that has a name keeps it, also when you set one with `/name` while the title is written.

## Configure

Create `~/.pi/agent/session-name.json`. All keys are optional:

```json
{
  "model": "alias/fast",
  "maxWords": 6,
  "maxLength": 60,
  "notify": true
}
```

| Key | Default | Description |
| --- | --- | --- |
| `model` | `null` | The model that writes the title, as `provider/id`. `null` uses the session's model. |
| `maxWords` | `6` | The maximum number of words that the model is told to use. |
| `maxLength` | `60` | The maximum number of characters in the name. A longer title ends with `…`. |
| `notify` | `true` | Show "Session named: …" when the session gets its name. |

The `alias/<name>` models of [pi-model-aliases](https://www.npmjs.com/package/@patrick-lindemann/pi-model-aliases) work for `model`. If the model is not available or its request fails, the session's model writes the title, and Pi shows a warning once per session. Pi counts the tokens of the request in the session's usage.

Run `/reload` after you change the file. Pi shows an error at session start if the file is not valid.

## Commands

`/session-name` writes a new name from the first user message of the current branch. It replaces the current name. To set a name yourself, use Pi's `/name`.

## Limits

The model sees only the first prompt, cut to 1000 characters. It does not see Pi's system prompt, the tools or images.

## Install

Requires Pi 1.8 or later.

```sh
pi install npm:@patrick-lindemann/pi-session-name
```

## Develop

See [CONTRIBUTING.md](https://github.com/patrick-lindemann/pi-extensions/blob/main/CONTRIBUTING.md) in the repository root.
