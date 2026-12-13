import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import type { Context } from "@earendil-works/pi-ai";
import {
  buildSessionProjection,
  type ExtensionAPI,
  type ExtensionContext,
  type SessionEntry,
} from "@earendil-works/pi-coding-agent";
import {
  buildNamingInput,
  cleanTitle,
  defaultConfig,
  heuristicTitle,
  loadConfig,
  registerExtension,
} from "../src/extension.ts";

type Handler = (event: unknown, ctx: ExtensionContext) => void;
type Command = { handler: (args: string, ctx: ExtensionContext) => Promise<void> };
type Reply = { text?: string; stopReason?: string; delay?: number; error?: Error; wait?: Promise<void> };
type FakeModel = { provider: string; id: string };

const sessionModel: FakeModel = { provider: "anthropic", id: "claude" };
const usage = { input: 10, output: 3, cacheRead: 0, cacheWrite: 0 };

function makeEntry(entry: Record<string, unknown>, id: string, parentId: string | null): SessionEntry {
  return { id, parentId, timestamp: "2026-01-01T00:00:00.000Z", ...entry } as unknown as SessionEntry;
}

function makeChain(items: Record<string, unknown>[]): SessionEntry[] {
  const entries: SessionEntry[] = [];
  let parentId: string | null = null;
  for (let index = 0; index < items.length; index++) {
    const id = `e${index + 1}`;
    const entry = makeEntry(items[index], id, parentId);
    entries.push(entry);
    parentId = id;
  }
  return entries;
}

function writeConfig(content: unknown) {
  const path = join(mkdtempSync(join(tmpdir(), "pi-session-name-")), "session-name.json");
  writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content));
  return path;
}

function startExtension(
  config: unknown,
  {
    replies = [],
    models = [sessionModel],
    name,
    hasUI = true,
    branch = makeChain([
      { type: "message", message: { role: "assistant", content: [] } },
      { type: "message", message: { role: "user", content: [{ type: "text", text: "Port the parser to Rust" }] } },
    ]),
  }: {
    replies?: Reply[];
    models?: FakeModel[];
    name?: string;
    hasUI?: boolean;
    branch?: SessionEntry[];
  } = {},
) {
  const handlers = new Map<string, Handler>();
  const commands = new Map<string, Command>();
  const state = { name, sessionId: "s1" };
  const notify = mock.fn();
  const setStatus = mock.fn();
  const appendUsage = mock.fn();
  const appendEntry = mock.fn((customType: string, data: unknown) => {
    const parentId = branch.at(-1)?.id ?? null;
    branch.push(makeEntry({ type: "custom", customType, data }, `c${branch.length + 1}`, parentId));
  });
  const widgets = new Map<string, { content: unknown; options: unknown }>();
  const requests: { model: FakeModel; context: Context; signal: AbortSignal }[] = [];
  const pi = {
    on: (event: string, handler: Handler) => handlers.set(event, handler),
    registerCommand: (command: string, options: Command) => commands.set(command, options),
    getSessionName: () => state.name,
    setSessionName: (value: string) => {
      state.name = value;
    },
    appendEntry,
    appendUsage,
  } as unknown as ExtensionAPI;
  registerExtension(pi, writeConfig(config));
  const ctx = {
    hasUI,
    model: sessionModel,
    ui: {
      notify,
      setStatus,
      theme: { fg: (_color: string, text: string) => text, bold: (text: string) => text },
      setWidget: (key: string, content: unknown, options?: unknown) => {
        if (content === undefined) {
          widgets.delete(key);
        } else {
          widgets.set(key, { content, options });
        }
      },
    },
    sessionManager: {
      getSessionId: () => state.sessionId,
      getBranch: () => branch,
      buildSessionProjection: () => buildSessionProjection(branch, branch.at(-1)?.id ?? null),
    },
    modelRegistry: {
      find: (provider: string, id: string) => models.find((model) => model.provider === provider && model.id === id),
      streamSimple: (model: FakeModel, context: Context, options: { signal: AbortSignal }) => {
        requests.push({ model, context, signal: options.signal });
        const reply = replies.shift() ?? {};
        return {
          result: async () => {
            if (reply.wait) {
              await reply.wait;
            }
            if (reply.delay) {
              await new Promise((resolve) => setTimeout(resolve, reply.delay));
            }
            if (reply.error) {
              throw reply.error;
            }
            return {
              provider: model.provider,
              model: model.id,
              content: [{ type: "text", text: reply.text ?? "" }],
              stopReason: reply.stopReason ?? "stop",
              usage,
            };
          },
        };
      },
    },
  } as unknown as ExtensionContext;
  handlers.get("session_start")?.({ type: "session_start", reason: "startup" }, ctx);
  const prompt = (text: string) =>
    handlers.get("before_agent_start")?.({ type: "before_agent_start", messageType: "user", prompt: text }, ctx);
  return {
    handlers,
    commands,
    ctx,
    state,
    notify,
    setStatus,
    appendEntry,
    appendUsage,
    widgets,
    requests,
    prompt,
    branch,
  };
}

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

test("cleanTitle removes Markdown, quotes and closing punctuation", () => {
  assert.equal(cleanTitle('\n  # "Fix the **login** bug."  \nmore', 60), "Fix the login bug");
  assert.equal(cleanTitle("`Refactor  __auth__ module`?!", 60), "Refactor auth module");
  assert.equal(cleanTitle("„Tests schreiben“:", 60), "Tests schreiben");
  assert.equal(cleanTitle("Rewrite the session naming code", 12), "Rewrite the…");
  assert.equal(cleanTitle(' \n""\n', 60), undefined);
  assert.equal(cleanTitle("...", 60), undefined);
});

test("heuristicTitle takes the first line and truncates it", () => {
  assert.equal(heuristicTitle("\n  fix   the\tbuild  \nsecond", 60), "fix the build");
  assert.equal(heuristicTitle("abcdefghij", 5), "abcd…");
  assert.equal(heuristicTitle("  \n ", 60), undefined);
});

test("loadConfig returns the defaults for a missing file", () => {
  const { config, warnings } = loadConfig(join(tmpdir(), "pi-session-name-missing", "none.json"));
  assert.deepEqual(config, defaultConfig);
  assert.deepEqual(warnings, []);
});

test("loadConfig reads valid keys and reports invalid or unknown ones", () => {
  const valid = loadConfig(
    writeConfig({
      $schema: "https://example.com/s.json",
      model: "alias/fast",
      maxWords: 4,
      maxLength: 40,
      maxInputChars: 500,
      notify: false,
      fallbackToHeuristic: false,
      renameAfterTurns: 2,
      prompt: "Title in {maxWords} words",
    }),
  );
  assert.deepEqual(valid.config, {
    mode: "model",
    fallbackToSessionModel: true,
    model: "alias/fast",
    maxWords: 4,
    maxLength: 40,
    maxInputChars: 500,
    notify: false,
    fallbackToHeuristic: false,
    renameAfterTurns: 2,
    prompt: "Title in {maxWords} words",
  });
  assert.deepEqual(valid.warnings, []);

  const invalid = loadConfig(
    writeConfig({
      model: "fast",
      maxWords: 0,
      maxLength: 2.5,
      maxInputChars: -1,
      notify: "yes",
      fallbackToHeuristic: 1,
      renameAfterTurns: -1,
      prompt: "   ",
      extra: true,
    }),
  );
  assert.deepEqual(invalid.config, defaultConfig);
  assert.equal(invalid.warnings.length, 9);

  assert.match(loadConfig(writeConfig("{")).warnings[0], /invalid JSON/);
  assert.match(loadConfig(writeConfig([])).warnings[0], /JSON object/);
});

test("reports config warnings at session start", () => {
  const { notify } = startExtension({ maxWords: -1 });
  assert.equal(notify.mock.callCount(), 1);
  assert.match(notify.mock.calls[0].arguments[0], /^pi-session-name: "maxWords"/);
  assert.equal(notify.mock.calls[0].arguments[1], "warning");
});

test("names the session once from the first prompt with the configured model", async () => {
  const fast = { provider: "alias", id: "team/fast" };
  const { prompt, requests, state, notify, appendUsage } = startExtension(
    { model: "alias/team/fast", maxWords: 4 },
    { replies: [{ text: '"Parser port to Rust."' }], models: [sessionModel, fast] },
  );
  prompt("   ");
  prompt("Port the parser to Rust");
  prompt("Second prompt");
  await flush();

  assert.equal(requests.length, 1);
  assert.equal(requests[0].model, fast);
  assert.equal(requests[0].context.systemPrompt, "");
  assert.equal(requests[0].context.tools, undefined);
  assert.match(String(requests[0].context.messages[0].content), /^Conversation:\nPort the parser to Rust\n\n/);
  assert.match(String(requests[0].context.messages[0].content), /at most 4 words/);
  assert.equal(state.name, "Parser port to Rust");
  assert.deepEqual(notify.mock.calls[0].arguments, ["Session named: Parser port to Rust", "info"]);
  assert.deepEqual(appendUsage.mock.calls[0].arguments[0], {
    kind: "session-name",
    provider: "alias",
    model: "team/fast",
    usage,
  });
});

test("skips greetings, accepts short tasks and names locally without any model", async () => {
  const run = startExtension({ mode: "heuristic", fallbackToHeuristic: false, renameAfterTurns: 2 });
  run.prompt("Hello!");
  await flush();
  assert.equal(run.state.name, undefined);
  run.prompt("Fix tests\nMore detail");
  await flush();
  assert.equal(run.state.name, "Fix tests");
  assert.equal(run.requests.length, 0);
  assert.equal(run.appendUsage.mock.callCount(), 0);
});

test("can skip fallback to the session model when a configured model fails", async () => {
  const run = startExtension({ model: "alias/missing", fallbackToSessionModel: false });
  run.prompt("Fix tests");
  await flush();
  assert.equal(run.state.name, "Fix tests");
  assert.equal(run.requests.length, 0);
});

test("leaves a named session alone", async () => {
  const { prompt, requests, state } = startExtension({}, { name: "Mine" });
  prompt("Port the parser");
  await flush();
  assert.equal(requests.length, 0);
  assert.equal(state.name, "Mine");
});

test("falls back to the session model and warns once per session", async () => {
  const { prompt, requests, state, notify, handlers, ctx } = startExtension(
    { model: "alias/missing", notify: false },
    { replies: [{ text: "First title" }, { text: "Second title" }] },
  );
  prompt("Port the parser");
  await flush();
  assert.equal(requests[0].model, sessionModel);
  assert.equal(state.name, "First title");

  state.name = undefined;
  handlers.get("session_start")?.({}, ctx);
  prompt("Other");
  await flush();
  const warnings = notify.mock.calls.filter((call) => call.arguments[1] === "warning");
  assert.equal(warnings.length, 2);
  assert.match(warnings[0].arguments[0], /model "alias\/missing" is not available/);
});

test("retries a failed or length-truncated request once with the session model", async () => {
  const fast = { provider: "alias", id: "fast" };
  const { prompt, requests, state } = startExtension(
    { model: "alias/fast" },
    { replies: [{ stopReason: "error" }, { text: "Retried title" }], models: [sessionModel, fast] },
  );
  prompt("Port the parser");
  await flush();
  assert.deepEqual(
    requests.map((request) => request.model),
    [fast, sessionModel],
  );
  assert.equal(state.name, "Retried title");

  const cut = startExtension(
    { model: "alias/fast" },
    { replies: [{ text: "Half cut", stopReason: "length" }, { text: "Full title" }], models: [sessionModel, fast] },
  );
  cut.prompt("Port the parser");
  await flush();
  assert.equal(cut.state.name, "Full title");
  assert.match(String(cut.notify.mock.calls[0].arguments[0]), /output token limit/);
});

test("uses the heuristic title when every request fails", async () => {
  const { prompt, requests, state } = startExtension({ maxLength: 10 }, { replies: [{ error: new Error("offline") }] });
  prompt("Port the parser to Rust\nwith tests");
  await flush();
  assert.equal(requests.length, 1);
  assert.equal(state.name, "Port the…");
});

test("does not overwrite a name set while the request runs", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const { prompt, state } = startExtension({}, { replies: [{ text: "Generated", delay: 1000 }] });
    prompt("Port the parser");
    state.name = "Set by /name";
    await flush();
    mock.timers.tick(1000);
    await flush();
    assert.equal(state.name, "Set by /name");
  } finally {
    mock.timers.reset();
  }
});

test("drops the title when the session shuts down or changes", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const first = startExtension({}, { replies: [{ text: "Generated", delay: 1000 }] });
    first.prompt("Port the parser");
    first.handlers.get("session_shutdown")?.({}, first.ctx);
    assert.equal(first.requests[0].signal.aborted, true);
    await flush();
    mock.timers.tick(1000);
    await flush();
    assert.equal(first.state.name, undefined);

    const second = startExtension({}, { replies: [{ text: "Generated", delay: 1000 }] });
    second.prompt("Port the parser");
    second.state.sessionId = "s2";
    await flush();
    mock.timers.tick(1000);
    await flush();
    assert.equal(second.state.name, undefined);
  } finally {
    mock.timers.reset();
  }
});

test("/auto-name names the session from branch context and accepts optional instructions", async () => {
  const { commands, ctx, state, requests } = startExtension(
    {},
    { name: "Old", replies: [{ text: "Rust parser port" }, { text: "Rust parser" }] },
  );
  assert.equal(commands.has("session-name"), false);
  await commands.get("auto-name")?.handler("", ctx);
  assert.match(String(requests[0].context.messages[0].content), /^Conversation:\nPort the parser to Rust\n\n/);
  assert.match(String(requests[0].context.messages[0].content), /at most 6 words/);
  assert.equal(state.name, "Rust parser port");

  await commands.get("auto-name")?.handler("max 2 words", ctx);
  assert.doesNotMatch(String(requests[1].context.messages[0].content), /at most 6 words/);
  assert.match(String(requests[1].context.messages[0].content), /Follow this user instruction strictly: max 2 words\./);
  assert.equal(state.name, "Rust parser");
});

test("/auto-name keeps dollar patterns in instructions and keeps the name when no model answers", async () => {
  const { commands, ctx, state, requests, notify } = startExtension(
    {},
    { name: "Good name", replies: [{ error: new Error("offline") }, { error: new Error("offline") }] },
  );
  await commands.get("auto-name")?.handler("use $& and $$", ctx);
  assert.match(String(requests[0].context.messages[0].content), /strictly: use \$& and \$\$\./);
  assert.equal(state.name, "Good name");
  assert.match(String(notify.mock.calls.at(-1)?.arguments[0]), /no model returned a title, so the name is unchanged/);
});

test("/auto-name shows a widget while running without footer status and clears it on finish", async () => {
  const gate = Promise.withResolvers<void>();
  const run = startExtension({}, { replies: [{ text: "Rust parser port", wait: gate.promise }] });
  const commandRun = run.commands.get("auto-name")?.handler("", run.ctx);
  assert.deepEqual(run.widgets.get("session-name"), {
    content: ["Naming session…", ""],
    options: { placement: "aboveEditor" },
  });
  assert.equal(run.setStatus.mock.callCount(), 0);
  gate.resolve();
  await commandRun;
  assert.equal(run.widgets.has("session-name"), false);
  assert.equal(run.state.name, "Rust parser port");
  assert.equal(run.setStatus.mock.callCount(), 0);
});

test("/auto-name clears progress on error, empty result, and replaced-session abort", async () => {
  const errored = startExtension({ fallbackToHeuristic: false }, { replies: [{ error: new Error("offline") }] });
  await errored.commands.get("auto-name")?.handler("", errored.ctx);
  assert.equal(errored.widgets.has("session-name"), false);

  const empty = startExtension({ fallbackToHeuristic: false }, { replies: [{ text: "   " }] });
  await empty.commands.get("auto-name")?.handler("", empty.ctx);
  assert.equal(empty.widgets.has("session-name"), false);

  const abortGate = Promise.withResolvers<void>();
  const aborted = startExtension({}, { replies: [{ text: "Ignored", wait: abortGate.promise }] });
  const abortedRun = aborted.commands.get("auto-name")?.handler("", aborted.ctx);
  assert.deepEqual(aborted.widgets.get("session-name")?.content, ["Naming session…", ""]);
  aborted.ctx.ui.setWidget = () => {
    throw new Error("session replaced");
  };
  aborted.handlers.get("session_start")?.({ type: "session_start", reason: "new" }, aborted.ctx);
  abortGate.resolve();
  await abortedRun;
});

test("automatic initial and renameAfterTurns naming never show the progress widget", async () => {
  const initialGate = Promise.withResolvers<void>();
  const renameGate = Promise.withResolvers<void>();
  const auto = startExtension(
    { renameAfterTurns: 2 },
    {
      branch: [],
      replies: [
        { text: "Initial title", wait: initialGate.promise },
        { text: "Better title", wait: renameGate.promise },
      ],
    },
  );
  auto.prompt("Review parser");
  assert.equal(auto.widgets.has("session-name"), false);
  assert.equal(auto.setStatus.mock.callCount(), 0);
  initialGate.resolve();
  await flush();
  assert.equal(auto.state.name, "Initial title");
  assert.equal(auto.widgets.has("session-name"), false);

  auto.prompt("Now fix the parser");
  assert.equal(auto.widgets.has("session-name"), false);
  assert.equal(auto.setStatus.mock.callCount(), 0);
  renameGate.resolve();
  await flush();
  assert.equal(auto.state.name, "Better title");
  assert.equal(auto.widgets.has("session-name"), false);
  assert.equal(auto.setStatus.mock.callCount(), 0);
});

test("respects custom prompt, maxInputChars and fallbackToHeuristic false", async () => {
  const { prompt, requests, state } = startExtension(
    { prompt: "Use at most {maxWords} words", maxWords: 3, maxInputChars: 8, fallbackToHeuristic: false },
    { replies: [{ error: new Error("offline") }] },
  );
  prompt("Port the parser to Rust");
  await flush();
  assert.equal(requests[0].context.systemPrompt, "");
  assert.equal(requests[0].context.messages[0].content, "Conversation:\nPort the\n\nUse at most 3 words");
  assert.equal(state.name, undefined);
});

test("buildNamingInput uses Pi's session projection for compaction, retained pre-compaction messages, and context edits", () => {
  // Compaction with a retained prompt BEFORE the compaction record and a prompt after it.
  const compactedChain = makeChain([
    { type: "message", message: { role: "user", content: "Old pre-compaction message", timestamp: 1 } },
    { type: "message", message: { role: "user", content: "Retained before compaction", timestamp: 2 } },
    {
      type: "compaction",
      summary: "Migrated auth to OAuth2.",
      firstKeptEntryId: "e2",
      tokensBefore: 1000,
    },
    { type: "message", message: { role: "user", content: "Fix refresh token", timestamp: 3 } },
  ]);
  const compacted = buildNamingInput(
    buildSessionProjection(compactedChain, compactedChain.at(-1)?.id ?? null).entries,
    250,
  );
  assert.ok(compacted);
  assert.doesNotMatch(compacted.text, /Old pre-compaction/);
  assert.match(compacted.text, /Summary:\nMigrated auth to OAuth2\./);
  assert.match(compacted.text, /Retained before compaction/);
  assert.match(compacted.text, /Fix refresh token/);
  assert.equal(compacted.fallbackText, "Retained before compaction");

  // Context edits: deleted prompt is omitted and replaced prompt uses replacement text.
  const editedChain = makeChain([
    { type: "message", message: { role: "user", content: "Secret removed prompt", timestamp: 1 } },
    { type: "message", message: { role: "user", content: "Original wording", timestamp: 2 } },
    { type: "context_edit", targetId: "e1", replacement: null },
    { type: "context_edit", targetId: "e2", replacement: { content: "Replaced wording" } },
  ]);
  const edited = buildNamingInput(buildSessionProjection(editedChain, editedChain.at(-1)?.id ?? null).entries, 200);
  assert.ok(edited);
  assert.doesNotMatch(edited.text, /Secret removed/);
  assert.doesNotMatch(edited.text, /Original wording/);
  assert.equal(edited.text, "Replaced wording");
  assert.equal(edited.fallbackText, "Replaced wording");

  // Compaction with no retained user messages falls back to the compaction summary.
  const summaryOnlyChain = makeChain([
    { type: "message", message: { role: "user", content: "Old", timestamp: 1 } },
    { type: "compaction", summary: "Built release script.", firstKeptEntryId: "missing", tokensBefore: 100 },
  ]);
  const summaryOnly = buildNamingInput(
    buildSessionProjection(summaryOnlyChain, summaryOnlyChain.at(-1)?.id ?? null).entries,
    200,
  );
  assert.equal(summaryOnly?.fallbackText, "Built release script.");

  // Headings of Pi's summary format do not become the fallback title.
  const structuredChain = makeChain([
    { type: "message", message: { role: "user", content: "Old", timestamp: 1 } },
    {
      type: "compaction",
      summary: "## Goal\nFix the release build\n\n## Progress\n- [x] Done",
      firstKeptEntryId: "missing",
      tokensBefore: 100,
    },
  ]);
  const structured = buildNamingInput(
    buildSessionProjection(structuredChain, structuredChain.at(-1)?.id ?? null).entries,
    200,
  );
  assert.equal(heuristicTitle(structured?.fallbackText ?? "", 60), "Fix the release build");

  const longChain = makeChain([
    { type: "message", message: { role: "user", content: "Initial task", timestamp: 1 } },
    { type: "message", message: { role: "user", content: "middle ".repeat(30), timestamp: 2 } },
    { type: "message", message: { role: "user", content: "Final bugfix", timestamp: 3 } },
  ]);
  const long = buildNamingInput(buildSessionProjection(longChain, longChain.at(-1)?.id ?? null).entries, 60);
  assert.ok(long);
  assert.match(long.text, /Initial task/);
  assert.match(long.text, /Final bugfix/);
  assert.ok(long.text.length <= 60);
});

test("renameAfterTurns fires on the first resumed prompt that hits the threshold and preserves name origin", async () => {
  // Resumed session with 1 prior user turn and a generated initial title stored on the branch.
  const generatedBranch = makeChain([
    { type: "message", message: { role: "user", content: "Start auth refactor", timestamp: 1 } },
    { type: "custom", customType: "session-name", data: { name: "Initial title", mode: "initial" } },
  ]);
  const resumed = startExtension(
    { renameAfterTurns: 2 },
    { branch: generatedBranch, name: "Initial title", replies: [{ text: "Refined auth refactor" }] },
  );
  resumed.prompt("Add OAuth refresh tests");
  await flush();
  assert.equal(resumed.requests.length, 1);
  assert.equal(resumed.state.name, "Refined auth refactor");
  assert.match(String(resumed.requests[0].context.messages[0].content), /Start auth refactor/);
  assert.match(String(resumed.requests[0].context.messages[0].content), /Add OAuth refresh tests/);

  // A third turn does not rename again (nor after another resume).
  resumed.handlers.get("session_start")?.({ type: "session_start", reason: "resume" }, resumed.ctx);
  resumed.prompt("Third turn");
  await flush();
  assert.equal(resumed.requests.length, 1);

  // Resumed session where the user manually changed the name with /name is NOT overwritten.
  const manualBranch = makeChain([
    { type: "message", message: { role: "user", content: "Start auth refactor", timestamp: 1 } },
    { type: "custom", customType: "session-name", data: { name: "Initial title", mode: "initial" } },
  ]);
  const manualResumed = startExtension(
    { renameAfterTurns: 2 },
    { branch: manualBranch, name: "My manual title", replies: [{ text: "Should not overwrite" }] },
  );
  manualResumed.prompt("Add OAuth refresh tests");
  await flush();
  assert.equal(manualResumed.requests.length, 0);
  assert.equal(manualResumed.state.name, "My manual title");
});

test("renameAfterTurns renames once unless the user set a custom name", async () => {
  const auto = startExtension(
    { renameAfterTurns: 2 },
    { branch: [], replies: [{ text: "Initial title" }, { text: "Better title" }] },
  );
  auto.prompt("Review parser");
  await flush();
  assert.equal(auto.state.name, "Initial title");
  auto.prompt("Now fix the parser");
  await flush();
  assert.equal(auto.requests.length, 2);
  assert.equal(auto.state.name, "Better title");

  const manual = startExtension(
    { renameAfterTurns: 2 },
    { branch: [], replies: [{ text: "Initial title" }, { text: "Ignored" }] },
  );
  manual.prompt("Review parser");
  await flush();
  manual.state.name = "Manual name";
  manual.prompt("Now fix the parser");
  await flush();
  assert.equal(manual.requests.length, 1);
  assert.equal(manual.state.name, "Manual name");
});

test("renameAfterTurns renames a resumed branch that is already past the threshold", async () => {
  const branch = makeChain([
    { type: "message", message: { role: "user", content: "Start auth refactor", timestamp: 1 } },
    { type: "custom", customType: "session-name", data: { name: "Initial title", mode: "initial" } },
    { type: "message", message: { role: "user", content: "Second", timestamp: 2 } },
    { type: "message", message: { role: "user", content: "Third", timestamp: 3 } },
  ]);
  const run = startExtension(
    { renameAfterTurns: 2 },
    { branch, name: "Initial title", replies: [{ text: "Auth refactor" }] },
  );
  run.prompt("Fourth");
  await flush();
  assert.equal(run.requests.length, 1);
  assert.equal(run.state.name, "Auth refactor");
});

test("heuristicTitle strips control characters", () => {
  assert.equal(heuristicTitle("\x1b[31mFix\x07 parser\x1b[0m", 60), "[31mFix parser[0m");
  assert.equal(heuristicTitle("\x1b\x00\x07", 60), undefined);
});

test("renameAfterTurns does not overwrite a manual /auto-name title live or after resume", async () => {
  const live = startExtension(
    { renameAfterTurns: 2 },
    { branch: [], replies: [{ text: "Initial title" }, { text: "Título manual" }, { text: "Should not run" }] },
  );
  live.prompt("Start parser refactor");
  await flush();
  assert.equal(live.state.name, "Initial title");

  live.branch.push(
    makeEntry({ type: "message", message: { role: "user", content: "Start parser refactor" } }, "u1", null),
  );
  await live.commands.get("auto-name")?.handler("in Spanish", live.ctx);
  assert.equal(live.state.name, "Título manual");

  live.prompt("Second turn hits threshold");
  await flush();
  assert.equal(live.requests.length, 2);
  assert.equal(live.state.name, "Título manual");

  const resumedBranch = makeChain([
    { type: "message", message: { role: "user", content: "Start parser refactor", timestamp: 1 } },
    { type: "custom", customType: "session-name", data: { name: "Título manual", mode: "manual" } },
  ]);
  const resumed = startExtension(
    { renameAfterTurns: 2 },
    { branch: resumedBranch, name: "Título manual", replies: [{ text: "Should not run" }] },
  );
  resumed.prompt("Second turn after resume");
  await flush();
  assert.equal(resumed.requests.length, 0);
  assert.equal(resumed.state.name, "Título manual");
});
