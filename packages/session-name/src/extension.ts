import type { Api, AssistantMessage, Context, Model } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext, ProjectedSessionEntry } from "@earendil-works/pi-coding-agent";
import { type Config, defaultConfig, loadConfig } from "./config.ts";

export { type Config, defaultConfig, loadConfig } from "./config.ts";

const STATUS_KEY = "session-name";
const NAME_ENTRY_TYPE = "session-name";
const MAX_TOKENS = 1024;
const SUMMARY_SHARE = 0.6;
const FIRST_PROMPT_SHARE = 0.4;
type NameMode = "initial" | "auto-rename" | "manual";
type NameRecord = { name: string; mode: NameMode };
const DEFAULT_PROMPT = [
  "Write a title of at most {maxWords} words for the conversation above.",
  "The title names the task. Do not answer the message or carry out the task.",
  "Write the title in the language of the message.",
  "Reply with the title only, without quotes and without punctuation at the end.",
].join(" ");
const DEFAULT_INSTRUCTED_PROMPT = [
  "Write a short title for the conversation above that names the task.",
  "Do not answer the message or carry out the task.",
  "Follow this user instruction strictly: {instructions}.",
  "Write the title in the language of the message unless the user instruction specifies another language.",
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
    // Control characters such as ESC would reach the terminal as escape sequences.
    .replace(/\p{Cc}/gu, "")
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
  const title = findFirstLine(prompt)
    .replace(/\s+/g, " ")
    // Control characters such as ESC would reach the terminal as escape sequences.
    .replace(/\p{Cc}/gu, "")
    .trim();
  return title ? truncate(title, maxLength) : undefined;
}

function extractText(content: string | readonly { type: string; text?: string }[]): string {
  if (typeof content === "string") {
    return content;
  }
  return content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
}

// Match only standalone greetings. Short requests such as "Fix tests" are real tasks.
const greeting = /^(?:hi|hello|hey|hallo|hola|bonjour|你好)(?: there)?[\s!.,?！。👋]*$/iu;

function collectUserPrompts(entries: readonly ProjectedSessionEntry[], startIndex = 0): string[] {
  const prompts: string[] = [];
  for (let index = startIndex; index < entries.length; index++) {
    const entry = entries[index];
    if (entry.sourceEntry.type === "compaction" || entry.sourceEntry.type === "branch_summary") {
      continue;
    }
    for (const message of entry.messages) {
      if (message.role !== "user") {
        continue;
      }
      const text = extractText(message.content as string | readonly { type: string; text?: string }[]).trim();
      if (text && !greeting.test(text)) {
        prompts.push(text);
      }
    }
  }
  return prompts;
}

function takeRecent(messages: readonly string[], budget: number): string[] {
  if (budget <= 0 || messages.length === 0) {
    return [];
  }
  const kept: string[] = [];
  let used = 0;
  for (let index = messages.length - 1; index >= 0; index--) {
    const text = messages[index];
    const separator = kept.length > 0 ? 1 : 0;
    if (used + separator + text.length <= budget) {
      kept.push(text);
      used += separator + text.length;
    } else if (kept.length === 0) {
      kept.push(text.slice(0, budget));
      break;
    } else {
      break;
    }
  }
  return kept.reverse();
}

/**
 * Builds a bounded naming snippet from Pi's projected session entries, capped to `maxInputChars`.
 *
 * When context has been compacted, input starts at the compaction entry and keeps all projected
 * user messages retained from `firstKeptEntryId` onwards (with context edits applied). Without
 * compaction, if there is an active branch summary, only the latest branch summary and projected
 * user messages after it are included. Otherwise, the first and most recent projected user
 * messages are kept within budget.
 */
export function buildNamingInput(
  entries: readonly ProjectedSessionEntry[],
  maxInputChars: number,
  latestPrompt?: string,
): { text: string; fallbackText: string } | undefined {
  let startIndex = 0;
  const summaries: string[] = [];
  if (entries[0]?.sourceEntry.type === "compaction") {
    startIndex = 1;
    if (entries[0].messages.length > 0 && entries[0].sourceEntry.summary.trim()) {
      summaries.push(entries[0].sourceEntry.summary.trim());
    }
    for (let index = 1; index < entries.length; index++) {
      const entry = entries[index];
      if (
        entry.sourceEntry.type === "branch_summary" &&
        entry.messages.length > 0 &&
        entry.sourceEntry.summary.trim()
      ) {
        summaries.push(entry.sourceEntry.summary.trim());
      }
    }
  } else {
    for (let index = entries.length - 1; index >= 0; index--) {
      const entry = entries[index];
      if (
        entry.sourceEntry.type === "branch_summary" &&
        entry.messages.length > 0 &&
        entry.sourceEntry.summary.trim()
      ) {
        startIndex = index + 1;
        summaries.push(entry.sourceEntry.summary.trim());
        break;
      }
    }
  }
  const summary = summaries.join("\n\n");

  const prompts = collectUserPrompts(entries, startIndex);
  const trimmedLatest = latestPrompt?.trim() ?? "";
  if (trimmedLatest && prompts.at(-1) !== trimmedLatest) {
    prompts.push(trimmedLatest);
  }

  if (!summary && prompts.length === 0) {
    return undefined;
  }
  // Pi's summaries start with headings such as `## Goal`, which make no title, so the fallback skips them.
  const fallbackText = prompts[0] ?? summary.replace(/^#.*$/gm, "");
  const joined = prompts.join("\n");
  if (!summary && joined.length <= maxInputChars) {
    return { text: joined, fallbackText };
  }
  // The summary, or without one the first prompt, leads. The most recent prompts fill the rest.
  const lead = summary || prompts[0];
  const rest = summary ? prompts : prompts.slice(1);
  const leadShare = summary ? SUMMARY_SHARE : FIRST_PROMPT_SHARE;
  const heading = summary ? "Summary:\n" : "";
  const separator = summary ? "\n\nRecent user messages:\n" : "\n";
  const leadPart = lead.slice(0, rest.length === 0 ? maxInputChars : Math.floor(maxInputChars * leadShare));
  // Without a summary the separator is one character of the budget, as in the joined text.
  const recent = takeRecent(rest, maxInputChars - leadPart.length - (summary ? 0 : 1));
  return { text: heading + leadPart + (recent.length > 0 ? separator + recent.join("\n") : ""), fallbackText };
}

function isSameModel(a: Model<Api> | undefined, b: Model<Api>): boolean {
  return a?.provider === b.provider && a.id === b.id;
}

function clearProgress(ctx: ExtensionContext): void {
  if (!ctx.hasUI) {
    return;
  }
  ctx.ui.setWidget(STATUS_KEY, undefined);
}

function showProgress(ctx: ExtensionContext): void {
  const body = ctx.ui.theme.fg("dim", "Naming session…");
  ctx.ui.setWidget(STATUS_KEY, [body, ""], { placement: "aboveEditor" });
}

type SessionState = {
  prompted: boolean;
  userTurns: number;
  renamedAfterTurns: boolean;
  lastGeneratedName: string | undefined;
  warned: boolean;
  controller: AbortController | undefined;
};

const freshState = {
  prompted: false,
  userTurns: 0,
  renamedAfterTurns: false,
  lastGeneratedName: undefined,
  controller: undefined,
};

export function registerExtension(pi: ExtensionAPI, path?: string): void {
  let config: Config = { ...defaultConfig };
  let state: SessionState = { ...freshState, warned: false };

  function warn(ctx: ExtensionContext, message: string, hasFallback: boolean): void {
    if (!state.warned) {
      state.warned = true;
      const consequence = hasFallback
        ? "so the session's model names the session"
        : "and no fallback model will be used";
      ctx.ui.notify(`pi-session-name: ${message}, ${consequence}`, "warning");
    }
  }

  function recordUsage(message: AssistantMessage): void {
    // The call throws once the session is replaced, and a failed record must not stop the naming.
    try {
      pi.appendUsage({
        kind: "session-name",
        provider: message.provider,
        model: message.responseModel ?? message.model,
        usage: message.usage,
      });
    } catch {}
  }

  async function requestTitle(
    model: Model<Api>,
    conversation: string,
    ctx: ExtensionContext,
    signal: AbortSignal,
    instructions?: string,
  ) {
    let rule: string;
    if (config.prompt) {
      const baseRule = config.prompt.replaceAll("{maxWords}", String(config.maxWords));
      rule = instructions
        ? `${baseRule}\nUser instruction (overrides any conflicting rule above): ${instructions}`
        : baseRule;
    } else if (instructions) {
      // A replacer function keeps `$&` and `$$` in the instructions literal.
      rule = DEFAULT_INSTRUCTED_PROMPT.replaceAll("{instructions}", () => instructions);
    } else {
      rule = DEFAULT_PROMPT.replaceAll("{maxWords}", String(config.maxWords));
    }
    const content = `Conversation:\n${conversation}\n\n${rule}`;
    const context: Context = {
      systemPrompt: "",
      messages: [{ role: "user", content, timestamp: Date.now() }],
    };
    try {
      const message = await ctx.modelRegistry
        .streamSimple(model, context, { maxTokens: MAX_TOKENS, cacheRetention: "none", signal })
        .result();
      recordUsage(message);
      if (message.stopReason !== "stop") {
        const reason =
          message.stopReason === "length"
            ? "the reply hit the output token limit"
            : (message.errorMessage ?? message.stopReason);
        return { error: reason };
      }
      const title = cleanTitle(extractText(message.content), config.maxLength);
      return title ? { title } : { error: "the reply holds no title" };
    } catch (error) {
      return { error: (error as Error).message };
    }
  }

  async function generateTitle(prompt: string, ctx: ExtensionContext, signal: AbortSignal, instructions?: string) {
    let fallback = !config.model || config.fallbackToSessionModel ? ctx.model : undefined;
    if (config.model) {
      const slash = config.model.indexOf("/");
      const model = ctx.modelRegistry.find(config.model.slice(0, slash), config.model.slice(slash + 1));
      if (!model) {
        warn(ctx, `model "${config.model}" is not available`, fallback !== undefined);
      } else {
        const result = await requestTitle(model, prompt, ctx, signal, instructions);
        if (result.title || signal.aborted) {
          return result.title;
        }
        if (isSameModel(fallback, model)) {
          fallback = undefined;
        }
        warn(ctx, `the request to "${config.model}" failed (${result.error})`, fallback !== undefined);
      }
    }
    return fallback && (await requestTitle(fallback, prompt, ctx, signal, instructions)).title;
  }

  async function nameSession(
    conversation: string,
    fallbackText: string,
    ctx: ExtensionContext,
    mode: NameMode,
    instructions?: string,
  ): Promise<void> {
    const isManual = mode === "manual";
    state.controller?.abort();
    const currentController = new AbortController();
    state.controller = currentController;
    const { signal } = currentController;
    const sessionId = ctx.sessionManager.getSessionId();
    const local = config.mode === "heuristic";
    const showStatus = isManual && ctx.hasUI && !local;
    if (showStatus) {
      showProgress(ctx);
    } else {
      clearProgress(ctx);
    }
    try {
      const generated = local ? undefined : await generateTitle(conversation, ctx, signal, instructions);
      // The signal check comes first because the context of a replaced session throws on use.
      if (signal.aborted || ctx.sessionManager.getSessionId() !== sessionId) {
        return;
      }
      const currentName = pi.getSessionName();
      const useHeuristic = local || (config.fallbackToHeuristic && !(isManual && currentName));
      const title = generated ?? (useHeuristic ? heuristicTitle(fallbackText, config.maxLength) : undefined);
      if (!title) {
        if (isManual) {
          ctx.ui.notify("pi-session-name: no model returned a title, so the name is unchanged", "warning");
        }
        return;
      }
      if (mode === "initial" && currentName) {
        return;
      }
      if (mode === "auto-rename" && currentName && currentName !== state.lastGeneratedName) {
        return;
      }
      pi.setSessionName(title);
      if (mode === "manual") {
        // A manual `/auto-name` title reflects explicit user intent, so later auto-renames leave it alone.
        state.renamedAfterTurns = true;
      } else {
        state.lastGeneratedName = title;
      }
      try {
        pi.appendEntry<NameRecord>(NAME_ENTRY_TYPE, { name: title, mode });
      } catch {}
      if (config.notify) {
        ctx.ui.notify(`Session named: ${title}`, "info");
      }
    } finally {
      if (state.controller === currentController) {
        state.controller = undefined;
        if (showStatus && !signal.aborted) {
          clearProgress(ctx);
        }
      }
    }
  }

  // The widget call throws once the session is replaced, and the cleanup must go on.
  function cancelAndClear(ctx: ExtensionContext): void {
    state.controller?.abort();
    state.controller = undefined;
    try {
      clearProgress(ctx);
    } catch {}
  }

  // Replaces the per-branch state with the state that the branch implies.
  function resetState(ctx: ExtensionContext): void {
    cancelAndClear(ctx);
    state = {
      ...freshState,
      warned: state.warned,
      userTurns: collectUserPrompts(ctx.sessionManager.buildSessionProjection().entries).length,
    };
    for (const entry of ctx.sessionManager.getBranch()) {
      if (entry.type !== "custom" || entry.customType !== NAME_ENTRY_TYPE) {
        continue;
      }
      const data = entry.data as Partial<NameRecord> | undefined;
      if (data?.mode === "manual") {
        state.renamedAfterTurns = true;
        continue;
      }
      if (typeof data?.name === "string" && data.name) {
        state.lastGeneratedName = data.name;
      }
      if (data?.mode === "auto-rename") {
        state.renamedAfterTurns = true;
      }
    }
  }

  pi.on("session_start", (_event, ctx) => {
    resetState(ctx);
    state.warned = false;
    const loaded = loadConfig(path);
    config = loaded.config;
    for (const warning of loaded.warnings) {
      ctx.ui.notify(`pi-session-name: ${warning}`, "warning");
    }
  });

  pi.on("session_tree", (_event, ctx) => {
    resetState(ctx);
  });

  pi.on("session_compact", (_event, ctx) => {
    state.userTurns = collectUserPrompts(ctx.sessionManager.buildSessionProjection().entries).length;
  });

  pi.on("session_shutdown", (_event, ctx) => {
    cancelAndClear(ctx);
  });

  pi.on("before_agent_start", (event, ctx) => {
    if (event.messageType !== "user" || !event.prompt.trim() || greeting.test(event.prompt.trim())) {
      return;
    }
    state.userTurns++;
    // `>=` because a resumed or compacted branch can already be past the threshold.
    if (config.renameAfterTurns > 0 && !state.renamedAfterTurns && state.userTurns >= config.renameAfterTurns) {
      state.prompted = true;
      state.renamedAfterTurns = true;
      const currentName = pi.getSessionName();
      if (currentName && currentName !== state.lastGeneratedName) {
        return;
      }
      const input = buildNamingInput(
        ctx.sessionManager.buildSessionProjection().entries,
        config.maxInputChars,
        event.prompt,
      );
      if (input) {
        nameSession(
          input.text,
          config.mode === "heuristic" ? event.prompt : input.fallbackText,
          ctx,
          "auto-rename",
        ).catch(() => {});
      }
      return;
    }
    if (!state.prompted) {
      state.prompted = true;
      if (pi.getSessionName()) {
        return;
      }
      // The turn does not wait for the title. Errors of a session that ended meanwhile are of no use.
      const trimmed = event.prompt.trim();
      nameSession(trimmed.slice(0, config.maxInputChars), trimmed, ctx, "initial").catch(() => {});
    }
  });

  pi.registerCommand("auto-name", {
    description: "Name the session from its recent context (/auto-name [instructions])",
    handler: async (args, ctx) => {
      const input = buildNamingInput(ctx.sessionManager.buildSessionProjection().entries, config.maxInputChars);
      if (!input) {
        ctx.ui.notify("pi-session-name: this branch has no user message to name the session from", "warning");
        return;
      }
      const instructions = args.trim() || undefined;
      if (instructions && config.mode === "heuristic") {
        ctx.ui.notify("Heuristic naming cannot follow instructions. Use /name to set a title.", "warning");
        return;
      }
      await nameSession(input.text, input.fallbackText, ctx, "manual", instructions);
    },
  });
}
