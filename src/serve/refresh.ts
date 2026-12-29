import { featuresIn, PORTS_ONLY, type ReadScope, readsEveryPort } from "../collect";

/**
 * When to read a source again. A timed read only happens while someone is looking (a dashboard connected),
 * so a server nobody watches makes no calls to the code host or the tracker. Whoever looks first after a pause
 * gets a read straight away, if the last one is at least one interval old.
 */
export interface ReadSchedule {
  /** A timer tick: reads if someone is looking and the last read is an interval old. */
  tick(): void;
  /** Someone started looking (a dashboard connected, or a client asked for the state): reads if the last read is an interval old. */
  looked(): void;
  /** A read this schedule covers was queued: restarts the interval, counted from now. */
  queued(): void;
  /** When its next timed read is due, for the dashboard to show. */
  clock(): Clock;
}

/** One clock's next timed read: in how long (none before its first read), and how long its interval is. */
export interface Clock {
  intervalMs: number;
  dueInMs: number | null;
}

export interface ScheduleOptions {
  intervalMs: number;
  now(): number;
  /** Whether a dashboard is connected. */
  watching(): boolean;
  /** Queues this schedule's read; expected to call `queued()` itself. */
  read(): void;
  /** Starts as if never read, so the first tick or look reads. Otherwise it counts as read when it's made. */
  neverRead?: boolean;
}

export function readSchedule(o: ScheduleOptions): ReadSchedule {
  let readAt = o.neverRead ? -Infinity : o.now();
  const stale = () => o.now() - readAt >= o.intervalMs;
  return {
    tick: () => {
      if (o.watching() && stale()) o.read();
    },
    looked: () => {
      if (stale()) o.read();
    },
    queued: () => {
      readAt = o.now();
    },
    clock: () => ({ intervalMs: o.intervalMs, dueInMs: readAt === -Infinity ? null : Math.max(0, readAt + o.intervalMs - o.now()) }),
  };
}

/** One clock for the ports, and one per feature, each with its own interval, all under readSchedule's rule. */
export interface ReadSchedules<R> {
  tick(): void;
  looked(): void;
  /** Reads `scope` now, and restarts the clock of everything it covers: the ports' when it reads every port, and each feature's it reads. */
  read(scope: ReadScope): R;
  /** The ports' clock and each feature's. */
  clocks(): Clocks;
}

export interface Clocks {
  ports: Clock;
  features: Record<string, Clock>;
}

export interface SchedulesOptions<R> {
  portsMs: number;
  features: { name: string; intervalMs: number }[];
  now(): number;
  watching(): boolean;
  /** Queues the read itself. */
  read(scope: ReadScope): R;
}

/**
 * The ports' clock reads every port and no feature; each feature's clock reads just that feature. The ports count
 * as read when the schedules are made (the server reads them as it starts); the features count as never read, so
 * the first look reads them.
 */
export function readSchedules<R>(o: SchedulesOptions<R>): ReadSchedules<R> {
  const ports = readSchedule({ intervalMs: o.portsMs, now: o.now, watching: o.watching, read: () => void read(PORTS_ONLY) });
  const features = new Map(o.features.map((f) => [f.name, readSchedule({
    intervalMs: f.intervalMs, now: o.now, watching: o.watching, neverRead: true,
    read: () => void read({ ports: [], features: [f.name] }),
  })]));
  const all = [ports, ...features.values()];
  const read = (scope: ReadScope) => {
    if (readsEveryPort(scope)) ports.queued();
    for (const name of featuresIn(scope, [...features.keys()])) features.get(name)!.queued();
    return o.read(scope);
  };
  return {
    tick: () => all.forEach((s) => s.tick()),
    looked: () => all.forEach((s) => s.looked()),
    read,
    clocks: () => ({ ports: ports.clock(), features: Object.fromEntries([...features].map(([name, s]) => [name, s.clock()])) }),
  };
}

/** The timed reads, for the Refresh button: the ports' clock, each feature's, and which of them is being read right now. */
export interface ReadClock extends Clocks {
  reading: { ports: boolean; features: string[] };
}

/** Every clock, with what the reads queued or running cover: the ports when one reads every port, and each feature one reads. */
export function readClock(clocks: Clocks, reading: readonly ReadScope[]): ReadClock {
  const names = Object.keys(clocks.features);
  return {
    ...clocks,
    reading: {
      ports: reading.some(readsEveryPort),
      features: names.filter((name) => reading.some((scope) => featuresIn(scope, names).includes(name))),
    },
  };
}

/** The reads the Refresh button stands for, from when they're queued until they end, whether they worked or not. */
export interface ReadsInFlight {
  /** Notes `read` until it settles, and calls `changed` as it's noted and as it ends. A read of no feature and not every port isn't noted. */
  track<T>(scope: ReadScope, read: Promise<T>): Promise<T>;
  /** Every clock, with what the noted reads cover. */
  clock(clocks: Clocks): ReadClock;
}

export function readsInFlight(features: readonly string[], changed: () => void): ReadsInFlight {
  const reading: ReadScope[] = [];
  const shown = (scope: ReadScope) => readsEveryPort(scope) || featuresIn(scope, features).length > 0;
  return {
    track: (scope, read) => {
      if (!shown(scope)) return read;
      reading.push(scope);
      changed();
      return read.finally(() => {
        reading.splice(reading.indexOf(scope), 1);
        changed();
      });
    },
    clock: (clocks) => readClock(clocks, reading),
  };
}
