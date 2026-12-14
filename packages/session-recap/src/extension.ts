/*
 * Portions of this file are derived from @tmustier/pi-session-recap
 * (https://github.com/tmustier/pi-extensions), used under the MIT License:
 *
 * Copyright (c) 2026 Thomas Mustier
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

import { statSync, utimesSync } from "node:fs";
import { basename } from "node:path";
import type { Api, AssistantMessage, Context, Model } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext, ThemeColor } from "@earendil-works/pi-coding-agent";
import { parseColor, type TUI } from "@earendil-works/pi-tui";
import { type DisplayConfig, defaultConfig, loadConfig } from "./config.ts";
import { buildRecapContext, hasMeaningfulActivity, type RecapContext } from "./context.ts";

const RECAP_KEY = "session-recap";
const POST_TURN_DEBOUNCE_MS = 3000;
const RESUME_DELAY_MS = 300;
const DEFAULT_PROMPT =
  "The user stepped away and is coming back. Write 1-3 short sentences in the user's language. " +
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

function isSameModel(a: Model<Api> | undefined, b: Model<Api>): boolean {
  return a?.provider === b.provider && a.id === b.id;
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

export function clearRecap(ctx: ExtensionContext): void {
  if (!ctx.hasUI) {
    return;
  }
  ctx.ui.setWidget(RECAP_KEY, undefined);
}

function showMessage(ctx: ExtensionContext, text: string, display: DisplayConfig = defaultConfig.display): void {
  const line = applyColor(ctx, text, display.color, "dim");
  if (display.placement === "belowEditor") {
    ctx.ui.setWidget(RECAP_KEY, [line], { placement: "belowEditor" });
    return;
  }
  ctx.ui.setWidget(RECAP_KEY, [line, ""], { placement: "aboveEditor" });
}

/**
 * Shows a recap as a widget using `display` settings. `clearRecap` removes it.
 */
export function showRecap(ctx: ExtensionContext, recap: string, display: DisplayConfig = defaultConfig.display): void {
  // Control characters such as ESC in model text would reach the terminal as escape sequences.
  const text = recap.replace(/\p{Cc}/gu, "");
  // A replacer function keeps `$&` and `$$` in the recap literal.
  showMessage(
    ctx,
    display.format.replace(/\{text\}|\{project\}/g, (key) =>
      key === "{text}" ? text : basename(ctx.cwd).replace(/\p{Cc}/gu, ""),
    ),
    display,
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
      const action =
        config.fallbackToSessionModel && ctx.model ? "the session's model writes the recap" : "skipping the recap";
      ctx.ui.notify(`pi-session-recap: ${message}, ${action}`, "warning");
    }
  }

  function recordUsage(message: AssistantMessage): void {
    // The call throws once the session is replaced, and a failed record must not stop the recap.
    try {
      pi.appendUsage({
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
  ): Promise<{ recap?: SavedRecap; truncated?: boolean }> {
    const fallback = !config.model || config.fallbackToSessionModel ? ctx.model : undefined;
    if (config.model) {
      const slash = config.model.indexOf("/");
      const configured = ctx.modelRegistry.find(config.model.slice(0, slash), config.model.slice(slash + 1));
      if (!configured) {
        warn(ctx, `model "${config.model}" is not available`);
      } else {
        try {
          const message = await requestRecap(configured, recapContext, ctx, signal);
          const recap = toRecap(message, configured);
          if (recap) {
            return { recap };
          }
          if (message.stopReason !== "length" || signal.aborted || isSameModel(fallback, configured)) {
            return { truncated: message.stopReason === "length" };
          }
          warn(ctx, `the request to "${config.model}" hit the output token limit`);
        } catch (error) {
          if (signal.aborted || isSameModel(fallback, configured)) {
            throw error;
          }
          warn(ctx, `the request to "${config.model}" failed (${(error as Error).message})`);
        }
      }
    }
    if (!fallback) {
      return {};
    }
    const message = await requestRecap(fallback, recapContext, ctx, signal);
    return { recap: toRecap(message, fallback), truncated: message.stopReason === "length" };
  }

  // A reply cut by an abort or the token limit holds half a sentence, which orients nobody.
  function toRecap(message: AssistantMessage, model: Model<Api>): SavedRecap | undefined {
    const text = message.stopReason === "stop" ? extractText(message) : "";
    return text ? { text, model: `${model.provider}/${model.id}` } : undefined;
  }

  function clearTimers(): void {
    clearIdleTimer();
    clearAwayTimer();
    clearPostTurnTimer();
    clearTimeout(resumeTimer);
    resumeTimer = undefined;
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
    // The file times are cosmetic, so a failed stat or restore must not hide the recap.
    const file = ctx.sessionManager.getSessionFile();
    let times: { atimeMs: number; mtimeMs: number } | undefined;
    try {
      times = file ? statSync(file) : undefined;
    } catch {}
    pi.appendEntry<SavedRecap>(RECAP_KEY, recap);
    if (file && times) {
      try {
        utimesSync(file, times.atimeMs / 1000, times.mtimeMs / 1000);
      } catch {}
    }
  }

  async function generateAndShow(ctx: ExtensionContext, reason: RecapReason): Promise<void> {
    let hasUI: boolean;
    try {
      hasUI = ctx.hasUI;
    } catch {
      return;
    }
    if (!hasUI) {
      return;
    }
    const projection = ctx.sessionManager.buildSessionProjection();
    if (reason !== "manual" && !hasMeaningfulActivity(projection.entries, config.triggers.minAssistantWords)) {
      return;
    }
    const recapContext = buildRecapContext(projection.entries, config.context);
    if (recapContext.messages.length === 0 && !recapContext.broaderContext) {
      if (reason === "manual") {
        showMessage(ctx, "Nothing to recap yet — no messages in this session.", config.display);
      }
      return;
    }
    const fingerprint = JSON.stringify(recapContext);
    if (reason !== "manual" && lastDraftedContext === fingerprint) {
      return;
    }

    if (reason === "resume") {
      const latest = ctx.sessionManager
        .getBranch()
        .findLast(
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
      showMessage(ctx, "Drafting recap…", config.display);
    }
    try {
      const { recap, truncated } = await generateRecap(recapContext, ctx, controller.signal);
      // The signal check comes first because the context of a replaced session throws on use.
      if (controller.signal.aborted) {
        return;
      }
      if (!recap) {
        if (reason === "manual" && truncated) {
          showMessage(
            ctx,
            "Recap hit the output token limit. Increase maxTokens in session-recap.json.",
            config.display,
          );
          shown = true;
        }
        return;
      }
      const current = buildRecapContext(ctx.sessionManager.buildSessionProjection().entries, config.context);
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
    // A widget factory receives Pi's TUI, whose `mode` follows later switches between regular and fullscreen.
    ctx.ui.setWidget(RECAP_KEY, (tui) => {
      focusTui = tui;
      return { render: () => [], invalidate() {} };
    });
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

  pi.on("session_tree", (_event, ctx) => {
    clearTimers();
    cancelActive();
    awayRecapPending = false;
    lastDraftedContext = undefined;
    clearRecap(ctx);
  });

  pi.on("session_compact", (_event, ctx) => {
    lastDraftedContext = undefined;
    clearRecap(ctx);
  });

  pi.on("session_shutdown", () => {
    agentActive = false;
    clearTimers();
    cancelActive();
    detachFocusReporting();
  });

  pi.on("session_start", (event, ctx) => {
    currentCtx = ctx;
    agentActive = false;
    awayRecapPending = false;
    lastDraftedContext = undefined;
    warned = false;
    clearTimers();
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
