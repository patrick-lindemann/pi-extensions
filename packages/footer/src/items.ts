import { basename, isAbsolute, relative, resolve, sep } from "node:path";
import type {
  ContextUsage,
  ExtensionContext,
  ReadonlyFooterDataProvider,
  SessionEntry,
  Theme,
} from "@earendil-works/pi-coding-agent";
import type { ContextColors, ItemStyle } from "./config.ts";

/** How `cwd` shows the working directory. */
export type CwdStyle = "home" | "full" | "name";

/** What the footer reads from pi on every render. */
export interface FooterState {
  ctx: Pick<ExtensionContext, "model" | "modelRegistry" | "sessionManager" | "getContextUsage">;
  footerData: Pick<ReadonlyFooterDataProvider, "getGitBranch" | "getAvailableProviderCount">;
  thinkingLevel: string;
  autoCompact: boolean;
}

/** The bare value of an item, before its format and color. */
export interface ItemValue {
  text: string;
  /** A color the value needs in this state, such as `error` for a full context. It wins over the configured color. */
  color?: string;
}

/** The session values that several items share, read once per render. */
export interface SessionStats {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
  latestCacheHitRate: number | undefined;
  context: ContextUsage | undefined;
}

/** What an item reads its value from. */
export interface ItemInput {
  state: FooterState;
  stats: SessionStats;
  theme: Pick<Theme, "bold">;
  /** The style of the item, merged over its built-in style. */
  style: ItemStyle;
  /** Colors by context share, or `false` when the context value takes the color of its item. */
  contextColors: ContextColors | false;
}

type Usage = { input: number; output: number; cacheRead: number; cacheWrite: number; cost: { total: number } };

const tokens =
  (key: "input" | "output" | "cacheRead" | "cacheWrite") =>
  ({ stats }: ItemInput): ItemValue | undefined =>
    _text(stats[key] ? formatTokens(stats[key]) : undefined);

/** Reads each built-in item with the same rules as pi's footer. Undefined means pi would not show the item. */
export const itemReaders = {
  cwd: ({ state, style }: ItemInput) => _text(formatCwd(state.ctx.sessionManager.getCwd(), style.style ?? "home")),
  branch: ({ state }: ItemInput) => _text(state.footerData.getGitBranch() ?? undefined),
  sessionName: ({ state }: ItemInput) => _text(state.ctx.sessionManager.getSessionName()),
  input: tokens("input"),
  output: tokens("output"),
  cacheRead: tokens("cacheRead"),
  cacheWrite: tokens("cacheWrite"),
  cacheHit: ({ stats, style }: ItemInput) =>
    _text(
      (stats.cacheRead > 0 || stats.cacheWrite > 0) && stats.latestCacheHitRate !== undefined
        ? stats.latestCacheHitRate.toFixed(style.decimals ?? 1)
        : undefined,
    ),
  cost: ({ state, stats, style }: ItemInput) =>
    _text(stats.cost || _isSubscription(state) ? stats.cost.toFixed(style.decimals ?? 3) : undefined),
  subscription: ({ state }: ItemInput) => _text(_isSubscription(state) ? "sub" : undefined),
  context: ({ state, stats, style, contextColors }: ItemInput): ItemValue => {
    const window = formatTokens(stats.context?.contextWindow ?? state.ctx.model?.contextWindow ?? 0);
    // Pi shows `?` only for an explicitly unknown percentage (null). Without any context usage it shows 0.0%.
    const percent = stats.context?.percent !== null ? (stats.context?.percent ?? 0).toFixed(style.decimals ?? 1) : "?";
    return { text: `${percent === "?" ? "?" : `${percent}%`}/${window}`, color: _contextColor(stats, contextColors) };
  },
  // Pi colors the marker together with the context value.
  auto: ({ state, stats, contextColors }: ItemInput): ItemValue | undefined =>
    state.autoCompact ? { text: "auto", color: _contextColor(stats, contextColors) } : undefined,
  experimental: ({ theme }: ItemInput) => _text(process.env.PI_EXPERIMENTAL === "1" ? theme.bold("xp") : undefined),
  provider: ({ state, style }: ItemInput) =>
    _text(
      state.ctx.model && (style.alwaysShow || state.footerData.getAvailableProviderCount() > 1)
        ? state.ctx.model.provider
        : undefined,
    ),
  model: ({ state }: ItemInput) => _text(state.ctx.model?.id || "no-model"),
  thinking: ({ state }: ItemInput) =>
    _text(
      state.ctx.model?.reasoning ? (state.thinkingLevel === "off" ? "thinking off" : state.thinkingLevel) : undefined,
    ),
  route: ({ state }: ItemInput) => _text(_readRoute(state)),
} satisfies Record<string, (input: ItemInput) => ItemValue | undefined>;

export type BuiltinItem = keyof typeof itemReaders;

/**
 * Reads the session values that the stats items share.
 * @param state The session and model to read.
 * @returns Usage totals over all entries of the session file, the cache hit rate of the latest response, and the
 *   context usage.
 */
export function readStats(state: FooterState): SessionStats {
  const stats: SessionStats = {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    cost: 0,
    latestCacheHitRate: undefined,
    context: state.ctx.getContextUsage(),
  };
  const add = (usage: Usage) => {
    stats.input += usage.input;
    stats.output += usage.output;
    stats.cacheRead += usage.cacheRead;
    stats.cacheWrite += usage.cacheWrite;
    stats.cost += usage.cost.total;
  };
  // Like pi, the totals cover every branch of the session file.
  for (const entry of state.ctx.sessionManager.getEntries()) {
    if (entry.type === "usage") {
      add(entry.usage);
    } else if (entry.type === "message" && entry.message.role === "assistant") {
      const usage = entry.message.usage;
      add(usage);
      const prompt = usage.input + usage.cacheRead + usage.cacheWrite;
      stats.latestCacheHitRate = prompt > 0 ? (usage.cacheRead / prompt) * 100 : undefined;
    } else if (entry.type === "message" && entry.message.role === "toolResult" && entry.message.usage) {
      add(entry.message.usage);
    } else if ((entry.type === "branch_summary" || entry.type === "compaction") && entry.usage) {
      add(entry.usage);
    }
  }
  return stats;
}

/**
 * Formats a token count like pi's footer.
 * @param count Number of tokens.
 * @returns For example `950`, `1.2k`, `34k`, `1.2M` or `34M`.
 */
function formatTokens(count: number): string {
  if (count < 1_000) {
    return count.toString();
  }
  if (count < 10_000) {
    return `${(count / 1_000).toFixed(1)}k`;
  }
  if (count < 1_000_000) {
    return `${Math.round(count / 1_000)}k`;
  }
  if (count < 10_000_000) {
    return `${(count / 1_000_000).toFixed(1)}M`;
  }
  return `${Math.round(count / 1_000_000)}M`;
}

/**
 * Formats the working directory.
 * @param cwd The working directory.
 * @param style `home` shortens the home directory to `~` like pi, `full` keeps the path, `name` keeps the last folder.
 * @returns The formatted directory.
 */
function formatCwd(cwd: string, style: CwdStyle): string {
  if (style === "full") {
    return cwd;
  }
  if (style === "name") {
    return basename(cwd) || cwd;
  }
  const home = process.env.HOME || process.env.USERPROFILE;
  if (!home) {
    return cwd;
  }
  const fromHome = relative(resolve(home), resolve(cwd));
  const inside = fromHome === "" || (fromHome !== ".." && !fromHome.startsWith(`..${sep}`) && !isAbsolute(fromHome));
  if (!inside) {
    return cwd;
  }
  return fromHome === "" ? "~" : `~${sep}${fromHome}`;
}

function _text(value: string | undefined): ItemValue | undefined {
  return value ? { text: value } : undefined;
}

function _contextColor(stats: SessionStats, colors: ContextColors | false): string | undefined {
  if (!colors) {
    return undefined;
  }
  const percent = stats.context?.percent ?? 0;
  if (percent > colors.critical.at) {
    return colors.critical.color;
  }
  return percent > colors.warning.at ? colors.warning.color : colors.normal;
}

function _isSubscription(state: FooterState): boolean {
  const model = state.ctx.model;
  if (!model) {
    return false;
  }
  // Kimi Coding is subscription-backed despite using API-key authentication.
  return (
    model.provider === "kimi-coding" ||
    (state.ctx.modelRegistry.isUsingOAuth(model) &&
      state.ctx.modelRegistry.getProvider(model.provider)?.auth.oauth?.isSubscription === true)
  );
}

/** Under a virtual model, pi shows the physical model of the latest successful response on the current branch. */
function _readRoute(state: FooterState): string | undefined {
  if (state.ctx.model?.api !== "pi-virtual") {
    return undefined;
  }
  const branch: SessionEntry[] = state.ctx.sessionManager.getBranch();
  for (let index = branch.length - 1; index >= 0; index--) {
    const entry = branch[index];
    if (entry?.type !== "message" || entry.message.role !== "assistant") {
      continue;
    }
    const message = entry.message;
    if (message.stopReason === "error" || message.stopReason === "aborted") {
      continue;
    }
    // Pi shows no route when the response names a model that is not a physical model of the catalog.
    const model = state.ctx.modelRegistry.find(message.provider, message.model);
    if (!model || model.api === "pi-virtual") {
      return undefined;
    }
    return message.thinkingLevel ? `${model.id} • ${message.thinkingLevel}` : model.id;
  }
  return undefined;
}
