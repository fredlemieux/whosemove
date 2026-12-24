/**
 * When to read every source again. A timed read only happens while someone is looking (a dashboard connected),
 * so a server nobody watches makes no calls to the code host or the tracker. Whoever looks first after a pause
 * gets a read straight away, if the last one is at least one interval old.
 */
export interface ReadSchedule {
  /** A timer tick: reads if someone is looking and the last full read is an interval old. */
  tick(): void;
  /** Someone started looking (a dashboard connected, or a client asked for the state): reads if the last full read is an interval old. */
  looked(): void;
  /** A read was queued. Only a full one, with no sources named, restarts the interval, counted from when it's queued. */
  queued(sources?: readonly string[]): void;
}

export interface ScheduleOptions {
  intervalMs: number;
  now(): number;
  /** Whether a dashboard is connected. */
  watching(): boolean;
  /** Queues a full read; expected to call `queued()` itself. */
  read(): void;
}

export function readSchedule(o: ScheduleOptions): ReadSchedule {
  let readAt = o.now();
  const stale = () => o.now() - readAt >= o.intervalMs;
  return {
    tick: () => {
      if (o.watching() && stale()) o.read();
    },
    looked: () => {
      if (stale()) o.read();
    },
    queued: (sources) => {
      if (!sources) readAt = o.now();
    },
  };
}
