# Contributing

Each folder in `packages/` is one Pi package, published to npm under its own name and version. The repository root holds the shared tooling: TypeScript, Biome, the tests and the GitHub workflows.

## Checks

```sh
npm install
npm run check   # tsc and Biome for all packages
npm test        # all tests
npm run format  # Biome fixes
```

To run the tests of one package: `node --test "packages/<name>/tests/*.test.ts"`.

Tests are TypeScript. Node runs them directly, and `tsc` checks their types. Use only syntax that Node can strip: no `enum`, `namespace` or parameter properties.

The footer tests render pi's own `FooterComponent` next to the default layout and compare text and colors. Update the pinned `@earendil-works/pi-coding-agent` dev dependency in the root `package.json` to check a new pi version.

Each package names the oldest Pi it supports as `>=x.y.z` in `peerDependencies`, the same floor for every `@earendil-works` package it imports. `npm run check:peers` type-checks each package against its floor and against the newest Pi on npm; CI runs it on every pull request. Raise the floor when a package starts to use a newer Pi API.

## Changes

Work on `develop` or on a branch from it, and open pull requests into `develop`. Add a line for each change that users see under `## [Unreleased]` in the package's `CHANGELOG.md`.

## Releases

Each package has its own version and releases on its own. Keep `develop` on `[Unreleased]`; never bump versions on `develop`.

To release one or more packages, create a release branch from `develop` (or `main`), run `npm run release` for each package you want to publish, and open a pull request into `main`:

```sh
git switch -c release/usage-0.4.0
npm run release -- usage minor   # or patch, major, or x.y.z
git commit -am "Release pi-usage 0.4.0"
git push -u origin release/usage-0.4.0
```

The script raises `version` in the package's `package.json`, moves the `[Unreleased]` entries of its `CHANGELOG.md` under the new version, adds the tag link and updates `package-lock.json`. It refuses a release without `[Unreleased]` entries. It does not commit, push or publish.

When the PR is merged into `main`, GitHub Actions (`release.yml`) checks the code, runs the tests, and publishes only the packages whose version is not on npm yet, then creates a git tag `<package>@<version>` (for example `pi-usage@0.4.0`). Unchanged packages are skipped. The job stops at the first package that fails, so later packages are neither published nor tagged. Re-run the job after fixing the cause: it skips versions that are on npm and tagged, and tags a published version without a tag at the commit that npm records for it. After merging, sync `main` back into `develop`.

To see the changes of a package since its last release: `git log pi-usage@0.3.2..develop -- packages/usage`.

Publishing uses npm trusted publishing, so the repository needs no npm token. Each package needs a trusted publisher on npm for the repository `patrick-lindemann/pi-extensions` and the workflow `release.yml`. npm accepts a trusted publisher only for a package that exists, so publish the first version of a new package by hand, then run:

```sh
npm trust github @patrick-lindemann/<package> --repo patrick-lindemann/pi-extensions --file release.yml --allow-publish
```

`npm trust` needs npm 11.15 or later and two-factor authentication on the npm account. Do not rename `release.yml`: the trusted publishers name it.

## Usage providers

Each provider of `pi-usage` is a class in [`packages/usage/src/providers`](packages/usage/src/providers) that extends `UsageProvider`. It declares its profile in `windows` and implements `fetchUsage`, which returns a `Snapshot` with quota windows and balances. A window whose `id` is in the profile can appear in the status entry. Windows without an `id`, such as the quota of another model group, and all balances appear only in `/usage`.

For a provider that reads one JSON document, extend `HttpUsageProvider` and implement `endpoints` and `parse`. It sends pi's token for the model as a bearer token. Set `headers` for fixed extra headers, and override `authorize` for other credentials or a plan that the usage response does not contain.

Add an instance to `builtinProviders` in [`packages/usage/src/providers/index.ts`](packages/usage/src/providers/index.ts).
