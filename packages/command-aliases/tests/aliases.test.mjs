import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import { expandAlias, loadAliases, registerExtension } from "../src/extension.ts";

function writeConfig(content) {
  const path = join(mkdtempSync(join(tmpdir(), "pi-command-aliases-")), "command-aliases.json");
  writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content));
  return path;
}

function startExtension(config, { mode = "tui", previous } = {}) {
  const handlers = new Map();
  const commands = new Map();
  let factory;
  const notify = mock.fn();
  registerExtension(
    {
      on: (name, handler) => handlers.set(name, handler),
      registerCommand: (name, options) => commands.set(name, options),
    },
    writeConfig(config),
  );
  const ctx = {
    mode,
    ui: {
      notify,
      getEditorComponent: () => previous,
      setEditorComponent: (value) => {
        factory = value;
      },
    },
  };
  handlers.get("session_start")({}, ctx);
  return { commands, notify, getFactory: () => factory, ctx };
}

test("expandAlias replaces the command and keeps the arguments", () => {
  const aliases = new Map([["effort", "thinking"]]);
  assert.equal(expandAlias("/effort high", aliases), "/thinking high");
  assert.equal(expandAlias("/effort", aliases), "/thinking");
  assert.equal(expandAlias("/effortless", aliases), "/effortless");
  assert.equal(expandAlias("say /effort", aliases), "say /effort");
});

test("loadAliases strips leading slashes and reports invalid entries", () => {
  const { aliases, errors } = loadAliases(
    writeConfig({ aliases: { "/exit": "/quit", clear: "new", bad: 3, "two words": "new" } }),
  );
  assert.deepEqual(
    [...aliases],
    [
      ["exit", "quit"],
      ["clear", "new"],
    ],
  );
  assert.equal(errors.length, 2);
});

test("loadAliases returns no aliases and no errors for a missing file", () => {
  const { aliases, errors } = loadAliases(join(tmpdir(), "pi-command-aliases-missing", "none.json"));
  assert.equal(aliases.size, 0);
  assert.deepEqual(errors, []);
});

test("loadAliases reports invalid JSON and a missing aliases object", () => {
  assert.match(loadAliases(writeConfig("{")).errors[0], /invalid JSON/);
  assert.match(loadAliases(writeConfig({ aliases: [] })).errors[0], /"aliases" object/);
});

test("registers each alias and rewrites submissions of the existing editor", () => {
  const base = {};
  const { commands, getFactory, notify } = startExtension(
    { aliases: { effort: "thinking" } },
    { previous: () => base },
  );
  assert.deepEqual([...commands.keys()], ["effort"]);
  assert.equal(notify.mock.callCount(), 0);

  const editor = getFactory()();
  assert.equal(editor, base);
  const submitted = [];
  editor.onSubmit = (text) => submitted.push(text);
  editor.onSubmit("/effort low");
  editor.onSubmit("hello");
  assert.deepEqual(submitted, ["/thinking low", "hello"]);
});

test("leaves the editor alone outside the TUI and reports config errors", () => {
  const { getFactory, notify } = startExtension("{", { mode: "rpc" });
  assert.equal(getFactory(), undefined);
  assert.equal(notify.mock.callCount(), 1);
});
