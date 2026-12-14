# Keep `/clear` and `/exit` when you move to Pi

[pi-command-aliases](..) includes `/clear`, `/exit`, `/bye`, `/config`, `/effort`, `/models`, `/sessions` and `/rename`. No config file needed.

```sh
pi install npm:@patrick-lindemann/pi-command-aliases
```

Run `/reload` in Pi. Try `/effort high`. To shorten it to `/th`, enter `/command-aliases set th thinking high`. Run `/reload` once more to see `/th` in autocomplete. `/command-aliases` lists the mappings, and `/command-aliases delete th` removes your shortcut.

`/clear` runs `/new`. It starts a fresh session with Pi's defaults. The old one stays in `/resume`.

![Pi lists the defaults and a custom alias. Typing /th sets the thinking level to high.](../docs/demo.gif)

## Shortcuts for other extensions

Copy the entries you need from [command-aliases.json](command-aliases.json) into `aliases` in `~/.pi/agent/command-aliases.json`. Skip entries for extensions you haven't installed. Run `/reload`.

| Shortcut | Runs | Needs |
| --- | --- | --- |
| `/plan`, `/build` | `/mode plan`, `/mode build` | [pi-plan](https://pi.dev/packages/@patrick-lindemann/pi-plan) |
| `/limits` | `/usage` | [pi-usage](https://pi.dev/packages/@patrick-lindemann/pi-usage) |
| `/fast`, `/strong` | `/model alias/fast`, `/model alias/strong` | [Two configured model aliases](../../model-aliases/examples/subagents.md#set-the-two-targets) |

Running `/plan` twice keeps you in plan mode. For project-only shortcuts, use `set --project` in a trusted project.

## Delegate a task

With [pi-subagents](https://pi.dev/packages/pi-subagents), save the start of a `/run` command and type the task each time. These examples use its built-in agents:

```text
/command-aliases set explore run scout
/command-aliases set audit run reviewer
/command-aliases set opinion run oracle
```

`/explore Find the retry handler` sends the task to `scout`. Follow up with `/audit Check whether two retries can send duplicate receipts`. Each agent keeps its usual model.

To choose a model for every `/audit`, use `/command-aliases set audit run reviewer[model=openai-codex/gpt-6.1-terra]`. Replace the model ID with one from `pi --list-models`, or use `model=alias/strong` after [configuring the child extension](../../model-aliases/examples/subagents.md#pi-subagents).

If you want your current model to ask a second model for advice instead, [set up `/pair`](../../model-aliases/examples/advisor.md).

## Cancel a run and edit the last prompt

You send a request for a database migration and realize you forgot to say the table has to stay online. With [pi-abort-edit](https://pi.dev/packages/@patrick-lindemann/pi-abort-edit), press Esc while Pi is still thinking. Edit the original prompt in place and send it again.

```sh
pi install npm:@patrick-lindemann/pi-abort-edit
```

![Esc returns the migration prompt to the editor so you can add “without locking the table”.](../../abort-edit/docs/demo.gif)

Run `/reload` after installing. Leave the editor empty while you interrupt. Pi keeps any draft you've already started. By default, recall stops at the first reply text or tool call. It can't undo an edit.

## Start Pi in read-only planning mode

For a change you want to review first, try [pi-plan](https://pi.dev/packages/@patrick-lindemann/pi-plan) in a separate session:

```sh
pi --no-extensions -e npm:@patrick-lindemann/pi-plan --plan
```

Check for `⏸ plan` in the footer. Run `/mode status` to see which directories are writable. Ask Pi how it would migrate the table, then run `/mode build` when you're ready to make changes. Scratch directories remain writable. Network access is on by default, and subagents don't inherit plan mode. See [the sandbox limits](../../plan#limits) before using it on a project.
