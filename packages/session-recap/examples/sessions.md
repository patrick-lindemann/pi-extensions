# Find the right Pi session and see what's next

A title helps you pick the right conversation in `/resume`. A recap tells you what you were about to do when you left. You can use either extension on its own.

```sh
pi install npm:@patrick-lindemann/pi-session-name
pi install npm:@patrick-lindemann/pi-session-recap
```

Start a new session. Ask a question like “Why did order 421 get two receipts after a retry?” The first prompt starts a separate title request in the background. The title appears in the footer and in `/resume`.

![The first prompt becomes the session title Fix duplicate receipts while Pi works on the reply.](../../session-name/docs/demo.gif)

If the task changes, run `/auto-name max 3 words` to get a new title, or `/name Fix receipt retries` to choose one yourself.

If you use [pi-intercom](https://pi.dev/packages/pi-intercom), open a second Pi session in the same directory. Run `/intercom` there and look for the first session by title. With `"mode": "heuristic"`, the title comes from the first line of your prompt, so leave private details out of that line.

## Recap only when you ask

By default, [pi-session-recap](..) can generate a summary while you're away or when you reopen a session. For manual recaps only, save [session-recap.json](session-recap.json) as `~/.pi/agent/session-recap.json`. If you already have settings, set `triggers.enabled` to `false` and keep the rest. Run `/reload`, then `/recap` after a reply.

![The recap suggests testing two requests with the same order ID.](../docs/demo.gif)

The recap stays above the editor until you submit your next message. It doesn't become part of the chat sent with that message.

## Which model sees the conversation?

Both extensions use the session model by default. Titles use your prompts. Recaps can include assistant replies and tool results, so check which provider you're sending them to. Both requests consume tokens.

To use a smaller model, set `model` to a `provider/model` from `pi --list-models` in `~/.pi/agent/session-name.json` and `~/.pi/agent/session-recap.json`. If you already [configured model aliases](../../model-aliases/examples/subagents.md#set-the-two-targets), use `"model": "alias/fast"`. Start a new session to apply both changes. If that model fails, both extensions normally try the session model. To avoid a second request, set `"fallbackToSessionModel": false` in each file. For titles with no model requests, set `"mode": "heuristic"` in `session-name.json`.
