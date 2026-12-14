import { basename, isAbsolute, relative, resolve, sep } from "node:path";
import type {
  ContextUsage,
  ExtensionContext,
  ReadonlyFooterDataProvider,
  Theme,
} from "@earendil-works/pi-coding-agent";
import type { ContextColors, ItemStyle } from "./config.ts";

/** Built-in items that read cumulative session usage totals. */
export const usageItems = new Set(["input", "output", "cacheRead", "cacheWrite", "cacheHit", "cost"]);

interface UsageStats {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
  latestCacheHitRate: number | undefined;
}

/** The latest successful assistant response in active context. */
interface RouteResponse {
  provider: string;
  model: string;
  thinkingLevel?: string;
}

interface SessionCache {
  sessionId: string;
  leafId: string | null;
  entryCount: number;
  usage?: UsageStats;
  context?: { model: FooterState["ctx"]["model"]; value: ContextUsage | undefined };
  route?: RouteResponse | null;
}

const sessionCaches = new WeakMap<object, SessionCache>();

/** Returns the cache for the current session revision, or undefined when the manager cannot report entry count. */
function _readSessionCache(state: FooterState): SessionCache | undefined {
  // `getEntryCount` exists at runtime but is missing from the type of `ReadonlySessionManager`.
  const manager = state.ctx.sessionManager as FooterState["ctx"]["sessionManager"] & { getEntryCount?: () => number };
  if (typeof manager.getEntryCount !== "function") {
    return undefined;
  }
  const sessionId = manager.getSessionId();
  const leafId = manager.getLeafId();
  const entryCount = manager.getEntryCount();
  const existing = sessionCaches.get(manager);
  if (
    existing &&
    existing.sessionId === sessionId &&
    existing.leafId === leafId &&
    existing.entryCount === entryCount
  ) {
    return existing;
  }
  const fresh: SessionCache = { sessionId, leafId, entryCount };
  sessionCaches.set(manager, fresh);
  return fresh;
}

/** How `cwd` shows the working directory. */
export type CwdStyle = "home" | "full" | "name";

/** What the footer reads from pi on every render. */
export interface FooterState {
  ctx: Pick<ExtensionContext, "model" | "modelRegistry" | "sessionManager" | "getContextUsage">;
  footerData: Pick<ReadonlyFooterDataProvider, "getGitBranch" | "getAvailableProviderCount">;
  thinkingLevel: string;
  /** Reads the setting on demand, because settings can change between renders without an event. */
  isAutoCompact: () => boolean;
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
  cwd: ({ state, style }: ItemInput) =>
    _text(
      formatCwd(
        state.ctx.sessionManager.getCwd(),
        style.style === "full" || style.style === "name" ? style.style : "home",
      ),
    ),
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
    const size = stats.context?.contextWindow ?? state.ctx.model?.contextWindow ?? 0;
    const window = formatTokens(size);
    const color = _contextColor(stats, contextColors);
    const tokens = stats.context?.tokens;
    if (style.style === "tokens") {
      return { text: `${tokens == null ? "?" : formatTokens(tokens)}/${window}`, color };
    }
    if (style.style === "remaining") {
      return { text: `${tokens == null || !size ? "?" : formatTokens(Math.max(0, size - tokens))} left`, color };
    }
    // Pi shows `?` only for an explicitly unknown percentage (null). Without any context usage it shows 0.0%.
    const percent = stats.context?.percent !== null ? (stats.context?.percent ?? 0).toFixed(style.decimals ?? 1) : "?";
    const share = percent === "?" ? "?" : `${percent}%`;
    return { text: style.style === "compact" ? share : `${share}/${window}`, color };
  },
  // Pi colors the marker together with the context value.
  auto: ({ state, stats, contextColors }: ItemInput): ItemValue | undefined =>
    state.isAutoCompact() ? { text: "auto", color: _contextColor(stats, contextColors) } : undefined,
  experimental: ({ theme }: ItemInput) => _text(process.env.PI_EXPERIMENTAL === "1" ? theme.bold("xp") : undefined),
  provider: ({ state, style }: ItemInput) =>
    _text(
      state.ctx.model && (style.alwaysShow || state.footerData.getAvailableProviderCount() > 1)
        ? state.ctx.model.provider
        : undefined,
    ),
  model: ({ state, style }: ItemInput) => {
    const model = state.ctx.model;
    const name = style.style === "name" ? model?.name?.replace(/\p{Cc}/gu, "").trim() : undefined;
    return _text(name || model?.id || "no-model");
  },
  thinking: ({ state }: ItemInput) =>
    _text(
      state.ctx.model?.reasoning ? (state.thinkingLevel === "off" ? "thinking off" : state.thinkingLevel) : undefined,
    ),
  route: ({ state }: ItemInput) => _text(_readRoute(state)),
} satisfies Record<string, (input: ItemInput) => ItemValue | undefined>;

export type BuiltinItem = keyof typeof itemReaders;

/**
 * Reads the session values that the stats items share, skipping unused work and caching per session revision.
 * @param state The session and model to read.
 * @param options Which groups of stats the layout actually renders. Defaults to reading both.
 * @returns Usage totals over all entries of the session file, the cache hit rate of the latest response, and the
 *   context usage.
 */
export function readStats(state: FooterState, options: { usage?: boolean; context?: boolean } = {}): SessionStats {
  const needUsage = options.usage ?? true;
  const needContext = options.context ?? true;
  const cache = needUsage || needContext ? _readSessionCache(state) : undefined;
  let usageStats: UsageStats;
  if (!needUsage) {
    usageStats = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, latestCacheHitRate: undefined };
  } else if (cache) {
    cache.usage ??= _sumUsage(state);
    usageStats = cache.usage;
  } else {
    usageStats = _sumUsage(state);
  }
  let context: ContextUsage | undefined;
  if (needContext) {
    // Under a virtual model, `getContextUsage` reads Pi's routed physical model, which can change
    // after a catalog refresh without adding a session entry.
    if (!cache || state.ctx.model?.api === "pi-virtual") {
      context = state.ctx.getContextUsage();
    } else {
      if (!cache.context || cache.context.model !== state.ctx.model) {
        cache.context = { model: state.ctx.model, value: state.ctx.getContextUsage() };
      }
      context = cache.context.value;
    }
  }
  return { ...usageStats, context };
}

function _sumUsage(state: FooterState): UsageStats {
  const stats: UsageStats = {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    cost: 0,
    latestCacheHitRate: undefined,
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

/** Under a virtual model, pi shows the physical model of the latest successful response in active context. */
function _readRoute(state: FooterState): string | undefined {
  if (state.ctx.model?.api !== "pi-virtual") {
    return undefined;
  }
  const cache = _readSessionCache(state);
  let response: RouteResponse | null;
  if (cache) {
    if (cache.route === undefined) {
      cache.route = _findRouteResponse(state) ?? null;
    }
    response = cache.route;
  } else {
    response = _findRouteResponse(state) ?? null;
  }
  if (!response) {
    return undefined;
  }
  // The catalog lookup is not cached, because a provider refresh changes it without a new session entry.
  // Pi shows no route when the response names a model that is not a physical model of the catalog.
  const model = state.ctx.modelRegistry.find(response.provider, response.model);
  if (!model || model.api === "pi-virtual") {
    return undefined;
  }
  return response.thinkingLevel ? `${model.id} • ${response.thinkingLevel}` : model.id;
}

function _findRouteResponse(state: FooterState): RouteResponse | undefined {
  let response: RouteResponse | undefined;
  const messages = state.ctx.sessionManager.buildSessionProjection().messages;
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message?.role !== "assistant" || message.stopReason === "error" || message.stopReason === "aborted") {
      continue;
    }
    response = { provider: message.provider, model: message.model, thinkingLevel: message.thinkingLevel };
    break;
  }
  return response;
}
