# Keep the executor and switch advisors

Let Haiku work through a change and ask a second model to check the risky parts. With [pi-advisor-flow](https://pi.dev/packages/pi-advisor-flow), you can keep Haiku as the executor and change who answers the next question.

```sh
pi install npm:pi-advisor-flow
pi install npm:@patrick-lindemann/pi-model-aliases
```

[Set up the two presets](subagents.md#set-the-two-targets). You don't need a subagent package. Replace `anthropic/claude-haiku-4-5` below if you use a different executor. For this session only, set **Advisor activation** to `session` in `/advisor-settings` before you start.

```text
/advisor executor=anthropic/claude-haiku-4-5 advisor=alias/strong
```

Ask Pi to consult the advisor about a retry that can send a receipt twice. With `daily` active, Sonnet answers. Run `/model-aliases use review`, then ask how to test the fix with two concurrent requests. The second question goes to Codex. Both consultations send context to the selected provider and can incur charges.

## Start the pair with `/pair`

With [pi-command-aliases](https://pi.dev/packages/@patrick-lindemann/pi-command-aliases), save the command once:

```text
/command-aliases set pair advisor executor=anthropic/claude-haiku-4-5 advisor=alias/strong
```

Next time, run `/pair`. Use `/advisor-off` to stop consultations. `/model-aliases use auto` restores automatic preset selection.

## Show advisor usage

Set `"showUsageFooter": true` in `~/.pi/agent/advisor.json`. If you use [pi-footer](https://pi.dev/packages/@patrick-lindemann/pi-footer), add a row for `status:advisor-usage` in `~/.pi/agent/footer.json`. For example:

```json
{
  "lines": [
    [["cwd"], ["model"]],
    [["status:advisor-usage"]],
    [["status:*"]]
  ]
}
```

Run `/reload` before starting the pair. After a consultation, the advisor's call count, tokens and cost appear below the executor.
