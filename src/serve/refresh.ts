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
  };
}

/** One clock for the ports, and one per feature, each with its own interval, all under readSchedule's rule. */
export interface ReadSchedules<R> {
  tick(): void;
  looked(): void;
  /** Reads `scope` now, and restarts the clock of everything it covers: the ports' when it reads every port, and each feature's it reads. */
  read(scope: ReadScope): R;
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
  };
}
