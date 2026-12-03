# pi-aliases

Define aliases for Pi slash commands. Aliases also work for built-in commands such as `/thinking`, `/new` and `/quit`.

## Configure

Create `~/.pi/agent/command-aliases.json`. Each key is an alias, and each value is the command it runs:

```json
{
  "aliases": {
    "effort": "thinking",
    "exit": "quit",
    "clear": "new"
  }
}
```

Arguments pass through, so `/effort high` runs `/thinking high`. Names may start with a slash. Run `/reload` after you change the file. Pi shows an error at session start if the file is not valid.

The aliases appear in the `/` command menu as "Alias for /…".

## Limits

Aliases work only in the interactive terminal editor. Pi runs built-in commands only there, so an alias sent in print or RPC mode shows a warning.

The extension wraps Pi's editor to rewrite the text before Pi reads it. It wraps an editor that another extension installed before it. An extension that replaces the editor later removes the aliases.

## Install

Requires Pi 1.8 or later. The package is not on npm yet. Clone the repository and add its path to `extensions` in `~/.pi/agent/settings.json`:

```json
{
  "extensions": ["/path/to/pi-aliases"]
}
```

## Develop

```sh
npm install
npm run check
npm test
```

Use `npm run format` to apply Biome fixes.
