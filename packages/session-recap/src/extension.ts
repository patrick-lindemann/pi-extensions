import { statSync, utimesSync } from "node:fs";
import type { Api, AssistantMessage, Context, Model } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext, ThemeColor } from "@earendil-works/pi-coding-agent";
import { type Component, Container, parseColor, Spacer, Text, type TUI } from "@earendil-works/pi-tui";
import { type DisplayConfig, defaultConfig, loadConfig } from "./config.ts";
import { buildRecapContext, hasMeaningfulActivity, type RecapContext } from "./context.ts";

const RECAP_KEY = "session-recap";
const POST_TURN_DEBOUNCE_MS = 3000;
const RESUME_DELAY_MS = 300;
const DEFAULT_PROMPT =
  "The user stepped away and is coming back. Write exactly 1-3 short sentences. " +
  "Start by stating the high-level task — what they are building or debugging, not " +
  "implementation details. Next: the concrete next step. Skip status reports and commit recaps.";
const CONTENT_ENTRY_TYPES = new Set(["message", "custom_message", "compaction", "branch_summary", "context_edit"]);

// DECSET 1004 focus reporting: https://invisible-island.net/xterm/ctlseqs/ctlseqs.html
const FOCUS_ENABLE = "\x1b[?1004h";
const FOCUS_DISABLE = "\x1b[?1004l";
const FOCUS_IN = "\x1b[I";
const FOCUS_OUT = "\x1b[O";

type RecapReason = "idle" | "manual" | "resume" | "focus";

export type SavedRecap = { text: string; model: string };

function extractText(message: AssistantMessage): string {
  return message.content
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

function applyColor(ctx: ExtensionContext, text: string, color: string, fallback: ThemeColor): string {
  const theme = ctx.ui.theme;
  if (/^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(color) && typeof theme.style === "function") {
    return theme.style(text, { fg: parseColor(color) });
  }
  try {
    return theme.fg(color as ThemeColor, text);
  } catch {
    return theme.fg(fallback, text);
  }
}

/** Returns the TUI that renders extension widgets, or `undefined` outside the interactive terminal. */
function findTui(ctx: ExtensionContext): TUI | undefined {
  let tui: TUI | undefined;
  ctx.ui.setWidget(
    RECAP_KEY,
    (candidate) => {
      tui = candidate;
      return new Container();
    },
    { placement: "belowEditor" },
  );
  return tui;
}

export function clearRecap(ctx: ExtensionContext): void {
  if (!ctx.hasUI) {
    return;
  }
  ctx.ui.setWidget(RECAP_KEY, undefined);
}

/**
 * Shows a recap using `display` settings. With `placement: "auto"`, fullscreen mode places it at the
 * end of the scrollable transcript and regular mode places it above the editor. `clearRecap` removes it.
 */
export function showRecap(ctx: ExtensionContext, recap: string, display: DisplayConfig = defaultConfig.display): void {
  const header = applyColor(ctx, ctx.ui.theme.bold(display.header), display.headerColor, "accent");
  const body = applyColor(ctx, recap, display.bodyColor, "dim");
  if (display.placement === "aboveEditor") {
    ctx.ui.setWidget(RECAP_KEY, [header, body, ""], { placement: "aboveEditor" });
    return;
  }
  if (display.placement === "belowEditor") {
    ctx.ui.setWidget(RECAP_KEY, [header, body], { placement: "belowEditor" });
    return;
  }
  const tui = findTui(ctx);
  // Pi mounts the scrollable document as its first TUI child.
  const document = tui?.children[0];
  const useTranscript =
    document instanceof Container && (display.placement === "transcript" || tui?.mode === "fullscreen");
  if (!useTranscript) {
    ctx.ui.setWidget(RECAP_KEY, [header, body, ""], { placement: "aboveEditor" });
    return;
  }
  const content = new Container();
  content.addChild(new Spacer(1));
  content.addChild(new Text(header, 1, 0));
  content.addChild(new Text(body, 1, 0));
  const transcriptRecap: Component = {
    render: (width) => (display.placement === "transcript" || tui?.mode === "fullscreen" ? content.render(width) : []),
    invalidate: () => content.invalidate(),
  };
  document.addChild(transcriptRecap);
  // The empty widget ties the transcript entry to the widget key, so that clearRecap removes both.
  ctx.ui.setWidget(
    RECAP_KEY,
    () => ({
      render: () => [],
      invalidate: () => {},
      dispose: () => document.removeChild(transcriptRecap),
    }),
    { placement: "belowEditor" },
  );
}

export function registerExtension(pi: ExtensionAPI, path?: string): void {
  let { config } = loadConfig(path);
  let idleTimer: NodeJS.Timeout | undefined;
  let awayTimer: NodeJS.Timeout | undefined;
  let postTurnTimer: NodeJS.Timeout | undefined;
  let resumeTimer: NodeJS.Timeout | undefined;
  let activeController: AbortController | undefined;
  let agentActive = false;
  let awayRecapPending = false;
  let unsubscribeInput: (() => void) | undefined;
  let currentCtx: ExtensionContext | undefined;
  let focusTui: TUI | undefined;
  let focusEnabled = false;
  let isBlurred = false;
  let focusEventsSeen = false;
  let lastDraftedContext: string | undefined;
  let warned = false;

  function warn(ctx: ExtensionContext, message: string): void {
    if (!warned) {
      warned = true;
      ctx.ui.notify(`pi-session-recap: ${message}, so the session's model writes the recap`, "warning");
    }
  }

  function recordUsage(message: AssistantMessage): void {
    if (!message.usage) {
      return;
    }
    // Older hosts have no appendUsage, and a failed record must not stop the recap.
    try {
      pi.appendUsage?.({
        kind: "session-recap",
        provider: message.provider,
        model: message.responseModel ?? message.model,
        usage: message.usage,
      });
    } catch {}
  }

  async function requestRecap(
    model: Model<Api>,
    recapContext: RecapContext,
    ctx: ExtensionContext,
    signal: AbortSignal,
  ): Promise<AssistantMessage> {
    const instruction = config.prompt ?? DEFAULT_PROMPT;
    const prompt =
      (recapContext.broaderContext ? `Broader session context:\n${recapContext.broaderContext}\n\n` : "") + instruction;
    const context: Context = {
      systemPrompt: "",
      messages: [
        ...recapContext.messages,
        { role: "user", content: [{ type: "text", text: prompt }], timestamp: Date.now() },
      ],
    };
    const message = await ctx.modelRegistry
      .streamSimple(model, context, {
        signal,
        cacheRetention: "none",
        maxTokens: config.maxTokens,
        sessionId: ctx.sessionManager.getSessionId(),
      })
      .result();
    recordUsage(message);
    if (message.stopReason === "error") {
      throw new Error(message.errorMessage || "the recap request failed mid-stream");
    }
    return message;
  }

  async function generateRecap(
    recapContext: RecapContext,
    ctx: ExtensionContext,
    signal: AbortSignal,
  ): Promise<SavedRecap | undefined> {
    const fallback = ctx.model;
    if (config.model) {
      const slash = config.model.indexOf("/");
      const configured = ctx.modelRegistry.find(config.model.slice(0, slash), config.model.slice(slash + 1));
      if (!configured) {
        warn(ctx, `model "${config.model}" is not available`);
      } else {
        try {
          return toRecap(await requestRecap(configured, recapContext, ctx, signal), configured);
        } catch (error) {
          const isSameModel = fallback?.provider === configured.provider && fallback.id === configured.id;
          if (signal.aborted || isSameModel) {
            throw error;
          }
          warn(ctx, `the request to "${config.model}" failed (${(error as Error).message})`);
        }
      }
    }
    if (!fallback) {
      return undefined;
    }
    return toRecap(await requestRecap(fallback, recapContext, ctx, signal), fallback);
  }

  // A reply cut by an abort or the token limit holds half a sentence, which orients nobody.
  function toRecap(message: AssistantMessage, model: Model<Api>): SavedRecap | undefined {
    const text = message.stopReason === "stop" ? extractText(message) : "";
    return text ? { text, model: `${model.provider}/${model.id}` } : undefined;
  }

  function clearIdleTimer(): void {
    clearTimeout(idleTimer);
    idleTimer = undefined;
  }

  function clearAwayTimer(): void {
    clearTimeout(awayTimer);
    awayTimer = undefined;
  }

  function clearPostTurnTimer(): void {
    clearTimeout(postTurnTimer);
    postTurnTimer = undefined;
  }

  function cancelActive(): void {
    activeController?.abort();
    activeController = undefined;
  }

  function saveRecap(ctx: ExtensionContext, recap: SavedRecap): void {
    // Keeping the file times keeps the session's place in `pi -c` and the session picker.
    const file = ctx.sessionManager.getSessionFile();
    const times = file ? statSync(file) : undefined;
    pi.appendEntry<SavedRecap>(RECAP_KEY, recap);
    if (file && times) {
      utimesSync(file, times.atimeMs / 1000, times.mtimeMs / 1000);
    }
  }

  async function generateAndShow(ctx: ExtensionContext, reason: RecapReason): Promise<void> {
    if (!ctx.hasUI) {
      return;
    }
    const projection = ctx.sessionManager.buildSessionProjection();
    if (reason !== "manual" && !hasMeaningfulActivity(projection.entries, config.triggers.minAssistantWords)) {
      return;
    }
    const branch = ctx.sessionManager.getBranch();
    const recapContext = buildRecapContext(projection.entries, branch, config.context);
    if (recapContext.messages.length === 0 && !recapContext.broaderContext) {
      if (reason === "manual") {
        showRecap(ctx, "Nothing to recap yet — no messages in this session.", config.display);
      }
      return;
    }
    const fingerprint = JSON.stringify(recapContext);
    if (reason !== "manual" && lastDraftedContext === fingerprint) {
      return;
    }

    if (reason === "resume") {
      const latest = branch.findLast(
        (entry) => (entry.type === "custom" && entry.customType === RECAP_KEY) || CONTENT_ENTRY_TYPES.has(entry.type),
      );
      const saved = latest?.type === "custom" ? (latest.data as Partial<SavedRecap> | undefined) : undefined;
      if (typeof saved?.text === "string") {
        lastDraftedContext = fingerprint;
        showRecap(ctx, saved.text, config.display);
        return;
      }
    }

    cancelActive();
    const controller = new AbortController();
    activeController = controller;
    const showStatus = config.display.showStatus && (reason === "manual" || reason === "idle");
    let shown = false;
    if (showStatus) {
      showRecap(ctx, "Drafting recap…", config.display);
    }
    try {
      const recap = await generateRecap(recapContext, ctx, controller.signal);
      // The signal check comes first because the context of a replaced session throws on use.
      if (controller.signal.aborted || !recap) {
        return;
      }
      const current = buildRecapContext(
        ctx.sessionManager.buildSessionProjection().entries,
        ctx.sessionManager.getBranch(),
        config.context,
      );
      if (JSON.stringify(current) !== fingerprint) {
        return;
      }
      lastDraftedContext = fingerprint;
      clearIdleTimer();
      clearPostTurnTimer();
      // A recap drawn while a run is active must not land between the run's own entries.
      if (!agentActive) {
        saveRecap(ctx, recap);
      }
      showRecap(ctx, recap.text, config.display);
      shown = true;
    } catch (error) {
      if (!controller.signal.aborted) {
        ctx.ui.notify(`pi-session-recap: ${(error as Error).message}`, "error");
      }
    } finally {
      if (activeController === controller) {
        activeController = undefined;
        if (showStatus && !shown && !controller.signal.aborted) {
          clearRecap(ctx);
        }
      }
    }
  }

  function tryAwayRecap(ctx: ExtensionContext): void {
    if (!config.triggers.enabled || !ctx.hasUI || !isBlurred) {
      return;
    }
    if (agentActive && !config.triggers.duringActive) {
      awayRecapPending = true;
      return;
    }
    if (!activeController) {
      void generateAndShow(ctx, "focus");
    }
  }

  function handleFocusOut(ctx: ExtensionContext): void {
    focusEventsSeen = true;
    isBlurred = true;
    clearIdleTimer();
    if (!config.triggers.enabled) {
      return;
    }
    clearAwayTimer();
    awayTimer = setTimeout(() => {
      awayTimer = undefined;
      tryAwayRecap(ctx);
    }, config.triggers.awaySeconds * 1000);
  }

  // A recap that is in flight continues, so that it lands as the user returns.
  function handleFocusIn(): void {
    focusEventsSeen = true;
    isBlurred = false;
    awayRecapPending = false;
    clearAwayTimer();
    clearPostTurnTimer();
    clearIdleTimer();
  }

  function attachFocusReporting(ctx: ExtensionContext): void {
    if (focusEnabled || !config.triggers.focusReporting || ctx.mode !== "tui") {
      return;
    }
    if (!process.stdout.isTTY || !process.stdin.isTTY) {
      return;
    }
    try {
      process.stdout.write(FOCUS_ENABLE);
    } catch {
      return;
    }
    focusEnabled = true;
    focusTui = findTui(ctx);
    ctx.ui.setWidget(RECAP_KEY, undefined);
    // The handler leaves the sequences unconsumed, so that Pi's fullscreen mode still receives them.
    unsubscribeInput = ctx.ui.onTerminalInput((data) => {
      if (data === FOCUS_IN) {
        handleFocusIn();
      } else if (data === FOCUS_OUT && currentCtx) {
        handleFocusOut(currentCtx);
      }
      return undefined;
    });
  }

  function detachFocusReporting(): void {
    unsubscribeInput?.();
    unsubscribeInput = undefined;
    // Pi's fullscreen mode uses focus reporting itself and turns it off when it exits.
    if (focusEnabled && focusTui?.mode !== "fullscreen") {
      try {
        process.stdout.write(FOCUS_DISABLE);
      } catch {}
    }
    focusEnabled = false;
    focusTui = undefined;
    isBlurred = false;
    awayRecapPending = false;
  }

  pi.on("turn_end", (_event, ctx) => {
    if (!config.triggers.enabled || !ctx.hasUI) {
      return;
    }
    // The debounce skips a turn_end that the next turn_start of the same run follows at once.
    if (isBlurred) {
      clearPostTurnTimer();
      postTurnTimer = setTimeout(() => {
        postTurnTimer = undefined;
        tryAwayRecap(ctx);
      }, POST_TURN_DEBOUNCE_MS);
    }
    if (!focusEventsSeen) {
      clearIdleTimer();
      idleTimer = setTimeout(() => {
        idleTimer = undefined;
        if (!focusEventsSeen) {
          void generateAndShow(ctx, "idle");
        }
      }, config.triggers.idleSeconds * 1000);
    }
  });

  pi.on("turn_start", () => {
    clearIdleTimer();
    clearPostTurnTimer();
    cancelActive();
  });

  pi.on("input", (_event, ctx) => {
    clearIdleTimer();
    clearPostTurnTimer();
    clearAwayTimer();
    cancelActive();
    awayRecapPending = false;
    clearRecap(ctx);
  });

  pi.on("agent_start", (_event, ctx) => {
    agentActive = true;
    clearIdleTimer();
    clearPostTurnTimer();
    cancelActive();
    clearRecap(ctx);
  });

  pi.on("agent_settled", (_event, ctx) => {
    agentActive = false;
    if (awayRecapPending) {
      awayRecapPending = false;
      tryAwayRecap(ctx);
    }
  });

  pi.on("session_shutdown", () => {
    agentActive = false;
    clearIdleTimer();
    clearAwayTimer();
    clearPostTurnTimer();
    clearTimeout(resumeTimer);
    cancelActive();
    detachFocusReporting();
  });

  pi.on("session_start", (event, ctx) => {
    currentCtx = ctx;
    agentActive = false;
    awayRecapPending = false;
    lastDraftedContext = undefined;
    warned = false;
    clearIdleTimer();
    clearAwayTimer();
    clearPostTurnTimer();
    clearTimeout(resumeTimer);
    resumeTimer = undefined;
    cancelActive();
    const loaded = loadConfig(path);
    config = loaded.config;
    for (const warning of loaded.warnings) {
      ctx.ui.notify(`pi-session-recap: ${warning}`, "warning");
    }
    if (!config.triggers.focusReporting && focusEnabled) {
      detachFocusReporting();
    } else {
      attachFocusReporting(ctx);
    }
    if (!config.triggers.enabled || !config.triggers.onResume || !ctx.hasUI) {
      return;
    }
    // Pi reports a session opened from the command line as "startup". A fresh session has no
    // activity, so generateAndShow skips it.
    if (event.reason === "startup" || event.reason === "resume" || event.reason === "fork") {
      resumeTimer = setTimeout(() => {
        // `pi -c "<prompt>"` starts a run at once, and a recap would be out of date when it lands.
        if (!agentActive) {
          void generateAndShow(ctx, "resume");
        }
      }, RESUME_DELAY_MS);
    }
  });

  pi.registerCommand("recap", {
    description: "Generate a recap of recent session activity",
    handler: (_args, ctx) => generateAndShow(ctx, "manual"),
  });
}
