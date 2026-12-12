import assert from "node:assert/strict";
import { test } from "node:test";
import {
  lookupPublishedVersion,
  type PackageTarget,
  releasePackage,
  verifyPackageAtCommit,
} from "./publish-release.ts";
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

test("releaseChangelog keeps dollar signs in entries literal", () => {
  const dollars = CHANGELOG.replace("- A fix.", () => "- Costs `$$5` and `$&` now.");
  const released = releaseChangelog(dollars, "pi-x", "x", "0.1.1", "2026-12-10");
  assert.match(
    released,
    /## \[0\.1\.1\] - 2026-12-10\n\n### Fixed\n\n- Costs `\$\$5` and `\$&` now\.\n\n## \[0\.1\.0\]/,
  );
});

test("releaseChangelog refuses CRLF line endings with a clear message", () => {
  assert.throws(() => releaseChangelog(CHANGELOG.replaceAll("\n", "\r\n"), "pi-x", "x", "0.1.1", "2026-12-10"), /CRLF/);
});

test("lookupPublishedVersion distinguishes 404 from lookup failures and returns gitHead", async () => {
  const sha = "a".repeat(40);
  const urls: string[] = [];
  const document = { name: "@patrick-lindemann/pi-plan", versions: { "0.2.0": { version: "0.2.0", gitHead: sha } } };
  const found = await lookupPublishedVersion("@patrick-lindemann/pi-plan", "0.2.0", async (url) => {
    urls.push(String(url));
    return Response.json(document);
  });
  assert.deepEqual(found, { status: "published", gitHead: sha });
  assert.deepEqual(urls, ["https://registry.npmjs.org/@patrick-lindemann%2Fpi-plan"]);

  const unpublishedVersion = await lookupPublishedVersion("@patrick-lindemann/pi-plan", "0.2.1", async () =>
    Response.json(document),
  );
  assert.deepEqual(unpublishedVersion, { status: "not_found" });

  const missing = await lookupPublishedVersion(
    "@patrick-lindemann/pi-plan",
    "0.2.1",
    async () => new Response("Not Found", { status: 404 }),
  );
  assert.deepEqual(missing, { status: "not_found" });

  await assert.rejects(
    async () =>
      await lookupPublishedVersion(
        "@patrick-lindemann/pi-plan",
        "0.2.1",
        async () => new Response("Service Unavailable", { status: 503 }),
      ),
    /HTTP 503/,
  );
});

test("releasePackage publishes new versions, skips tagged ones, and recovers missing tags only at verified gitHead", async () => {
  const pkg: PackageTarget = {
    dir: "packages/plan",
    name: "@patrick-lindemann/pi-plan",
    version: "0.2.0",
    tag: "pi-plan@0.2.0",
  };
  const publishedSha = "1".repeat(40);
  const laterSha = "2".repeat(40);
  const calls: string[] = [];

  // Unpublished version publishes and tags headSha.
  const published = await releasePackage(pkg, {
    headSha: laterSha,
    lookupPublishedVersion: async () => ({ status: "not_found" }),
    tagExists: () => false,
    publishWorkspace: (dir) => calls.push(`publish:${dir}`),
    verifyPublishedCommit: () => assert.fail("should not verify when publishing"),
    createTag: (tag, sha) => calls.push(`tag:${tag}@${sha}`),
    log: () => {},
  });
  assert.equal(published, "published");
  assert.deepEqual(calls, ["publish:packages/plan", `tag:pi-plan@0.2.0@${laterSha}`]);

  // Already published with missing tag tags the verified published gitHead, NOT laterSha.
  calls.length = 0;
  const recovered = await releasePackage(pkg, {
    headSha: laterSha,
    lookupPublishedVersion: async () => ({ status: "published", gitHead: publishedSha }),
    tagExists: () => false,
    publishWorkspace: () => assert.fail("must not republish"),
    verifyPublishedCommit: (dir, name, version, sha) => {
      verifyPackageAtCommit(dir, name, version, sha, (filePath, commitSha) => {
        assert.equal(filePath, "packages/plan/package.json");
        assert.equal(commitSha, publishedSha);
        return JSON.stringify({ name, version });
      });
    },
    createTag: (tag, sha) => calls.push(`tag:${tag}@${sha}`),
    log: () => {},
  });
  assert.equal(recovered, "recovered-tag");
  assert.deepEqual(calls, [`tag:pi-plan@0.2.0@${publishedSha}`]);

  // Refuses to recover a missing tag when gitHead is absent or its package.json does not match.
  await assert.rejects(
    async () =>
      await releasePackage(pkg, {
        headSha: laterSha,
        lookupPublishedVersion: async () => ({ status: "published" }),
        tagExists: () => false,
        publishWorkspace: () => {},
        verifyPublishedCommit: () => {},
        createTag: () => assert.fail("must not tag without gitHead"),
        log: () => {},
      }),
    /no valid gitHead/,
  );

  await assert.rejects(
    async () =>
      await releasePackage(pkg, {
        headSha: laterSha,
        lookupPublishedVersion: async () => ({ status: "published", gitHead: publishedSha }),
        tagExists: () => false,
        publishWorkspace: () => {},
        verifyPublishedCommit: (dir, name, version, sha) =>
          verifyPackageAtCommit(dir, name, version, sha, () => JSON.stringify({ name, version: "0.1.0" })),
        createTag: () => assert.fail("must not tag mismatched commit"),
        log: () => {},
      }),
    /expected @patrick-lindemann\/pi-plan@0\.2\.0/,
  );

  // Refuses to publish if tag already exists for an unpublished version.
  await assert.rejects(
    async () =>
      await releasePackage(pkg, {
        headSha: laterSha,
        lookupPublishedVersion: async () => ({ status: "not_found" }),
        tagExists: () => true,
        publishWorkspace: () => assert.fail("must not publish when tag exists"),
        verifyPublishedCommit: () => {},
        createTag: () => {},
        log: () => {},
      }),
    /Tag pi-plan@0\.2\.0 already exists/,
  );
});
