import { expect, test } from "bun:test";
import { AttemptDeadline } from "./attempt-deadline";

test("one active approval pauses idle timeout until all decisions have arrived", async () => {
  const clock = new AttemptDeadline(80, 2000);
  try {
    const done = clock.pauseForApproval();
    const other = clock.pauseForApproval();
    done();
    done();
    await Bun.sleep(150);
    expect(clock.signal.aborted).toBe(false);
    other();
    expect(clock.signal.aborted).toBe(false);
    await Bun.sleep(140);
    expect(clock.signal.aborted).toBe(true);
    expect(clock.expiredWaiting).toBe(false);
  } finally { clock.stop(); }
});

test("stale permissions expire on their own deadline, cancellation disarms the timer", async () => {
  const pending = new AttemptDeadline(2000, 30);
  const stopped = new AttemptDeadline(25);
  const resume = pending.pauseForApproval();
  stopped.stop();
  await Bun.sleep(100);
  expect(stopped.signal.aborted).toBe(false);
  expect(pending.signal.aborted).toBe(true);
  expect(pending.expiredWaiting).toBe(true);
  resume();
  pending.stop();
});
