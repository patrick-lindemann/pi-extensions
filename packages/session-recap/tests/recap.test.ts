import assert from "node:assert/strict";
import { mkdtempSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, type TestContext, test } from "node:test";
import type { Context } from "@earendil-works/pi-ai";
import {
  buildSessionProjection,
  type ExtensionAPI,
  type ExtensionContext,
  type ProjectedSessionEntry,
  type SessionEntry,
  type TerminalInputHandler,
} from "@earendil-works/pi-coding-agent";
import { defaultConfig, loadConfig } from "../src/config.ts";
import { buildRecapContext, hasMeaningfulActivity } from "../src/context.ts";
import { registerExtension, showRecap } from "../src/extension.ts";

type Handler = (event: unknown, ctx: ExtensionContext) => void;
type Command = { handler: (args: string, ctx: ExtensionContext) => Promise<void> };
type Reply = { text?: string; stopReason?: string; error?: Error; wait?: Promise<void> };
type FakeModel = { provider: string; id: string };

const sessionModel: FakeModel = { provider: "anthropic", id: "claude" };
const usage = { input: 10, output: 3, cacheRead: 0, cacheWrite: 0, totalTokens: 13 };
const longAnswer = Array.from({ length: 40 }, (_, index) => `word${index}`).join(" ");

let nextId = 0;

function writeConfig(content: unknown) {
  const path = join(mkdtempSync(join(tmpdir(), "pi-session-recap-")), "session-recap.json");
  writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content));
  return path;
}

function createUser(text: string): SessionEntry {
  return {
    type: "message",
    id: `e${nextId++}`,
    parentId: null,
    timestamp: "",
    message: { role: "user", content: text, timestamp: 0 },
  } as SessionEntry;
}

function createAssistant(text: string, toolCall = false): SessionEntry {
  const content: unknown[] = [{ type: "text", text }];
  if (toolCall) {
    content.push({ type: "toolCall", id: "t", name: "read", arguments: {} });
  }
  return {
    type: "message",
    id: `e${nextId++}`,
    parentId: null,
    timestamp: "",
    message: { role: "assistant", content, usage, stopReason: "stop", timestamp: 0 },
  } as SessionEntry;
}

function createToolResult(text: string): SessionEntry {
  return {
    type: "message",
    id: `e${nextId++}`,
    parentId: null,
    timestamp: "",
    message: { role: "toolResult", toolCallId: "t", toolName: "read", content: [{ type: "text", text }], timestamp: 0 },
  } as SessionEntry;
}

function project(entries: SessionEntry[]): ProjectedSessionEntry[] {
  return entries.map((entry) => ({
    sourceEntry: entry,
    messages: entry.type === "message" ? [entry.message] : [],
  }));
}

test("buildRecapContext keeps the window, drops system messages and adds the initial request", () => {
  const first = createUser("Build the parser");
  const system = {
    sourceEntry: { type: "custom_message", id: "s", parentId: null, timestamp: "" },
    messages: [{ role: "system", content: "You are Pi", timestamp: 0 }],
  } as unknown as ProjectedSessionEntry;
  const compaction = {
    sourceEntry: { type: "compaction", id: "c", parentId: null, timestamp: "", summary: " Parser half done " },
    messages: [{ role: "compactionSummary", summary: "x", tokensBefore: 0, timestamp: 0 }],
  } as unknown as ProjectedSessionEntry;
  const middle: SessionEntry[] = [];
  for (let index = 0; index < 20; index++) {
    middle.push(createUser(`step ${index}`), createAssistant(`done ${index}`));
  }
  const big = createToolResult(`${"a".repeat(3000)}${"b".repeat(3000)}`);
  const branch = [first, ...middle, big];
  const entries = [system, compaction, ...project(branch)];

  const context = buildRecapContext(entries);
  assert.equal(context.messages.length, 31);
  assert.deepEqual(context.messages[0].content, "(Earlier conversation omitted.)");
  assert.ok(context.messages.every((message) => message.role !== "system"));
  const assistant = context.messages.find((message) => message.role === "assistant");
  assert.equal(assistant?.role === "assistant" && assistant.usage.totalTokens, 0);
  const result = context.messages.at(-1);
  const text = result?.role === "toolResult" && result.content[0].type === "text" ? result.content[0].text : "";
  assert.match(text, /^a{2000}\n… \[tool result truncated for recap\] …\nb{2000}$/);
  assert.equal(context.broaderContext, "Initial user request:\nBuild the parser\n\nSession summary:\nParser half done");
});

test("buildRecapContext starts from compaction and excludes pre-compaction prompts", () => {
  const oldPrompt = createUser("Ancient pre-compaction prompt");
  const oldReply = createAssistant("Old reply");
  const keptPrompt = createUser("Retained task before compaction");
  const keptReply = createAssistant("Working on retained task");
  const compaction = {
    type: "compaction",
    id: "comp1",
    parentId: keptReply.id,
    timestamp: "",
    summary: "Compacted summary of ancient work.",
    firstKeptEntryId: keptPrompt.id,
    tokensBefore: 1000,
  } as SessionEntry;
  const afterPrompt = createUser("Follow up after compaction");
  const afterReply = createAssistant("Done follow up");
  oldReply.parentId = oldPrompt.id;
  keptPrompt.parentId = oldReply.id;
  keptReply.parentId = keptPrompt.id;
  afterPrompt.parentId = compaction.id;
  afterReply.parentId = afterPrompt.id;
  const branch = [oldPrompt, oldReply, keptPrompt, keptReply, compaction, afterPrompt, afterReply];
  const projection = buildSessionProjection(branch, afterReply.id);

  const context = buildRecapContext(projection.entries);
  assert.doesNotMatch(JSON.stringify(context), /Ancient pre-compaction/);
  assert.match(JSON.stringify(context.messages), /Retained task before compaction/);
  assert.match(JSON.stringify(context.messages), /Follow up after compaction/);
  assert.equal(context.broaderContext, "Session summary:\nCompacted summary of ancient work.");
});

test("buildRecapContext applies context edits to the initial request", () => {
  const omitted = createUser("Secret");
  const replaced = createUser("Old");
  const edits: SessionEntry[] = [
    { type: "context_edit", id: "x1", parentId: replaced.id, timestamp: "", targetId: omitted.id, replacement: null },
    {
      type: "context_edit",
      id: "x2",
      parentId: "x1",
      timestamp: "",
      targetId: replaced.id,
      replacement: { content: "New request" },
    },
  ];
  replaced.parentId = omitted.id;
  const later: SessionEntry[] = [];
  let prevId = "x2";
  for (let index = 0; index < 16; index++) {
    const u = createUser(`step ${index}`);
    u.parentId = prevId;
    const a = createAssistant(`done ${index}`);
    a.parentId = u.id;
    later.push(u, a);
    prevId = a.id;
  }
  const branch = [omitted, replaced, ...edits, ...later];
  const projection = buildSessionProjection(branch, prevId);
  const context = buildRecapContext(projection.entries);
  assert.equal(context.broaderContext, "Initial user request:\nNew request");
});

test("hasMeaningfulActivity needs a tool call or 30 words after the last user message", () => {
  assert.equal(hasMeaningfulActivity(project([createUser("hi"), createAssistant("Hello there")])), false);
  assert.equal(hasMeaningfulActivity(project([createUser("hi"), createAssistant("Reading", true)])), true);
  assert.equal(hasMeaningfulActivity(project([createUser("hi"), createAssistant(longAnswer)])), true);
  assert.equal(hasMeaningfulActivity(project([createAssistant(longAnswer), createUser("hi")])), false);
});

test("loadConfig returns the defaults for a missing file", () => {
  const { config, warnings } = loadConfig(join(tmpdir(), "pi-session-recap-missing", "none.json"));
  assert.deepEqual(config, defaultConfig);
  assert.deepEqual(warnings, []);
});

test("loadConfig reads grouped keys and reports invalid or unknown ones", () => {
  const values = {
    model: "alias/fast",
    fallbackToSessionModel: false,
    maxTokens: 128,
    prompt: "One sentence.",
    triggers: {
      enabled: false,
      awaySeconds: 30,
      idleSeconds: 60,
      focusReporting: false,
      onResume: false,
      duringActive: true,
      minAssistantWords: 0,
    },
    context: {
      recentMessages: 10,
      includeInitialTask: false,
      includeSummary: false,
    },
    display: {
      format: "Summary: {text}",
      color: "#ff0000",
      placement: "belowEditor" as const,
      showStatus: false,
    },
  };
  assert.deepEqual(loadConfig(writeConfig({ $schema: "https://example.com/s.json", ...values })), {
    config: values,
    warnings: [],
  });

  const invalid = loadConfig(
    writeConfig({
      model: "fast",
      maxTokens: 0,
      prompt: "   ",
      triggers: { awaySeconds: 1, idleSeconds: "5", focusReporting: 1, duringActive: null, bogus: true },
      context: { recentMessages: 0, includeInitialTask: "no" },
      display: { format: "Recap only", placement: "transcript", showStatus: 1 },
      extra: 1,
    }),
  );
  assert.deepEqual(invalid.config, defaultConfig);
  assert.equal(invalid.warnings.length, 14);
  assert.ok(invalid.warnings.some((warning) => /containing "\{text\}"/.test(warning)));
  assert.match(loadConfig(writeConfig("{")).warnings[0], /invalid JSON/);
  assert.match(loadConfig(writeConfig([])).warnings[0], /JSON object/);
});

function startExtension(
  config: unknown,
  {
    replies = [],
    models = [sessionModel],
    branch = [createUser("Build the parser"), createAssistant("Reading", true)],
    sessionFile,
    tuiMode = "regular",
  }: {
    replies?: Reply[];
    models?: FakeModel[];
    branch?: SessionEntry[];
    sessionFile?: string;
    tuiMode?: "regular" | "fullscreen";
  } = {},
) {
  const handlers = new Map<string, Handler>();
  const commands = new Map<string, Command>();
  const notify = mock.fn();
  const setStatus = mock.fn();
  const appendUsage = mock.fn();
  const appendEntry = mock.fn((customType: string, data: unknown) => {
    branch.push({ type: "custom", id: `e${nextId++}`, parentId: null, timestamp: "", customType, data });
  });
  const widgets = new Map<string, unknown>();
  const widgetPlacements = new Map<string, unknown>();
  const inputHandlers = new Set<TerminalInputHandler>();
  const requests: { model: FakeModel; context: Context; options: Record<string, unknown> }[] = [];
  const pi = {
    on: (event: string, handler: Handler) => handlers.set(event, handler),
    registerCommand: (name: string, options: Command) => commands.set(name, options),
    appendEntry,
    appendUsage,
  } as unknown as ExtensionAPI;
  registerExtension(pi, writeConfig(config));
  const ctx = {
    mode: "tui",
    hasUI: true,
    model: sessionModel,
    ui: {
      notify,
      theme: { fg: (_color: string, text: string) => text, bold: (text: string) => text },
      setStatus,
      setWidget: (key: string, content: unknown, options?: unknown) => {
        if (typeof content === "function") {
          // Pi calls a widget factory with its TUI, as `setExtensionWidget` does.
          content({ mode: tuiMode });
        }
        if (content === undefined) {
          widgets.delete(key);
          widgetPlacements.delete(key);
        } else {
          widgets.set(key, content);
          widgetPlacements.set(key, options);
        }
      },
      onTerminalInput: (handler: TerminalInputHandler) => {
        inputHandlers.add(handler);
        return () => inputHandlers.delete(handler);
      },
    },
    sessionManager: {
      getSessionId: () => "s1",
      getSessionFile: () => sessionFile,
      getBranch: () => branch,
      buildSessionProjection: () => ({ entries: project(branch.filter((entry) => entry.type === "message")) }),
    },
    modelRegistry: {
      find: (provider: string, id: string) => models.find((model) => model.provider === provider && model.id === id),
      streamSimple: (model: FakeModel, context: Context, options: Record<string, unknown>) => {
        requests.push({ model, context, options });
        const reply = replies.shift() ?? {};
        return {
          result: async () => {
            if (reply.wait) {
              await reply.wait;
            }
            if (reply.error) {
              throw reply.error;
            }
            return {
              provider: model.provider,
              model: model.id,
              content: [{ type: "text", text: reply.text ?? "Building the parser. Next: tests." }],
              stopReason: reply.stopReason ?? "stop",
              usage,
            };
          },
        };
      },
    },
  } as unknown as ExtensionContext;
  const emit = (event: string, data: Record<string, unknown> = {}) =>
    handlers.get(event)?.({ type: event, ...data }, ctx);
  const sendInput = (data: string) => {
    for (const handler of inputHandlers) {
      assert.equal(handler(data), undefined);
    }
  };
  return {
    emit,
    commands,
    ctx,
    notify,
    setStatus,
    appendUsage,
    appendEntry,
    widgets,
    widgetPlacements,
    requests,
    branch,
    sendInput,
  };
}

async function flush() {
  for (let index = 0; index < 5; index++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

function setTty(stream: { isTTY?: boolean }, value: boolean, t: TestContext) {
  const previous = Object.getOwnPropertyDescriptor(stream, "isTTY");
  Object.defineProperty(stream, "isTTY", { value, configurable: true, writable: true });
  t.after(() => {
    if (previous) {
      Object.defineProperty(stream, "isTTY", previous);
    } else {
      delete stream.isTTY;
    }
  });
}

// The test runner pipes stdout and stdin, so they have no `isTTY` of their own. It also reports
// through stdout, so the mock passes all output except the focus sequences on.
function mockTerminal(t: TestContext) {
  setTty(process.stdout, true, t);
  setTty(process.stdin, true, t);
  const sequences: string[] = [];
  const write = process.stdout.write.bind(process.stdout);
  t.mock.method(process.stdout, "write", (chunk: string | Uint8Array, ...rest: never[]) => {
    if (typeof chunk === "string" && chunk.startsWith("\x1b[?1004")) {
      sequences.push(chunk);
      return true;
    }
    return write(chunk, ...rest);
  });
  return sequences;
}

test("/recap sends only the conversation and saves the recap without changing the file time", async () => {
  const sessionFile = join(mkdtempSync(join(tmpdir(), "pi-session-recap-")), "session.jsonl");
  writeFileSync(sessionFile, "");
  utimesSync(sessionFile, 1000, 1000);
  const fast = { provider: "alias", id: "team/fast" };
  const { commands, ctx, requests, appendEntry, appendUsage, widgets } = startExtension(
    { model: "alias/team/fast" },
    { models: [sessionModel, fast], branch: [createUser("Build the parser"), createAssistant("ok")], sessionFile },
  );
  await commands.get("recap")?.handler("", ctx);

  assert.equal(requests.length, 1);
  assert.equal(requests[0].model, fast);
  assert.equal(requests[0].context.systemPrompt, "");
  assert.equal(requests[0].context.tools, undefined);
  assert.deepEqual(requests[0].options, {
    signal: requests[0].options.signal,
    cacheRetention: "none",
    maxTokens: 1024,
    sessionId: "s1",
  });
  assert.match(JSON.stringify(requests[0].context.messages.at(-1)), /The user stepped away.*user's language/);
  assert.deepEqual(appendEntry.mock.calls[0].arguments, [
    "session-recap",
    { text: "Building the parser. Next: tests.", model: "alias/team/fast" },
  ]);
  assert.equal(statSync(sessionFile).mtimeMs, 1_000_000);
  assert.deepEqual(appendUsage.mock.calls[0].arguments[0], {
    kind: "session-recap",
    provider: "alias",
    model: "team/fast",
    usage,
  });
  assert.deepEqual(widgets.get("session-recap"), ["Recap: Building the parser. Next: tests.", ""]);
});

test("falls back to the session model on error or length truncation and reports cut manual recaps", async () => {
  const fast = { provider: "alias", id: "fast" };
  const { commands, ctx, requests, notify, appendEntry, widgets } = startExtension(
    { model: "alias/fast" },
    { models: [sessionModel, fast], replies: [{ stopReason: "error" }, { stopReason: "length" }] },
  );
  await commands.get("recap")?.handler("", ctx);
  assert.deepEqual(
    requests.map((request) => request.model),
    [fast, sessionModel],
  );
  assert.equal(notify.mock.callCount(), 1);
  assert.match(notify.mock.calls[0].arguments[0], /^pi-session-recap: the request to "alias\/fast" failed/);
  assert.equal(appendEntry.mock.callCount(), 0);
  assert.deepEqual(widgets.get("session-recap"), [
    "Recap hit the output token limit. Increase maxTokens in session-recap.json.",
    "",
  ]);

  const retried = startExtension(
    { model: "alias/fast" },
    {
      models: [sessionModel, fast],
      replies: [{ stopReason: "length" }, { text: "Recovered recap." }],
    },
  );
  await retried.commands.get("recap")?.handler("", retried.ctx);
  assert.equal(retried.requests.length, 2);
  assert.match(String(retried.notify.mock.calls[0].arguments[0]), /hit the output token limit/);
  assert.deepEqual(retried.widgets.get("session-recap"), ["Recap: Recovered recap.", ""]);
});

test("a failed side model can skip fallback without recording a recap", async () => {
  const fast = { provider: "alias", id: "fast" };
  const run = startExtension(
    { model: "alias/fast", fallbackToSessionModel: false },
    {
      models: [sessionModel, fast],
      replies: [{ stopReason: "error" }],
    },
  );
  await run.commands.get("recap")?.handler("", run.ctx);
  assert.deepEqual(
    run.requests.map((request) => request.model),
    [fast],
  );
  assert.equal(run.appendEntry.mock.callCount(), 0);
  assert.match(run.notify.mock.calls[0].arguments[0], /skipping/);
});

test("expands project locally without interpreting placeholders in the recap", async () => {
  const run = startExtension({ display: { format: "{project}: {text}" } }, { replies: [{ text: "Fix {project}" }] });
  await run.commands.get("recap")?.handler("", { ...run.ctx, cwd: join("work", "shop") });
  assert.deepEqual(run.widgets.get("session-recap"), ["shop: Fix {project}", ""]);
  assert.doesNotMatch(JSON.stringify(run.requests[0].context), /shop/);
});

test("reports a failed request with the session model as an error", async () => {
  const { commands, ctx, notify } = startExtension({}, { replies: [{ error: new Error("offline") }] });
  await commands.get("recap")?.handler("", ctx);
  assert.deepEqual(notify.mock.calls[0].arguments, ["pi-session-recap: offline", "error"]);
});

test("reports config warnings at session start", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { emit, notify } = startExtension({ triggers: { awaySeconds: 0 } });
  emit("session_start", { reason: "reload" });
  assert.match(notify.mock.calls[0].arguments[0], /^pi-session-recap: "triggers\.awaySeconds"/);
  assert.equal(notify.mock.calls[0].arguments[1], "warning");
});

test("shows a saved recap on resume without a request while nothing changed", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const branch = [createUser("Build the parser"), createAssistant("Reading", true)];
  branch.push({
    type: "custom",
    id: "r",
    parentId: null,
    timestamp: "",
    customType: "session-recap",
    data: { text: "Saved recap", model: "a/b" },
  });
  const { emit, requests, widgets } = startExtension({}, { branch });
  emit("session_start", { reason: "startup" });
  t.mock.timers.tick(300);
  await flush();
  assert.equal(requests.length, 0);
  assert.deepEqual(widgets.get("session-recap"), ["Recap: Saved recap", ""]);
});

test("drafts a recap on resume when the session changed after the saved one", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { emit, requests, branch } = startExtension({});
  branch.unshift({ type: "custom", id: "r", parentId: null, timestamp: "", customType: "session-recap", data: {} });
  emit("session_start", { reason: "resume" });
  t.mock.timers.tick(299);
  assert.equal(requests.length, 0);
  t.mock.timers.tick(1);
  await flush();
  assert.equal(requests.length, 1);
});

test("skips the resume recap while the agent runs and when the activity is too small", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const active = startExtension({});
  active.emit("session_start", { reason: "startup" });
  active.emit("agent_start");
  t.mock.timers.tick(300);
  const quiet = startExtension({}, { branch: [createUser("hi"), createAssistant("Hello")] });
  quiet.emit("session_start", { reason: "fork" });
  t.mock.timers.tick(300);
  await flush();
  assert.equal(active.requests.length + quiet.requests.length, 0);
});

test("the idle fallback drafts a recap after idleSeconds when no focus event came", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { emit, requests } = startExtension({ triggers: { idleSeconds: 10 } });
  emit("turn_end");
  t.mock.timers.tick(9999);
  emit("turn_end");
  t.mock.timers.tick(9999);
  assert.equal(requests.length, 0);
  t.mock.timers.tick(1);
  await flush();
  assert.equal(requests.length, 1);

  emit("turn_end");
  emit("input");
  t.mock.timers.tick(10_000);
  assert.equal(requests.length, 1);
});

test("focus reporting drafts an away recap and leaves the sequences to Pi", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const sequences = mockTerminal(t);
  const { emit, requests, sendInput, appendEntry } = startExtension({ triggers: { awaySeconds: 30 } });
  emit("session_start", { reason: "new" });
  assert.deepEqual(sequences, ["\x1b[?1004h"]);

  sendInput("\x1b[O");
  t.mock.timers.tick(29_000);
  sendInput("\x1b[I");
  t.mock.timers.tick(10_000);
  assert.equal(requests.length, 0);

  sendInput("\x1b[O");
  t.mock.timers.tick(30_000);
  await flush();
  assert.equal(requests.length, 1);
  assert.equal(appendEntry.mock.callCount(), 1);

  // The same context is not drafted twice.
  sendInput("\x1b[I");
  sendInput("\x1b[O");
  t.mock.timers.tick(30_000);
  await flush();
  assert.equal(requests.length, 1);

  emit("session_shutdown");
  assert.deepEqual(sequences, ["\x1b[?1004h", "\x1b[?1004l"]);
});

test("leaves focus reporting on at shutdown in fullscreen mode, which owns it", (t) => {
  const sequences = mockTerminal(t);
  const { emit } = startExtension({}, { tuiMode: "fullscreen" });
  emit("session_start", { reason: "new" });
  emit("session_shutdown");
  assert.deepEqual(sequences, ["\x1b[?1004h"]);
});

test("an away recap waits for the run to end and a turn end while away drafts after 3 s", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  mockTerminal(t);
  const { emit, requests, sendInput, branch } = startExtension({ triggers: { awaySeconds: 30 } });
  emit("session_start", { reason: "new" });
  emit("agent_start");
  sendInput("\x1b[O");
  t.mock.timers.tick(30_000);
  assert.equal(requests.length, 0);
  emit("agent_settled");
  await flush();
  assert.equal(requests.length, 1);

  branch.push(createAssistant("More work", true));
  emit("turn_end");
  t.mock.timers.tick(2999);
  assert.equal(requests.length, 1);
  t.mock.timers.tick(1);
  await flush();
  assert.equal(requests.length, 2);
});

test("duringActive drafts while the agent runs but does not save", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  mockTerminal(t);
  const { emit, requests, sendInput, appendEntry, widgets } = startExtension({
    triggers: { awaySeconds: 30, duringActive: true },
  });
  emit("session_start", { reason: "new" });
  emit("agent_start");
  sendInput("\x1b[O");
  t.mock.timers.tick(30_000);
  await flush();
  assert.equal(requests.length, 1);
  assert.equal(appendEntry.mock.callCount(), 0);
  assert.ok(widgets.has("session-recap"));
});

test("clears the recap widget on tree navigation and compaction", async () => {
  const { emit, commands, ctx, widgets } = startExtension({});
  await commands.get("recap")?.handler("", ctx);
  assert.deepEqual(widgets.get("session-recap"), ["Recap: Building the parser. Next: tests.", ""]);

  emit("session_tree");
  assert.equal(widgets.has("session-recap"), false);

  await commands.get("recap")?.handler("", ctx);
  assert.equal(widgets.has("session-recap"), true);
  emit("session_compact");
  assert.equal(widgets.has("session-recap"), false);
});

test("does not enable focus reporting when it is off or stdout is no terminal", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const sequences = mockTerminal(t);
  startExtension({ triggers: { focusReporting: false } }).emit("session_start", { reason: "new" });
  setTty(process.stdout, false, t);
  startExtension({}).emit("session_start", { reason: "new" });
  assert.deepEqual(sequences, []);
});

test("enabled false stops automatic recaps but keeps /recap", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { emit, commands, ctx, requests } = startExtension({ triggers: { enabled: false } });
  emit("session_start", { reason: "startup" });
  emit("turn_end");
  t.mock.timers.tick(200_000);
  await flush();
  assert.equal(requests.length, 0);
  await commands.get("recap")?.handler("", ctx);
  assert.equal(requests.length, 1);
});

test("session_start cancels pending timers and allows showing a saved recap again", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { emit, commands, ctx, requests, widgets, branch } = startExtension({ triggers: { idleSeconds: 10 } });
  emit("turn_end");
  emit("session_start", { reason: "new" });
  t.mock.timers.tick(10_000);
  await flush();
  assert.equal(requests.length, 0);

  await commands.get("recap")?.handler("", ctx);
  assert.equal(requests.length, 1);
  branch.push({
    type: "custom",
    id: "r1",
    parentId: null,
    timestamp: "",
    customType: "session-recap",
    data: { text: "Saved recap.", model: "anthropic/claude" },
  });
  widgets.clear();
  emit("session_start", { reason: "resume" });
  t.mock.timers.tick(300);
  await flush();
  assert.equal(requests.length, 1);
  assert.ok(widgets.has("session-recap"));
});

test("showRecap keeps dollar patterns literal and strips control characters", () => {
  const widgets = new Map<string, unknown>();
  const ctx = {
    hasUI: true,
    ui: {
      theme: { fg: (_color: string, text: string) => text },
      setWidget: (key: string, content: unknown) => widgets.set(key, content),
    },
  } as unknown as ExtensionContext;
  showRecap(ctx, "Costs $& and $$5.\x1b]0;title\x07 Next: tests.");
  assert.deepEqual(widgets.get("session-recap"), ["Recap: Costs $& and $$5.]0;title Next: tests.", ""]);
});

test("honors custom prompt, maxTokens, display format and triggers.onResume false", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { emit, commands, ctx, requests, widgets } = startExtension({
    maxTokens: 128,
    prompt: "Custom recap prompt.",
    triggers: { onResume: false },
    display: { format: "Summary: {text}", placement: "aboveEditor" },
  });
  emit("session_start", { reason: "resume" });
  t.mock.timers.tick(300);
  await flush();
  assert.equal(requests.length, 0);

  await commands.get("recap")?.handler("", ctx);
  assert.equal(requests[0].options.maxTokens, 128);
  assert.match(JSON.stringify(requests[0].context.messages.at(-1)), /Custom recap prompt\./);
  assert.deepEqual(widgets.get("session-recap"), ["Summary: Building the parser. Next: tests.", ""]);
});

test("/recap shows drafting state as a widget without footer status and replaces it in place", async () => {
  const gate = Promise.withResolvers<void>();
  const run = startExtension({}, { replies: [{ wait: gate.promise }] });
  const commandRun = run.commands.get("recap")?.handler("", run.ctx);
  assert.deepEqual(run.widgets.get("session-recap"), ["Drafting recap…", ""]);
  assert.deepEqual(run.widgetPlacements.get("session-recap"), { placement: "aboveEditor" });
  assert.equal(run.setStatus.mock.callCount(), 0);
  gate.resolve();
  await commandRun;
  assert.deepEqual(run.widgets.get("session-recap"), ["Recap: Building the parser. Next: tests.", ""]);
  assert.equal(run.setStatus.mock.callCount(), 0);
});

test("clears the drafting placeholder on error, empty result, stale context, and ignores replaced-session abort", async () => {
  const errored = startExtension({}, { replies: [{ error: new Error("offline") }] });
  await errored.commands.get("recap")?.handler("", errored.ctx);
  assert.equal(errored.widgets.has("session-recap"), false);

  const empty = startExtension({}, { replies: [{ text: "   " }] });
  await empty.commands.get("recap")?.handler("", empty.ctx);
  assert.equal(empty.widgets.has("session-recap"), false);

  const staleGate = Promise.withResolvers<void>();
  const stale = startExtension({}, { replies: [{ wait: staleGate.promise }] });
  const staleRun = stale.commands.get("recap")?.handler("", stale.ctx);
  assert.deepEqual(stale.widgets.get("session-recap"), ["Drafting recap…", ""]);
  stale.branch.push(createUser("New message"));
  staleGate.resolve();
  await staleRun;
  assert.equal(stale.widgets.has("session-recap"), false);

  const abortGate = Promise.withResolvers<void>();
  const aborted = startExtension({}, { replies: [{ wait: abortGate.promise }] });
  const abortedRun = aborted.commands.get("recap")?.handler("", aborted.ctx);
  assert.deepEqual(aborted.widgets.get("session-recap"), ["Drafting recap…", ""]);
  aborted.ctx.ui.setWidget = () => {
    throw new Error("session replaced");
  };
  aborted.emit("session_start", { reason: "new" });
  abortGate.resolve();
  await abortedRun;
});

test("/recap on an empty session shows a message while automatic triggers stay silent", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const sequences = mockTerminal(t);
  const { emit, commands, ctx, requests, widgets, sendInput } = startExtension(
    { triggers: { awaySeconds: 10, idleSeconds: 10 } },
    { branch: [] },
  );
  emit("session_start", { reason: "resume" });
  t.mock.timers.tick(300);
  emit("turn_end");
  t.mock.timers.tick(10_000);
  sendInput("\x1b[O");
  t.mock.timers.tick(10_000);
  await flush();
  assert.equal(sequences.length, 1);
  assert.equal(requests.length, 0);
  assert.equal(widgets.has("session-recap"), false);

  await commands.get("recap")?.handler("", ctx);
  assert.equal(requests.length, 0);
  assert.deepEqual(widgets.get("session-recap"), ["Nothing to recap yet — no messages in this session.", ""]);
});

test("belowEditor placement keeps recap without a trailing blank line", async () => {
  const { commands, ctx, widgets } = startExtension({ display: { placement: "belowEditor" } });
  await commands.get("recap")?.handler("", ctx);
  assert.deepEqual(widgets.get("session-recap"), ["Recap: Building the parser. Next: tests."]);
});
