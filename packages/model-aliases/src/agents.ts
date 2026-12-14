import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { getAgentDir, parseFrontmatter } from "@earendil-works/pi-coding-agent";
import { ALIAS_PROVIDER, type Config, type selectPreset } from "./config.ts";

type Agent = { alias?: string; model?: string; enabled: boolean; path: string };

/** The orchestrator session's view of the aliases, shared with subagent sessions of the same process. */
export type Owner = {
  getConfig: () => Config;
  presetInEffect: () => ReturnType<typeof selectPreset>;
};

/**
 * Reads the agent files that pi-subagents loads from directories, with its naming rules: the
 * frontmatter `name:`, else the file name, and no file whose name holds ":". A later folder
 * overrides an earlier one. Project folders are read only in trusted sessions. Agents from Pi
 * packages are not read.
 */
export function loadAgents(cwd: string, trusted: boolean): Map<string, Agent> {
  const agents = new Map<string, Agent>();
  const dirs = trusted
    ? [join(getAgentDir(), "agents"), join(cwd, ".agents", "agents"), join(cwd, ".pi", "agents")]
    : [join(getAgentDir(), "agents")];
  for (const dir of dirs) {
    let files: string[];
    try {
      files = readdirSync(dir).filter((file) => file.endsWith(".md"));
    } catch {
      continue;
    }
    for (const file of files) {
      const path = join(dir, file);
      let frontmatter: Record<string, unknown>;
      try {
        const content = readFileSync(path, "utf8");
        frontmatter = parseFrontmatter<Record<string, unknown>>(content.replace(/^\uFEFF/, "")).frontmatter;
      } catch {
        continue;
      }
      const declared = typeof frontmatter.name === "string" ? frontmatter.name.trim() : "";
      const name = declared || basename(file, ".md");
      if (name.includes(":")) {
        continue;
      }
      agents.set(name, {
        alias: typeof frontmatter.alias === "string" ? frontmatter.alias : undefined,
        model: typeof frontmatter.model === "string" ? frontmatter.model : undefined,
        enabled: frontmatter.enabled !== false,
        path,
      });
    }
  }
  return agents;
}

/** Finds an enabled agent by exact name, else by a case-insensitive name that matches one agent only. */
export function findAgent(agents: Map<string, Agent>, type: string): Agent | undefined {
  const matches = [...agents].filter(([name]) => name.toLowerCase() === type.toLowerCase());
  const agent = agents.get(type) ?? (matches.length === 1 ? matches[0][1] : undefined);
  return agent?.enabled ? agent : undefined;
}

export function agentAlias(agent: Agent | undefined, config: Config): string | undefined {
  return agent?.alias !== undefined && config.aliases.includes(agent.alias) ? agent.alias : config.defaultAlias;
}

/**
 * Sets `model` on an `Agent` tool call that names none: `alias/<alias>` from the agent file's `alias:`,
 * else `alias/<defaultAlias>`. Leaves the call alone when no preset is in effect or when the agent
 * file sets `model:`, which pi-subagents ranks above the call.
 */
export function applyDefaultAlias(
  input: { subagent_type?: string; model?: string },
  owner: Owner | undefined,
  cwd: string,
  trusted: boolean,
): void {
  if (input.model?.trim() || owner?.presetInEffect() === undefined) {
    return;
  }
  const config = owner.getConfig();
  const agent = findAgent(loadAgents(cwd, trusted), input.subagent_type?.trim() ?? "");
  if (agent?.model !== undefined) {
    return;
  }
  const alias = agentAlias(agent, config);
  if (alias !== undefined) {
    input.model = `${ALIAS_PROVIDER}/${alias}`;
  }
}
