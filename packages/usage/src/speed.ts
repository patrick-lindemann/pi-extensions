/** Characters per token for the live estimate. Most tokenizers average about four characters of English per token. */
const charsPerToken = 4;

/** Event of a streamed assistant message: its kind, and the text it adds. */
export interface StreamEvent {
  type: string;
  delta?: string;
}

/**
 * Measures the output speed of the last assistant response.
 *
 * While a response streams, the speed is an estimate from the streamed characters. When it ends, the speed comes
 * from the output tokens the provider reports, and stays until the next response.
 */
export class SpeedTracker {
  private firstOutputAt: number | undefined;
  private lastOutputAt: number | undefined;
  private streamedChars = 0;
  private finalSpeed: number | undefined;
  private readonly now: () => number;

  /** @param now Reads the time in milliseconds. */
  constructor(now: () => number = () => performance.now()) {
    this.now = now;
  }

  /**
   * Records one streamed event.
   * @param event The event of the streamed message.
   * @returns True when the shown speed can have changed.
   */
  update(event: StreamEvent): boolean {
    if (event.type === "start") {
      this.firstOutputAt = undefined;
      this.lastOutputAt = undefined;
      this.streamedChars = 0;
      return false;
    }
    if (!event.delta || !event.type.endsWith("_delta")) {
      return false;
    }
    const now = this.now();
    // The time before the first output is latency, not generation, so the clock starts at the first delta.
    this.firstOutputAt ??= now;
    this.lastOutputAt = now;
    this.streamedChars += event.delta.length;
    return true;
  }

  /**
   * Ends the response and fixes its speed from the reported token count.
   * @param outputTokens Output tokens the provider reported, if any.
   */
  finish(outputTokens: number | undefined): void {
    const seconds = this.elapsedSeconds();
    const tokens = outputTokens && outputTokens > 0 ? outputTokens : this.streamedChars / charsPerToken;
    if (seconds !== undefined && tokens > 0) {
      this.finalSpeed = tokens / seconds;
    }
    this.firstOutputAt = undefined;
    this.lastOutputAt = undefined;
    this.streamedChars = 0;
  }

  /** @returns Tokens per second: the live estimate while a response streams, else the last final speed. */
  readSpeed(): number | undefined {
    const seconds = this.elapsedSeconds();
    if (seconds !== undefined && this.streamedChars > 0) {
      return this.streamedChars / charsPerToken / seconds;
    }
    return this.finalSpeed;
  }

  private elapsedSeconds(): number | undefined {
    if (this.firstOutputAt === undefined || this.lastOutputAt === undefined) {
      return undefined;
    }
    const seconds = (this.lastOutputAt - this.firstOutputAt) / 1000;
    // A response that arrives in one piece has no measurable duration.
    return seconds >= 0.25 ? seconds : undefined;
  }
}

/**
 * Formats a speed with a template, shortening the value like Pi shortens token counts.
 * @param speed Tokens per second.
 * @param format Template with `{value}` for the tokens per second.
 * @returns For example `TPS52`, `TPS1.2k` or `TPS34k` for the template `TPS{value}`.
 */
export function formatSpeed(speed: number, format: string): string {
  return format.replaceAll("{value}", _formatCount(Math.round(speed)));
}

/** Pi's rules for token counts, which pi does not export. */
function _formatCount(count: number): string {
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
