import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { detectSandbox, isWritablePath, wrapCommand, writableRoots } from "../src/sandbox.ts";

test("isWritablePath resolves relative paths, dot segments, new files, and symbolic links", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-plan-root-")));
  const outside = realpathSync(mkdtempSync(join(tmpdir(), "pi-plan-out-")));
  try {
    mkdirSync(join(root, "sub"));
    symlinkSync(outside, join(root, "link"));
    assert.equal(isWritablePath("sub/new.md", root, [root]), true);
    assert.equal(isWritablePath(join(root, "a", "b", "new.md"), "/", [root]), true);
    assert.equal(isWritablePath(root, "/", [root]), true);
    assert.equal(isWritablePath("../x.md", root, [root]), false);
    assert.equal(isWritablePath(`${root}-other/x.md`, "/", [root]), false);
    assert.equal(isWritablePath("link/x.md", root, [root]), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("writableRoots adds the temp directory, expands ~ and relative paths, and drops missing directories", () => {
  const home = homedir();
  const roots = writableRoots(["~", "missing-dir", "."], "/usr");
  assert.deepEqual(roots, [realpathSync(tmpdir()), realpathSync(home), realpathSync("/usr")]);
});

test("wrapCommand quotes commands for both sandboxes", () => {
  const command = "echo 'it''s' \"$HOME\"";
  const bwrap = wrapCommand("bwrap", command, ["/tmp/a b"]);
  assert.equal(
    bwrap,
    `exec bwrap --ro-bind / / --dev-bind /dev /dev --bind '/tmp/a b' '/tmp/a b' --die-with-parent -- "\${BASH:-bash}" -c 'echo '\\''it'\\'''\\''s'\\'' "$HOME"'`,
  );
  assert.match(wrapCommand("seatbelt", command, ["/tmp"]), /^exec sandbox-exec -p '.*' "\$\{BASH:-bash\}" -c /);
  assert.match(wrapCommand("bwrap", command, ["/tmp"], false), / --unshare-net --die-with-parent /);
});

const sandbox = detectSandbox();

test("the detected sandbox blocks writes outside the roots and allows them inside", { skip: !sandbox }, () => {
  assert.ok(sandbox);
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-plan-sbx-")));
  const project = realpathSync(mkdtempSync(join(tmpdir(), "pi-plan-project-")));
  try {
    const command = `echo ok > ${JSON.stringify(join(root, "in.txt"))} && cat /dev/null && echo bad > out.txt`;
    let failed = false;
    try {
      execFileSync("bash", ["-c", wrapCommand(sandbox, command, [root])], { cwd: project, stdio: "pipe" });
    } catch {
      failed = true;
    }
    assert.equal(failed, true);
    assert.equal(existsSync(join(root, "in.txt")), true);
    assert.equal(existsSync(join(project, "out.txt")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(project, { recursive: true, force: true });
  }
});
