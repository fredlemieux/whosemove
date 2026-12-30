export interface VersionCheckOptions {
  /** Update checks are off (config updateCheck, WORK_NO_UPDATE_CHECK): GitHub is never asked. */
  off: boolean;
  /** Whether the last time GitHub was asked is a day old. */
  due(): boolean;
  /** Asks GitHub how far behind the install is, and records the answer. */
  fetch(): Promise<unknown>;
  /** Shows what the record and the install now say. */
  show(): Promise<void>;
}

/**
 * How `work serve` looks for a new version: GitHub is asked when `fetchNow` says so (as the server starts, and when
 * Refresh is pressed), else once a day. A check asked for while GitHub is being asked shares that fetch rather than
 * starting a second. It never rejects: a failed check must never break the server, or the Refresh it came with.
 */
export function versionCheck(o: VersionCheckOptions): (fetchNow: boolean) => Promise<void> {
  let fetching: Promise<unknown> | undefined;
  const fetchOnce = () => (fetching ??= o.fetch().finally(() => {
    fetching = undefined;
  }));
  return async (fetchNow) => {
    try {
      if (!o.off && (fetchNow || o.due())) await fetchOnce();
      await o.show();
    } catch {
      // a failed version check must never break the server
    }
  };
}
