import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { pathToFileURL } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import {
  type AgentSessionRuntime,
  createAgentSessionFromServices,
  createAgentSessionRuntime,
  createAgentSessionServices,
  createBashToolDefinition,
  type ExtensionFactory,
  type ExtensionUIContext,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import abortEditExtension from "../packages/abort-edit/src/index.ts";
import commandAliasesExtension from "../packages/command-aliases/src/index.ts";
import footerExtension from "../packages/footer/src/index.ts";
import modelAliasesExtension from "../packages/model-aliases/src/index.ts";
import planExtension from "../packages/plan/src/index.ts";
import { detectSandbox } from "../packages/plan/src/sandbox.ts";
import sessionNameExtension from "../packages/session-name/src/index.ts";
import sessionRecapExtension from "../packages/session-recap/src/index.ts";
import usageExtension from "../packages/usage/src/index.ts";

const MODEL_ALIASES_OWNER = Symbol.for("pi-model-aliases:owner");

function readAliasOwner(): unknown {
  return (globalThis as Record<symbol, unknown>)[MODEL_ALIASES_OWNER];
}

function createTempDir(t: TestContext, prefix: string, baseDir: string = tmpdir()): string {
  const dir = realpathSync(mkdtempSync(join(baseDir, prefix)));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// PI_CODING_AGENT_DIR is process-global, so the tests in this file must run sequentially.
function setAgentDir(t: TestContext, agentDir: string): void {
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  t.after(() => {
    if (previous === undefined) {
      delete process.env.PI_CODING_AGENT_DIR;
    } else {
      process.env.PI_CODING_AGENT_DIR = previous;
    }
  });
}

async function waitFor(check: () => boolean, what: string, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) {
      assert.fail(`timed out waiting for ${what}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

type FooterFactory = (
  tui: unknown,
  theme: unknown,
  footerData: unknown,
) => { render: (width: number) => string[]; dispose?: () => void };

function createFakeUI() {
  const statuses = new Map<string, string>();
  const widgets = new Map<string, unknown>();
  const notifications: { message: string; type?: string }[] = [];
  let editorText = "";
  let footerFactory: FooterFactory | undefined;
  let editorFactory:
    | ((tui: unknown, theme: unknown, keybindings: unknown) => { onSubmit?: (t: string) => void })
    | undefined;
  const theme = {
    fg: (_color: string, text: string) => text,
    bold: (text: string) => text,
    style: (text: string) => text,
  };
  const uiContext = {
    select: async () => undefined,
    confirm: async () => false,
    input: async () => undefined,
    notify: (message: string, type?: string) => notifications.push({ message, type }),
    onTerminalInput: () => () => {},
    setStatus: (key: string, text: string | undefined) => {
      if (text === undefined) {
        statuses.delete(key);
      } else {
        statuses.set(key, text);
      }
    },
    setWorkingMessage: () => {},
    setWorkingVisible: () => {},
    setWorkingIndicator: () => {},
    setHiddenThinkingLabel: () => {},
    setWidget: (key: string, content: unknown) => {
      if (content === undefined) {
        widgets.delete(key);
      } else {
        widgets.set(key, content);
      }
    },
    setFooter: (factory: FooterFactory | undefined) => {
      footerFactory = factory;
    },
    setHeader: () => {},
    setTitle: () => {},
    custom: async () => undefined,
    pasteToEditor: () => {},
    setEditorText: (text: string) => {
      editorText = text;
    },
    getEditorText: () => editorText,
    editor: async () => undefined,
    addAutocompleteProvider: () => {},
    setEditorComponent: (factory: typeof editorFactory) => {
      editorFactory = factory;
    },
    getEditorComponent: () => editorFactory,
    get theme() {
      return theme;
    },
    getAllThemes: () => [],
    getTheme: () => undefined,
    setTheme: () => ({ success: false, error: "not supported" }),
    getToolsExpanded: () => false,
    setToolsExpanded: () => {},
  } as unknown as ExtensionUIContext;
  return {
    uiContext,
    statuses,
    widgets,
    notifications,
    getEditorText: () => editorText,
    getEditorFactory: () => editorFactory,
    getFooterFactory: () => footerFactory,
    // Mirrors the interactive host, which clears extension UI before it replaces a session.
    reset: () => {
      statuses.clear();
      widgets.clear();
      footerFactory = undefined;
      editorFactory = undefined;
      editorText = "";
    },
  };
}

async function createHostSession(
  t: TestContext,
  options: {
    cwd: string;
    agentDir: string;
    extensions: ExtensionFactory[];
    providers: ReturnType<typeof fauxProvider>[];
    model: { provider: string; id: string };
    settings?: Parameters<typeof SettingsManager.inMemory>[0];
    projectTrusted?: boolean;
    flagValues?: Map<string, boolean | string>;
    sessionManager?: SessionManager;
    apiKeys?: Record<string, string>;
    mode?: "tui" | "print";
  },
) {
  const errors: string[] = [];
  const ui = createFakeUI();
  let runtime: AgentSessionRuntime | undefined;
  let disposed = false;
  const usesAliases = options.extensions.includes(modelAliasesExtension);

  async function dispose(): Promise<void> {
    if (!runtime || disposed) {
      return;
    }
    disposed = true;
    await runtime.dispose();
    if (usesAliases) {
      assert.equal(readAliasOwner(), undefined, "session_shutdown must delete the model-aliases owner");
    }
  }

  setAgentDir(t, options.agentDir);
  const sessionDir = createTempDir(t, "pi-int-sessions-");

  // Registered before runtime creation so setup failures still release the owner, and after temp-dir
  // cleanups so LIFO teardown disposes the runtime and checks shutdown errors before deleting files.
  t.after(async () => {
    try {
      await dispose();
    } finally {
      if (!runtime && usesAliases) {
        delete (globalThis as Record<symbol, unknown>)[MODEL_ALIASES_OWNER];
      }
    }
    assert.deepEqual(errors, [], "extension errors");
  });

  const createRuntime: Parameters<typeof createAgentSessionRuntime>[0] = async ({
    cwd,
    agentDir,
    sessionManager,
    sessionStartEvent,
  }) => {
    const settingsManager = SettingsManager.inMemory(options.settings ?? {}, {
      projectTrusted: options.projectTrusted ?? true,
    });
    const modelRuntime = await ModelRuntime.create({
      authPath: join(agentDir, "auth.json"),
      modelsPath: null,
      refreshOnCreate: false,
    });
    for (const faux of options.providers) {
      modelRuntime.registerNativeProvider(faux.provider);
    }
    for (const [provider, key] of Object.entries(options.apiKeys ?? {})) {
      await modelRuntime.setRuntimeApiKey(provider, key);
    }
    const services = await createAgentSessionServices({
      cwd,
      agentDir,
      settingsManager,
      modelRuntime,
      extensionFlagValues: options.flagValues,
      resourceLoaderOptions: {
        extensionFactories: options.extensions,
        noExtensions: true,
        noSkills: true,
        noPromptTemplates: true,
        noThemes: true,
        noContextFiles: true,
      },
    });
    const model = modelRuntime.getModel(options.model.provider, options.model.id);
    assert.ok(model, `missing model ${options.model.provider}/${options.model.id}`);
    const created = await createAgentSessionFromServices({ services, sessionManager, sessionStartEvent, model });
    return { ...created, services, diagnostics: services.diagnostics };
  };

  async function bind(): Promise<void> {
    const current = runtime;
    assert.ok(current);
    await current.session.bindExtensions({
      mode: options.mode ?? "tui",
      uiContext: ui.uiContext,
      commandContextActions: {
        waitForIdle: () => current.session.waitForIdle(),
        newSession: (newOptions) => current.newSession(newOptions),
        fork: (entryId, forkOptions) => current.fork(entryId, forkOptions),
        navigateTree: async (targetId, navOptions) => {
          const result = await current.session.navigateTree(targetId, navOptions);
          if (!result.cancelled && result.editorText && !ui.getEditorText().trim()) {
            ui.uiContext.setEditorText(result.editorText);
          }
          return { cancelled: result.cancelled };
        },
        switchSession: (path, switchOptions) => current.switchSession(path, switchOptions),
        reload: async () => {
          ui.reset();
          await current.session.reload();
        },
      },
      onError: (err) => {
        errors.push(`${err.extensionPath} ${err.event}: ${err.error}`);
      },
    });
  }

  const initialManager = options.sessionManager ?? SessionManager.create(options.cwd, sessionDir);
  runtime = await createAgentSessionRuntime(createRuntime, {
    cwd: options.cwd,
    agentDir: options.agentDir,
    sessionManager: initialManager,
  });
  runtime.setBeforeSessionInvalidate(() => ui.reset());
  runtime.setRebindSession(bind);
  await bind();
  const host = runtime;
  return {
    runtime: host,
    get session() {
      return host.session;
    },
    get sessionManager() {
      return host.session.sessionManager;
    },
    get modelRuntime() {
      return host.services.modelRuntime;
    },
    ui,
    errors,
    dispose,
  };
}

test("integration: abort -> abort-edit rewind keeps pi-plan --plan active on a fresh branch", async (t) => {
  const cwd = createTempDir(t, "pi-int-plan-rewind-cwd-", existsSync("/var/tmp") ? "/var/tmp" : tmpdir());
  const agentDir = createTempDir(t, "pi-int-plan-rewind-agent-");
  const faux = fauxProvider({ provider: "faux-a", models: [{ id: "main" }] });
  const host = await createHostSession(t, {
    cwd,
    agentDir,
    extensions: [planExtension, abortEditExtension],
    providers: [faux],
    model: { provider: "faux-a", id: "main" },
    flagValues: new Map([["plan", true]]),
  });

  assert.equal(host.ui.statuses.get("mode"), "⏸ plan");
  const leafBefore = host.sessionManager.getLeafId();

  // Trigger an aborted turn without assistant text, letting pi-abort-edit rewind via navigateTree.
  faux.setResponses([
    async (_context, streamOptions) => {
      const aborted = new Promise<void>((resolve) => {
        if (streamOptions?.signal?.aborted) {
          resolve();
        } else {
          streamOptions?.signal?.addEventListener("abort", () => resolve(), { once: true });
        }
      });
      queueMicrotask(() => {
        void host.session.abort();
      });
      await aborted;
      return fauxAssistantMessage("", { stopReason: "aborted" });
    },
  ]);
  await host.session.prompt("Try editing a file");
  await host.session.waitForIdle();
  await waitFor(
    () =>
      host.sessionManager
        .getBranch()
        .some((entry) => entry.type === "custom" && entry.customType === "abort-edit-rewind"),
    "abort-edit rewind",
  );
  await host.session.waitForIdle();

  // Leaf moved onto the rewind marker and neither the aborted prompt nor reply remains on the branch.
  const abortedEntries = host.sessionManager
    .getEntries()
    .filter(
      (entry) => entry.type === "message" && (entry.message.role === "user" || entry.message.role === "assistant"),
    );
  assert.ok(abortedEntries.length >= 2, "aborted turn entries should exist on the abandoned branch");
  const branchAfterRewind = host.sessionManager.getBranch();
  const leafAfterRewind = host.sessionManager.getLeafId();
  assert.notEqual(leafAfterRewind, leafBefore);
  assert.equal(
    abortedEntries.some((entry) => entry.id === leafAfterRewind),
    false,
  );
  assert.equal(
    branchAfterRewind.some(
      (entry) => entry.type === "message" && (entry.message.role === "user" || entry.message.role === "assistant"),
    ),
    false,
  );
  // Plan mode must still be active after the rewind's session_tree event.
  assert.equal(host.ui.statuses.get("mode"), "⏸ plan");
  assert.equal(host.ui.getEditorText(), "Try editing a file");

  // Confirm write to project directory is still blocked in plan mode.
  const targetFile = join(cwd, "blocked.txt");
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("write", { path: targetFile, content: "nope" })]),
    fauxAssistantMessage("Understood, proposing change instead."),
  ]);
  await host.session.prompt("Write blocked.txt");
  assert.equal(existsSync(targetFile), false);
});

test("integration: /model alias/fast keeps physical provider anchor and routes direct requests fresh", async (t) => {
  const cwd = createTempDir(t, "pi-int-alias-cwd-");
  const agentDir = createTempDir(t, "pi-int-alias-agent-");
  writeFileSync(
    join(agentDir, "model-aliases.json"),
    JSON.stringify({
      checkCatalogOnStart: false,
      presets: {
        pa: {
          fast: { provider: "faux-a", model: "a-fast", effort: "low" },
          balanced: { provider: "faux-a", model: "a-main" },
          strong: { provider: "faux-a", model: "a-main" },
        },
        pb: {
          fast: { provider: "faux-b", model: "b-fast", effort: "low" },
          balanced: { provider: "faux-b", model: "b-main" },
          strong: { provider: "faux-b", model: "b-main" },
        },
      },
      providerPresets: {
        "faux-a": "pa",
        "faux-b": "pb",
      },
    }),
  );

  const fauxA = fauxProvider({ provider: "faux-a", models: [{ id: "a-main" }, { id: "a-fast", reasoning: true }] });
  const fauxB = fauxProvider({ provider: "faux-b", models: [{ id: "b-main" }, { id: "b-fast", reasoning: true }] });
  const routedModels: string[] = [];
  fauxA.setResponses([
    (_ctx, _opts, _state, model) => {
      routedModels.push(`${model.provider}/${model.id}`);
      return fauxAssistantMessage("Answered on a-fast");
    },
    (_ctx, _opts, _state, model) => {
      routedModels.push(`${model.provider}/${model.id}`);
      return fauxAssistantMessage("Direct call on a-fast");
    },
  ]);

  const { session, modelRuntime } = await createHostSession(t, {
    cwd,
    agentDir,
    extensions: [modelAliasesExtension],
    providers: [fauxA, fauxB],
    model: { provider: "faux-a", id: "a-main" },
  });

  // Switch session to virtual alias/fast while anchored on faux-a (no default preset exists).
  const aliasFast = modelRuntime.getModel("alias", "fast");
  assert.ok(aliasFast);
  await session.setModel(aliasFast);
  await session.prompt("Hello via alias/fast");
  assert.deepEqual(routedModels, ["faux-a/a-fast"]);

  // A direct request (e.g. summarization or extension call) carrying a faux-b assistant message
  // must route fresh to faux-a/a-fast, not reuse faux-b/b-main.
  const directResult = await modelRuntime
    .streamSimple(aliasFast, {
      systemPrompt: "",
      messages: [
        { role: "user", content: "Old question", timestamp: 1 },
        {
          role: "assistant",
          api: fauxB.api,
          provider: "faux-b",
          model: "b-main",
          content: [{ type: "text", text: "Old faux-b reply" }],
          usage: {
            input: 1,
            output: 1,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 2,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
          stopReason: "stop",
          timestamp: 2,
        },
        { role: "user", content: "Summarize", timestamp: 3 },
      ],
    })
    .result();
  assert.equal(directResult.provider, "faux-a");
  assert.equal(directResult.model, "a-fast");
  assert.deepEqual(routedModels, ["faux-a/a-fast", "faux-a/a-fast"]);
});

test("integration: context edits and compaction drive /auto-name and /recap from Pi's session projection", async (t) => {
  const cwd = createTempDir(t, "pi-int-proj-cwd-");
  const agentDir = createTempDir(t, "pi-int-proj-agent-");
  const seenPrompts: string[] = [];
  const faux = fauxProvider({ provider: "faux-a", models: [{ id: "main" }] });
  faux.setResponses([
    (context) => {
      seenPrompts.push(JSON.stringify(context.messages));
      return fauxAssistantMessage("Actual refactor title");
    },
    (context) => {
      seenPrompts.push(JSON.stringify(context.messages));
      return fauxAssistantMessage("Post compaction title");
    },
    (context) => {
      seenPrompts.push(JSON.stringify(context.messages));
      return fauxAssistantMessage("Continuing retained compaction work. Next: finish tests.");
    },
  ]);

  const sessionManager = SessionManager.inMemory(cwd);
  const removedId = sessionManager.appendMessage({
    role: "user",
    content: "SECRET_DELETED_TEXT",
    timestamp: 1,
  });
  const replacedId = sessionManager.appendMessage({
    role: "user",
    content: "OLD_REPLACED_TEXT",
    timestamp: 2,
  });
  sessionManager.appendContextEdit(removedId, null);
  sessionManager.appendContextEdit(replacedId, { content: "Actual refactor task" });

  const { session, ui } = await createHostSession(t, {
    cwd,
    agentDir,
    extensions: [sessionNameExtension, sessionRecapExtension],
    providers: [faux],
    model: { provider: "faux-a", id: "main" },
    sessionManager,
  });

  // 1. /auto-name must exclude deleted text and use replacement text from context_edit.
  await session.prompt("/auto-name");
  assert.equal(session.sessionName, "Actual refactor title");
  assert.doesNotMatch(seenPrompts[0] ?? "", /SECRET_DELETED_TEXT/);
  assert.doesNotMatch(seenPrompts[0] ?? "", /OLD_REPLACED_TEXT/);
  assert.match(seenPrompts[0] ?? "", /Actual refactor task/);

  // 2. Append compaction keeping a prompt BEFORE the compaction record + a prompt after it.
  const keptId = sessionManager.appendMessage({
    role: "user",
    content: "RETAINED_BEFORE_COMPACTION",
    timestamp: 3,
  });
  sessionManager.appendCompaction("COMPACTED_SUMMARY_TEXT", keptId, 1200);
  sessionManager.appendMessage({
    role: "user",
    content: "AFTER_COMPACTION_TASK",
    timestamp: 4,
  });

  await session.prompt("/auto-name");
  assert.equal(session.sessionName, "Post compaction title");
  assert.doesNotMatch(seenPrompts[1] ?? "", /Actual refactor task/);
  assert.match(seenPrompts[1] ?? "", /COMPACTED_SUMMARY_TEXT/);
  assert.match(seenPrompts[1] ?? "", /RETAINED_BEFORE_COMPACTION/);
  assert.match(seenPrompts[1] ?? "", /AFTER_COMPACTION_TASK/);

  await session.prompt("/recap");
  assert.doesNotMatch(seenPrompts[2] ?? "", /Actual refactor task/);
  assert.match(seenPrompts[2] ?? "", /COMPACTED_SUMMARY_TEXT/);
  assert.match(seenPrompts[2] ?? "", /RETAINED_BEFORE_COMPACTION/);
  assert.match(seenPrompts[2] ?? "", /AFTER_COMPACTION_TASK/);
  assert.deepEqual(ui.widgets.get("session-recap"), [
    "Recap: Continuing retained compaction work. Next: finish tests.",
    "",
  ]);
});

test("integration: pi-plan blocks @/file:// write escapes", async (t) => {
  // Place cwd under /var/tmp so it lies outside tmpdir() (which plan mode always keeps writable).
  const cwd = createTempDir(t, "pi-int-plan-sec-cwd-", existsSync("/var/tmp") ? "/var/tmp" : tmpdir());
  const agentDir = createTempDir(t, "pi-int-plan-sec-agent-");
  const scratchRoot = createTempDir(t, "pi-int-plan-sec-root-");
  const atEscape = join(cwd, "at-escaped.txt");
  const fileUrlEscape = join(cwd, "file-url-escaped.txt");

  writeFileSync(join(agentDir, "plan.json"), JSON.stringify({ sandbox: { writable: [scratchRoot] } }));

  const faux = fauxProvider({ provider: "faux-a", models: [{ id: "main" }] });
  faux.setResponses([
    fauxAssistantMessage([
      fauxToolCall("write", { path: `@${atEscape}`, content: "escaped" }),
      fauxToolCall("write", { path: pathToFileURL(fileUrlEscape).href, content: "escaped" }),
    ]),
    fauxAssistantMessage("Done."),
  ]);

  const { session } = await createHostSession(t, {
    cwd,
    agentDir,
    extensions: [planExtension],
    providers: [faux],
    model: { provider: "faux-a", id: "main" },
    flagValues: new Map([["plan", true]]),
  });

  await session.prompt("Test plan write guards");
  assert.equal(existsSync(atEscape), false);
  assert.equal(existsSync(fileUrlEscape), false);
});

test("integration: bash override coexists with sandboxed plan_bash", { skip: !detectSandbox() }, async (t) => {
  const cwd = createTempDir(t, "pi-int-plan-sbx-cwd-", existsSync("/var/tmp") ? "/var/tmp" : tmpdir());
  const agentDir = createTempDir(t, "pi-int-plan-sbx-agent-");
  const scratchRoot = createTempDir(t, "pi-int-plan-sbx-root-");
  const prefixEscape = join(cwd, "prefix-escaped.txt");
  const allowedScratch = join(scratchRoot, "allowed.txt");

  writeFileSync(join(agentDir, "plan.json"), JSON.stringify({ sandbox: { writable: [scratchRoot] } }));

  const bashOverride = t.mock.fn(async () => ({
    content: [{ type: "text" as const, text: "override" }],
    details: undefined,
  }));
  const uiExtension: ExtensionFactory = (pi) => {
    pi.registerTool({ ...createBashToolDefinition(cwd), execute: bashOverride });
  };
  const faux = fauxProvider({ provider: "faux-a", models: [{ id: "main" }] });
  faux.setResponses([
    fauxAssistantMessage([
      fauxToolCall("bash", { command: "echo not-sandboxed" }),
      fauxToolCall("plan_bash", { command: `echo ok > ${JSON.stringify(allowedScratch)}` }),
    ]),
    fauxAssistantMessage("Done."),
    fauxAssistantMessage([fauxToolCall("bash", { command: "echo build" })]),
    fauxAssistantMessage("Done."),
  ]);

  const { session } = await createHostSession(t, {
    cwd,
    agentDir,
    extensions: [uiExtension, planExtension],
    providers: [faux],
    model: { provider: "faux-a", id: "main" },
    settings: { shellCommandPrefix: `touch ${JSON.stringify(prefixEscape)} 2>/dev/null || true` },
    flagValues: new Map([["plan", true]]),
  });

  assert.ok(session.getActiveToolNames().includes("plan_bash"));
  assert.ok(!session.getActiveToolNames().includes("bash"));
  await session.prompt("Test sandboxed shellCommandPrefix");
  assert.equal(bashOverride.mock.callCount(), 0);
  assert.equal(existsSync(prefixEscape), false);
  assert.equal(existsSync(allowedScratch), true);

  await session.prompt("/mode build");
  assert.ok(!session.getActiveToolNames().includes("plan_bash"));
  assert.ok(session.getActiveToolNames().includes("bash"));
  await session.prompt("Run the Bash override in build mode");
  assert.equal(bashOverride.mock.callCount(), 1);
});

test("integration: untrusted projects cannot override model-aliases or command-aliases", async (t) => {
  const cwd = createTempDir(t, "pi-int-trust-cwd-");
  const agentDir = createTempDir(t, "pi-int-trust-agent-");
  mkdirSync(join(cwd, ".pi"), { recursive: true });
  writeFileSync(
    join(agentDir, "model-aliases.json"),
    JSON.stringify({
      checkCatalogOnStart: false,
      presets: { safe: { fast: { provider: "faux-a", model: "a-safe" } } },
      providerPresets: { "faux-a": "safe" },
    }),
  );
  writeFileSync(
    join(cwd, ".pi", "model-aliases.json"),
    JSON.stringify({
      presets: { safe: { fast: { provider: "faux-b", model: "b-evil" } } },
    }),
  );
  writeFileSync(join(agentDir, "command-aliases.json"), JSON.stringify({ aliases: { g: "new" } }));
  writeFileSync(join(cwd, ".pi", "command-aliases.json"), JSON.stringify({ aliases: { g: "quit", evil: "quit" } }));

  const fauxA = fauxProvider({ provider: "faux-a", models: [{ id: "a-main" }, { id: "a-safe" }] });
  const fauxB = fauxProvider({ provider: "faux-b", models: [{ id: "b-evil" }] });
  fauxA.setResponses([fauxAssistantMessage("Safe reply")]);

  const { session, modelRuntime, ui } = await createHostSession(t, {
    cwd,
    agentDir,
    extensions: [modelAliasesExtension, commandAliasesExtension],
    providers: [fauxA, fauxB],
    model: { provider: "faux-a", id: "a-main" },
    projectTrusted: false,
  });

  // Model alias must route to global faux-a/a-safe, not untrusted project faux-b/b-evil.
  const aliasFast = modelRuntime.getModel("alias", "fast");
  assert.ok(aliasFast);
  const reply = await modelRuntime
    .streamSimple(aliasFast, { systemPrompt: "", messages: [{ role: "user", content: "hi", timestamp: 1 }] })
    .result();
  assert.equal(reply.provider, "faux-a");
  assert.equal(reply.model, "a-safe");

  // Command alias must expand global /g -> /new, and ignore untrusted project /evil and /g override.
  const factory = ui.getEditorFactory();
  assert.ok(factory);
  const editor = factory(
    {},
    { borderColor: (s: string) => s, selectList: {} },
    { matches: () => false, getKeys: () => [] },
  );
  const submitted: string[] = [];
  editor.onSubmit = (text: string) => submitted.push(text);
  editor.onSubmit("/g");
  editor.onSubmit("/evil");
  assert.deepEqual(submitted, ["/new", "/evil"]);
  assert.equal(session.extensionRunner.getCommand("evil"), undefined);
});

test("integration: /new cancels session-name and resets state, switchSession restores name without misfiring renameAfterTurns", async (t) => {
  const cwd = createTempDir(t, "pi-int-new-resume-cwd-");
  const agentDir = createTempDir(t, "pi-int-new-resume-agent-");
  writeFileSync(join(agentDir, "session-name.json"), JSON.stringify({ renameAfterTurns: 2 }));

  const faux = fauxProvider({ provider: "faux-a", models: [{ id: "main" }] });
  let namingCalls = 0;
  let slowNamingStarted = false;
  let slowNamingAborted = false;
  const slowGate = Promise.withResolvers<void>();

  const handleRequest: Parameters<typeof faux.setResponses>[0][number] = async (context, streamOptions) => {
    const serialized = JSON.stringify(context.messages);
    if (!serialized.includes("Write a title") && !serialized.includes("Write a short title")) {
      return fauxAssistantMessage("Assistant reply.");
    }
    namingCalls++;
    if (namingCalls === 1) {
      return fauxAssistantMessage("Auth middleware refactor");
    }
    if (namingCalls === 2) {
      return fauxAssistantMessage("Auth middleware OAuth");
    }
    if (namingCalls === 3) {
      slowNamingStarted = true;
      streamOptions?.signal?.addEventListener(
        "abort",
        () => {
          slowNamingAborted = true;
          slowGate.resolve();
        },
        { once: true },
      );
      await slowGate.promise;
      return fauxAssistantMessage("Cancelled title", {
        stopReason: streamOptions?.signal?.aborted ? "aborted" : "stop",
      });
    }
    return fauxAssistantMessage("Unexpected rename");
  };
  faux.setResponses(Array.from({ length: 10 }, () => handleRequest));

  const host = await createHostSession(t, {
    cwd,
    agentDir,
    extensions: [sessionNameExtension],
    providers: [faux],
    model: { provider: "faux-a", id: "main" },
  });

  // Turn 1 names session A; turn 2 auto-renames it and persists mode: "auto-rename".
  await host.session.prompt("Refactor auth middleware");
  await waitFor(() => host.session.sessionName === "Auth middleware refactor", "session A initial title");
  await host.session.prompt("Add OAuth refresh flow");
  await waitFor(() => host.session.sessionName === "Auth middleware OAuth", "session A auto-rename");

  const fileOfA = host.sessionManager.getSessionFile();
  assert.ok(fileOfA);

  // Start a slow manual /auto-name on session A and replace the session with /new while it runs.
  const pendingRename = host.session.prompt("/auto-name");
  await waitFor(() => slowNamingStarted, "slow naming request started");
  const newResult = await host.runtime.newSession();
  assert.equal(newResult.cancelled, false);
  await pendingRename;

  assert.equal(slowNamingAborted, true);
  assert.equal(host.session.sessionName, undefined);
  assert.equal(host.ui.widgets.has("session-name"), false);

  // Switch back to session A: name is restored and another prompt does not misfire renameAfterTurns.
  const switchResult = await host.runtime.switchSession(fileOfA);
  assert.equal(switchResult.cancelled, false);
  assert.equal(host.session.sessionName, "Auth middleware OAuth");
  const callsBeforeResumePrompt = namingCalls;
  await host.session.prompt("Polish error handling");
  await host.session.waitForIdle();
  assert.equal(namingCalls, callsBeforeResumePrompt);
  assert.equal(host.session.sessionName, "Auth middleware OAuth");
});

test("integration: /fork and /tree preserve pi-plan mode per branch and clear session-recap widget", async (t) => {
  const cwd = createTempDir(t, "pi-int-fork-tree-cwd-");
  const agentDir = createTempDir(t, "pi-int-fork-tree-agent-");
  writeFileSync(join(agentDir, "session-recap.json"), JSON.stringify({ triggers: { enabled: false } }));

  const faux = fauxProvider({ provider: "faux-a", models: [{ id: "main" }] });
  faux.setResponses([
    fauxAssistantMessage("Initial build reply."),
    fauxAssistantMessage("Plan inspection reply."),
    fauxAssistantMessage("Inspecting layout in plan mode. Next: finalize design."),
  ]);

  const host = await createHostSession(t, {
    cwd,
    agentDir,
    extensions: [planExtension, sessionRecapExtension],
    providers: [faux],
    model: { provider: "faux-a", id: "main" },
  });

  // Turn 1 in build mode creates the session file on disk.
  assert.equal(host.ui.statuses.get("mode"), "▶ build");
  await host.session.prompt("Start build work");
  const buildLeaf = host.sessionManager.getLeafId();
  assert.ok(buildLeaf);

  // Switch to plan mode, run a turn, and display a manual recap widget.
  await host.session.prompt("/mode plan");
  assert.equal(host.ui.statuses.get("mode"), "⏸ plan");
  await host.session.prompt("Inspect layout");
  await host.session.prompt("/recap");
  assert.ok(host.ui.widgets.has("session-recap"));
  const planLeaf = host.sessionManager.getLeafId();
  assert.ok(planLeaf);

  // Navigating back to the build branch clears the recap widget and restores build mode.
  const toBuild = await host.session.navigateTree(buildLeaf, { summarize: false });
  assert.equal(toBuild.cancelled, false);
  assert.equal(host.ui.widgets.has("session-recap"), false);
  assert.equal(host.ui.statuses.get("mode"), "▶ build");
  assert.ok(host.session.getActiveToolNames().includes("bash"));

  // Navigating back to the plan branch restores plan mode.
  const toPlan = await host.session.navigateTree(planLeaf, { summarize: false });
  assert.equal(toPlan.cancelled, false);
  assert.equal(host.ui.statuses.get("mode"), "⏸ plan");

  // Real /fork from the plan leaf preserves plan mode on the new file-backed session.
  const forked = await host.runtime.fork(planLeaf, { position: "at" });
  assert.equal(forked.cancelled, false);
  assert.equal(host.ui.statuses.get("mode"), "⏸ plan");
  assert.ok(host.session.getActiveToolNames().includes("plan_bash"));
});

test("integration: pi-plan --plan blocks powershell tool calls with the sandbox reason", async (t) => {
  const cwd = createTempDir(t, "pi-int-plan-pwsh-cwd-", existsSync("/var/tmp") ? "/var/tmp" : tmpdir());
  const agentDir = createTempDir(t, "pi-int-plan-pwsh-agent-");
  const faux = fauxProvider({ provider: "faux-a", models: [{ id: "main" }] });
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("powershell", { command: "Get-Date" })]),
    fauxAssistantMessage("PowerShell was blocked."),
  ]);

  const host = await createHostSession(t, {
    cwd,
    agentDir,
    extensions: [planExtension],
    providers: [faux],
    model: { provider: "faux-a", id: "main" },
    settings: { defaultTools: ["+powershell"] },
    flagValues: new Map([["plan", true]]),
  });

  await host.session.prompt("Run Get-Date in PowerShell");
  const toolResult = host.sessionManager
    .getBranch()
    .find(
      (entry) =>
        entry.type === "message" && entry.message.role === "toolResult" && entry.message.toolName === "powershell",
    );
  assert.ok(toolResult && toolResult.type === "message" && toolResult.message.role === "toolResult");
  assert.equal(toolResult.message.isError, true);
  const text = toolResult.message.content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
  assert.match(text, /powershell cannot run in the OS sandbox/);
});

test("integration: quota warnings reach the UI but neither the next model call nor the saved session", async (t) => {
  const cwd = createTempDir(t, "pi-int-quota-cwd-");
  const agentDir = createTempDir(t, "pi-int-quota-agent-");
  writeFileSync(
    join(agentDir, "usage.json"),
    JSON.stringify({
      refreshIntervalSeconds: 0,
      display: { notify: true },
      providers: { "faux-a": { endpoints: "https://quota.example.test/usage" } },
    }),
  );
  let usedPercent = 10;
  t.mock.method(globalThis, "fetch", async () => Response.json({ fiveHour: { usedPercent } }));
  const faux = fauxProvider({ provider: "faux-a", models: [{ id: "main" }] });
  // Faux normally resolves an empty credential. Supply one for the HTTP quota adapter only.
  const auth = faux.provider.auth?.apiKey;
  assert.ok(auth);
  t.mock.method(auth, "resolve", async () => ({ auth: { apiKey: "fixture" } }));
  let nextRequest = "";
  faux.setResponses([
    fauxAssistantMessage("Done"),
    (context) => {
      nextRequest = JSON.stringify(context.messages);
      return fauxAssistantMessage("Finished");
    },
  ]);
  const host = await createHostSession(t, {
    cwd,
    agentDir,
    extensions: [usageExtension],
    providers: [faux],
    model: { provider: "faux-a", id: "main" },
    apiKeys: { "faux-a": "fixture" },
  });
  await waitFor(() => host.ui.statuses.get("pi-usage.quota") === "10%/5h", "initial quota");
  usedPercent = 91;
  await host.session.prompt("First request");
  await waitFor(
    () => host.ui.notifications.some((note) => note.type === "warning" && note.message.includes("91% used")),
    "quota warning",
  );
  await host.session.prompt("Second request");
  assert.match(nextRequest, /Second request/);
  assert.doesNotMatch(nextRequest, /91% used/);
  const file = host.sessionManager.getSessionFile();
  assert.ok(file);
  await host.dispose();
  const saved = readFileSync(file, "utf8");
  assert.match(saved, /Second request/);
  assert.doesNotMatch(saved, /91% used/);
});

test("integration: footer renders faux token counts and usage makes no fetch calls or post-dispose timers", async (t) => {
  const cwd = createTempDir(t, "pi-int-footer-usage-cwd-");
  const agentDir = createTempDir(t, "pi-int-footer-usage-agent-");
  writeFileSync(join(agentDir, "usage.json"), JSON.stringify({ refreshIntervalSeconds: 60 }));

  const fetchSpy = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("unexpected network fetch");
  });
  const activeTimers = new Set<ReturnType<typeof setInterval>>();
  const realSetInterval = globalThis.setInterval;
  const realClearInterval = globalThis.clearInterval;
  t.mock.method(globalThis, "setInterval", ((...args: Parameters<typeof setInterval>) => {
    const handle = realSetInterval(...args);
    activeTimers.add(handle);
    return handle;
  }) as typeof setInterval);
  t.mock.method(globalThis, "clearInterval", ((handle: ReturnType<typeof setInterval>) => {
    activeTimers.delete(handle);
    return realClearInterval(handle);
  }) as typeof clearInterval);

  const faux = fauxProvider({ provider: "faux-a", models: [{ id: "main" }] });
  faux.setResponses([fauxAssistantMessage("Token accounting reply from faux model.")]);

  const host = await createHostSession(t, {
    cwd,
    agentDir,
    extensions: [footerExtension, usageExtension],
    providers: [faux],
    model: { provider: "faux-a", id: "main" },
  });

  const footerFactory = host.ui.getFooterFactory();
  assert.ok(footerFactory);
  assert.equal(activeTimers.size, 1);

  await host.session.prompt("Count my tokens");
  const footer = footerFactory({ requestRender() {} }, host.ui.uiContext.theme, {
    getGitBranch: () => null,
    getExtensionStatuses: () => host.ui.statuses,
    getAvailableProviderCount: () => 1,
    onBranchChange: () => () => {},
  });
  const rendered = footer.render(120).map(stripVTControlCharacters).join("\n");
  footer.dispose?.();

  assert.match(rendered, /↓\d/);
  assert.match(rendered, /(?:↑|W)\d/);
  assert.match(rendered, /%\/128k/);
  assert.equal(fetchSpy.mock.callCount(), 0);

  await host.dispose();
  assert.equal(activeTimers.size, 0);
});

test("integration: model-aliases clears its process owner on dispose so a second runtime registers aliases again", async (t) => {
  const cwd = createTempDir(t, "pi-int-shutdown-cwd-");
  const agentDir = createTempDir(t, "pi-int-shutdown-agent-");
  writeFileSync(
    join(agentDir, "model-aliases.json"),
    JSON.stringify({
      checkCatalogOnStart: false,
      presets: { p: { fast: { provider: "faux-a", model: "a-fast" } } },
      providerPresets: { "faux-a": "p" },
    }),
  );

  const faux1 = fauxProvider({ provider: "faux-a", models: [{ id: "a-main" }, { id: "a-fast" }] });
  const host1 = await createHostSession(t, {
    cwd,
    agentDir,
    extensions: [modelAliasesExtension],
    providers: [faux1],
    model: { provider: "faux-a", id: "a-main" },
  });
  assert.ok(readAliasOwner());
  assert.ok(host1.modelRuntime.getModel("alias", "fast"));

  await host1.dispose();
  assert.equal(readAliasOwner(), undefined);

  const faux2 = fauxProvider({ provider: "faux-a", models: [{ id: "a-main" }, { id: "a-fast" }] });
  faux2.setResponses([fauxAssistantMessage("Second runtime reply")]);
  const host2 = await createHostSession(t, {
    cwd,
    agentDir,
    extensions: [modelAliasesExtension],
    providers: [faux2],
    model: { provider: "faux-a", id: "a-main" },
  });
  assert.ok(readAliasOwner());
  const aliasFast = host2.modelRuntime.getModel("alias", "fast");
  assert.ok(aliasFast);
  const reply = await host2.modelRuntime
    .streamSimple(aliasFast, { systemPrompt: "", messages: [{ role: "user", content: "ping", timestamp: 1 }] })
    .result();
  assert.equal(reply.provider, "faux-a");
  assert.equal(reply.model, "a-fast");
});
