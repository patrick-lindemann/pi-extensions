import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { defaultColors, isEnabled, loadConfig, resolveDisplay, type UsageConfig } from "./config/config.ts";
import { createPanel, filterGroups, type PanelEntry, renderPlain } from "./panel.ts";
import { type ProviderContext, type ResolvedProvider, resolveProvider } from "./providers/index.ts";
import { formatSpeed, SpeedTracker } from "./speed.ts";
import { applyColor, formatQuota, formatReset } from "./status.ts";
import { readRecord, readString, type Snapshot } from "./usage.ts";

/**
 * Keys of the extension's entries in Pi's shared status line. They are public: footer extensions place the entries by
 * key. The shared prefix keeps both entries next to each other in Pi's alphabetical order, quota first.
 */
export const statusKeys = { quota: "pi-usage.quota", speed: "pi-usage.tps" } as const;

/** Shortest time between two live speed updates, so that the number stays readable while it streams. */
const speedUpdateMs = 250;

/** Pi's API identifier for virtual models such as `pi-model-aliases`. */
const virtualApi = "pi-virtual";

type ModelLike = NonNullable<ExtensionContext["model"]>;

/** A provider that `/usage` can show, with the model whose credentials it reads. */
interface Target {
  ctx: ProviderContext;
  resolved: ResolvedProvider;
}

/**
 * Orders the `/usage` tabs.
 * @param targets The providers in model registry order, with the active one first if there is one.
 * @param order Pi provider IDs or family IDs from `providerOrder`.
 * @param pinFirst Whether the first target is the provider of the active model, which stays first.
 * @returns The listed providers in list order, then the others in their order.
 */
export function orderTargets<T extends { ctx: Pick<ProviderContext, "model">; resolved: ResolvedProvider }>(
  targets: readonly T[],
  order: readonly string[],
  pinFirst: boolean,
): T[] {
  const rank = (target: T) => {
    const exactId = target.ctx.model?.provider ?? target.resolved.cacheKey;
    const exactIndex = order.indexOf(exactId);
    if (exactIndex >= 0) {
      return exactIndex;
    }
    const familyIndex = order.indexOf(target.resolved.provider.id);
    return familyIndex >= 0 ? familyIndex : order.length;
  };
  // Array.prototype.sort is stable, so unlisted providers keep their registry order.
  const sort = (list: readonly T[]) => [...list].sort((a, b) => rank(a) - rank(b));
  return pinFirst ? [...targets.slice(0, 1), ...sort(targets.slice(1))] : sort(targets);
}

/**
 * Reads the first line of an error, so that the panel stays one line per error. Process errors add their output below.
 * @param error The rejection reason.
 * @returns The first non-empty line of the message.
 */
function _readMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return (
    message
      .split(/\r?\n/u)
      .find((line) => line.trim())
      ?.trim() ?? "Unknown error"
  );
}

function _isVirtualModel(model: ExtensionContext["model"]): boolean {
  return model !== undefined && "api" in model && model.api === virtualApi;
}

function _modelKey(model: ExtensionContext["model"]): string | undefined {
  return model ? `${model.provider}/${model.id}` : undefined;
}

function _findPhysicalModel(
  modelRegistry: ExtensionContext["modelRegistry"],
  provider: string,
  modelId: string | undefined,
): ModelLike | undefined {
  if (modelId && typeof modelRegistry.find === "function") {
    const exact = modelRegistry.find(provider, modelId);
    if (exact && !_isVirtualModel(exact)) {
      return exact;
    }
  }
  if (typeof modelRegistry.getAvailable === "function") {
    return modelRegistry.getAvailable().find((item) => item.provider === provider && !_isVirtualModel(item));
  }
  return undefined;
}

/**
 * Traces the last confirmed physical model for a virtual model on the current session branch.
 * Stops at the last `model_change` entry so a prior model's provider is never inherited before a response arrives.
 */
function _readBranchPhysicalModel(ctx: ExtensionContext): ModelLike | undefined {
  const branch = ctx.sessionManager?.getBranch?.();
  if (!Array.isArray(branch)) {
    return undefined;
  }
  for (let index = branch.length - 1; index >= 0; index--) {
    const entry = readRecord(branch[index]);
    if (!entry) {
      continue;
    }
    if (entry.type === "model_change") {
      return undefined;
    }
    if (entry.type !== "message") {
      continue;
    }
    const message = readRecord(entry.message);
    const provider = _readConfirmedProvider(message);
    if (provider) {
      return _findPhysicalModel(ctx.modelRegistry, provider.provider, provider.model);
    }
  }
  return undefined;
}

function _readConfirmedProvider(
  message: Record<string, unknown> | undefined,
): { provider: string; model?: string } | undefined {
  if (message?.role !== "assistant") {
    return undefined;
  }
  if (message.api === virtualApi || message.stopReason === "error" || message.stopReason === "aborted") {
    return undefined;
  }
  const provider = readString(message.provider);
  return provider ? { provider, model: readString(message.model) } : undefined;
}

/**
 * Registers the usage display and the `/usage` command with Pi.
 * @param pi Pi's API for session hooks, status text and commands.
 * @returns Nothing. Quota fetching starts when the session starts.
 */
export function registerExtension(pi: ExtensionAPI): void {
  /** Undefined before the first session starts. */
  let config: UsageConfig | undefined;
  /** The session whose status line shows the usage of its active model. Undefined after it shuts down. */
  let statusCtx: ExtensionContext | undefined;
  /** Physical model confirmed by a non-error assistant response for the currently selected virtual model. */
  let tracedVirtual: { aliasKey: string; model: ModelLike } | undefined;
  let lastSpeedUpdate = 0;
  let timer: ReturnType<typeof setInterval> | undefined;
  const snapshots = new Map<string, Snapshot>();
  /** Non-secret account fingerprint of each cached snapshot so account switches never reuse another account's quota. */
  const accountKeys = new Map<string, string>();
  /** Why the last refresh of a provider failed, shown in `/usage` with the last good snapshot. */
  const errors = new Map<string, string>();
  const pending = new Map<string, Promise<void>>();
  const speed = new SpeedTracker();

  /** Resolves a Pi provider ID, or returns undefined when the provider is unsupported or turned off. */
  function _resolve(id: string | undefined): ResolvedProvider | undefined {
    if (!config) {
      return undefined;
    }
    const resolved = resolveProvider(id, config.providers);
    return resolved && id && isEnabled(config, id, resolved.provider.id) ? resolved : undefined;
  }

  /** Returns the physical model for a context, tracing a confirmed virtual-model route when available. */
  function _effectiveModel(ctx: ProviderContext): ExtensionContext["model"] {
    const model = ctx.model;
    if (!_isVirtualModel(model)) {
      return model;
    }
    const aliasKey = _modelKey(model);
    return aliasKey && tracedVirtual?.aliasKey === aliasKey ? tracedVirtual.model : undefined;
  }

  function _effectiveContext(ctx: ProviderContext): ProviderContext {
    const model = _effectiveModel(ctx);
    return model === ctx.model ? ctx : { model, modelRegistry: ctx.modelRegistry };
  }

  // UI notifications appear in the terminal conversation without entering the session or model context.
  function _notifyCrossings({ cacheKey, provider }: ResolvedProvider, previous: Snapshot, next: Snapshot): void {
    if (!config || !statusCtx?.hasUI || _effectiveModel(statusCtx)?.provider !== cacheKey) {
      return;
    }
    const display = resolveDisplay(config, cacheKey, provider.id);
    if (!display.notify) {
      return;
    }
    const { warning, critical } = display.colors || defaultColors;
    const notices: string[] = [];
    for (const window of next.windows) {
      if (!window.id) {
        continue;
      }
      const before = previous.windows.find((w) => w.id === window.id && w.group === window.group);
      if (!before) {
        continue;
      }
      const percent = Math.round(window.usedPercent);
      const crossed = (at: number) => Math.round(before.usedPercent) < at && percent >= at;
      if (!crossed(critical.at) && !(display.notify === true && crossed(warning.at))) {
        continue;
      }
      const reset = formatReset(window, display.resetFormat);
      const label = [window.group, window.label]
        .filter(Boolean)
        .join(" · ")
        .replace(/\p{Cc}/gu, "");
      notices.push(
        `${label}: ${percent}% used${reset ? ` (resets ${display.resetFormat === "clock" ? "at" : "in"} ${reset})` : ""}`,
      );
    }
    if (notices.length) {
      statusCtx.ui.notify(`${provider.name} — ${notices.join("; ")}`, "warning");
    }
  }

  /**
   * Fetches the usage of a provider and updates the status. It never rejects.
   * @param force Starts a new fetch even if one is running. The newest fetch wins, and an older one that ends later
   *   is ignored.
   */
  async function _refresh(ctx: ProviderContext, force = false): Promise<void> {
    // A context of an ended session throws on every read, so the refresh stops before it reads one.
    if (!statusCtx) {
      return;
    }
    const targetCtx = _effectiveContext(ctx);
    const resolved = _resolve(targetCtx.model?.provider);
    if (!resolved) {
      return;
    }
    const key = resolved.cacheKey;
    const current = pending.get(key);
    if (current && !force) {
      return current;
    }
    const update: Promise<void> = (async () => {
      const accountKey = await resolved.provider.resolveAccountKey(targetCtx).catch(() => undefined);
      let snapshot: Snapshot | undefined;
      let error: string | undefined;
      try {
        snapshot = await resolved.provider.fetchUsage(targetCtx, resolved.endpoints);
        if (!snapshot) {
          error = "No credentials or no usage data. Check the login of this provider.";
        }
      } catch (reason: unknown) {
        // An endpoint failure must not interrupt the model run or clear the last good result for the same account.
        error = _readMessage(reason);
      }
      return { accountKey, snapshot, error };
    })().then(({ accountKey, snapshot, error }) => {
      // A newer fetch owns the key, so an older one that ends later is ignored.
      if (pending.get(key) === update) {
        pending.delete(key);
        const previousAccount = accountKeys.get(key);
        const accountChanged =
          accountKey === null ||
          (accountKey !== undefined && previousAccount !== undefined && accountKey !== previousAccount);
        if (snapshot) {
          const previous = accountKey === previousAccount ? snapshots.get(key) : undefined;
          snapshots.set(key, snapshot);
          if (accountKey) {
            accountKeys.set(key, accountKey);
          } else {
            accountKeys.delete(key);
          }
          errors.delete(key);
          if (previous) {
            _notifyCrossings(resolved, previous, snapshot);
          }
        } else {
          if (accountChanged) {
            snapshots.delete(key);
            if (accountKey) {
              accountKeys.set(key, accountKey);
            } else {
              accountKeys.delete(key);
            }
          }
          if (error) {
            errors.set(key, error);
          }
        }
      }
      _updateStatus();
    });
    pending.set(key, update);
    return update;
  }

  /** Formats the usage of the active model, or returns undefined when the status entry is off or its provider has none. */
  function _formatActive(ctx: ExtensionContext): string | undefined {
    const id = _effectiveModel(ctx)?.provider;
    const resolved = _resolve(id);
    return resolved && id && config?.display.status
      ? formatQuota(
          snapshots.get(resolved.cacheKey),
          resolved.provider.windows,
          resolveDisplay(config, id, resolved.provider.id),
          ctx.ui.theme,
          errors.has(resolved.cacheKey),
        )
      : undefined;
  }

  /** Shows the usage of the active model, or removes the entry when its provider has none. */
  function _updateStatus(): void {
    if (statusCtx?.hasUI) {
      statusCtx.ui.setStatus(statusKeys.quota, _formatActive(statusCtx));
    }
  }

  /** Shows the measured speed, or removes the entry when it is turned off or not measured yet. */
  function _updateSpeed(): void {
    if (!statusCtx?.hasUI) {
      return;
    }
    const speedDisplay = config?.speed;
    const value = speedDisplay?.enabled ? speed.readSpeed() : undefined;
    statusCtx.ui.setStatus(
      statusKeys.speed,
      value === undefined || !speedDisplay
        ? undefined
        : applyColor(statusCtx.ui.theme, formatSpeed(value, speedDisplay.format), speedDisplay.color, "dim"),
    );
  }

  /** Lists every provider that Pi has models for, one per cache key, with the active one first when pinned. */
  function _listTargets(ctx: ExtensionCommandContext, config: UsageConfig): Target[] {
    const targets = new Map<string, Target>();
    const activeCtx = _effectiveContext(ctx);
    const active = _resolve(activeCtx.model?.provider);
    if (active) {
      targets.set(active.cacheKey, { ctx: activeCtx, resolved: active });
    }
    for (const model of ctx.modelRegistry.getAvailable()) {
      if (_isVirtualModel(model)) {
        continue;
      }
      const resolved = _resolve(model.provider);
      if (resolved && !targets.has(resolved.cacheKey)) {
        targets.set(resolved.cacheKey, { ctx: { model, modelRegistry: ctx.modelRegistry }, resolved });
      }
    }
    return orderTargets(
      [...targets.values()],
      config.providerOrder,
      active !== undefined && config.display.pinActiveProvider,
    );
  }

  function _createEntry(target: Target, config: UsageConfig): PanelEntry {
    const key = target.resolved.cacheKey;
    const providerId = target.ctx.model?.provider ?? target.resolved.provider.id;
    const display = resolveDisplay(config, providerId, target.resolved.provider.id);
    const snapshot = snapshots.get(key);
    return {
      name: target.resolved.provider.name,
      providerId,
      snapshot: snapshot && filterGroups(snapshot, display.groups ?? target.resolved.provider.groups),
      loading: pending.has(key),
      error: errors.get(key),
      display,
    };
  }

  pi.on("session_start", async (_event, ctx) => {
    const loaded = await loadConfig();
    config = loaded.config;
    for (const warning of loaded.warnings) {
      ctx.ui.notify(`pi-usage: ${warning}`, "warning");
    }
    statusCtx = ctx;
    tracedVirtual = undefined;
    if (_isVirtualModel(ctx.model)) {
      const aliasKey = _modelKey(ctx.model);
      const physical = _readBranchPhysicalModel(ctx);
      if (aliasKey && physical) {
        tracedVirtual = { aliasKey, model: physical };
      }
    }
    _updateStatus();
    _updateSpeed();
    // The timer starts before the first fetch, so that a shutdown during the fetch also clears it. Pi waits for this
    // handler, so the fetch runs in the background.
    if (loaded.config.refreshIntervalSeconds > 0) {
      timer = setInterval(() => void _refresh(ctx), loaded.config.refreshIntervalSeconds * 1000);
      timer.unref();
    }
    void _refresh(ctx);
  });
  pi.on("model_select", (_event, ctx) => {
    statusCtx = ctx;
    tracedVirtual = undefined;
    // The cached usage of the new provider shows at once. Pi waits for this handler before it switches the model, so
    // the refresh runs in the background.
    _updateStatus();
    void _refresh(ctx, true);
  });
  pi.on("agent_settled", (_event, ctx) => void _refresh(ctx));
  pi.on("message_update", (event) => {
    if (!config?.speed.enabled || event.message.role !== "assistant" || !speed.update(event.assistantMessageEvent)) {
      return;
    }
    const now = performance.now();
    if (now - lastSpeedUpdate >= speedUpdateMs) {
      lastSpeedUpdate = now;
      _updateSpeed();
    }
  });
  pi.on("message_end", (event) => {
    if (event.message.role !== "assistant") {
      return;
    }
    if (config?.speed.enabled) {
      speed.finish(event.message.usage?.output);
      _updateSpeed();
    }
    if (statusCtx && _isVirtualModel(statusCtx.model)) {
      const confirmed = _readConfirmedProvider(readRecord(event.message));
      const aliasKey = _modelKey(statusCtx.model);
      if (confirmed && aliasKey) {
        const physical = _findPhysicalModel(statusCtx.modelRegistry, confirmed.provider, confirmed.model);
        if (physical) {
          tracedVirtual = { aliasKey, model: physical };
          _updateStatus();
          void _refresh(statusCtx, true);
        }
      }
    }
  });
  pi.on("session_shutdown", () => {
    if (timer) {
      clearInterval(timer);
    }
    timer = undefined;
    statusCtx = undefined;
    tracedVirtual = undefined;
    pending.clear();
    snapshots.clear();
    accountKeys.clear();
    errors.clear();
  });
  pi.registerCommand("usage", {
    description: "Show subscription usage and balances. Switch providers with Tab, or name one: `/usage <provider>`",
    getArgumentCompletions: (prefix) => {
      const ids = new Set<string>();
      // Argument completion receives no context, so it reads the registry of the current session.
      for (const model of statusCtx?.modelRegistry.getAvailable() ?? []) {
        if (!_isVirtualModel(model) && _resolve(model.provider)) {
          ids.add(model.provider);
        }
      }
      const items = [...ids].filter((id) => id.startsWith(prefix)).map((id) => ({ value: id, label: id }));
      return items.length ? items : null;
    },
    handler: async (args, ctx) => {
      const loaded = config;
      if (!loaded) {
        return;
      }
      if (ctx.mode === "json") {
        // JSON mode writes an event stream to stdout and binds ctx.ui.notify to a no-op.
        process.stderr.write("pi-usage: /usage is not supported in JSON mode.\n");
        return;
      }
      const query = args.trim();
      const targets = _listTargets(ctx, loaded);
      let start = 0;
      if (query) {
        start = targets.findIndex(
          ({ ctx: target, resolved }) => query === (target.model?.provider ?? resolved.cacheKey),
        );
        if (start < 0) {
          start = targets.findIndex(({ resolved }) => query === resolved.provider.id);
        }
      }
      if (!targets.length || start < 0) {
        const message = query
          ? `No provider with usage data matches "${query}".`
          : "No configured provider reports usage.";
        if (ctx.mode === "print") {
          process.stderr.write(`${message}\n`);
        } else {
          ctx.ui.notify(message, "warning");
        }
        return;
      }
      const readEntries = () => targets.map((target) => _createEntry(target, loaded));
      if (ctx.mode === "tui") {
        await ctx.ui.custom<void>((tui, theme, keybindings, done) =>
          createPanel(
            targets.length,
            start,
            readEntries,
            (index) => {
              void _refresh((targets[index] as Target).ctx, true).then(() => tui.requestRender());
              tui.requestRender();
            },
            theme,
            keybindings,
            done,
          ),
        );
        return;
      }
      // Without the panel there are no tabs, so the plain output lists the selected provider, or all without a query.
      const selected = query ? [start] : targets.map((_target, index) => index);
      await Promise.all(selected.map((index) => _refresh((targets[index] as Target).ctx, true)));
      const entries = readEntries();
      const output = renderPlain(
        selected.map((index) => entries[index] as PanelEntry),
        200,
      ).join("\n");
      if (ctx.mode === "print") {
        process.stdout.write(`${output}\n`);
      } else {
        ctx.ui.notify(output, "info");
      }
    },
  });
}
