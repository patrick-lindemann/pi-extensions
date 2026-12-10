# pi-session-name

[![npm](https://img.shields.io/npm/v/%40patrick-lindemann%2Fpi-session-name)](https://www.npmjs.com/package/@patrick-lindemann/pi-session-name)
[![Pi](https://img.shields.io/badge/pi-1.8%2B-blue)](https://pi.dev)
[![License](https://img.shields.io/npm/l/%40patrick-lindemann%2Fpi-session-name)](https://github.com/patrick-lindemann/pi-extensions/blob/main/LICENSE)
[![CI](https://github.com/patrick-lindemann/pi-extensions/actions/workflows/ci.yml/badge.svg)](https://github.com/patrick-lindemann/pi-extensions/actions/workflows/ci.yml)

Name [Pi](https://pi.dev) sessions automatically from your first prompt. `pi-session-name` writes a short title in the background for the session selector, footer, and terminal title without blocking your turn.

## Features

- Generates a title on the first user prompt of an unnamed session via `streamSimple`, without blocking the turn.
- Uses a dedicated `provider/id` model (including `alias/<name>` from [pi-model-aliases](https://www.npmjs.com/package/@patrick-lindemann/pi-model-aliases)) and falls back to the active session model on failure.
- Falls back to the first non-empty line of the prompt when no model returns a title.
- Keeps any existing session name, including one you set with `/name` while the title request runs.
- Optionally renames the session once after a set number of user turns using the branch's prompts.
- Records naming token usage in the session.

## Usage

Send a prompt in any unnamed session. `pi-session-name` requests a title in the background, cleans up Markdown and quotes, and sets the session name.

Run `/session-name` to generate a new name from the first user message of the current branch and replace the current name. To set a custom name yourself, use Pi's built-in `/name`.

## Install

```sh
pi install npm:@patrick-lindemann/pi-session-name
```

To try it for one session without other extensions:

```sh
pi --no-extensions -e npm:@patrick-lindemann/pi-session-name
```

## Configuration

Create `~/.pi/agent/session-name.json` (or `$PI_CODING_AGENT_DIR/session-name.json`). All keys are optional. Changes take effect on the next session start. Invalid values fall back to defaults and unknown keys produce a warning at session start.

```json
{
  "model": "alias/fast",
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
| `model` | `null` | Model that writes the title as `provider/id` (for example `alias/fast`). `null` uses the active session model. |
| `maxWords` | `6` | Maximum words requested in the system prompt via `{maxWords}`. |
| `maxLength` | `60` | Maximum characters in the final title. Longer titles end with `…`. |
| `maxInputChars` | `1000` | Maximum characters of prompt text sent to the model. |
| `notify` | `true` | Show `Session named: …` when the session gets its name. |
| `fallbackToHeuristic` | `true` | Use the first non-empty line of the prompt when no model returns a title. |
| `renameAfterTurns` | `0` | Rename once on this user turn using all user prompts in the branch, unless you changed the name with `/name`. `0` disables it. |
| `prompt` | `null` | Custom system prompt template (supports `{maxWords}`). `null` uses the built-in prompt. |

If the configured `model` is missing or its request fails, `pi-session-name` warns once per session and falls back to the active session model.

## Limits

- The model receives only user prompt text, cut to `maxInputChars`. It does not see Pi's system prompt, assistant replies, tool calls, or images.
- `/session-name` always reads the first user message of the current branch.
- Title replies are capped at 64 output tokens, and only the first non-empty line is used.

## Develop

See [CONTRIBUTING.md](https://github.com/patrick-lindemann/pi-extensions/blob/main/CONTRIBUTING.md) in the repository root.
