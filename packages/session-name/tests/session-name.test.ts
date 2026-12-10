import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import type { Context } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Container } from "@earendil-works/pi-tui";
import { cleanTitle, defaultConfig, heuristicTitle, loadConfig, registerExtension } from "../src/extension.ts";

type Handler = (event: unknown, ctx: ExtensionContext) => void;
type Command = { handler: (args: string, ctx: ExtensionContext) => Promise<void> };
type Reply = { text?: string; stopReason?: string; delay?: number; error?: Error; wait?: Promise<void> };
type FakeModel = { provider: string; id: string };

const sessionModel: FakeModel = { provider: "anthropic", id: "claude" };
const usage = { input: 10, output: 3, cacheRead: 0, cacheWrite: 0 };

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
    tuiMode,
    hasUI = true,
  }: { replies?: Reply[]; models?: FakeModel[]; name?: string; tuiMode?: string; hasUI?: boolean } = {},
) {
  const handlers = new Map<string, Handler>();
  const commands = new Map<string, Command>();
  const state = { name, sessionId: "s1" };
  const notify = mock.fn();
  const setStatus = mock.fn();
  const appendUsage = mock.fn();
  const widgets = new Map<string, unknown>();
  const document = new Container();
  const tui = { mode: tuiMode, children: [document] };
  const requests: { model: FakeModel; context: Context; signal: AbortSignal }[] = [];
  const pi = {
    on: (event: string, handler: Handler) => handlers.set(event, handler),
    registerCommand: (command: string, options: Command) => commands.set(command, options),
    getSessionName: () => state.name,
    setSessionName: (value: string) => {
      state.name = value;
    },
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
      setWidget: (key: string, content: unknown) => {
        const previous = widgets.get(key) as { dispose?: () => void } | undefined;
        previous?.dispose?.();
        widgets.delete(key);
        if (typeof content === "function") {
          widgets.set(key, content(tui, {}));
        } else if (content !== undefined) {
          widgets.set(key, content);
        }
      },
    },
    sessionManager: {
      getSessionId: () => state.sessionId,
      getBranch: () => [
        { type: "message", message: { role: "assistant", content: [] } },
        { type: "message", message: { role: "user", content: [{ type: "text", text: "Port the parser to Rust" }] } },
      ],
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
  return { handlers, commands, ctx, state, notify, setStatus, appendUsage, widgets, document, requests, prompt };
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
  assert.match(requests[0].context.systemPrompt ?? "", /at most 4 words/);
  assert.equal(requests[0].context.tools, undefined);
  assert.deepEqual(
    requests[0].context.messages.map((message) => message.content),
    ["Port the parser to Rust"],
  );
  assert.equal(state.name, "Parser port to Rust");
  assert.deepEqual(notify.mock.calls[0].arguments, ["Session named: Parser port to Rust", "info"]);
  assert.deepEqual(appendUsage.mock.calls[0].arguments[0], {
    kind: "session-name",
    provider: "alias",
    model: "team/fast",
    usage,
  });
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

test("retries a failed request once with the session model", async () => {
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

test("/auto-name names the session again from the first user message", async () => {
  const { commands, ctx, state, requests } = startExtension(
    {},
    { name: "Old", replies: [{ text: "Rust parser port" }] },
  );
  assert.equal(commands.has("session-name"), false);
  await commands.get("auto-name")?.handler("", ctx);
  assert.equal(requests[0].context.messages[0].content, "Port the parser to Rust");
  assert.equal(state.name, "Rust parser port");
});

test("/auto-name shows in-view progress while running without footer status and clears it on finish", async () => {
  const regularGate = Promise.withResolvers<void>();
  const regular = startExtension({}, { replies: [{ text: "Rust parser port", wait: regularGate.promise }] });
  const regularRun = regular.commands.get("auto-name")?.handler("", regular.ctx);
  assert.deepEqual(regular.widgets.get("session-name"), ["auto-name", "Naming session…", ""]);
  assert.equal(regular.setStatus.mock.callCount(), 0);
  regularGate.resolve();
  await regularRun;
  assert.equal(regular.widgets.has("session-name"), false);
  assert.equal(regular.state.name, "Rust parser port");
  assert.equal(regular.setStatus.mock.callCount(), 0);

  const fullscreenGate = Promise.withResolvers<void>();
  const fullscreen = startExtension(
    {},
    { tuiMode: "fullscreen", replies: [{ text: "Rust parser port", wait: fullscreenGate.promise }] },
  );
  const fullscreenRun = fullscreen.commands.get("auto-name")?.handler("", fullscreen.ctx);
  assert.equal(fullscreen.document.children.length, 1);
  assert.deepEqual(
    fullscreen.document.render(40).map((line) => line.trim()),
    ["", "auto-name", "Naming session…"],
  );
  assert.equal(fullscreen.setStatus.mock.callCount(), 0);
  fullscreenGate.resolve();
  await fullscreenRun;
  assert.equal(fullscreen.document.children.length, 0);
  assert.equal(fullscreen.widgets.has("session-name"), false);
  assert.equal(fullscreen.state.name, "Rust parser port");
  assert.equal(fullscreen.setStatus.mock.callCount(), 0);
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
  assert.deepEqual(aborted.widgets.get("session-name"), ["auto-name", "Naming session…", ""]);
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
      replies: [
        { text: "Initial title", wait: initialGate.promise },
        { text: "Better title", wait: renameGate.promise },
      ],
    },
  );
  auto.prompt("hi");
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
  assert.equal(requests[0].context.systemPrompt, "Use at most 3 words");
  assert.equal(requests[0].context.messages[0].content, "Port the");
  assert.equal(state.name, undefined);
});

test("renameAfterTurns renames once unless the user set a custom name", async () => {
  const auto = startExtension(
    { renameAfterTurns: 2 },
    { replies: [{ text: "Initial title" }, { text: "Better title" }] },
  );
  auto.prompt("hi");
  await flush();
  assert.equal(auto.state.name, "Initial title");
  auto.prompt("Now fix the parser");
  await flush();
  assert.equal(auto.requests.length, 2);
  assert.equal(auto.state.name, "Better title");

  const manual = startExtension({ renameAfterTurns: 2 }, { replies: [{ text: "Initial title" }, { text: "Ignored" }] });
  manual.prompt("hi");
  await flush();
  manual.state.name = "Manual name";
  manual.prompt("Now fix the parser");
  await flush();
  assert.equal(manual.requests.length, 1);
  assert.equal(manual.state.name, "Manual name");
});
