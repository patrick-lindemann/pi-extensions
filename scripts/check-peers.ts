import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PI_PACKAGES = ["@earendil-works/pi-coding-agent", "@earendil-works/pi-tui", "@earendil-works/pi-ai"];
const PI_PACKAGE_SET = new Set(PI_PACKAGES);
const FLOOR = /^>=(\d+\.\d+\.\d+)$/;

/** One package with the oldest Pi version that its peer dependencies accept. */
export interface PeerTarget {
  dir: string;
  floor: string;
  dependencies: Record<string, string>;
}

/**
 * Reads the Pi floor of a package from its peer dependencies.
 * @param dir The package folder name under `packages/`.
 * @param peers The package's `peerDependencies`.
 * @returns The floor, or `undefined` when the package has no Pi peer dependency.
 * @throws When a Pi peer range is not `>=x.y.z`, or the Pi peers name different floors.
 */
export function readFloor(dir: string, peers: Record<string, string> = {}): string | undefined {
  const floors = new Set<string>();
  for (const name of PI_PACKAGES) {
    const range = peers[name];
    if (range === undefined) {
      continue;
    }
    const floor = FLOOR.exec(range)?.[1];
    if (!floor) {
      throw new Error(`${dir}: peer range ${name}@${range} is not >=x.y.z`);
    }
    floors.add(floor);
  }
  if (floors.size > 1) {
    throw new Error(`${dir}: Pi peer ranges name different floors (${[...floors].join(", ")})`);
  }
  return floors.values().next().value;
}

/** Lists package directories under `packages/` that declare a Pi peer floor. */
export function listTargets(root: string): PeerTarget[] {
  const targets: PeerTarget[] = [];
  const entries = readdirSync(join(root, "packages"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const dir = entry.name;
    const pkg = JSON.parse(readFileSync(join(root, "packages", dir, "package.json"), "utf8")) as {
      peerDependencies?: Record<string, string>;
      dependencies?: Record<string, string>;
    };
    const floor = readFloor(dir, pkg.peerDependencies);
    if (floor) {
      const dependencies: Record<string, string> = {};
      for (const [name, range] of Object.entries(pkg.dependencies ?? {})) {
        if (!PI_PACKAGE_SET.has(name)) {
          dependencies[name] = range;
        }
      }
      targets.push({ dir, floor, dependencies });
    }
  }
  return targets;
}

/** Collects deduplicated non-Pi runtime dependencies and matching `@types/*` packages from `devDependencies`. */
export function collectDependencies(
  targets: readonly PeerTarget[],
  devDependencies: Readonly<Record<string, string>> = {},
): string[] {
  const byName = new Map<string, string>();
  for (const target of targets) {
    for (const [name, range] of Object.entries(target.dependencies)) {
      const existing = byName.get(name);
      if (existing !== undefined && existing !== range) {
        throw new Error(`${target.dir}: dependency ${name}@${range} conflicts with ${existing}`);
      }
      byName.set(name, range);
      const typesName = `@types/${name.startsWith("@") ? name.slice(1).replace("/", "__") : name}`;
      const typesRange = devDependencies[typesName];
      if (typesRange !== undefined) {
        byName.set(typesName, typesRange);
      }
    }
  }
  return [...byName.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([name, range]) => `${name}@${range}`);
}

/**
 * Installs the Pi packages at `version` into a temporary folder and type-checks a copy of the `src` of
 * each package there, so that its imports resolve to that version.
 * @returns The names of the packages that failed.
 */
function checkVersion(
  root: string,
  version: string,
  targets: readonly PeerTarget[],
  devDependencies: Readonly<Record<string, string>>,
): string[] {
  const scratch = mkdtempSync(join(tmpdir(), `pi-peers-${version}-`));
  try {
    writeFileSync(join(scratch, "package.json"), '{"private":true}\n');
    execFileSync(
      "npm",
      [
        "install",
        "--no-audit",
        "--no-fund",
        "--ignore-scripts",
        ...PI_PACKAGES.map((name) => `${name}@${version}`),
        ...collectDependencies(targets, devDependencies),
      ],
      { cwd: scratch, stdio: ["ignore", "ignore", "inherit"] },
    );
    const failed: string[] = [];
    for (const { dir } of targets) {
      const copy = join(scratch, dir);
      mkdirSync(copy);
      cpSync(join(root, "packages", dir, "src"), join(copy, "src"), { recursive: true });
      const tsconfig = {
        compilerOptions: {
          target: "es2024",
          module: "nodenext",
          strict: true,
          noEmit: true,
          allowImportingTsExtensions: true,
          erasableSyntaxOnly: true,
          skipLibCheck: true,
          types: ["node"],
          typeRoots: [join(root, "node_modules", "@types")],
        },
        include: ["src/**/*.ts"],
      };
      writeFileSync(join(copy, "tsconfig.json"), JSON.stringify(tsconfig));
      try {
        execFileSync(join(root, "node_modules", ".bin", "tsc"), ["-p", copy], { stdio: "inherit" });
        console.log(`ok   ${dir} with Pi ${version}`);
      } catch {
        console.log(`FAIL ${dir} with Pi ${version}`);
        failed.push(dir);
      }
    }
    return failed;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function main(): void {
  const root = join(import.meta.dirname, "..");
  const rootPkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
    devDependencies?: Record<string, string>;
  };
  const devDependencies = rootPkg.devDependencies ?? {};
  const targets = listTargets(root);
  const latest = execFileSync("npm", ["view", PI_PACKAGES[0], "version"], { encoding: "utf8" }).trim();
  const byVersion = new Map<string, PeerTarget[]>();
  for (const target of targets) {
    byVersion.set(target.floor, [...(byVersion.get(target.floor) ?? []), target]);
  }
  const latestTargets = new Map<string, PeerTarget>();
  for (const target of [...(byVersion.get(latest) ?? []), ...targets]) {
    latestTargets.set(target.dir, target);
  }
  byVersion.set(latest, [...latestTargets.values()]);
  const failed: string[] = [];
  for (const [version, group] of byVersion) {
    failed.push(...checkVersion(root, version, group, devDependencies).map((dir) => `${dir} (Pi ${version})`));
  }
  if (failed.length > 0) {
    throw new Error(`type check failed: ${failed.join(", ")}`);
  }
}

if (import.meta.main) {
  try {
    main();
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}
