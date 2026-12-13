# Extensions for the Pi coding agent

Install just the extensions you want. To check your subscription limits across providers, try [pi-usage](packages/usage) for one session:

```sh
pi -e npm:@patrick-lindemann/pi-usage
```

Run `/usage` and press Tab to switch between your plans. [Supported providers](packages/usage#supported-providers) include Codex, Claude Code, Google AI Ultra, Gemini via Antigravity, OpenCode Go and GitHub Copilot.

[Pi](https://pi.dev)'s standard footer shows the active provider's quota. With [pi-footer](packages/footer), you can give it a line of its own:

![Pi footer with the project and model on the first line and five-hour and weekly limits beside context usage on the second](packages/footer/examples/limits.png)

[Set up this layout](packages/footer/examples/README.md#subscription-limits) or [compare all five](packages/footer/examples).

## Pick an extension

| Docs | What it does | Install in Pi |
| --- | --- | --- |
| [pi-command-aliases](packages/command-aliases) | Use `/clear`, `/exit` and `/effort` out of the box, or add your own shortcuts. | [`pi install npm:@patrick-lindemann/pi-command-aliases`](https://www.npmjs.com/package/@patrick-lindemann/pi-command-aliases) |
| [pi-abort-edit](packages/abort-edit) | Press Esc before the reply starts to get your prompt back in the editor. | [`pi install npm:@patrick-lindemann/pi-abort-edit`](https://www.npmjs.com/package/@patrick-lindemann/pi-abort-edit) |
| [pi-model-aliases](packages/model-aliases) | Choose which models `fast` and `strong` mean for Pi and its subagents. | [`pi install npm:@patrick-lindemann/pi-model-aliases`](https://www.npmjs.com/package/@patrick-lindemann/pi-model-aliases) |
| [pi-plan](packages/plan) | Let Pi inspect a project in plan mode before you allow edits. | [`pi install npm:@patrick-lindemann/pi-plan`](https://www.npmjs.com/package/@patrick-lindemann/pi-plan) |
| [pi-session-name](packages/session-name) | Give each session a short title based on the first prompt. | [`pi install npm:@patrick-lindemann/pi-session-name`](https://www.npmjs.com/package/@patrick-lindemann/pi-session-name) |
| [pi-session-recap](packages/session-recap) | See where you left off when you return to the terminal or resume a session. | [`pi install npm:@patrick-lindemann/pi-session-recap`](https://www.npmjs.com/package/@patrick-lindemann/pi-session-recap) |
| [pi-usage](packages/usage) | Check subscription limits, reset times and prepaid balances with `/usage`. | [`pi install npm:@patrick-lindemann/pi-usage`](https://www.npmjs.com/package/@patrick-lindemann/pi-usage) |
| [pi-footer](packages/footer) | Arrange built-in stats and extension messages in rows and columns. | [`pi install npm:@patrick-lindemann/pi-footer`](https://www.npmjs.com/package/@patrick-lindemann/pi-footer) |

Run the install command in your shell, then `/reload` in Pi. Keep `@patrick-lindemann/` in the package name: several unscoped names belong to other projects.

## Set up a workflow

- [Keep your Claude Code and Codex shortcuts in Pi](packages/command-aliases/examples/shortcuts.md). Start with `/clear` and `/exit`, then bring back an interrupted prompt with Esc.
- [Use a smaller model for code searches and a stronger one for review](packages/model-aliases/examples/subagents.md). Change models in one file instead of editing every agent.
- [Keep the executor and switch advisors](packages/model-aliases/examples/advisor.md). Use `/pair` to start a review and track advisor calls in the footer.
- [Find a session and pick up where you left off](packages/session-recap/examples/sessions.md). Give sessions short titles and ask for a recap when you need one.
- [Check what plan mode can write](packages/plan#how-plan-mode-works). See what the OS sandbox covers on macOS and Linux.

For tests, compatibility checks and releases, see [Contributing](CONTRIBUTING.md).
