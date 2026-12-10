import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { type Aliases, deleteAlias, expandAlias, loadConfig, registerExtension, saveAlias } from "../src/extension.ts";

type FakeEditor = { onSubmit?: (text: string) => void };
type EditorFactory = () => FakeEditor;
type Handler = (event: unknown, ctx: ExtensionContext) => void;
type RegisteredCommand = {
  description: string;
  getArgumentCompletions?: (prefix: string) => { value: string; label: string }[] | null;
  handler: (args: string, ctx: ExtensionContext) => Promise<void>;
};

function writeConfig(content: unknown) {
  const path = join(mkdtempSync(join(tmpdir(), "pi-command-aliases-")), "command-aliases.json");
  writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content));
  return path;
}

function startExtension(
  configOrPaths: unknown,
  { mode = "tui", previous, rawPaths = false }: { mode?: string; previous?: EditorFactory; rawPaths?: boolean } = {},
) {
  const handlers = new Map<string, Handler>();
  const commands = new Map<string, RegisteredCommand>();
  let factory: EditorFactory | undefined;
  const notify = mock.fn();
  const paths = rawPaths ? (configOrPaths as string | readonly string[]) : writeConfig(configOrPaths);
  registerExtension(
    {
      on: (name: string, handler: Handler) => handlers.set(name, handler),
      registerCommand: (name: string, options: RegisteredCommand) => commands.set(name, options),
    } as unknown as ExtensionAPI,
    paths,
  );
  const ctx = {
    mode,
    cwd: process.cwd(),
    ui: {
      notify,
      getEditorComponent: () => previous,
      setEditorComponent: (value: EditorFactory | undefined) => {
        factory = value;
      },
    },
  } as unknown as ExtensionContext;
  handlers.get("session_start")?.({}, ctx);
  return { commands, notify, getFactory: () => factory, ctx, paths };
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
  assert.deepEqual([...commands.keys()], ["command-aliases", "effort", "fast"]);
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

test("saveAlias and deleteAlias persist entries and preserve descriptions", () => {
  const file = join(mkdtempSync(join(tmpdir(), "pi-command-aliases-save-")), "nested", "command-aliases.json");
  saveAlias(file, "/c", "/new");
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { aliases: { c: "new" } });

  writeFileSync(file, JSON.stringify({ aliases: { fast: { target: "model alias/fast", description: "Fast model" } } }));
  saveAlias(file, "fast", "model alias/balanced");
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), {
    aliases: { fast: { target: "model alias/balanced", description: "Fast model" } },
  });

  assert.equal(deleteAlias(file, "fast"), true);
  assert.equal(deleteAlias(file, "missing"), false);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { aliases: {} });
});

test("/command-aliases lists, sets, deletes aliases across scopes and updates live expansion", async () => {
  const globalFile = writeConfig({ aliases: { exit: "quit" } });
  const projectFile = join(mkdtempSync(join(tmpdir(), "pi-command-aliases-proj-")), "command-aliases.json");
  const base: FakeEditor = {};
  const { commands, notify, getFactory, ctx } = startExtension([globalFile, projectFile], {
    previous: () => base,
    rawPaths: true,
  });
  const cmd = commands.get("command-aliases");
  assert.ok(cmd);
  const lastNotice = () => String(notify.mock.calls.at(-1)?.arguments[0]);

  assert.deepEqual(
    cmd.getArgumentCompletions?.("")?.map((item) => item.value),
    ["list", "set", "delete"],
  );
  assert.deepEqual(
    cmd.getArgumentCompletions?.("delete ")?.map((item) => item.value),
    ["delete --project", "delete exit"],
  );

  await cmd.handler("", ctx);
  assert.match(lastNotice(), /\/exit -> \/quit \(global\)/);

  await cmd.handler("set th thinking high", ctx);
  assert.match(lastNotice(), /Saved \/th -> \/thinking high \(global\)/);

  const factory = getFactory();
  assert.ok(factory);
  const editor = factory();
  const submitted: string[] = [];
  editor.onSubmit = (text) => submitted.push(text);
  editor.onSubmit("/th");
  assert.deepEqual(submitted, ["/thinking high"]);

  await cmd.handler("set --project th thinking low", ctx);
  assert.match(lastNotice(), /Saved \/th -> \/thinking low \(project\)/);
  editor.onSubmit("/th");
  assert.deepEqual(submitted, ["/thinking high", "/thinking low"]);

  await cmd.handler("list", ctx);
  assert.match(lastNotice(), /\/th -> \/thinking low \(project\)/);

  await cmd.handler("delete --project th", ctx);
  assert.match(lastNotice(), /Deleted \/th \(project\)/);
  editor.onSubmit("/th");
  assert.deepEqual(submitted, ["/thinking high", "/thinking low", "/thinking high"]);

  await cmd.handler("delete th", ctx);
  assert.match(lastNotice(), /Deleted \/th \(global\)/);
  editor.onSubmit("/th");
  assert.deepEqual(submitted, ["/thinking high", "/thinking low", "/thinking high", "/th"]);
});
