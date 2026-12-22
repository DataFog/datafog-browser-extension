/**
 * Says when a tab has gone a while without a check, so what's kept to check
 * its draft faster doesn't outlast the typing it's for.
 */

/** How long a tab can go without a check. */
export const IDLE_TAB_MS = 60_000;

/** A timer for each tab. */
export class IdleTabs {
  private readonly timers = new Map<number, ReturnType<typeof setTimeout>>();

  /**
   * @param expired Called with a tab once it's idle.
   */
  constructor(private readonly expired: (tab: number) => void) {}

  /**
   * Start a tab's timer again, once a check is done.
   *
   * @param tab The tab.
   */
  start(tab: number): void {
    this.stop(tab);
    this.timers.set(
      tab,
      setTimeout(() => {
        this.timers.delete(tab);
        this.expired(tab);
      }, IDLE_TAB_MS),
    );
  }

  /**
   * Stop a tab's timer, while it's being checked or once it has nothing kept.
   *
   * @param tab The tab.
   */
  stop(tab: number): void {
    clearTimeout(this.timers.get(tab));
    this.timers.delete(tab);
  }
}
