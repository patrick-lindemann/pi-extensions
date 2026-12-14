import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { defaultConfig, loadConfig } from "../src/config.ts";
import { registerExtension } from "../src/extension.ts";

interface StartOptions {
  mode?: string;
  draft?: string;
  images?: { type: string }[];
  cancelled?: boolean;
  config?: unknown;
}

interface BranchEntry {
  type: string;
  id: string;
  parentId?: string | null;
  message?: unknown;
}

interface RegisteredCommand {
  name: string;
  handler: (args: string, ctx: ExtensionContext) => unknown;
}

type Handler = (event: unknown, ctx: ExtensionContext) => unknown;

function writeConfig(content: unknown) {
  const path = join(mkdtempSync(join(tmpdir(), "pi-abort-edit-")), "abort-edit.json");
  writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content));
  return path;
}

function startPrompt({ mode = "tui", draft = "", images, cancelled = false, config }: StartOptions = {}) {
  const handlers = new Map<string, Handler>();
  const registered: { command?: RegisteredCommand } = {};
  let editor = draft;
  const user = { role: "user", content: [{ type: "text", text: "Original prompt" }] };
  const branch: BranchEntry[] = [{ type: "message", id: "user", parentId: null, message: user }];
  const sendUserMessage = mock.fn();
  const appendEntry = mock.fn();
  const notify = mock.fn();
  const navigateTree = mock.fn(async () => {
    if (!cancelled) {
      branch.length = 0;
      editor = user.content[0].text;
    }
    return { cancelled };
  });
  const ctx = {
    mode,
    ui: { getEditorText: () => editor, notify },
    sessionManager: { getBranch: () => branch, getLeafId: () => branch.at(-1)?.id ?? null },
    isIdle: () => true,
    navigateTree,
  } as unknown as ExtensionContext;
  const pi = {
    on: (name: string, handler: Handler) => handlers.set(name, handler),
    registerCommand: (name: string, options: Omit<RegisteredCommand, "name">) => {
      registered.command = { name, ...options };
    },
    sendUserMessage,
    appendEntry,
  } as unknown as ExtensionAPI;
  const configPath =
    config === undefined ? join(tmpdir(), "pi-abort-edit-missing", "abort-edit.json") : writeConfig(config);
  registerExtension(pi, configPath);
  const command = registered.command;
  assert.ok(command);
  const emit = (name: string, event: unknown) => handlers.get(name)?.(event, ctx);
  emit("session_start", { reason: "startup" });
  emit("before_agent_start", { messageType: "user", prompt: user.content[0].text, images });
  emit("message_end", { message: user });
  return {
    emit,
    ctx,
    branch,
    notify,
    appendEntry,
    sendUserMessage,
    navigateTree,
    runCommand: () => command.handler("", ctx),
    commandName: command.name,
  };
}

test("rewinds after settlement, restores the prompt and persists the active branch", async () => {
  const run = startPrompt();
  run.emit("message_update", { assistantMessageEvent: { type: "thinking_delta", delta: "Thinking" } });
  run.emit("message_end", {
    message: { role: "assistant", content: [{ type: "thinking", thinking: "Thinking" }], stopReason: "aborted" },
  });
  run.emit("agent_settled", { aborted: true });
  assert.equal(run.sendUserMessage.mock.callCount(), 1);
  assert.deepEqual(run.sendUserMessage.mock.calls[0].arguments, [
    `/${run.commandName}`,
    { expandPromptTemplates: true },
  ]);
  assert.equal(run.navigateTree.mock.callCount(), 0);

  await run.runCommand();
  assert.deepEqual(run.navigateTree.mock.calls[0].arguments, ["user", { summarize: false }]);
  assert.deepEqual(run.branch, []);
  assert.equal(run.ctx.ui.getEditorText(), "Original prompt");
  assert.deepEqual(
    run.notify.mock.calls.map((call) => call.arguments),
    [["", "info"]],
  );
  assert.equal(run.appendEntry.mock.callCount(), 1);
  await run.runCommand();
  assert.equal(run.navigateTree.mock.callCount(), 1);
});

test("keeps an interrupted turn after streamed reply text, even if the final message is empty", () => {
  const run = startPrompt();
  run.emit("message_update", { assistantMessageEvent: { type: "text_delta", delta: "Partial answer" } });
  run.emit("message_end", { message: { role: "assistant", content: [], stopReason: "aborted" } });
  run.emit("agent_settled", { aborted: true });
  assert.equal(run.sendUserMessage.mock.callCount(), 0);
});

test("keeps an interrupted turn after a tool starts or a second prompt is delivered", () => {
  const tool = startPrompt();
  tool.emit("tool_execution_start", {});
  tool.emit("agent_settled", { aborted: true });
  assert.equal(tool.sendUserMessage.mock.callCount(), 0);

  const steering = startPrompt();
  steering.emit("message_end", { message: { role: "user", content: [{ type: "text", text: "Steer" }] } });
  steering.emit("agent_settled", { aborted: true });
  assert.equal(steering.sendUserMessage.mock.callCount(), 0);
});

test("does not rewind normal completions, drafts, image prompts, or non-TUI sessions", () => {
  const cases: [StartOptions, boolean][] = [
    [{}, false],
    [{ draft: "New draft" }, true],
    [{ images: [{ type: "image" }] }, true],
    [{ mode: "rpc" }, true],
  ];
  for (const [options, aborted] of cases) {
    const run = startPrompt(options);
    run.emit("agent_settled", { aborted });
    assert.equal(run.sendUserMessage.mock.callCount(), 0);
  }
});

test("does not rewind if the branch changed before the command ran", async () => {
  const run = startPrompt();
  run.emit("agent_settled", { aborted: true });
  run.branch.push({ type: "custom", id: "later" });
  await run.runCommand();
  assert.equal(run.navigateTree.mock.callCount(), 0);
});

test("does not append a marker if another extension cancels navigation", async () => {
  const run = startPrompt({ cancelled: true });
  run.emit("agent_settled", { aborted: true });
  await run.runCommand();
  assert.equal(run.navigateTree.mock.callCount(), 1);
  assert.equal(run.appendEntry.mock.callCount(), 0);
  assert.equal(run.notify.mock.callCount(), 0);
});

test("loadConfig reads valid keys, allows $schema and warns on invalid or unknown keys", () => {
  const missing = loadConfig(join(tmpdir(), "pi-abort-edit-missing", "none.json"));
  assert.deepEqual(missing.config, defaultConfig);
  assert.deepEqual(missing.warnings, []);

  const valid = loadConfig(
    writeConfig({ $schema: "https://example.com/s.json", rewindOnError: true, allowAfterPartialText: true }),
  );
  assert.deepEqual(valid.config, { rewindOnError: true, allowAfterPartialText: true });
  assert.deepEqual(valid.warnings, []);

  const bad = loadConfig(writeConfig({ rewindOnError: "yes", extra: 1 }));
  assert.deepEqual(bad.config, defaultConfig);
  assert.equal(bad.warnings.length, 2);
});

test("rewindOnError rewinds an errored turn and notifies config warnings", () => {
  const run = startPrompt({ config: { rewindOnError: true, bogus: 1 } });
  assert.equal(run.notify.mock.callCount(), 1);
  assert.match(run.notify.mock.calls[0].arguments[0], /^pi-abort-edit: unknown setting/);
  run.emit("message_end", { message: { role: "assistant", content: [], stopReason: "error" } });
  run.emit("agent_settled", { aborted: false });
  assert.equal(run.sendUserMessage.mock.callCount(), 1);
});

test("allowAfterPartialText rewinds after streamed text but still stops on tool calls", () => {
  const textRun = startPrompt({ config: { allowAfterPartialText: true } });
  textRun.emit("message_update", { assistantMessageEvent: { type: "text_delta", delta: "Partial answer" } });
  textRun.emit("message_end", {
    message: { role: "assistant", content: [{ type: "text", text: "Partial answer" }], stopReason: "aborted" },
  });
  textRun.emit("agent_settled", { aborted: true });
  assert.equal(textRun.sendUserMessage.mock.callCount(), 1);

  const toolRun = startPrompt({ config: { allowAfterPartialText: true } });
  toolRun.emit("message_end", {
    message: {
      role: "assistant",
      content: [{ type: "toolCall", id: "t1", name: "read", arguments: {} }],
      stopReason: "aborted",
    },
  });
  toolRun.emit("agent_settled", { aborted: true });
  assert.equal(toolRun.sendUserMessage.mock.callCount(), 0);
});
