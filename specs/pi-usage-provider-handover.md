Historical brief · 2026-12-12 · The baseline below predates the provider changes in `3ef8dfe`. See the [provider table](../packages/usage/README.md#supported-providers) and [verification instructions](../CONTRIBUTING.md#verify-live-routes-and-handle-endpoint-drift) for current behavior.

# Audit and extend Pi subscription and balance support

The user wants `@patrick-lindemann/pi-usage` to work with the ways people actually use providers in Pi. **Start with native Google AI Ultra.** Research popular and less common integrations, check what works today, implement missing support where the provider exposes reliable data, and leave a repeatable way to test it. This is an implementation task, not just a survey.

## Start here

Work in `~/workspace/private/pi-extensions`. Read `CONTRIBUTING.md` and check `git status -sb`. The discovery branch has uncommitted docs, demos and concurrent `pi-plan` changes. Use a separate worktree from `develop` if those changes are still in flight. Coordinate overlapping edits to the usage README, examples and changelog. Do not patch installed extensions, publish, bump versions or post publicly.

Compare the [current Pi subscription list](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/subscriptions.md) and released Pi code with the repo pin. At handover the repo pinned 1.8.0, npm listed 1.10.0, and the pinned docs omitted Ultra. Record the versions and upstream commit you checked. Don't assume `main` has shipped.

Read `packages/usage/README.md`, `src/providers/{index,provider}.ts`, `src/extension.ts` and `tests/` under `packages/usage`. The first matching provider wins. The exact Pi ID keys the cache and tab. A match proves neither that the credential works nor that the result belongs to the selected account. The README counts 13 services; `claude-code` and `anthropic` are separate integrations for Claude.

## First case: Google AI Ultra

1. Trace `/login google-ai-ultra` through Pi's [OAuth code](https://github.com/earendil-works/pi/blob/main/packages/ai/src/auth/oauth/google-ai-ultra.ts) and [model provider](https://github.com/earendil-works/pi/blob/main/packages/ai/src/providers/google-ai-ultra.ts). Check [Pi's plan notes](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/subscriptions.md#google-ai-ultra-plan) and [Google's guide](https://ai.dev/connect). Identify what Pi makes available to extensions and what the authorized account can actually read.
2. The docs describe one monthly allowance shared across Gemini models, a reset time sometimes included on exhaustion and a seven-day sign-in. Verify these details. Look for an authorized read-only usage API first, then quota metadata Pi exposes from normal requests. Determine whether remaining usage is knowable **before** exhaustion. An ordinary rate limit is not proof of monthly exhaustion.
3. Implement the native route separately from `antigravity*` (`agy --print /usage`), Gemini API keys, Vertex and third-party bridges. Never substitute one account's allowance for another. Do not infer a percentage from local token counts. If only a confirmed exhaustion/reset event is available, show just that fact with its timestamp, clear it on reset/account change, and document the limitation. If no reliable signal is accessible, give the precise blocker, evidence, and smallest upstream change needed. Continue with other providers.
4. Check shared quota across model switches, absent reset, expired login, reauthentication, and coexistence with Antigravity and an API key. Don't generate traffic to exhaust a plan.

## Audit by access route, not brand

Inventory Pi's built-in providers and subscription logins, API and plan keys, `models.json` overrides, provider extensions, CLI bridges, gateways, regional hosts, multiple accounts, and virtual models such as `pi-model-aliases`. Trace the physical provider only when Pi exposes the mapping reliably. Check both the active footer and switching tabs in `/usage`.

Use the released provider registry and official docs, plus recent Pi issues, maintained packages on npm/pi.dev, and actual bridge implementations. Record dates and sources. Recent Pi issue mentions and npm downloads point to Codex, Claude, Gemini/Antigravity and Copilot; those are proxies for interest, not subscriber counts. Recheck demand rather than limiting scope to this list.

| Investigate | What to verify |
| --- | --- |
| ChatGPT, Codex | `/login openai` vs `openai-codex`, numbered accounts, workspace limits and ordinary API keys. The current Codex matcher only handles `openai-codex` and numeric suffixes. Do not assume both sign-ins share an endpoint or quota. |
| Claude, Copilot | Pi OAuth vs Claude Code login/profile vs Anthropic keys; GitHub.com and Enterprise, stored GitHub token vs exchanged inference token, current billing units and unlimited plans. |
| Grok, xAI | Native `xai` SuperGrok/X Premium vs Grok CLI vs management-key prepaid balance. The current `xai` adapter reads the latter. |
| OpenCode, Kimi, Z.AI, MiniMax | Go vs pay-as-you-go Zen, Kimi Code OAuth vs plan key vs Moonshot, regional plans and hosts. Compare the [documented Go path](https://opencode.ai/docs/go/#usage) `/inference/go/v1/usage` with the current `/zen/go/v1/usage`. Both returned 401 unauthenticated; that does not verify compatibility. |
| Other supported services | Recheck every remaining adapter including OpenRouter and DeepSeek. Distinguish account balance, per-key budget, plan allowance, request limits and local token speed. |
| Candidates beyond the usual providers | Check Meta Muse, Qwen Token Plan (individual and regional IDs), Xiaomi MiMo Token Plan (AMS/SGP/CN) and less common providers discovered in the inventory. Verify exact IDs, plan availability and whether an existing custom endpoint suffices. Don't stop at the most downloaded packages. |

Produce a dated matrix with one row per distinct route: provider/plan, Pi ID and version, login/setup, quota source and units, current behavior, evidence, change needed, offline coverage and last live result. Mark supported, partial, missing, or unavailable, and distinguish unverified from broken. Link primary sources. Prioritize Ultra, then common wrong-account or missing routes, then smaller integrations with reliable data. Implement feasible gaps in reviewable batches using the existing adapter and snapshot types. Document any remaining gaps and why.

## Verification that lasts

- **Offline on every change:** Extend the existing Node tests (`providers`, `parsers`, `extension`, `panel`, `status`). Use minimal sanitized fixtures with source/version/date, fixed clocks, stubbed Pi credentials, mocked HTTP and fake CLI output. Block unexpected network and real credential reads. Test route selection, exact host/method and auth type, parsing, units, reset times, `/usage` and footer output. Include wrong-provider negatives, two accounts, zero vs unknown vs unlimited, malformed responses, expired auth, 429, timeouts and stale data. Preserve the last good reading only for the same account. Tests should catch a renamed upstream field rather than accept an empty snapshot.
- **Opt-in live checks:** Provide a documented local command that checks one explicitly selected route through the production adapter with an authorized test account. No default live runs, credentials in CI, automatic discovery of personal logins, paid prompts or bulk probes. Bound requests and timeouts. Never send credentials to guessed endpoints, follow cross-host redirects or print tokens, account IDs, raw bodies or headers. Return a sanitized pass, failure or skip with reason. A missing login or HTTP 200 without meaningful quota data is not a pass. For event-only routes, document how to check the next normal session instead of forcing an error.
- **Detect drift:** Compare one reading against the provider's dashboard/CLI when available. Record date, Pi version, route and outcome only. Document how to repeat before release and replace a fixture after verifying a schema change. Mark routes without authorized accounts as not live-tested, with exact manual steps. Fixtures demonstrate compatibility with a known response, not today's service.

Run `node --test "packages/usage/tests/*.test.ts"`, `npm test`, `npm run check`, `npm run check:peers` and `git diff --check`. Update the provider table, setup instructions, examples and `[Unreleased]` changelog for shipped behavior. Reconcile provider counts and demo claims with the discovery branch. Return the matrix, implemented changes, test commands/results, and any blockers requiring a real account or upstream support.
