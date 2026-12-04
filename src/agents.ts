import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { getAgentDir, parseFrontmatter } from "@earendil-works/pi-coding-agent";

export type AgentTiers = Map<string, { tier?: string; model?: string }>;

/**
 * Reads `tier:` and `model:` from the agent files that pi-subagents loads from directories:
 * the global `agents/` folder, then `<cwd>/.agents/agents/`, then `<cwd>/.pi/agents/`. A later
 * folder overrides an earlier one. The key is the frontmatter `name:`, else the file name.
 * Agents from pi packages are not read.
 */
export function loadAgentTiers(cwd: string, agentDir = getAgentDir()): AgentTiers {
  const agents: AgentTiers = new Map();
  for (const dir of [join(agentDir, "agents"), join(cwd, ".agents", "agents"), join(cwd, ".pi", "agents")]) {
    let files: string[];
    try {
      files = readdirSync(dir).filter((file) => file.endsWith(".md"));
    } catch {
      continue;
    }
    for (const file of files) {
      let frontmatter: Record<string, unknown>;
      try {
        frontmatter = parseFrontmatter<Record<string, unknown>>(readFileSync(join(dir, file), "utf8")).frontmatter;
      } catch {
        continue;
      }
      const name = typeof frontmatter.name === "string" ? frontmatter.name.trim() : basename(file, ".md");
      agents.set(name, {
        tier: typeof frontmatter.tier === "string" ? frontmatter.tier : undefined,
        model: typeof frontmatter.model === "string" ? frontmatter.model : undefined,
      });
    }
  }
  return agents;
}
