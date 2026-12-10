import type { Api, AssistantMessage, Context, Model } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { type Component, Container, Spacer, Text, type TUI } from "@earendil-works/pi-tui";
import { type Config, defaultConfig, loadConfig } from "./config.ts";

export { type Config, defaultConfig, loadConfig } from "./config.ts";

const STATUS_KEY = "session-name";
const MAX_TOKENS = 64;
const DEFAULT_PROMPT = [
  "Write a title of at most {maxWords} words for the conversation that starts with the user's message.",
  "The title names the task. Do not answer the message or carry out the task.",
  "Write the title in the language of the message.",
  "Reply with the title only, without quotes and without punctuation at the end.",
].join(" ");

function findFirstLine(text: string): string {
  return text.split("\n").find((line) => line.trim()) ?? "";
}

function truncate(text: string, maxLength: number): string {
  const chars = Array.from(text);
  if (chars.length <= maxLength) {
    return text;
  }
  return `${chars
    .slice(0, maxLength - 1)
    .join("")
    .trimEnd()}…`;
}

/**
 * Turns a model reply into a session title.
 *
 * Takes the first non-empty line and removes Markdown heading marks, emphasis, surrounding quotes
 * and closing punctuation. The result has at most `maxLength` characters, `…` included.
 *
 * @returns The title, or `undefined` if nothing remains.
 */
export function cleanTitle(text: string, maxLength: number): string | undefined {
  const title = findFirstLine(text)
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^#+\s*/, "")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/^["'`“”„‘’‚«»]+/, "")
    .replace(/["'`“”„‘’‚«».!?:;\s]+$/, "")
    .trim();
  return title ? truncate(title, maxLength) : undefined;
}

/**
 * Makes a session title from a prompt without a model: its first non-empty line with collapsed
 * whitespace, at most `maxLength` characters long, `…` included.
 *
 * @returns The title, or `undefined` for a blank prompt.
 */
export function heuristicTitle(prompt: string, maxLength: number): string | undefined {
  const title = findFirstLine(prompt).replace(/\s+/g, " ").trim();
  return title ? truncate(title, maxLength) : undefined;
}

function extractText(content: string | readonly { type: string; text?: string }[]): string {
  if (typeof content === "string") {
    return content;
  }
  return content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
}

/** Returns the TUI that renders extension widgets, or `undefined` outside the interactive terminal. */
function findTui(ctx: ExtensionContext): TUI | undefined {
  let tui: TUI | undefined;
  ctx.ui.setWidget(
    STATUS_KEY,
    (candidate) => {
      tui = candidate;
      return new Container();
    },
    { placement: "belowEditor" },
  );
  return tui;
}

function clearProgress(ctx: ExtensionContext): void {
  if (!ctx.hasUI) {
    return;
  }
  ctx.ui.setWidget(STATUS_KEY, undefined);
}

function showProgress(ctx: ExtensionContext): void {
  const header = ctx.ui.theme.fg("accent", ctx.ui.theme.bold("auto-name"));
  const body = ctx.ui.theme.fg("dim", "Naming session…");
  const tui = findTui(ctx);
  // Pi mounts the scrollable document as its first TUI child.
  const document = tui?.children[0];
  if (!(document instanceof Container) || tui?.mode !== "fullscreen") {
    ctx.ui.setWidget(STATUS_KEY, [header, body, ""], { placement: "aboveEditor" });
    return;
  }
  const content = new Container();
  content.addChild(new Spacer(1));
  content.addChild(new Text(header, 1, 0));
  content.addChild(new Text(body, 1, 0));
  const entry: Component = {
    render: (width) => (tui.mode === "fullscreen" ? content.render(width) : []),
    invalidate: () => content.invalidate(),
  };
  document.addChild(entry);
  // The empty widget ties the transcript entry to the widget key, so that clearProgress removes both.
  ctx.ui.setWidget(
    STATUS_KEY,
    () => ({
      render: () => [],
      invalidate: () => {},
      dispose: () => document.removeChild(entry),
    }),
    { placement: "belowEditor" },
  );
}

export function registerExtension(pi: ExtensionAPI, path?: string): void {
  let config: Config = { ...defaultConfig };
  let controller: AbortController | undefined;
  let showingProgress = false;
  let prompted = false;
  let userTurns = 0;
  let renamedAfterTurns = false;
  let lastGeneratedName: string | undefined;
  let warned = false;

  function warn(ctx: ExtensionContext, message: string): void {
    if (!warned) {
      warned = true;
      ctx.ui.notify(`pi-session-name: ${message}, so the session's model names the session`, "warning");
    }
  }

  function recordUsage(message: AssistantMessage): void {
    if (!message.usage) {
      return;
    }
    // Older hosts have no appendUsage, and a failed record must not stop the naming.
    try {
      pi.appendUsage?.({
        kind: "session-name",
        provider: message.provider,
        model: message.responseModel ?? message.model,
        usage: message.usage,
      });
    } catch {}
  }

  async function requestTitle(model: Model<Api>, prompt: string, ctx: ExtensionContext, signal: AbortSignal) {
    const template = config.prompt ?? DEFAULT_PROMPT;
    const context: Context = {
      systemPrompt: template.replaceAll("{maxWords}", String(config.maxWords)),
      messages: [{ role: "user", content: prompt.slice(0, config.maxInputChars), timestamp: Date.now() }],
    };
    try {
      const message = await ctx.modelRegistry.streamSimple(model, context, { maxTokens: MAX_TOKENS, signal }).result();
      recordUsage(message);
      if (message.stopReason === "error" || message.stopReason === "aborted") {
        return { error: message.errorMessage ?? message.stopReason };
      }
      const title = cleanTitle(extractText(message.content), config.maxLength);
      return title ? { title } : { error: "the reply holds no title" };
    } catch (error) {
      return { error: (error as Error).message };
    }
  }

  async function generateTitle(prompt: string, ctx: ExtensionContext, signal: AbortSignal) {
    let fallback = ctx.model;
    if (config.model) {
      const slash = config.model.indexOf("/");
      const model = ctx.modelRegistry.find(config.model.slice(0, slash), config.model.slice(slash + 1));
      if (!model) {
        warn(ctx, `model "${config.model}" is not available`);
      } else {
        const result = await requestTitle(model, prompt, ctx, signal);
        if (result.title || signal.aborted) {
          return result.title;
        }
        warn(ctx, `the request to "${config.model}" failed (${result.error})`);
        if (fallback?.provider === model.provider && fallback.id === model.id) {
          fallback = undefined;
        }
      }
    }
    return fallback && (await requestTitle(fallback, prompt, ctx, signal)).title;
  }

  async function nameSession(
    prompt: string,
    ctx: ExtensionContext,
    mode: "initial" | "auto-rename" | "manual",
  ): Promise<void> {
    controller?.abort();
    const currentController = new AbortController();
    controller = currentController;
    const { signal } = currentController;
    const sessionId = ctx.sessionManager.getSessionId();
    const showStatus = mode === "manual" && ctx.hasUI;
    if (showStatus) {
      showProgress(ctx);
      showingProgress = true;
    } else if (showingProgress) {
      showingProgress = false;
      clearProgress(ctx);
    }
    try {
      const generated = await generateTitle(prompt, ctx, signal);
      const title = generated ?? (config.fallbackToHeuristic ? heuristicTitle(prompt, config.maxLength) : undefined);
      // The signal check comes first because the context of a replaced session throws on use.
      if (signal.aborted || ctx.sessionManager.getSessionId() !== sessionId || !title) {
        return;
      }
      const currentName = pi.getSessionName();
      if (mode === "initial" && currentName) {
        return;
      }
      if (mode === "auto-rename" && currentName && currentName !== lastGeneratedName) {
        return;
      }
      pi.setSessionName(title);
      lastGeneratedName = title;
      if (config.notify) {
        ctx.ui.notify(`Session named: ${title}`, "info");
      }
    } finally {
      if (controller === currentController) {
        controller = undefined;
        if (showStatus && !signal.aborted) {
          showingProgress = false;
          clearProgress(ctx);
        }
      }
    }
  }

  function collectUserPrompts(ctx: ExtensionContext, latestPrompt: string): string {
    const prompts: string[] = [];
    for (const entry of ctx.sessionManager.getBranch()) {
      if (entry.type === "message" && entry.message.role === "user") {
        const text = extractText(entry.message.content).trim();
        if (text) {
          prompts.push(text);
        }
      }
    }
    const trimmed = latestPrompt.trim();
    if (trimmed && prompts.at(-1) !== trimmed) {
      prompts.push(trimmed);
    }
    return prompts.join("\n");
  }

  pi.on("session_start", (_event, ctx) => {
    controller?.abort();
    controller = undefined;
    if (showingProgress) {
      showingProgress = false;
      try {
        clearProgress(ctx);
      } catch {}
    }
    prompted = false;
    userTurns = 0;
    renamedAfterTurns = false;
    lastGeneratedName = undefined;
    warned = false;
    const loaded = loadConfig(path);
    config = loaded.config;
    for (const warning of loaded.warnings) {
      ctx.ui.notify(`pi-session-name: ${warning}`, "warning");
    }
  });

  pi.on("session_shutdown", (_event, ctx) => {
    controller?.abort();
    controller = undefined;
    if (showingProgress) {
      showingProgress = false;
      try {
        clearProgress(ctx);
      } catch {}
    }
  });

  pi.on("before_agent_start", (event, ctx) => {
    if (event.messageType !== "user" || !event.prompt.trim()) {
      return;
    }
    userTurns++;
    if (!prompted) {
      prompted = true;
      if (pi.getSessionName()) {
        return;
      }
      // The turn does not wait for the title. Errors of a session that ended meanwhile are of no use.
      nameSession(event.prompt, ctx, "initial").catch(() => {});
      return;
    }
    if (config.renameAfterTurns > 0 && !renamedAfterTurns && userTurns === config.renameAfterTurns) {
      renamedAfterTurns = true;
      const currentName = pi.getSessionName();
      if (currentName && currentName !== lastGeneratedName) {
        return;
      }
      const combined = collectUserPrompts(ctx, event.prompt);
      if (combined) {
        nameSession(combined, ctx, "auto-rename").catch(() => {});
      }
    }
  });

  pi.registerCommand("auto-name", {
    description: "Name the session again from its first message",
    handler: async (_args, ctx) => {
      const entry = ctx.sessionManager
        .getBranch()
        .find((entry) => entry.type === "message" && entry.message.role === "user");
      const prompt =
        entry?.type === "message" && entry.message.role === "user" ? extractText(entry.message.content) : "";
      if (!prompt.trim()) {
        ctx.ui.notify("pi-session-name: this branch has no user message to name the session from", "warning");
        return;
      }
      await nameSession(prompt, ctx, "manual");
    },
  });
}
