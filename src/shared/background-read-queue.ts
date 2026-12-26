// The phone's link queues past about 6 concurrent requests and often rides a
// relay measured at about 20 KB/s, so a dashboard open that fired 15 to 20
// background reads at once held every stream while a read the user waits on
// (a history page, a question card) queued behind them and timed out at 35 s
// (.for_bepy/phone-disconnects/diagnosis.md, cause 3). Reads nobody waits on
// therefore run a few at a time here, leaving the rest of the link free, and on
// the Android shell they wait while the page is hidden: nobody sees their
// answer then, and Android freezes the process soon after anyway.

/** Background reads in flight at once; the link has room for about 6. */
export const BACKGROUND_READ_LIMIT = 4;

export class BackgroundReadQueue {
  private running = 0;
  private readonly waiting: Array<() => void> = [];
  private listening = false;

  /** `held` says whether a new read may start now (false lets them run). */
  constructor(
    private readonly limit = BACKGROUND_READ_LIMIT,
    private readonly held: () => boolean = () => false,
  ) {}

  /** Runs `task` once a slot is free and the queue is not held; reads start in the order they came. */
  run<T>(task: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.waiting.push(() => {
        this.running++;
        let settled: Promise<T>;
        try {
          settled = task();
        } catch (e) {
          settled = Promise.reject(e);
        }
        settled.then(resolve, reject).finally(() => {
          this.running--;
          this.pump();
        });
      });
      this.pump();
    });
  }

  private pump(): void {
    if (this.held()) {
      this.listenForShow();
      return;
    }
    while (this.running < this.limit && this.waiting.length > 0) this.waiting.shift()!();
  }

  /** A held queue starts again when the page shows; one listener for the queue's life. */
  private listenForShow(): void {
    if (this.listening || typeof document === "undefined") return;
    this.listening = true;
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "hidden") this.pump();
    });
  }
}
