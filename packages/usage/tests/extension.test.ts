import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Mock, type TestContext, test } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { type Component, rgbColor, visibleWidth } from "@earendil-works/pi-tui";
import type { orderTargets } from "../src/extension.ts";

type Handler = (event?: unknown, ctx?: unknown) => unknown;
type Command = { handler: (args: string, ctx: unknown) => Promise<void> };
type PanelFactory = (tui: unknown, theme: unknown, keybindings: unknown, close: () => void) => Component;
type AnyMock = Mock<(...args: unknown[]) => unknown>;
type Target = Parameters<typeof orderTargets>[0][number];

interface FakeContext {
  stale: boolean;
  hasUI: boolean;
  model: { id: string; provider: string };
  modelRegistry: object;
  ui: object;
}

test("shows usage and speed as separate status entries without replacing the footer", async (t) => {
  const { configPath, handlers, statuses, ctx } = await _start(t, { refreshIntervalSeconds: 45, speed: true });
  const schedule = _readMock(globalThis.setInterval);
  await _settle();
  assert.deepEqual([...statuses], [["pi-usage.quota", "42%/5h"]]);

  // The speed is its own entry, so a footer can place it apart from the usage.
  _measureSpeed(t, handlers);
  assert.equal(statuses.get("pi-usage.tps"), "TPS50");
  assert.equal(statuses.get("pi-usage.quota"), "42%/5h");
  assert.equal(await readFile(configPath, "utf8"), JSON.stringify({ refreshIntervalSeconds: 45, speed: true }));
  assert.equal(schedule.mock.calls[0]?.arguments[1], 45_000);
  _readHandler(handlers, "session_shutdown")();
  assert.equal(_readMock(globalThis.clearInterval).mock.calls[0]?.arguments[0], schedule.mock.calls[0]?.result);

  // With the speed turned off, a new session removes its entry.
  await writeFile(configPath, JSON.stringify({ refreshIntervalSeconds: 0 }));
  await _readHandler(handlers, "session_start")({}, ctx);
  await _settle();
  assert.equal(schedule.mock.callCount(), 1);
  assert.equal(statuses.has("pi-usage.tps"), false);

  // A model without usage data removes the entry instead of leaving the last provider's usage.
  await _readHandler(handlers, "model_select")({}, { ...ctx, model: { id: "local", provider: "ollama" } });
  assert.equal(statuses.has("pi-usage.quota"), false);

  await writeFile(configPath, JSON.stringify({ providers: { "openai-codex": { enabled: false } } }));
  await _readHandler(handlers, "session_start")({}, ctx);
  assert.equal(statuses.has("pi-usage.quota"), false);
});

test("omits the status entry with display.status false, but keeps /usage and notifies config problems", async (t) => {
  const { configPath, handlers, statuses, notes, commands, ctx } = await _start(t, {
    display: { status: false },
    tokenSpeed: true,
    providers: { zai: { display: "blue" } },
  });
  await _settle();
  assert.equal(statuses.has("pi-usage.quota"), false);
  assert.deepEqual(notes, [
    'pi-usage: Unknown key "tokenSpeed".',
    'pi-usage: Invalid value for "providers.zai.display": "blue". Use an object.',
  ]);
  await _usageCommand(commands).handler("", {
    ...ctx,
    mode: "rpc",
    modelRegistry: { ...ctx.modelRegistry, getAvailable: () => [ctx.model] },
  });
  assert.match(notes.at(-1) ?? "", /42% used/u);

  await writeFile(configPath, JSON.stringify({}));
  notes.length = 0;
  await _readHandler(handlers, "session_start")({}, ctx);
  await _settle();
  assert.equal(statuses.get("pi-usage.quota"), "42%/5h");
  assert.deepEqual(notes, []);
});

test("formats the speed and joins the status windows as the configuration sets", async (t) => {
  const usage = {
    rate_limit: {
      primary_window: { used_percent: 42, limit_window_seconds: 18000, reset_after_seconds: 3_600 },
      secondary_window: { used_percent: 10, limit_window_seconds: 604_800, reset_after_seconds: 2 * 86_400 },
    },
  };
  const { handlers, statuses, ctx } = await _start(
    t,
    {
      speed: { enabled: true, format: "{value} t/s", color: "orange" },
      windows: ["fiveHour", "weekly"],
      display: { separator: " · ", resetFormat: "clock" },
    },
    () => Promise.resolve(usage),
  );
  const theme = {
    fg: (color: string, text: string) => `${color}:${text}`,
    style: (text: string, { fg }: { fg: unknown }) => `${JSON.stringify(fg)}:${text}`,
  };
  await _readHandler(handlers, "session_start")({}, { ...ctx, ui: { ...ctx.ui, theme } });
  _measureSpeed(t, handlers);
  assert.equal(statuses.get("pi-usage.tps"), `${JSON.stringify(rgbColor(255, 165, 0))}:50 t/s`);
  const clock = (seconds: number) =>
    new Date(Date.now() + seconds * 1_000).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  const weekdayClock = (seconds: number) =>
    new Date(Date.now() + seconds * 1_000).toLocaleTimeString(undefined, {
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
    });
  assert.equal(statuses.get("pi-usage.quota"), `dim:42%/5h ↺${clock(3_600)} · dim:10%/W ↺${weekdayClock(2 * 86_400)}`);
});

test("orders the /usage providers without the active one first when it is not pinned", async (t) => {
  const { configPath, handlers, commands, notes, ctx } = await _start(t, {
    providerOrder: ["copilot"],
    display: { pinActiveProvider: false },
  });
  const models = [ctx.model, { id: "gpt-5", provider: "github-copilot" }];
  const order = async () => {
    notes.length = 0;
    await _usageCommand(commands).handler("", {
      ...ctx,
      mode: "rpc",
      modelRegistry: { ...ctx.modelRegistry, getAvailable: () => models },
    });
    const text = notes.at(-1) ?? "";
    return ["GitHub Copilot", "Codex"].sort((a, b) => text.indexOf(a) - text.indexOf(b));
  };
  assert.deepEqual(await order(), ["GitHub Copilot", "Codex"]);
  await writeFile(configPath, JSON.stringify({ providerOrder: ["copilot"] }));
  await _readHandler(handlers, "session_start")({}, ctx);
  assert.deepEqual(await order(), ["Codex", "GitHub Copilot"]);
});

test("does not wait for the usage request before the session or model switch goes on", async (t) => {
  const request = _defer<unknown>();
  const { handlers, statuses, ctx } = await _start(t, {}, () => request.promise);
  // Both handlers return while the request is still open.
  await _readHandler(handlers, "model_select")({}, ctx);
  assert.equal(statuses.has("pi-usage.quota"), false);
  request.resolve(_usage(42));
  await _settle();
  assert.equal(statuses.get("pi-usage.quota"), "42%/5h");
});

test("stops refreshing after a shutdown during the first request", async (t) => {
  const request = _defer<unknown>();
  let calls = 0;
  const { handlers, statuses, ctx } = await _start(t, { refreshIntervalSeconds: 30 }, () => {
    calls++;
    return request.promise;
  });
  _readHandler(handlers, "session_shutdown")();
  // The timer of the ended session is cleared although its first request is still open.
  assert.equal(_readMock(globalThis.clearInterval).mock.callCount(), 1);
  // A later tick of the old timer must not read the context of the ended session.
  ctx.stale = true;
  const tick = _readMock(globalThis.setInterval).mock.calls[0]?.arguments[0];
  assert.equal(typeof tick, "function");
  (tick as () => void)();
  request.resolve(_usage(42));
  await _settle();
  assert.equal(calls, 1);
  assert.equal(statuses.has("pi-usage.quota"), false);
});

test("keeps the newest of two overlapping refreshes", async (t) => {
  const first = _defer<unknown>();
  const second = _defer<unknown>();
  const requests = [first.promise, second.promise];
  const { handlers, statuses, ctx } = await _start(t, {}, () => requests.shift());
  await _readHandler(handlers, "model_select")({}, ctx);
  second.resolve(_usage(60));
  await _settle();
  first.resolve(_usage(10));
  await _settle();
  assert.equal(statuses.get("pi-usage.quota"), "60%/5h");
});

test("shows the panel within the terminal width, refreshes on r and closes on Esc", async (t) => {
  let requests = 0;
  const { commands, ctx } = await _start(t, {}, () => {
    requests++;
    return Promise.resolve(_usage(42));
  });
  let panel = undefined as Component | undefined;
  let closed = false;
  const tui = { requestRender() {} };
  const keybindings = { matches: (data: string, name: string) => name === "tui.select.cancel" && data === "\u001b" };
  const theme = {
    fg: (_color: string, text: string) => text,
    bold: (text: string) => text,
    style: (text: string) => text,
  };
  const command = commands.get("usage");
  assert.ok(command);
  const shown = command.handler("", {
    ...ctx,
    mode: "tui",
    modelRegistry: { ...ctx.modelRegistry, getAvailable: () => [ctx.model] },
    ui: {
      ...ctx.ui,
      custom: (factory: PanelFactory) =>
        new Promise<void>((resolve) => {
          panel = factory(tui, theme, keybindings, () => {
            closed = true;
            resolve();
          });
        }),
    },
  });
  await _settle();
  assert.ok(panel);
  const before = requests;
  for (const width of [80, 30, 12]) {
    assert.ok(
      panel.render(width).every((line: string) => visibleWidth(line) <= width),
      `width ${width}`,
    );
  }
  assert.ok(panel.render(80).some((line: string) => line.includes("42% used")));
  panel.handleInput?.("r");
  await _settle();
  assert.equal(requests, before + 1);
  panel.handleInput?.("\u001b");
  await shown;
  assert.equal(closed, true);
});

test("shows the first line of a multi-line error in the panel", async (t) => {
  const { commands, ctx } = await _start(t, {}, () => Promise.reject(new Error("Command failed: agy\nstderr line")));
  const notes: string[] = [];
  const command = commands.get("usage");
  assert.ok(command);
  await command.handler("", {
    ...ctx,
    mode: "rpc",
    modelRegistry: { ...ctx.modelRegistry, getAvailable: () => [ctx.model] },
    ui: { ...ctx.ui, notify: (text: string) => notes.push(text) },
  });
  assert.match(notes[0] ?? "", /Command failed: agy$/mu);
  assert.doesNotMatch(notes[0] ?? "", /stderr line/u);
});

test("writes /usage output to stdout in print mode and declines in json mode before fetching", async (t) => {
  let fetches = 0;
  const { commands, ctx } = await _start(t, {}, () => {
    fetches++;
    return Promise.resolve(_usage(42));
  });
  await _settle();
  const before = fetches;

  const stdoutChunks: string[] = [];
  const stderrChunks: string[] = [];
  const originalStdout = process.stdout.write.bind(process.stdout);
  const originalStderr = process.stderr.write.bind(process.stderr);
  t.mock.method(process.stdout, "write", (chunk: string | Uint8Array, ...rest: never[]) => {
    if (typeof chunk === "string" && (chunk.includes("Codex") || chunk.includes("42% used"))) {
      stdoutChunks.push(chunk);
      return true;
    }
    return originalStdout(chunk, ...rest);
  });
  t.mock.method(process.stderr, "write", (chunk: string | Uint8Array, ...rest: never[]) => {
    if (typeof chunk === "string" && (chunk.includes("pi-usage:") || chunk.includes("No provider"))) {
      stderrChunks.push(chunk);
      return true;
    }
    return originalStderr(chunk, ...rest);
  });

  // In print mode, Pi binds ctx.ui.notify to a no-op; output must still reach stdout.
  await _usageCommand(commands).handler("", {
    ...ctx,
    mode: "print",
    hasUI: false,
    ui: { ...ctx.ui, notify: () => {} },
    modelRegistry: { ...ctx.modelRegistry, getAvailable: () => [ctx.model] },
  });
  assert.equal(fetches, before + 1);
  assert.match(stdoutChunks.join(""), /42% used/u);

  // Unknown provider in print mode writes warning to stderr without fetching.
  await _usageCommand(commands).handler("nonexistent", {
    ...ctx,
    mode: "print",
    hasUI: false,
    ui: { ...ctx.ui, notify: () => {} },
    modelRegistry: { ...ctx.modelRegistry, getAvailable: () => [ctx.model] },
  });
  assert.equal(fetches, before + 1);
  assert.match(stderrChunks.join(""), /No provider with usage data matches "nonexistent"/u);

  // JSON mode declines before fetching and never writes plain text to stdout.
  stdoutChunks.length = 0;
  stderrChunks.length = 0;
  await _usageCommand(commands).handler("", {
    ...ctx,
    mode: "json",
    hasUI: false,
    ui: { ...ctx.ui, notify: () => {} },
    modelRegistry: { ...ctx.modelRegistry, getAvailable: () => [ctx.model] },
  });
  assert.equal(fetches, before + 1);
  assert.equal(stdoutChunks.length, 0);
  assert.match(stderrChunks.join(""), /not supported in JSON mode/u);
});

test("keeps distinct accounts of one provider family separate and matches exact provider IDs first", async (t) => {
  const { handlers, commands, statuses, notes, ctx } = await _start(t, {}, () => Promise.resolve(_usage(20)));
  await _settle();
  const fetchMock = _readMock(globalThis.fetch);
  fetchMock.mock.mockImplementation(async (_url: unknown, init?: unknown) => {
    const auth = ((init as RequestInit | undefined)?.headers as Record<string, string> | undefined)?.Authorization;
    return Response.json(_usage(auth === "Bearer token-2" ? 80 : 20));
  });
  const model1 = { id: "gpt-6", provider: "openai-codex" };
  const model2 = { id: "gpt-6", provider: "openai-codex-2" };
  const multiRegistry = {
    getAvailable: () => [model1, model2],
    getApiKeyAndHeaders: async (model: { provider: string }) => ({
      ok: true,
      apiKey: model.provider === "openai-codex-2" ? "token-2" : "token-1",
    }),
  };
  const ctx2 = { ...ctx, model: model2, modelRegistry: multiRegistry };
  await _readHandler(handlers, "model_select")({}, ctx2);
  await _settle();
  assert.equal(statuses.get("pi-usage.quota"), "80%/5h");

  // Switching back to account 1 shows account 1's own cached quota immediately.
  const ctx1 = { ...ctx, model: model1, modelRegistry: multiRegistry };
  await _readHandler(handlers, "model_select")({}, ctx1);
  assert.equal(statuses.get("pi-usage.quota"), "20%/5h");

  // Both accounts appear in /usage, and `/usage openai-codex` selects exact openai-codex even when openai-codex-2 is active/first.
  notes.length = 0;
  await _usageCommand(commands).handler("", { ...ctx2, mode: "rpc" });
  assert.match(notes.at(-1) ?? "", /\(openai-codex-2\)/u);
  assert.match(notes.at(-1) ?? "", /\(openai-codex\)/u);

  notes.length = 0;
  await _usageCommand(commands).handler("openai-codex", { ...ctx2, mode: "rpc" });
  assert.match(notes.at(-1) ?? "", /\(openai-codex\)/u);
  assert.doesNotMatch(notes.at(-1) ?? "", /\(openai-codex-2\)/u);
});

test("keeps the active provider first and orders the other tabs by providerOrder", async () => {
  const { orderTargets } = await import("../src/extension.ts");
  const target = (provider: string, family = provider) =>
    ({
      ctx: { model: { provider } },
      resolved: { provider: { id: family }, cacheKey: family },
    }) as unknown as Target;
  const targets = [
    target("zai"),
    target("github-copilot", "copilot"),
    target("antigravity"),
    target("claude-code"),
    target("kimi-coding", "kimi"),
  ];
  const names = (list: Target[]) => list.map((item) => item.ctx.model?.provider);
  const order = ["claude-code", "copilot", "zai"];
  assert.deepEqual(names(orderTargets(targets, order, true)), [
    "zai",
    "claude-code",
    "github-copilot",
    "antigravity",
    "kimi-coding",
  ]);
  assert.deepEqual(names(orderTargets(targets, order, false)), [
    "claude-code",
    "github-copilot",
    "zai",
    "antigravity",
    "kimi-coding",
  ]);
  // Exact provider IDs take precedence over family IDs in providerOrder.
  const accounts = [target("openai-codex-2", "openai-codex"), target("claude-code"), target("openai-codex")];
  assert.deepEqual(names(orderTargets(accounts, ["openai-codex", "claude-code", "openai-codex-2"], false)), [
    "openai-codex",
    "claude-code",
    "openai-codex-2",
  ]);
});

/**
 * Registers the extension with a fake pi and starts a Codex session.
 * @param respond Answers each usage request. Defaults to 42% of the 5-hour window.
 */
async function _start(
  t: TestContext,
  config: object,
  respond: () => Promise<unknown> | undefined = () => Promise.resolve(_usage(42)),
) {
  const dir = await mkdtemp(join(tmpdir(), "pi-usage-"));
  const previousDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(async () => {
    if (previousDir === undefined) {
      delete process.env.PI_CODING_AGENT_DIR;
    } else {
      process.env.PI_CODING_AGENT_DIR = previousDir;
    }
    await rm(dir, { recursive: true });
  });
  const configPath = join(dir, "usage.json");
  await writeFile(configPath, JSON.stringify(config));
  t.mock.method(globalThis, "setInterval", () => ({ unref() {} }));
  t.mock.method(globalThis, "clearInterval", () => {});
  t.mock.method(globalThis, "fetch", async () => Response.json(await respond()));
  const { default: registerExtension } = await import("../src/index.ts");
  const handlers = new Map<string, Handler>();
  const commands = new Map<string, Command>();
  registerExtension({
    on: (name: string, handler: Handler) => {
      handlers.set(name, handler);
    },
    registerCommand: (name: string, command: Command) => {
      commands.set(name, command);
    },
  } as unknown as ExtensionAPI);
  const statuses = new Map<string, string>();
  const notes: string[] = [];
  const ctx = {
    stale: false,
    hasUI: true,
    modelRegistry: { getApiKeyAndHeaders: async () => ({ ok: true, apiKey: "test" }) },
    ui: {
      theme: { fg: (_: string, text: string) => text, style: (text: string) => text },
      notify: (text: string) => notes.push(text),
      setStatus: (key: string, text?: string) => {
        if (text === undefined) {
          statuses.delete(key);
        } else {
          statuses.set(key, text);
        }
      },
      setFooter: () => assert.fail("The extension must not replace the footer."),
    },
  } as FakeContext;
  // Like pi, a context of an ended session throws when the extension reads it.
  Object.defineProperty(ctx, "model", {
    enumerable: true,
    get() {
      if (ctx.stale) {
        throw new Error("This extension ctx is stale");
      }
      return { id: "example-model", provider: "openai-codex" };
    },
  });
  t.after(() => _readHandler(handlers, "session_shutdown")());
  await _readHandler(handlers, "session_start")({}, ctx);
  return { configPath, handlers, commands, statuses, notes, ctx };
}

/** Streams 50 tokens in two seconds, so that the final speed of a response with 100 output tokens is 50. */
function _measureSpeed(t: TestContext, handlers: Map<string, Handler>) {
  const assistant = (usage?: { output: number }) => ({ role: "assistant", usage });
  const clock = t.mock.method(performance, "now", () => 0);
  _readHandler(handlers, "message_update")({ message: assistant(), assistantMessageEvent: { type: "start" } });
  _readHandler(
    handlers,
    "message_update",
  )({
    message: assistant(),
    assistantMessageEvent: { type: "text_delta", delta: "a" },
  });
  clock.mock.mockImplementation(() => 2_000);
  _readHandler(
    handlers,
    "message_update",
  )({
    message: assistant(),
    assistantMessageEvent: { type: "text_delta", delta: "b" },
  });
  _readHandler(handlers, "message_end")({ message: assistant({ output: 100 }) });
}

function _usageCommand(commands: Map<string, Command>): Command {
  const command = commands.get("usage");
  assert.ok(command);
  return command;
}

function _usage(percent: number) {
  return { rate_limit: { primary_window: { used_percent: percent, limit_window_seconds: 18000 } } };
}

function _defer<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function _readMock(fn: unknown): AnyMock {
  return fn as AnyMock;
}

function _readHandler(handlers: Map<string, Handler>, name: string): Handler {
  const handler = handlers.get(name);
  assert.ok(handler, name);
  return handler;
}

/** Waits until the pending promise callbacks have run. */
function _settle() {
  return new Promise<void>((resolve) => setImmediate(resolve));
}
