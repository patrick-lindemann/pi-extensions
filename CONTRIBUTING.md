# Contributing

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

Base changes on `develop` and target `develop` with pull requests. Add a line for each change that users see under `## [Unreleased]` in the package's `CHANGELOG.md`.

## Examples and demos

Keep copyable settings in each package's `examples/` directory. The tests in `tests/examples.test.ts` load them with the same parsers as the extensions. If you change a layout or preset, check the corresponding preview too.

Each package uses `docs/demo.gif` for both the Pi gallery and its README. Use the same absolute `raw.githubusercontent.com` URL in both places. The npm tarballs omit `docs/`, so relative image links break in readers that resolve paths inside the package. Keep existing image URLs working for older releases.

Edit `packages/<name>/docs/demo.py` to change the title, keystrokes or sample replies. The footer and usage demos also have a `.mjs` file beside the GIF that renders the extension with sample data. To record on macOS or Linux, install [uv](https://docs.astral.sh/uv/) and make sure Menlo or DejaVu Sans Mono is available.

```sh
npm ci
uv run scripts/demos/record.py footer  # replace just packages/footer/docs/demo.gif
uv run scripts/demos/record.py         # record all demos
```

The recorder starts the local Pi CLI in a temporary project with an empty profile and a local model server. It needs no credentials. Each run captures live terminal output, so timing and font rendering can vary. Check the GIF for stray paths and missing glyphs. Describe the steps in the README so nobody has to wait for the animation to loop. Verify the raw links after merging to `main`.

## Releases

Each package has its own version. Leave changes under `[Unreleased]` until you're ready to publish. On `develop`, run `npm run release` once for each package you want to release, then open or update the pull request from `develop` to `main`.

```sh
git switch develop
npm run release -- usage minor   # or patch, major, or x.y.z
npm run check && npm test
git add packages/usage/package.json packages/usage/CHANGELOG.md package-lock.json
git commit -m "Release pi-usage"
git push origin develop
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

### Verify live routes and handle endpoint drift

`npm test` runs offline with stubbed credentials. To check a single route against an account you own, choose one of these commands:

```sh
# Read a token from an environment variable you've already set
npm run usage:live-check -- --route google-ai-ultra --token-env TEST_TOKEN

# Read only the selected login from Pi's auth.json
npm run usage:live-check -- --route google-ai-ultra --use-pi-auth

# Use the local CLI for this route
npm run usage:live-check -- --route antigravity --use-cli
```

The check limits HTTPS requests, refuses redirects and skips routes without credentials. A successful response without quota or balance data fails the check. The report contains only `date`, `piVersion`, `route`, `provider`, `outcome`, `requests` and `summary`. Never include raw tokens, account IDs, emails, headers or response bodies in issues or commits.

Run `npm run check:usage-drift` to check the latest `@earendil-works/pi-ai` catalog, the Radius OpenAPI schema and public endpoints without credentials. If the weekly `Usage Provider Drift` workflow opens a `usage-drift` issue or a provider changes its response:

1. Compare the live check summary with the provider's dashboard or CLI. Record the date, Pi version, route and schema difference.
2. Update the sanitized fixture in `packages/usage/tests/fixtures.ts` (including `source`, `version` and `date`) and the provider parser. If Pi's catalog changed, update `KNOWN_PI_PROVIDERS` and `KNOWN_PI_OAUTH_PROVIDERS` in `scripts/check-usage-drift.ts`.
3. Run `npm run check && npm test`.
