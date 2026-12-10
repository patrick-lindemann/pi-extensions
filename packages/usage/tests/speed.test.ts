import assert from "node:assert/strict";
import { test } from "node:test";
import { formatSpeed, SpeedTracker } from "../src/speed.ts";

const format = "TPS{value}";

test("estimates the speed while streaming, then fixes it from the reported tokens", () => {
  let now = 0;
  const tracker = new SpeedTracker(() => now);
  assert.equal(tracker.readSpeed(), undefined);

  tracker.update({ type: "start" });
  // Latency before the first delta does not count.
  now = 2_000;
  assert.equal(tracker.update({ type: "text_delta", delta: "x".repeat(40) }), true);
  now = 3_000;
  tracker.update({ type: "thinking_delta", delta: "x".repeat(160) });
  // 200 characters are about 50 tokens in one second.
  assert.equal(tracker.readSpeed(), 50);

  tracker.finish(80);
  assert.equal(tracker.readSpeed(), 80);
  const speed = tracker.readSpeed();
  assert.ok(speed !== undefined);
  assert.equal(formatSpeed(speed, format), "TPS80");

  // The next response keeps the last speed until it streams for a measurable time.
  tracker.update({ type: "start" });
  now = 10_000;
  tracker.update({ type: "text_delta", delta: "abc" });
  assert.equal(tracker.readSpeed(), 80);
});

test("ignores events without text and responses without a measurable duration", () => {
  let now = 0;
  const tracker = new SpeedTracker(() => now);
  assert.equal(tracker.update({ type: "text_start" }), false);
  assert.equal(tracker.update({ type: "toolcall_end" }), false);
  tracker.update({ type: "text_delta", delta: "everything at once" });
  tracker.finish(5);
  assert.equal(tracker.readSpeed(), undefined);
  now = 0;
  tracker.update({ type: "text_delta", delta: "a" });
  now = 500;
  tracker.update({ type: "text_delta", delta: "b" });
  tracker.finish(undefined);
  // Without a reported count, the final speed falls back to the character estimate.
  assert.equal(tracker.readSpeed(), 1);
});

test("shortens large speeds like pi's token counts", () => {
  assert.deepEqual(
    [52.4, 999.6, 1_234, 34_499, 1_250_000, 34_000_000].map((speed) => formatSpeed(speed, format)),
    ["TPS52", "TPS1.0k", "TPS1.2k", "TPS34k", "TPS1.3M", "TPS34M"],
  );
  assert.equal(formatSpeed(52.4, "{value} tok/s"), "52 tok/s");
});
