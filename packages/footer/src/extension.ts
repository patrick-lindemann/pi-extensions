import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { type FooterConfig, loadConfig } from "./config.ts";
import { isKnownColor, renderLayout } from "./layout.ts";

/**
 * Registers the configurable footer with pi.
 * @param pi Pi's API for session hooks, the footer and settings.
 * @returns Nothing. The footer is installed when an interactive session starts.
 */
export function registerExtension(pi: ExtensionAPI): void {
  let config: FooterConfig;

  function _installFooter(ctx: ExtensionContext): void {
    ctx.ui.setFooter((tui, theme, footerData) => {
      const unsubscribe = footerData.onBranchChange(() => tui.requestRender());
      return {
        render: (width: number) =>
          renderLayout(
            config,
            {
              ctx,
              footerData,
              thinkingLevel: pi.getThinkingLevel(),
              // Pi tells its own footer when auto-compaction changes, but not extension footers, so it is read each frame.
              autoCompact: pi.getSettings().compaction?.enabled !== false,
            },
            footerData.getExtensionStatuses(),
            theme,
            width,
          ),
        invalidate() {},
        dispose: unsubscribe,
      };
    });
  }

  pi.on("session_start", async (_event, ctx) => {
    if (ctx.mode !== "tui") {
      return;
    }
    const loaded = await loadConfig((color) => isKnownColor(ctx.ui.theme, color));
    config = loaded.config;
    if (loaded.warnings.length) {
      ctx.ui.notify(`pi-footer: footer.json: ${loaded.warnings.join("\n")}`, "warning");
    }
    _installFooter(ctx);
  });
}
