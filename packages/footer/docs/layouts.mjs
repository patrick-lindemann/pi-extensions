import { readFileSync } from "node:fs";
import { theme } from "../../../scripts/demos/theme.mjs";
import { parseConfig } from "../src/config.ts";
import { renderLayout } from "../src/layout.ts";

const model = { provider: "openai-codex", id: "gpt-6.1-terra", contextWindow: 272000, reasoning: true };
const message = {
  role: "assistant",
  provider: model.provider,
  model: model.id,
  thinkingLevel: "high",
  usage: { input: 4000, output: 623, cacheRead: 12000, cacheWrite: 0, cost: { total: 0.084 } },
};
const state = {
  ctx: {
    model,
    modelRegistry: { find: () => model, isUsingOAuth: () => false },
    sessionManager: {
      getCwd: () => "/work/shop",
      getSessionName: () => "Fix duplicate receipts",
      getEntries: () => [{ type: "message", message }],
      buildSessionProjection: () => ({ messages: [message] }),
    },
    getContextUsage: () => ({ contextWindow: 272000, percent: 14 }),
  },
  thinkingLevel: "high",
  footerData: { getGitBranch: () => "retry-fix", getAvailableProviderCount: () => 2 },
  isAutoCompact: () => true,
};
const layouts = {};
for (const name of ["compact", "limits", "session", "cost", "routing"]) {
  const { config, warnings } = parseConfig(JSON.parse(readFileSync(`examples/${name}.json`, "utf8")));
  if (warnings.length) {
    throw Error(warnings.join("\n"));
  }
  if (name === "routing") {
    state.ctx.model = { provider: "alias", api: "pi-virtual", id: "strong", reasoning: true };
  }
  const statuses = new Map();
  if (name === "limits") {
    statuses.set("pi-usage.quota", "38%/5h ↺2h23m 61%/W ↺3d5h");
  }
  layouts[name] = renderLayout(config, state, statuses, theme, 72);
}
console.log(JSON.stringify(layouts));
