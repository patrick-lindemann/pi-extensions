import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Api, AssistantMessage, Context, Model } from "@earendil-works/pi-ai";
import { type ExtensionAPI, type ExtensionContext, getAgentDir } from "@earendil-works/pi-coding-agent";

const MODEL_NAME = /^[^/\s]+\/\S.*$/;
const PROMPT_LIMIT = 1000;
const MAX_TOKENS = 64;

export type Config = {
  /** `provider/id` of the model that writes the title, or `null` for the session's model. */
  model: string | null;
  maxWords: number;
  maxLength: number;
  notify: boolean;
};

export const defaultConfig: Config = { model: null, maxWords: 6, maxLength: 60, notify: true };

/**
 * Reads the config from a JSON file.
 *
 * The file holds an object with the optional keys `model`, `maxWords`, `maxLength` and `notify`.
 * A missing file yields `defaultConfig`. An invalid value keeps its default and is reported in `errors`.
 *
 * @param path Path to the JSON file. Defaults to `session-name.json` in Pi's agent directory.
 */
export function loadConfig(path = join(getAgentDir(), "session-name.json")): { config: Config; errors: string[] } {
  const config: Config = { ...defaultConfig };
  const errors: string[] = [];
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      errors.push(`cannot read ${path}: ${(error as Error).message}`);
    }
    return { config, errors };
  }
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    errors.push(`invalid JSON in ${path}: ${(error as Error).message}`);
    return { config, errors };
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    errors.push(`${path} must contain a JSON object`);
    return { config, errors };
  }
  const { model, maxWords, maxLength, notify } = data as Record<string, unknown>;
  if (model === null || (typeof model === "string" && MODEL_NAME.test(model))) {
    config.model = model;
  } else if (model !== undefined) {
    errors.push(`"model" must be "provider/id" or null, not ${JSON.stringify(model)}`);
  }
  for (const [key, value] of [
    ["maxWords", maxWords],
    ["maxLength", maxLength],
  ] as const) {
    if (typeof value === "number" && Number.isInteger(value) && value > 0) {
      config[key] = value;
    } else if (value !== undefined) {
      errors.push(`"${key}" must be a positive integer, not ${JSON.stringify(value)}`);
    }
  }
  if (typeof notify === "boolean") {
    config.notify = notify;
  } else if (notify !== undefined) {
    errors.push(`"notify" must be true or false, not ${JSON.stringify(notify)}`);
  }
  return { config, errors };
}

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

export function registerExtension(pi: ExtensionAPI, path?: string): void {
  const { config, errors } = loadConfig(path);
  let controller: AbortController | undefined;
  let prompted = false;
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
    const context: Context = {
      systemPrompt: [
        `Write a title of at most ${config.maxWords} words for the conversation that starts with the user's message.`,
        "The title names the task. Do not answer the message or carry out the task.",
        "Write the title in the language of the message.",
        "Reply with the title only, without quotes and without punctuation at the end.",
      ].join(" "),
      messages: [{ role: "user", content: prompt.slice(0, PROMPT_LIMIT), timestamp: Date.now() }],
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

  async function nameSession(prompt: string, ctx: ExtensionContext, overwrite: boolean): Promise<void> {
    controller?.abort();
    controller = new AbortController();
    const { signal } = controller;
    const sessionId = ctx.sessionManager.getSessionId();
    const title = (await generateTitle(prompt, ctx, signal)) ?? heuristicTitle(prompt, config.maxLength);
    // The signal check comes first because the context of a replaced session throws on use.
    if (signal.aborted || ctx.sessionManager.getSessionId() !== sessionId || !title) {
      return;
    }
    if (!overwrite && pi.getSessionName()) {
      return;
    }
    pi.setSessionName(title);
    if (config.notify) {
      ctx.ui.notify(`Session named: ${title}`, "info");
    }
  }

  pi.on("session_start", (_event, ctx) => {
    controller?.abort();
    controller = undefined;
    prompted = false;
    warned = false;
    for (const error of errors) {
      ctx.ui.notify(`pi-session-name: ${error}`, "error");
    }
  });

  pi.on("session_shutdown", () => {
    controller?.abort();
  });

  pi.on("before_agent_start", (event, ctx) => {
    if (prompted || event.messageType !== "user" || !event.prompt.trim()) {
      return;
    }
    prompted = true;
    if (pi.getSessionName()) {
      return;
    }
    // The turn does not wait for the title. Errors of a session that ended meanwhile are of no use.
    nameSession(event.prompt, ctx, false).catch(() => {});
  });

  pi.registerCommand("session-name", {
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
      await nameSession(prompt, ctx, true);
    },
  });
}
