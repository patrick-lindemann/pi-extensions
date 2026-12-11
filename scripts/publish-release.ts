import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const COMMIT_SHA = /^[0-9a-f]{40}$/i;

export type PublishLookup = { status: "not_found" } | { status: "published"; gitHead?: string };

export interface PackageTarget {
  dir: string;
  name: string;
  version: string;
  tag: string;
}

export interface ReleaseDeps {
  headSha: string;
  lookupPublishedVersion: (packageName: string, version: string) => Promise<PublishLookup>;
  tagExists: (tag: string) => boolean;
  publishWorkspace: (dir: string) => void;
  verifyPublishedCommit: (dir: string, packageName: string, version: string, sha: string) => void;
  createTag: (tag: string, sha: string) => void;
  log?: (message: string) => void;
}

/**
 * Looks up a specific package version on the npm registry.
 * Distinguishes HTTP 404 (not published) from HTTP/network/parse errors (which throw).
 */
export async function lookupPublishedVersion(
  packageName: string,
  version: string,
  fetchImpl: typeof fetch = fetch,
): Promise<PublishLookup> {
  // The registry has no per-version route for scoped names, so the lookup reads the package document.
  // Its route keeps `@` and encodes the `/` of the scope.
  const url = `https://registry.npmjs.org/${packageName.replace("/", "%2F")}`;
  const response = await fetchImpl(url, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(15_000),
  });
  if (response.status === 404) {
    return { status: "not_found" };
  }
  if (!response.ok) {
    throw new Error(`Failed to look up ${packageName}@${version} on npm: HTTP ${response.status}`);
  }
  const document = (await response.json()) as { name?: unknown; versions?: unknown };
  if (document.name !== packageName || typeof document.versions !== "object" || document.versions === null) {
    throw new Error(`Registry response for ${packageName} is not its package document`);
  }
  const data = (document.versions as Record<string, { gitHead?: unknown } | undefined>)[version];
  if (!data) {
    return { status: "not_found" };
  }
  const gitHead = typeof data.gitHead === "string" ? data.gitHead.trim() : undefined;
  return { status: "published", gitHead: gitHead || undefined };
}

/**
 * Verifies that `sha` is a valid commit containing `dir/package.json` with the matching name and version.
 */
export function verifyPackageAtCommit(
  dir: string,
  packageName: string,
  version: string,
  sha: string,
  readFileAtCommit: (filePath: string, commitSha: string) => string,
): void {
  if (!COMMIT_SHA.test(sha)) {
    throw new Error(`Invalid published gitHead ${JSON.stringify(sha)} for ${packageName}@${version}`);
  }
  const raw = readFileAtCommit(`${dir}/package.json`, sha);
  let pkg: { name?: unknown; version?: unknown };
  try {
    pkg = JSON.parse(raw) as { name?: unknown; version?: unknown };
  } catch (error) {
    throw new Error(`Invalid JSON in ${dir}/package.json at ${sha}: ${(error as Error).message}`);
  }
  if (pkg.name !== packageName || pkg.version !== version) {
    throw new Error(
      `Commit ${sha} has ${String(pkg.name)}@${String(pkg.version)} in ${dir}/package.json, expected ${packageName}@${version}`,
    );
  }
}

/**
 * Publishes an unpublished package version or recovers a missing git tag at the verified published commit.
 */
export async function releasePackage(
  pkg: PackageTarget,
  deps: ReleaseDeps,
): Promise<"published" | "recovered-tag" | "skipped"> {
  const log = deps.log ?? console.log;
  const lookup = await deps.lookupPublishedVersion(pkg.name, pkg.version);
  const hasTag = deps.tagExists(pkg.tag);

  if (lookup.status === "not_found") {
    if (hasTag) {
      throw new Error(`Tag ${pkg.tag} already exists on origin, but ${pkg.name}@${pkg.version} is not on npm.`);
    }
    deps.publishWorkspace(pkg.dir);
    deps.createTag(pkg.tag, deps.headSha);
    log(`Published ${pkg.name}@${pkg.version} and created tag ${pkg.tag} at ${deps.headSha}.`);
    return "published";
  }

  log(`${pkg.name}@${pkg.version} is on npm already.`);
  if (hasTag) {
    log(`Tag ${pkg.tag} exists already.`);
    return "skipped";
  }

  if (!lookup.gitHead || !COMMIT_SHA.test(lookup.gitHead)) {
    throw new Error(
      `Cannot recover missing tag ${pkg.tag}: published npm metadata for ${pkg.name}@${pkg.version} has no valid gitHead.`,
    );
  }
  deps.verifyPublishedCommit(pkg.dir, pkg.name, pkg.version, lookup.gitHead);
  deps.createTag(pkg.tag, lookup.gitHead);
  log(`Recovered missing tag ${pkg.tag} at verified published commit ${lookup.gitHead}.`);
  return "recovered-tag";
}

function readGitHubFileAtCommit(repo: string, filePath: string, sha: string): string {
  const encoded = execFileSync("gh", ["api", `repos/${repo}/contents/${filePath}?ref=${sha}`, "--jq", ".content"], {
    encoding: "utf8",
  }).trim();
  return Buffer.from(encoded.replace(/\s+/g, ""), "base64").toString("utf8");
}

function listPackages(root: string): PackageTarget[] {
  const packagesDir = join(root, "packages");
  return readdirSync(packagesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((entry) => {
      const dir = `packages/${entry.name}`;
      const pkg = JSON.parse(readFileSync(join(root, dir, "package.json"), "utf8")) as {
        name: string;
        version: string;
      };
      return {
        dir,
        name: pkg.name,
        version: pkg.version,
        tag: `${pkg.name.replace(/^@[^/]+\//, "")}@${pkg.version}`,
      };
    });
}

async function main(): Promise<void> {
  const repo = process.env.GITHUB_REPOSITORY;
  const headSha = process.env.GITHUB_SHA;
  if (!repo || !headSha || !COMMIT_SHA.test(headSha)) {
    throw new Error("GITHUB_REPOSITORY and a 40-character GITHUB_SHA are required.");
  }
  const root = join(import.meta.dirname, "..");
  const deps: ReleaseDeps = {
    headSha,
    lookupPublishedVersion,
    tagExists: (tag) =>
      execFileSync("git", ["ls-remote", "origin", `refs/tags/${tag}`], { cwd: root, encoding: "utf8" }).trim() !== "",
    publishWorkspace: (dir) => {
      execFileSync("npm", ["publish", "--workspace", dir], { cwd: root, stdio: "inherit" });
    },
    verifyPublishedCommit: (dir, packageName, version, sha) =>
      verifyPackageAtCommit(dir, packageName, version, sha, (filePath, commitSha) =>
        readGitHubFileAtCommit(repo, filePath, commitSha),
      ),
    createTag: (tag, sha) => {
      execFileSync("gh", ["api", `repos/${repo}/git/refs`, "-f", `ref=refs/tags/${tag}`, "-f", `sha=${sha}`], {
        cwd: root,
        stdio: "ignore",
      });
    },
  };
  for (const pkg of listPackages(root)) {
    await releasePackage(pkg, deps);
  }
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
