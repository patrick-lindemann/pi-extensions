# pi-extensions

Extensions for [Pi](https://pi.dev). Each one is a separate npm package.

| Package | Description |
|---|---|
| [`pi-abort-edit`](packages/abort-edit) | Return an interrupted prompt to the editor and remove it from the chat. |
| [`pi-command-aliases`](packages/command-aliases) | Aliases for slash commands, including built-in commands. |
| [`pi-footer`](packages/footer) | Place each part of Pi's footer and each status entry in lines and columns. |
| [`pi-model-aliases`](packages/model-aliases) | Model aliases such as `fast` or `strong` that resolve to a different model for each provider. |
| [`pi-plan`](packages/plan) | Minimal plan mode for Pi with an OS sandbox for bash commands. |
| [`pi-session-name`](packages/session-name) | Name Pi sessions automatically from the first prompt with a small model. |
| [`pi-session-recap`](packages/session-recap) | Show a short recap of a Pi session when you come back to it. |
| [`pi-usage`](packages/usage) | Subscription usage and balances in the status line and a `/usage` panel. |

Install a package with `pi install npm:@patrick-lindemann/<package>`, for example:

```sh
pi install npm:@patrick-lindemann/pi-usage
```

To develop, see [CONTRIBUTING.md](CONTRIBUTING.md).
