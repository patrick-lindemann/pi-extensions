# Contributing

## Checks

```bash
npm run check   # tsc and Biome
npm test
```

The tests render pi's own `FooterComponent` next to the default layout and compare text and colors. Update the pinned `@earendil-works/pi-coding-agent` dev dependency to check a new pi version.

## Releases

Raise the version in `package.json` and update `package-lock.json` before merging a release PR into `main`. GitHub Actions checks the code and tests, publishes to npm, then creates the matching GitHub release and tag. It skips versions that already have a GitHub release.
