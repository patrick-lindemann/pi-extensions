import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";

test("shows usage and speed as separate status entries without replacing the footer", async (t) => {
  const { configPath, handlers, statuses, ctx } = await _start(t, { refreshIntervalSeconds: 45, tokenSpeed: true });
  const schedule = globalThis.setInterval;
  await _settle();
  assert.deepEqual([...statuses], [["pi-usage.usage", "42%/5h"]]);

  // The speed is its own entry, so a footer can place it apart from the usage.
  const assistant = (usage) => ({ role: "assistant", usage });
  const clock = t.mock.method(performance, "now", () => 0);
  handlers.get("message_update")({ message: assistant(), assistantMessageEvent: { type: "start" } });
  handlers.get("message_update")({
    message: assistant(),
    assistantMessageEvent: { type: "text_delta", delta: "a" },
  });
  clock.mock.mockImplementation(() => 2_000);
  handlers.get("message_update")({
    message: assistant(),
    assistantMessageEvent: { type: "text_delta", delta: "b" },
  });
  handlers.get("message_end")({ message: assistant({ output: 100 }) });
  assert.equal(statuses.get("pi-usage.tps"), "TPS50");
  assert.equal(statuses.get("pi-usage.usage"), "42%/5h");
  assert.equal(await readFile(configPath, "utf8"), JSON.stringify({ refreshIntervalSeconds: 45, tokenSpeed: true }));
  assert.equal(schedule.mock.calls[0].arguments[1], 45_000);
  handlers.get("session_shutdown")();
  assert.equal(globalThis.clearInterval.mock.calls[0].arguments[0], schedule.mock.calls[0].result);

  // With the speed turned off, a new session removes its entry.
  await writeFile(configPath, JSON.stringify({ refreshIntervalSeconds: 0 }));
  await handlers.get("session_start")({}, ctx);
  await _settle();
  assert.equal(schedule.mock.callCount(), 1);
  assert.equal(statuses.has("pi-usage.tps"), false);

  // A model without usage data removes the entry instead of leaving the last provider's usage.
  await handlers.get("model_select")({}, { ...ctx, model: { id: "local", provider: "ollama" } });
  assert.equal(statuses.has("pi-usage.usage"), false);

  await writeFile(configPath, JSON.stringify({ providers: { "openai-codex": { enabled: false } } }));
  await handlers.get("session_start")({}, ctx);
  assert.equal(statuses.has("pi-usage.usage"), false);
});

test("does not wait for the usage request before the session or model switch goes on", async (t) => {
  const request = _defer();
  const { handlers, statuses, ctx } = await _start(t, {}, () => request.promise);
  // Both handlers return while the request is still open.
  await handlers.get("model_select")({}, ctx);
  assert.equal(statuses.has("pi-usage.usage"), false);
  request.resolve(_usage(42));
  await _settle();
  assert.equal(statuses.get("pi-usage.usage"), "42%/5h");
});

test("stops refreshing after a shutdown during the first request", async (t) => {
  const request = _defer();
  let calls = 0;
  const { handlers, statuses, ctx } = await _start(t, { refreshIntervalSeconds: 30 }, () => {
    calls++;
    return request.promise;
  });
  handlers.get("session_shutdown")();
  // The timer of the ended session is cleared although its first request is still open.
  assert.equal(globalThis.clearInterval.mock.callCount(), 1);
  // A later tick of the old timer must not read the context of the ended session.
  ctx.stale = true;
  globalThis.setInterval.mock.calls[0].arguments[0]();
  request.resolve(_usage(42));
  await _settle();
  assert.equal(calls, 1);
  assert.equal(statuses.has("pi-usage.usage"), false);
});

test("keeps the newest of two overlapping refreshes", async (t) => {
  const first = _defer();
  const second = _defer();
  const requests = [first.promise, second.promise];
  const { handlers, statuses, ctx } = await _start(t, {}, () => requests.shift());
  await handlers.get("model_select")({}, ctx);
  second.resolve(_usage(60));
  await _settle();
  first.resolve(_usage(10));
  await _settle();
  assert.equal(statuses.get("pi-usage.usage"), "60%/5h");
});

test("shows the panel within the terminal width, refreshes on r and closes on Esc", async (t) => {
  let requests = 0;
  const { commands, ctx } = await _start(t, {}, () => {
    requests++;
    return Promise.resolve(_usage(42));
  });
  let panel;
  let closed = false;
  const tui = { requestRender() {} };
  const keybindings = { matches: (data, name) => name === "tui.select.cancel" && data === "\u001b" };
  const theme = { fg: (_color, text) => text, bold: (text) => text, style: (text) => text };
  const command = commands.get("usage");
  const shown = command.handler("", {
    ...ctx,
    mode: "tui",
    modelRegistry: { ...ctx.modelRegistry, getAvailable: () => [ctx.model] },
    ui: {
      ...ctx.ui,
      custom: (factory) =>
        new Promise((resolve) => {
          panel = factory(tui, theme, keybindings, () => {
            closed = true;
            resolve();
          });
        }),
    },
  });
  await _settle();
  const before = requests;
  for (const width of [80, 30, 12]) {
    assert.ok(
      panel.render(width).every((line) => visibleWidth(line) <= width),
      `width ${width}`,
    );
  }
  assert.ok(panel.render(80).some((line) => line.includes("42% used")));
  panel.handleInput("r");
  await _settle();
  assert.equal(requests, before + 1);
  panel.handleInput("\u001b");
  await shown;
  assert.equal(closed, true);
});

test("shows the first line of a multi-line error in the panel", async (t) => {
  const { commands, ctx } = await _start(t, {}, () => Promise.reject(new Error("Command failed: agy\nstderr line")));
  const notes = [];
  await commands.get("usage").handler("", {
    ...ctx,
    mode: "print",
    modelRegistry: { ...ctx.modelRegistry, getAvailable: () => [ctx.model] },
    ui: { ...ctx.ui, notify: (text) => notes.push(text) },
  });
  assert.match(notes[0], /Command failed: agy$/mu);
  assert.doesNotMatch(notes[0], /stderr line/u);
});

test("keeps the active provider first and orders the other tabs by providerOrder", async () => {
  const { orderTargets } = await import("../src/extension.ts");
  const target = (provider, family = provider) => ({
    ctx: { model: { provider } },
    resolved: { provider: { id: family }, cacheKey: family },
  });
  const targets = [
    target("zai"),
    target("github-copilot", "copilot"),
    target("antigravity"),
    target("claude-code"),
    target("kimi-coding", "kimi"),
  ];
  const names = (list) => list.map((item) => item.ctx.model.provider);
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
});

/**
 * Registers the extension with a fake pi and starts a Codex session.
 * @param respond Answers each usage request. Defaults to 42% of the 5-hour window.
 */
async function _start(t, config, respond = () => Promise.resolve(_usage(42))) {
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
  const handlers = new Map();
  const commands = new Map();
  registerExtension({
    on: (name, handler) => handlers.set(name, handler),
    registerCommand: (name, command) => commands.set(name, command),
  });
  const statuses = new Map();
  const ctx = {
    stale: false,
    hasUI: true,
    modelRegistry: { getApiKeyAndHeaders: async () => ({ ok: true, apiKey: "test" }) },
    ui: {
      theme: { fg: (_, text) => text, style: (text) => text },
      setStatus: (key, text) => (text === undefined ? statuses.delete(key) : statuses.set(key, text)),
      setFooter: () => assert.fail("The extension must not replace the footer."),
    },
  };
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
  t.after(() => handlers.get("session_shutdown")());
  await handlers.get("session_start")({}, ctx);
  return { configPath, handlers, commands, statuses, ctx };
}

function _usage(percent) {
  return { rate_limit: { primary_window: { used_percent: percent, limit_window_seconds: 18000 } } };
}

function _defer() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** Waits until the pending promise callbacks have run. */
function _settle() {
  return new Promise((resolve) => setImmediate(resolve));
}
