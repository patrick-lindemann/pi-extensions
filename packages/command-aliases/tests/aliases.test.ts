import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { expandAlias, loadAliases, registerExtension } from "../src/extension.ts";

type FakeEditor = { onSubmit?: (text: string) => void };
type EditorFactory = () => FakeEditor;
type Handler = (event: unknown, ctx: ExtensionContext) => void;

function writeConfig(content: unknown) {
  const path = join(mkdtempSync(join(tmpdir(), "pi-command-aliases-")), "command-aliases.json");
  writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content));
  return path;
}

function startExtension(config: unknown, { mode = "tui", previous }: { mode?: string; previous?: EditorFactory } = {}) {
  const handlers = new Map<string, Handler>();
  const commands = new Map<string, unknown>();
  let factory: EditorFactory | undefined;
  const notify = mock.fn();
  registerExtension(
    {
      on: (name: string, handler: Handler) => handlers.set(name, handler),
      registerCommand: (name: string, options: unknown) => commands.set(name, options),
    } as unknown as ExtensionAPI,
    writeConfig(config),
  );
  const ctx = {
    mode,
    ui: {
      notify,
      getEditorComponent: () => previous,
      setEditorComponent: (value: EditorFactory | undefined) => {
        factory = value;
      },
    },
  } as unknown as ExtensionContext;
  handlers.get("session_start")?.({}, ctx);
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
  const base: FakeEditor = {};
  const { commands, getFactory, notify } = startExtension(
    { aliases: { effort: "thinking" } },
    { previous: () => base },
  );
  assert.deepEqual([...commands.keys()], ["effort"]);
  assert.equal(notify.mock.callCount(), 0);

  const factory = getFactory();
  assert.ok(factory);
  const editor = factory();
  assert.equal(editor, base);
  const submitted: string[] = [];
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
