# pi-command-aliases

Define aliases for Pi slash commands. Aliases also work for built-in commands such as `/thinking`, `/new` and `/quit`.

## Configure

Create `~/.pi/agent/command-aliases.json` (and optionally `.pi/command-aliases.json` in a project to add or override aliases). Each key is an alias, and each value is the target command string (with optional arguments) or an object with `target` and `description`:

```json
{
  "aliases": {
    "th": "thinking high",
    "fast": {
      "target": "model alias/fast",
      "description": "Switch to fast model alias"
    },
    "clear": "new"
  }
}
```

Extra arguments pass through, so `/effort high` runs `/thinking high`. Names may start with a slash. Run `/reload` after you change the file. Pi shows a warning at session start if the file has invalid or unknown settings.

The aliases appear in the `/` command menu with their `description` or "Alias for /…".

## Limits

Aliases work only in the interactive terminal editor. Pi runs built-in commands only there, so an alias sent in print or RPC mode shows a warning.

The extension wraps Pi's editor to rewrite the text before Pi reads it. It wraps an editor that another extension installed before it. An extension that replaces the editor later removes the aliases.

## Install

Requires Pi 1.8 or later.

```sh
pi install npm:@patrick-lindemann/pi-command-aliases
```

## Develop

See [CONTRIBUTING.md](https://github.com/patrick-lindemann/pi-extensions/blob/main/CONTRIBUTING.md) in the repository root.
