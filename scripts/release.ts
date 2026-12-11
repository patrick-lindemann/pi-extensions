import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const BUMPS = ["patch", "minor", "major"] as const;
const VERSION = /^(\d+)\.(\d+)\.(\d+)$/;
const REPOSITORY = "https://github.com/patrick-lindemann/pi-extensions";

/** Returns the version after `bump`, which is `patch`, `minor`, `major` or an explicit `x.y.z` above `current`. */
export function bumpVersion(current: string, bump: string): string {
  const parts = VERSION.exec(current)?.slice(1).map(Number);
  if (!parts) {
    throw new Error(`current version ${current} is not x.y.z`);
  }
  const [major, minor, patch] = parts;
  if (bump === "patch") {
    return `${major}.${minor}.${patch + 1}`;
  }
  if (bump === "minor") {
    return `${major}.${minor + 1}.0`;
  }
  if (bump === "major") {
    return `${major + 1}.0.0`;
  }
  const target = VERSION.exec(bump)?.slice(1).map(Number);
  if (!target) {
    throw new Error(`"${bump}" is not ${BUMPS.join(", ")} or a version x.y.z`);
  }
  const order = target.findIndex((value, index) => value !== parts[index]);
  if (order === -1 || target[order] < parts[order]) {
    throw new Error(`version ${bump} is not above ${current}`);
  }
  return bump;
}

/**
 * Moves the entries under `## [Unreleased]` to a new `## [<version>] - <date>` section and adds the
 * tag link below the `[Unreleased]` link. Throws when `[Unreleased]` has no entries.
 */
export function releaseChangelog(changelog: string, name: string, dir: string, version: string, date: string): string {
  if (changelog.includes("\r")) {
    throw new Error("CHANGELOG.md has CRLF line endings; convert it to LF");
  }
  const match = /^## \[Unreleased\]\n([\s\S]*?)(?=^## \[|^\[Unreleased\]:|(?![\s\S]))/m.exec(changelog);
  if (!match || match[1].trim() === "") {
    throw new Error("CHANGELOG.md has no entries under ## [Unreleased]");
  }
  const section = `## [Unreleased]\n\n## [${version}] - ${date}\n\n${match[1].trim()}\n\n`;
  // Replacer functions keep `$&` and `$$` in changelog entries literal.
  const released = changelog.replace(match[0], () => section);
  const link = `[${version}]: ${REPOSITORY}/tree/${name}@${version}/packages/${dir}`;
  return /^\[Unreleased\]: .*$/m.test(released)
    ? released.replace(/^(\[Unreleased\]: .*)$/m, (line) => `${line}\n${link}`)
    : `${released.trimEnd()}\n\n${link}\n`;
}

function main(args: string[]): void {
  const [dir, bump] = args;
  if (!dir || !bump) {
    throw new Error("usage: npm run release -- <package folder> <patch|minor|major|x.y.z>");
  }
  const root = join(import.meta.dirname, "..");
  const packagePath = join(root, "packages", dir, "package.json");
  const changelogPath = join(root, "packages", dir, "CHANGELOG.md");
  const pkg = JSON.parse(readFileSync(packagePath, "utf8")) as { name: string; version: string };
  const version = bumpVersion(pkg.version, bump);
  const name = pkg.name.replace(/^@[^/]+\//, "");
  const date = new Date().toISOString().slice(0, 10);
  const changelog = releaseChangelog(readFileSync(changelogPath, "utf8"), name, dir, version, date);

  writeFileSync(changelogPath, changelog);
  writeFileSync(packagePath, `${JSON.stringify({ ...pkg, version }, null, 2)}\n`);
  execFileSync("npm", ["install", "--package-lock-only", "--ignore-scripts"], { cwd: root, stdio: "inherit" });
  console.log(`${name} ${pkg.version} -> ${version}. Commit, then merge develop into main to publish.`);
}

if (import.meta.main) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}
