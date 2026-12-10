import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { type Aliases, expandAlias, loadConfig, registerExtension } from "../src/extension.ts";

type FakeEditor = { onSubmit?: (text: string) => void };
type EditorFactory = () => FakeEditor;
type Handler = (event: unknown, ctx: ExtensionContext) => void;
type RegisteredCommand = { description: string; handler: (args: string, ctx: ExtensionContext) => Promise<void> };

function writeConfig(content: unknown) {
  const path = join(mkdtempSync(join(tmpdir(), "pi-command-aliases-")), "command-aliases.json");
  writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content));
  return path;
}

function startExtension(config: unknown, { mode = "tui", previous }: { mode?: string; previous?: EditorFactory } = {}) {
  const handlers = new Map<string, Handler>();
  const commands = new Map<string, RegisteredCommand>();
  let factory: EditorFactory | undefined;
  const notify = mock.fn();
  registerExtension(
    {
      on: (name: string, handler: Handler) => handlers.set(name, handler),
      registerCommand: (name: string, options: RegisteredCommand) => commands.set(name, options),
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

test("expandAlias replaces the command, supports target arguments and keeps extra arguments", () => {
  const aliases: Aliases = new Map([
    ["effort", { target: "thinking" }],
    ["th", { target: "thinking high" }],
  ]);
  assert.equal(expandAlias("/effort high", aliases), "/thinking high");
  assert.equal(expandAlias("/effort", aliases), "/thinking");
  assert.equal(expandAlias("/th", aliases), "/thinking high");
  assert.equal(expandAlias("/th extra", aliases), "/thinking high extra");
  assert.equal(expandAlias("/effortless", aliases), "/effortless");
  assert.equal(expandAlias("say /effort", aliases), "say /effort");
});

test("loadConfig parses string targets, arguments, object entries and warns on invalid or unknown keys", () => {
  const { config, warnings } = loadConfig(
    writeConfig({
      $schema: "https://example.com/s.json",
      aliases: {
        "/exit": "/quit",
        th: "thinking high",
        fast: { target: "/model alias/fast", description: "Switch to fast alias", extra: 1 },
        bad: 3,
        "two words": "new",
      },
      unknownTop: true,
    }),
  );
  assert.deepEqual(
    [...config.aliases],
    [
      ["exit", { target: "quit" }],
      ["th", { target: "thinking high" }],
      ["fast", { target: "model alias/fast", description: "Switch to fast alias" }],
    ],
  );
  assert.equal(warnings.length, 4);
});

test("loadConfig merges later files over earlier ones per alias key", () => {
  const globalFile = writeConfig({ aliases: { exit: "quit", th: "thinking medium" } });
  const projectFile = writeConfig({ aliases: { th: "thinking high", review: "skill:review-code" } });
  const { config, warnings } = loadConfig([globalFile, projectFile]);
  assert.deepEqual(warnings, []);
  assert.deepEqual(
    [...config.aliases],
    [
      ["exit", { target: "quit" }],
      ["th", { target: "thinking high" }],
      ["review", { target: "skill:review-code" }],
    ],
  );
});

test("loadConfig returns no aliases and no warnings for a missing file", () => {
  const { config, warnings } = loadConfig(join(tmpdir(), "pi-command-aliases-missing", "none.json"));
  assert.equal(config.aliases.size, 0);
  assert.deepEqual(warnings, []);
});

test("loadConfig reports invalid JSON and a non-object aliases field", () => {
  assert.match(loadConfig(writeConfig("{")).warnings[0], /invalid JSON/);
  assert.match(loadConfig(writeConfig({ aliases: [] })).warnings[0], /"aliases" object/);
});

test("registers each alias with its description and rewrites submissions of the existing editor", () => {
  const base: FakeEditor = {};
  const { commands, getFactory, notify } = startExtension(
    {
      aliases: {
        effort: "thinking",
        fast: { target: "model alias/fast", description: "Use fast alias" },
      },
    },
    { previous: () => base },
  );
  assert.deepEqual([...commands.keys()], ["effort", "fast"]);
  assert.equal(commands.get("effort")?.description, "Alias for /thinking");
  assert.equal(commands.get("fast")?.description, "Use fast alias");
  assert.equal(notify.mock.callCount(), 0);

  const factory = getFactory();
  assert.ok(factory);
  const editor = factory();
  assert.equal(editor, base);
  const submitted: string[] = [];
  editor.onSubmit = (text) => submitted.push(text);
  editor.onSubmit("/effort low");
  editor.onSubmit("/fast");
  editor.onSubmit("hello");
  assert.deepEqual(submitted, ["/thinking low", "/model alias/fast", "hello"]);
});

test("leaves the editor alone outside the TUI and reports config warnings", () => {
  const { getFactory, notify } = startExtension("{", { mode: "rpc" });
  assert.equal(getFactory(), undefined);
  assert.equal(notify.mock.callCount(), 1);
  assert.equal(notify.mock.calls[0].arguments[1], "warning");
});
