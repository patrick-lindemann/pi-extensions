import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { collectDependencies, listTargets, readFloor } from "./check-peers.ts";

test("readFloor reads one floor from the Pi peer ranges and rejects other ranges", () => {
  assert.equal(
    readFloor("x", { "@earendil-works/pi-coding-agent": ">=1.0.0", "@earendil-works/pi-tui": ">=1.0.0" }),
    "1.0.0",
  );
  assert.equal(readFloor("x", { "color-name": "^2.1.1" }), undefined);
  assert.throws(() => readFloor("x", { "@earendil-works/pi-coding-agent": "*" }), /is not >=x\.y\.z/);
  assert.throws(
    () => readFloor("x", { "@earendil-works/pi-coding-agent": ">=1.0.0", "@earendil-works/pi-ai": ">=1.8.0" }),
    /different floors/,
  );
});

test("listTargets skips non-directory files and collectDependencies deduplicates non-Pi dependencies", (t) => {
  const root = mkdtempSync(join(tmpdir(), "pi-check-peers-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "packages", "alpha"), { recursive: true });
  mkdirSync(join(root, "packages", "beta"), { recursive: true });
  writeFileSync(join(root, "packages", ".DS_Store"), "");
  writeFileSync(
    join(root, "packages", "alpha", "package.json"),
    JSON.stringify({
      peerDependencies: { "@earendil-works/pi-coding-agent": ">=1.0.0" },
      dependencies: { "color-name": "^2.1.1" },
    }),
  );
  writeFileSync(
    join(root, "packages", "beta", "package.json"),
    JSON.stringify({
      peerDependencies: { "@earendil-works/pi-coding-agent": ">=1.8.0" },
      dependencies: { "color-name": "^2.1.1", "extra-lib": "^1.0.0" },
    }),
  );

  const targets = listTargets(root);
  assert.deepEqual(targets, [
    { dir: "alpha", floor: "1.0.0", dependencies: { "color-name": "^2.1.1" } },
    { dir: "beta", floor: "1.8.0", dependencies: { "color-name": "^2.1.1", "extra-lib": "^1.0.0" } },
  ]);
  assert.deepEqual(collectDependencies(targets, { "@types/color-name": "^2.0.0", "@types/node": "^26.0.0" }), [
    "@types/color-name@^2.0.0",
    "color-name@^2.1.1",
    "extra-lib@^1.0.0",
  ]);
  assert.throws(
    () =>
      collectDependencies([
        { dir: "a", floor: "1.0.0", dependencies: { "color-name": "^2.1.1" } },
        { dir: "b", floor: "1.0.0", dependencies: { "color-name": "^3.0.0" } },
      ]),
    /conflicts/,
  );
});
