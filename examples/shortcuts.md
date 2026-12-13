# Keep `/clear` and `/exit` when you move to Pi

[pi-command-aliases](../packages/command-aliases) includes `/clear`, `/exit`, `/bye`, `/config`, `/effort`, `/models`, `/sessions` and `/rename`. No config file needed.

```sh
pi install npm:@patrick-lindemann/pi-command-aliases
```

Run `/reload` in Pi. Try `/effort high`. To shorten it to `/th`, enter `/command-aliases set th thinking high`. Run `/reload` once more to see `/th` in autocomplete. `/command-aliases` lists the mappings, and `/command-aliases delete th` removes your shortcut.

`/clear` runs `/new`. It starts a fresh session with Pi's defaults. The old one stays in `/resume`.

![Pi lists the defaults and a custom alias. Typing /th sets the thinking level to high.](../packages/command-aliases/docs/demo.gif)

## Shortcuts for other extensions

Copy the entries you need from [command-aliases.json](command-aliases.json) into `aliases` in `~/.pi/agent/command-aliases.json`. Skip entries for extensions you haven't installed. Run `/reload`.

| Shortcut | Runs | Needs |
| --- | --- | --- |
| `/plan`, `/build` | `/mode plan`, `/mode build` | [pi-plan](../packages/plan) |
| `/limits` | `/usage` | [pi-usage](../packages/usage) |
| `/fast`, `/strong` | `/model alias/fast`, `/model alias/strong` | [Two configured model aliases](subagents.md#set-the-two-targets) |

Running `/plan` twice keeps you in plan mode. For project-only shortcuts, use `set --project` in a trusted project.

## Cancel a run and edit the last prompt

You send a request for a database migration and realize you forgot to say the table has to stay online. With [pi-abort-edit](../packages/abort-edit), press Esc while Pi is still thinking. Edit the original prompt in place and send it again.

```sh
pi install npm:@patrick-lindemann/pi-abort-edit
```

![Esc returns the migration prompt to the editor so you can add “without locking the table”.](../packages/abort-edit/docs/demo.gif)

Run `/reload` after installing. Leave the editor empty while you interrupt. Pi keeps any draft you've already started. By default, recall stops at the first reply text or tool call. It can't undo an edit.

## Start Pi in read-only planning mode

For a change you want to review first, try [pi-plan](../packages/plan) in a separate session:

```sh
pi --no-extensions -e npm:@patrick-lindemann/pi-plan --plan
```

Check for `⏸ plan` in the footer. Run `/mode status` to see which directories are writable. Ask Pi how it would migrate the table, then run `/mode build` when you're ready to make changes. Scratch directories remain writable. Network access is on by default, and subagents don't inherit plan mode. See [the sandbox limits](../packages/plan#limits) before using it on a project.
