import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, type TestContext, test } from "node:test";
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
  {
    mode = "tui",
    previous,
    rawPaths = false,
    trusted = true,
    cwd = process.cwd(),
    existingCommands = [],
  }: {
    mode?: string;
    previous?: EditorFactory;
    rawPaths?: boolean;
    trusted?: boolean;
    cwd?: string;
    existingCommands?: string[];
  } = {},
) {
  const handlers = new Map<string, Handler>();
  const commands = new Map<string, RegisteredCommand>();
  let factory: EditorFactory | undefined;
  const notify = mock.fn();
  const paths =
    configOrPaths === undefined
      ? undefined
      : rawPaths
        ? (configOrPaths as string | readonly string[])
        : writeConfig(configOrPaths);
  registerExtension(
    {
      on: (name: string, handler: Handler) => handlers.set(name, handler),
      registerCommand: (name: string, options: RegisteredCommand) => commands.set(name, options),
      getCommands: () => [
        ...existingCommands.map((name) => ({ name })),
        ...[...commands.keys()].map((name) => ({ name })),
      ],
    } as unknown as ExtensionAPI,
    paths,
  );
  const ctx = {
    mode,
    cwd,
    isProjectTrusted: () => trusted,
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

test("defaults yield to commands, custom mappings and explicit opt-outs", () => {
  const run = startExtension(
    { aliases: { clear: false, models: "scoped-models" } },
    {
      existingCommands: ["exit"],
      previous: () => ({}),
    },
  );
  assert.equal(run.commands.has("exit"), false);
  assert.equal(run.commands.has("clear"), false);
  assert.equal(run.commands.get("bye")?.description, "Alias for /quit");
  const editor = run.getFactory()?.();
  assert.ok(editor);
  const submitted: string[] = [];
  editor.onSubmit = (text) => submitted.push(text);
  for (const input of [
    "/exit",
    "/bye",
    "/models",
    "/clear",
    "/effort high",
    "/rename My task",
    "/sessions",
    "/config",
  ]) {
    editor.onSubmit(input);
  }
  assert.deepEqual(submitted, [
    "/exit",
    "/quit",
    "/scoped-models",
    "/clear",
    "/thinking high",
    "/name My task",
    "/resume",
    "/settings",
  ]);
  assert.equal(run.notify.mock.callCount(), 0);
});

test("warns about a missing alias target at startup and on set", async () => {
  const run = startExtension({ aliases: { fast: "modle alias/fast" } });
  assert.match(String(run.notify.mock.calls[0].arguments[0]), /fast targets \/modle/);
  await run.commands.get("command-aliases")?.handler("set slow typo", run.ctx);
  assert.match(String(run.notify.mock.calls[1].arguments[0]), /slow targets \/typo/);
});

test("registers each alias with its description and rewrites submissions of the existing editor", () => {
  const base: FakeEditor = {};
  const { commands, getFactory, notify } = startExtension(
    {
      defaults: false,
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

  // A plain object would store `__proto__` as its prototype and report a save that wrote nothing.
  assert.throws(() => saveAlias(file, "__proto__", "model"), /invalid alias name/);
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

test("reserves /command-aliases in config and set, and warns when an alias shadows another command", async () => {
  const loaded = loadConfig(writeConfig({ aliases: { "command-aliases": "quit", clear: "new" } }));
  assert.deepEqual([...loaded.config.aliases], [["clear", { target: "new" }]]);
  assert.match(loaded.warnings[0], /"\/command-aliases" is reserved/);

  const file = writeConfig({ aliases: { model: "thinking high", custom: "new" } });
  assert.throws(() => saveAlias(file, "command-aliases", "quit"), /"\/command-aliases" is reserved/);

  const base: FakeEditor = {};
  const { commands, notify, ctx } = startExtension(file, {
    rawPaths: true,
    previous: () => base,
    existingCommands: ["custom"],
  });
  // Shadowing built-in /model and existing extension /custom warns without overwriting their commands.
  assert.equal(commands.has("model"), false);
  assert.equal(commands.has("custom"), false);
  assert.equal(commands.has("command-aliases"), true);
  const warnings = notify.mock.calls
    .filter((call) => call.arguments[1] === "warning")
    .map((call) => String(call.arguments[0]));
  assert.ok(warnings.some((msg) => /\/model shadows existing command/.test(msg)));
  assert.ok(warnings.some((msg) => /\/custom shadows existing command/.test(msg)));

  const cmd = commands.get("command-aliases");
  assert.ok(cmd);
  await cmd.handler("set command-aliases quit", ctx);
  assert.match(String(notify.mock.calls.at(-1)?.arguments[0]), /"\/command-aliases" is reserved/);

  await cmd.handler("set quit new", ctx);
  const afterSetWarnings = notify.mock.calls
    .filter((call) => call.arguments[1] === "warning")
    .map((call) => String(call.arguments[0]));
  assert.ok(afterSetWarnings.some((msg) => /\/quit shadows existing command/.test(msg)));
});

test("applies project command-aliases only when the project is trusted", async (t: TestContext) => {
  const agentDir = mkdtempSync(join(tmpdir(), "pi-cmd-agent-"));
  const projectDir = mkdtempSync(join(tmpdir(), "pi-cmd-proj-"));
  writeFileSync(join(agentDir, "command-aliases.json"), JSON.stringify({ aliases: { g: "new" } }));
  mkdirSync(join(projectDir, ".pi"), { recursive: true });
  writeFileSync(join(projectDir, ".pi", "command-aliases.json"), JSON.stringify({ aliases: { p: "quit" } }));

  const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  t.after(() => {
    if (prevAgentDir === undefined) {
      delete process.env.PI_CODING_AGENT_DIR;
    } else {
      process.env.PI_CODING_AGENT_DIR = prevAgentDir;
    }
  });

  const untrustedBase: FakeEditor = {};
  const untrusted = startExtension(undefined, { cwd: projectDir, trusted: false, previous: () => untrustedBase });
  assert.equal(untrusted.commands.has("g"), true);
  assert.equal(untrusted.commands.has("p"), false);
  const untrustedEditor = untrusted.getFactory()?.();
  assert.ok(untrustedEditor);
  const untrustedOut: string[] = [];
  untrustedEditor.onSubmit = (text) => untrustedOut.push(text);
  untrustedEditor.onSubmit("/g");
  untrustedEditor.onSubmit("/p");
  assert.deepEqual(untrustedOut, ["/new", "/p"]);

  await untrusted.commands.get("command-aliases")?.handler("set --project x new", untrusted.ctx);
  assert.match(String(untrusted.notify.mock.calls.at(-1)?.arguments[0]), /not trusted/);

  const trustedBase: FakeEditor = {};
  const trusted = startExtension(undefined, { cwd: projectDir, trusted: true, previous: () => trustedBase });
  assert.equal(trusted.commands.has("g"), true);
  assert.equal(trusted.commands.has("p"), true);
  const trustedEditor = trusted.getFactory()?.();
  assert.ok(trustedEditor);
  const trustedOut: string[] = [];
  trustedEditor.onSubmit = (text) => trustedOut.push(text);
  trustedEditor.onSubmit("/p");
  assert.deepEqual(trustedOut, ["/quit"]);
});

test("a new extension instance wraps an earlier instance's editor factory instead of keeping stale aliases", () => {
  const base: FakeEditor = {};
  const first = startExtension({ aliases: { g: "new" } }, { previous: () => base });
  const firstFactory = first.getFactory();
  assert.ok(firstFactory);

  const second = startExtension({ aliases: { g: "quit" } }, { previous: firstFactory });
  const secondFactory = second.getFactory();
  assert.ok(secondFactory);
  assert.notEqual(secondFactory, firstFactory);

  const editor = secondFactory();
  const submitted: string[] = [];
  editor.onSubmit = (text) => submitted.push(text);
  editor.onSubmit("/g");
  assert.deepEqual(submitted, ["/quit"]);
});
