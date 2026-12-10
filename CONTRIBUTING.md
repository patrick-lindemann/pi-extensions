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

## Changes

Work on `develop` or on a branch from it, and open pull requests into `develop`. Add a line for each change that users see under `## [Unreleased]` in the package's `CHANGELOG.md`.

## Releases

Each package has its own version and releases on its own. On `develop`, prepare a release for each package you want to publish:

```sh
npm run release -- <folder> <patch|minor|major|x.y.z>
npm run release -- usage patch
```

The script raises `version` in the package's `package.json`, moves the `[Unreleased]` entries of its `CHANGELOG.md` under the new version, adds the release link and updates `package-lock.json`. It refuses a release without `[Unreleased]` entries. It does not commit, push or publish. Review the changes and commit them.

Then open a pull request from `develop` into `main` and merge it. GitHub Actions checks the code and runs the tests. For each package whose version is not on npm, it publishes the package and creates a GitHub release with the tag `<package>@<version>`, for example `pi-usage@0.3.2`. Packages without a new version stay as they are.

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
