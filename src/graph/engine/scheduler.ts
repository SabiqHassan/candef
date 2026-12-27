/** Coalesces invalidations, runs only while requested or while step reports motion. */
export class RenderScheduler {
  private pending: number | null = null;
  /** Suspended: draws nothing. */
  stopped = false;
  constructor(
    private request: (cb: (time: number) => void) => number,
    private cancel: (id: number) => void,
    private step: (time: number) => boolean,
  ) {}
  /** Asks for a frame. Does nothing during a frame: what a step changes, that step draws. */
  invalidate(): void {
    if (this.stopped || this.pending !== null) return;
    this.pending = this.request((time) => {
      let moving = false;
      try {
        moving = this.step(time);
      } finally {
        this.pending = null;
      }
      if (moving) this.invalidate();
    });
  }
  /** Cancels the requested frame and ignores further requests until `resume`. */
  suspend(): void {
    this.stopped = true;
    if (this.pending !== null) this.cancel(this.pending);
    this.pending = null;
  }
  resume(): void {
    this.stopped = false;
    this.invalidate();
  }
}
