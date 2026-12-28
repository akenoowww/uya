/** Time out a silent provider without charging the user's decision time against
 * its budget. A separate ceiling releases the project lock on abandoned prompts. */
export class AttemptDeadline {
  readonly controller = new AbortController();
  readonly signal = this.controller.signal;
  private timer?: ReturnType<typeof setTimeout>;
  private waiting = 0;
  private stopped = false;
  private lastActivity = performance.now();
  expiredWaiting = false;
  acted = false;

  constructor(private readonly idleMs = 300_000, private readonly approvalMs = 1_800_000) {
    this.arm(idleMs);
  }

  touch() { this.lastActivity = performance.now(); }

  pauseForApproval(): () => void {
    this.acted = true;
    if (++this.waiting === 1) this.arm(this.approvalMs);
    let resumed = false;
    return () => {
      if (resumed) return;
      resumed = true;
      if (--this.waiting === 0) {
        this.touch();
        this.arm(this.idleMs);
      }
    };
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  private arm(ms: number) {
    clearTimeout(this.timer);
    if (this.stopped || this.signal.aborted) return;
    this.timer = setTimeout(() => {
      if (this.stopped) return;
      this.expiredWaiting = this.waiting > 0;
      const remaining = this.idleMs - (performance.now() - this.lastActivity);
      if (!this.expiredWaiting && remaining > 0) this.arm(Math.ceil(remaining));
      else this.controller.abort();
    }, ms);
    this.timer.unref?.();
  }
}
