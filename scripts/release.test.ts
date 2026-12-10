import assert from "node:assert/strict";
import { test } from "node:test";
import { bumpVersion, releaseChangelog } from "./release.ts";

test("bumpVersion raises the named part or accepts a higher explicit version", () => {
  assert.equal(bumpVersion("0.1.9", "patch"), "0.1.10");
  assert.equal(bumpVersion("0.1.9", "minor"), "0.2.0");
  assert.equal(bumpVersion("0.1.9", "major"), "1.0.0");
  assert.equal(bumpVersion("0.1.9", "0.3.0"), "0.3.0");
  assert.throws(() => bumpVersion("0.1.9", "0.1.9"), /not above/);
  assert.throws(() => bumpVersion("0.2.0", "0.1.9"), /not above/);
  assert.throws(() => bumpVersion("0.1.9", "next"), /not patch, minor, major/);
});

const CHANGELOG = `# Changelog

## [Unreleased]

### Fixed

- A fix.

## [0.1.0] - 2026-12-01

### Added

- First.

[Unreleased]: https://example.com/commits
[0.1.0]: https://example.com/0.1.0
`;

test("releaseChangelog moves the unreleased entries under the new version and links it", () => {
  assert.equal(
    releaseChangelog(CHANGELOG, "pi-x", "x", "0.1.1", "2026-12-10"),
    `# Changelog

## [Unreleased]

## [0.1.1] - 2026-12-10

### Fixed

- A fix.

## [0.1.0] - 2026-12-01

### Added

- First.

[Unreleased]: https://example.com/commits
[0.1.1]: https://github.com/patrick-lindemann/pi-extensions/tree/pi-x@0.1.1/packages/x
[0.1.0]: https://example.com/0.1.0
`,
  );
});

test("releaseChangelog handles a first release without older sections", () => {
  const first = "# Changelog\n\n## [Unreleased]\n\n### Added\n\n- New.\n";
  assert.equal(
    releaseChangelog(first, "pi-x", "x", "0.1.0", "2026-12-10"),
    "# Changelog\n\n## [Unreleased]\n\n## [0.1.0] - 2026-12-10\n\n### Added\n\n- New.\n\n" +
      "[0.1.0]: https://github.com/patrick-lindemann/pi-extensions/tree/pi-x@0.1.0/packages/x\n",
  );
});

test("releaseChangelog refuses a release without unreleased entries", () => {
  const empty = CHANGELOG.replace("### Fixed\n\n- A fix.\n\n", "");
  assert.throws(() => releaseChangelog(empty, "pi-x", "x", "0.1.1", "2026-12-10"), /no entries/);
});
