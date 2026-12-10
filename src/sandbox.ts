import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";

/** OS sandbox that can run a shell command with write access limited to some directories. */
export type SandboxKind = "seatbelt" | "bwrap";

/**
 * Finds a working write sandbox on this machine.
 * @param platform The platform to check. Defaults to the current one.
 * @returns `seatbelt` on macOS, `bwrap` on Linux when bubblewrap is installed and can start, or undefined.
 */
export function detectSandbox(platform: NodeJS.Platform = process.platform): SandboxKind | undefined {
  if (platform === "darwin" && _canRun("sandbox-exec", ["-p", "(version 1)(allow default)", "true"])) {
    return "seatbelt";
  }
  // Some distributions install bubblewrap but forbid the user namespaces it needs, so a test run decides.
  if (platform === "linux" && _canRun("bwrap", ["--ro-bind", "/", "/", "--dev-bind", "/dev", "/dev", "true"])) {
    return "bwrap";
  }
  return undefined;
}

/**
 * Resolves the directories that plan mode lets the agent write to.
 * @param paths Configured directories. `~` starts the home directory, and relative paths start at `cwd`.
 * @param cwd The project directory.
 * @returns The OS temp directory and the configured directories that exist, as real paths without duplicates.
 */
export function writableRoots(paths: readonly string[], cwd: string): string[] {
  const home = homedir();
  const roots = new Set<string>();
  for (const path of [tmpdir(), ...paths]) {
    const absolute = path === "~" || path.startsWith("~/") ? join(home, path.slice(1)) : resolve(cwd, path);
    if (existsSync(absolute)) {
      roots.add(realpathSync(absolute));
    }
  }
  return [...roots];
}

/**
 * Checks whether a file path lies inside one of the writable roots.
 * @param path The path from a tool call, absolute or relative to `cwd`.
 * @param cwd The directory that relative paths start from.
 * @param roots Writable directories as real paths.
 * @returns True if the path, with symbolic links resolved, is inside a root.
 */
export function isWritablePath(path: string, cwd: string, roots: readonly string[]): boolean {
  const target = _realPath(resolve(cwd, path));
  return roots.some((root) => target === root || target.startsWith(root.endsWith(sep) ? root : root + sep));
}

/**
 * Wraps a shell command so that it runs in the sandbox, which blocks writes outside the writable roots.
 * @param kind The sandbox to use.
 * @param command The original shell command.
 * @param roots Writable directories as real paths.
 * @param network Whether the command may use the network.
 * @returns A shell command that runs the original command inside the sandbox with the same bash.
 */
export function wrapCommand(kind: SandboxKind, command: string, roots: readonly string[], network = true): string {
  // `$BASH` is the bash that pi started, so the sandboxed command runs in the same shell.
  const shell = `"\${BASH:-bash}" -c ${_quote(command)}`;
  if (kind === "seatbelt") {
    const allowed = [...roots, "/dev"].map((root) => `(subpath ${JSON.stringify(root)})`).join(" ");
    // Local sockets stay open, so that tools can still talk to local services such as an SSH agent.
    const offline = network ? "" : "(deny network-outbound (remote ip))";
    const profile = `(version 1)(allow default)(deny file-write*)(allow file-write* ${allowed})${offline}`;
    return `exec sandbox-exec -p ${_quote(profile)} ${shell}`;
  }
  const binds = roots.map((root) => `--bind ${_quote(root)} ${_quote(root)}`).join(" ");
  const offline = network ? "" : " --unshare-net";
  return `exec bwrap --ro-bind / / --dev-bind /dev /dev ${binds}${offline} --die-with-parent -- ${shell}`;
}

function _canRun(command: string, args: string[]): boolean {
  const result = spawnSync(command, args, { stdio: "ignore", timeout: 5000 });
  return result.status === 0;
}

function _quote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

function _realPath(path: string): string {
  // A new file does not exist yet, so the nearest existing parent decides where it lands.
  if (existsSync(path)) {
    return realpathSync(path);
  }
  const parent = dirname(path);
  if (parent === path) {
    return path;
  }
  return join(_realPath(parent), basename(path));
}
