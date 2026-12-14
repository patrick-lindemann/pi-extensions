import type { ExtensionAPI, SessionMessageEntry } from "@earendil-works/pi-coding-agent";
import { type Config, defaultConfig, loadConfig } from "./config.ts";

const rewindCommand = "abort-edit-rewind";

type UserMessage = Extract<SessionMessageEntry["message"], { role: "user" }>;

export function registerExtension(pi: ExtensionAPI, configPath?: string): void {
  let config: Config = { ...defaultConfig };
  let turn: { message?: UserMessage; errored?: boolean } | undefined;
  let pending: { entryId: string; leafId: string | null } | undefined;

  pi.on("session_start", (_event, ctx) => {
    const loaded = loadConfig(configPath);
    config = loaded.config;
    for (const warning of loaded.warnings) {
      ctx.ui.notify(`pi-abort-edit: ${warning}`, "warning");
    }
  });

  pi.on("before_agent_start", (event, ctx) => {
    turn = undefined;
    if (ctx.mode === "tui" && event.messageType === "user" && event.prompt.trim() && !event.images?.length) {
      turn = {};
    }
  });

  pi.on("message_update", (event) => {
    if (
      !config.allowAfterPartialText &&
      event.assistantMessageEvent.type === "text_delta" &&
      event.assistantMessageEvent.delta.trim()
    ) {
      turn = undefined;
    }
  });

  pi.on("message_end", ({ message }) => {
    if (!turn) {
      return;
    }
    if (message.role === "user") {
      // A delivered steering or follow-up message makes the run unsafe to rewind as one prompt.
      if (turn.message) {
        turn = undefined;
      } else {
        turn.message = message;
      }
    } else if (message.role === "assistant") {
      const hasDisallowedContent = message.content.some(
        (part) =>
          part.type === "toolCall" || (!config.allowAfterPartialText && part.type === "text" && part.text.trim()),
      );
      if ((message.stopReason !== "aborted" && message.stopReason !== "error") || hasDisallowedContent) {
        turn = undefined;
      } else if (message.stopReason === "error") {
        turn.errored = true;
      }
    }
  });

  pi.on("tool_execution_start", () => {
    turn = undefined;
  });

  pi.on("agent_settled", ({ aborted }, ctx) => {
    const settled = turn;
    turn = undefined;
    const shouldRewind = aborted || (config.rewindOnError && settled?.errored === true);
    if (!shouldRewind || !settled?.message || ctx.ui.getEditorText()) {
      return;
    }

    const entry = ctx.sessionManager
      .getBranch()
      .findLast((entry) => entry.type === "message" && entry.message === settled.message);
    if (!entry) {
      return;
    }
    pending = { entryId: entry.id, leafId: ctx.sessionManager.getLeafId() };
    // Pi defers this command until settlement handlers have finished. Only commands can navigate the tree.
    pi.sendUserMessage(`/${rewindCommand}`, { expandPromptTemplates: true });
  });

  pi.registerCommand(rewindCommand, {
    description: "Finish rewinding an interrupted prompt",
    handler: async (_args, ctx) => {
      const target = pending;
      pending = undefined;
      if (!target || !ctx.isIdle() || ctx.ui.getEditorText() || ctx.sessionManager.getLeafId() !== target.leafId) {
        return;
      }
      const result = await ctx.navigateTree(target.entryId, { summarize: false });
      if (!result.cancelled) {
        // Pi replaces consecutive info messages. Clear its tree navigation notice before the next render.
        ctx.ui.notify("", "info");
        // Without an entry on the new branch, Pi resumes at the last saved entry on the abandoned branch.
        pi.appendEntry(rewindCommand);
      }
    },
  });
}
