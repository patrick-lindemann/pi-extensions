import type { Message } from "@earendil-works/pi-ai";
import {
  type ContextEditEntry,
  convertToLlm,
  type ProjectedSessionEntry,
  type SessionEntry,
} from "@earendil-works/pi-coding-agent";
import type { ContextConfig } from "./config.ts";

const RECENT_MESSAGE_WINDOW = 30;
const MIN_ASSISTANT_WORDS = 30;
const INITIAL_TASK_EDGE_CHARS = 4000;
const TOOL_RESULT_EDGE_CHARS = 2000;

export type RecapContext = {
  messages: Message[];
  broaderContext?: string;
};

function extractText(content: Message["content"]): string {
  if (typeof content === "string") {
    return content;
  }
  return content
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("\n");
}

function findInitialTask(entries: SessionEntry[]): string | undefined {
  const edits = new Map<string, ContextEditEntry["replacement"]>();
  for (const entry of entries) {
    if (entry.type === "context_edit") {
      edits.set(entry.targetId, entry.replacement);
    }
  }
  for (const entry of entries) {
    if (entry.type !== "message" || entry.message.role !== "user") {
      continue;
    }
    const replacement = edits.get(entry.id);
    if (replacement === null) {
      continue;
    }
    const initialTask = extractText((replacement?.content ?? entry.message.content) as Message["content"]).trim();
    if (initialTask) {
      return initialTask;
    }
  }
  return undefined;
}

function truncateMiddle(text: string, edge: number, marker: string): string {
  if (text.length <= edge * 2) {
    return text;
  }
  return `${text.slice(0, edge)}\n… [${marker}] …\n${text.slice(-edge)}`;
}

function prepareMessage(message: Message): Message {
  // The usage of the last assistant message describes the session's whole context, and Pi sizes the
  // request from it. Past the recap model's context window that would leave room for one token.
  if (message.role === "assistant") {
    return {
      ...message,
      usage: { ...message.usage, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 },
    };
  }
  if (message.role !== "toolResult") {
    return message;
  }
  return {
    ...message,
    content: message.content.map((block) =>
      block.type === "text"
        ? { ...block, text: truncateMiddle(block.text, TOOL_RESULT_EDGE_CHARS, "tool result truncated for recap") }
        : block,
    ),
  };
}

/**
 * Selects the conversation that a recap summarizes.
 *
 * The result holds the last `recentMessages` (default 30) of the projected context, without `system`
 * messages, which carry Pi's system prompt and tools. A window that starts with an assistant message
 * gets a leading "(Earlier conversation omitted.)" user message. Tool results longer than 4000
 * characters keep their first and last 2000. Assistant usage is zeroed. `broaderContext` holds the
 * first user request of the branch after context edits (when enabled and outside the window), and
 * the latest active compaction or branch summary (when enabled).
 *
 * @param entries The entries of `sessionManager.buildSessionProjection()`.
 * @param branch The entries of `sessionManager.getBranch()`.
 * @param options Optional window size and broader-context flags.
 */
export function buildRecapContext(
  entries: ProjectedSessionEntry[],
  branch: SessionEntry[],
  options: Partial<ContextConfig> = {},
): RecapContext {
  const recentWindow = options.recentMessages ?? RECENT_MESSAGE_WINDOW;
  const includeInitialTask = options.includeInitialTask ?? true;
  const includeSummary = options.includeSummary ?? true;

  let summary: string | undefined;
  if (includeSummary) {
    for (const { sourceEntry, messages } of entries) {
      if ((sourceEntry.type === "compaction" || sourceEntry.type === "branch_summary") && messages.length > 0) {
        summary = sourceEntry.summary.trim() || summary;
      }
    }
  }
  const initialTask = includeInitialTask ? findInitialTask(branch) : undefined;

  // Pi stores its system prompt and tools as system messages. The recap needs only the conversation.
  const messages = convertToLlm(
    entries
      .filter(({ sourceEntry }) => sourceEntry.type !== "compaction" && sourceEntry.type !== "branch_summary")
      .flatMap((entry) => entry.messages),
  )
    .filter((message) => message.role !== "system")
    .map(prepareMessage);
  let start = Math.max(0, messages.length - recentWindow);
  while (start > 0 && messages[start].role === "toolResult") {
    start--;
  }
  let recent = messages.slice(start);
  if (recent[0]?.role === "assistant") {
    recent = [{ role: "user", content: "(Earlier conversation omitted.)", timestamp: recent[0].timestamp }, ...recent];
  }

  const broader: string[] = [];
  const initialTaskInRecent = recent.some(
    (message) => message.role === "user" && extractText(message.content).trim() === initialTask,
  );
  if (initialTask && !initialTaskInRecent) {
    const framed = truncateMiddle(initialTask, INITIAL_TASK_EDGE_CHARS, "middle of initial request omitted for recap");
    broader.push(`Initial user request:\n${framed}`);
  }
  if (summary) {
    broader.push(`Session summary:\n${summary}`);
  }
  return { messages: recent, broaderContext: broader.length > 0 ? broader.join("\n\n") : undefined };
}

/**
 * Tells whether the agent did enough since the last user message to make an automatic recap useful:
 * a tool call, or at least `minAssistantWords` (default 30) words of assistant text. Zero disables
 * the threshold.
 */
export function hasMeaningfulActivity(
  entries: ProjectedSessionEntry[],
  minAssistantWords = MIN_ASSISTANT_WORDS,
): boolean {
  if (minAssistantWords <= 0) {
    return true;
  }
  const messages = convertToLlm(entries.flatMap((entry) => entry.messages));
  const lastUser = messages.findLastIndex((message) => message.role === "user");
  let assistantWords = 0;
  for (const message of messages.slice(lastUser + 1)) {
    if (message.role !== "assistant") {
      continue;
    }
    if (message.content.some((block) => block.type === "toolCall")) {
      return true;
    }
    assistantWords += extractText(message.content).split(/\s+/).filter(Boolean).length;
  }
  return assistantWords >= minAssistantWords;
}
