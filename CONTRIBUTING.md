# Contributing

## Checks

```bash
npm run check   # tsc and Biome
npm test
```

## Add a provider

Each provider is a class in [`src/providers`](src/providers) that extends `UsageProvider`. It declares its profile in `windows` and implements `fetchUsage`, which returns a `Snapshot` with quota windows and balances. A window whose `id` is in the profile can appear in the status entry. Windows without an `id`, such as the quota of another model group, and all balances appear only in `/usage`.

For a provider that reads one JSON document, extend `HttpUsageProvider` and implement `endpoints` and `parse`. It sends pi's token for the model as a bearer token. Set `headers` for fixed extra headers, and override `authorize` for other credentials or a plan that the usage response does not contain.

Add an instance to `builtinProviders` in [`src/providers/index.ts`](src/providers/index.ts).

## Releases

Raise the version in `package.json` and update `package-lock.json` before merging a release PR into `main`. GitHub Actions checks the code and tests, publishes to npm, then creates the matching GitHub release and tag. It skips versions that already have a GitHub release.
