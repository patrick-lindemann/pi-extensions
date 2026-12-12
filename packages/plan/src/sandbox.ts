import { spawnSync } from "node:child_process";
import { existsSync, readlinkSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const UNICODE_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;
const MAX_SYMLINK_DEPTH = 40;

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
  const roots = new Set<string>();
  for (const path of [tmpdir(), ...paths]) {
    const absolute = _resolvePath(path, cwd);
    if (absolute && existsSync(absolute)) {
      roots.add(realpathSync(absolute));
    }
  }
  return [...roots];
}

/**
 * Resolves a tool path using the same normalization rules as Pi's `write` and `edit` tools.
 * @param path The raw path from a tool call.
 * @param cwd The directory that relative paths start from.
 * @returns The resolved absolute path, or undefined when the path cannot be verified.
 */
export function resolveToolPath(path: string, cwd: string): string | undefined {
  if (!path || path.includes("\0")) {
    return undefined;
  }
  const normalized = path.replace(UNICODE_SPACES, " ");
  return _resolvePath(normalized.startsWith("@") ? normalized.slice(1) : normalized, cwd);
}

/**
 * Checks whether a file path lies inside one of the writable roots.
 * @param path The path from a tool call, absolute or relative to `cwd`.
 * @param cwd The directory that relative paths start from.
 * @param roots Writable directories as real paths.
 * @returns True if the path, normalized like Pi's file tools with symbolic links resolved, is inside a root.
 */
export function isWritablePath(path: string, cwd: string, roots: readonly string[]): boolean {
  const resolved = resolveToolPath(path, cwd);
  if (!resolved) {
    return false;
  }
  const target = _realPath(resolved);
  if (!target) {
    return false;
  }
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

function _normalizeWindowsShellPath(filePath: string): string {
  if (!filePath.startsWith("/") || filePath.startsWith("//") || filePath.includes("\\")) {
    return filePath;
  }
  const match = filePath.match(/^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/(.*))?$/i);
  if (!match) {
    return filePath;
  }
  const suffix = match[2]?.replaceAll("/", "\\");
  return `${match[1].toUpperCase()}:\\${suffix ?? ""}`;
}

function _expandPath(input: string): string | undefined {
  if (!input) {
    return undefined;
  }
  let expanded = input;
  if (process.platform === "win32") {
    expanded = _normalizeWindowsShellPath(expanded);
  }
  const home = homedir();
  if (expanded === "~") {
    return home;
  }
  if (expanded.startsWith("~/") || (process.platform === "win32" && expanded.startsWith("~\\"))) {
    return join(home, expanded.slice(2));
  }
  if (/^file:\/\//.test(expanded)) {
    try {
      return fileURLToPath(expanded);
    } catch {
      return undefined;
    }
  }
  return expanded;
}

function _resolvePath(input: string, cwd: string): string | undefined {
  const expanded = _expandPath(input);
  const expandedCwd = _expandPath(cwd);
  if (!expanded || !expandedCwd) {
    return undefined;
  }
  return isAbsolute(expanded) ? resolve(expanded) : resolve(expandedCwd, expanded);
}

function _realPath(path: string, depth = 0): string | undefined {
  if (depth > MAX_SYMLINK_DEPTH) {
    return undefined;
  }
  try {
    return realpathSync(path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT" && code !== "ENOTDIR") {
      return undefined;
    }
  }
  try {
    // A dangling symlink inside a writable root can still create a file outside when followed.
    // Resolve relative targets against the parent's real path, matching how the OS follows them.
    const target = readlinkSync(path);
    const realParent = realpathSync(dirname(path));
    return _realPath(resolve(realParent, target), depth + 1);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT" && code !== "ENOTDIR" && code !== "EINVAL") {
      return undefined;
    }
  }
  // A new file does not exist yet, so the nearest existing parent decides where it lands.
  const parent = dirname(path);
  if (parent === path) {
    return path;
  }
  const realParent = _realPath(parent, depth);
  return realParent === undefined ? undefined : join(realParent, basename(path));
}
