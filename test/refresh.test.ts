import { beforeEach, describe, expect, test } from "bun:test";
import { EVERYTHING, PORTS_ONLY, type ReadScope } from "../src/collect";
import { type ReadSchedule, type ReadSchedules, readClock, readSchedule, readSchedules, type ReadsInFlight, readsInFlight } from "../src/serve/refresh";

const MINUTE = 60_000;

describe("the read schedule", () => {
  let now: number;
  let watching: boolean;
  let reads: number;
  let schedule: ReadSchedule;

  beforeEach(() => {
    now = Date.parse("2026-12-01T12:00:00Z");
    watching = true;
    reads = 0;
    schedule = readSchedule({
      intervalMs: MINUTE,
      now: () => now,
      watching: () => watching,
      read: () => {
        reads++;
        schedule.queued();
      },
    });
  });

  describe("a tick while a dashboard is connected", () => {
    test("doesn't read before one interval has passed", () => {
      now += MINUTE - 1;
      schedule.tick();
      expect(reads).toBe(0);
    });

    test("reads once one interval has passed", () => {
      now += MINUTE;
      schedule.tick();
      expect(reads).toBe(1);
    });

    test("doesn't read again on the next tick", () => {
      now += MINUTE;
      schedule.tick();
      schedule.tick();
      expect(reads).toBe(1);
    });
  });

  describe("a tick with no dashboard connected", () => {
    beforeEach(() => {
      watching = false;
    });

    test("never reads, however old the last read", () => {
      now += 24 * 60 * MINUTE;
      schedule.tick();
      expect(reads).toBe(0);
    });
  });

  describe("someone looking after a pause", () => {
    beforeEach(() => {
      watching = false;
      now += 3 * MINUTE;
    });

    test("reads straight away", () => {
      schedule.looked();
      expect(reads).toBe(1);
    });

    test("reads once when a second client looks too", () => {
      schedule.looked();
      schedule.looked();
      expect(reads).toBe(1);
    });
  });

  describe("someone looking soon after a read", () => {
    test("doesn't read", () => {
      now += MINUTE - 1;
      schedule.looked();
      expect(reads).toBe(0);
    });
  });

  describe("a read asked for another way (Refresh now)", () => {
    beforeEach(() => {
      now += MINUTE;
      schedule.queued();
    });

    test("restarts the interval", () => {
      schedule.tick();
      expect(reads).toBe(0);
    });
  });

  describe("a schedule that starts never read", () => {
    beforeEach(() => {
      schedule = readSchedule({ intervalMs: MINUTE, now: () => now, watching: () => watching, read: () => void reads++, neverRead: true });
    });

    test("reads on the first look", () => {
      schedule.looked();
      expect(reads).toBe(1);
    });
  });
});

describe("the read schedules of the ports and each feature", () => {
  const SECOND = 1_000;
  const CHECKOUT: ReadScope = { ports: [], features: ["Checkout v2"] };
  let now: number;
  let reads: ReadScope[];
  let schedules: ReadSchedules<void>;

  /** Ports every `portsSeconds`; each feature at its own seconds. Everything counts as read at the start. */
  const build = (portsSeconds: number, features: Record<string, number>) => {
    schedules = readSchedules({
      portsMs: portsSeconds * SECOND,
      features: Object.entries(features).map(([name, seconds]) => ({ name, intervalMs: seconds * SECOND })),
      now: () => now,
      watching: () => true,
      read: (scope) => void reads.push(scope),
    });
    for (const name of Object.keys(features)) schedules.read({ ports: [], features: [name] });
    reads = [];
  };
  const readFeatures = () => reads.flatMap((r) => (Array.isArray(r.features) ? r.features : []));

  beforeEach(() => {
    now = Date.parse("2026-12-01T12:00:00Z");
    reads = [];
  });

  describe("a feature's tick", () => {
    beforeEach(() => {
      build(60, { "Checkout v2": 50, "Search revamp": 200 });
      now += 50 * SECOND;
      schedules.tick();
    });

    test("reads only that feature", () => {
      expect(reads).toEqual([CHECKOUT]);
    });

    describe("then the next tick, when the ports are due", () => {
      beforeEach(() => {
        reads = [];
        now += 10 * SECOND;
        schedules.tick();
      });

      test("doesn't read that feature again: its clock restarted", () => {
        expect(readFeatures()).not.toContain("Checkout v2");
      });

      test("reads the ports: their clock kept running", () => {
        expect(reads).toContainEqual(PORTS_ONLY);
      });
    });
  });

  describe("the ports' tick", () => {
    beforeEach(() => {
      build(60, { "Checkout v2": 100 });
      now += 60 * SECOND;
      schedules.tick();
    });

    test("reads every port and no feature", () => {
      expect(reads).toEqual([PORTS_ONLY]);
    });

    describe("then a tick when the feature is due", () => {
      beforeEach(() => {
        reads = [];
        now += 40 * SECOND;
        schedules.tick();
      });

      test("reads the feature: the ports' tick restarted no feature's clock", () => {
        expect(reads).toEqual([CHECKOUT]);
      });
    });
  });

  describe("a full Refresh now", () => {
    beforeEach(() => {
      build(60, { "Checkout v2": 60, "Search revamp": 60 });
      now += 59 * SECOND;
      schedules.read(EVERYTHING);
    });

    test("reads everything", () => {
      expect(reads).toEqual([EVERYTHING]);
    });

    describe("then a tick when every clock would have been due", () => {
      beforeEach(() => {
        reads = [];
        now += SECOND;
        schedules.tick();
      });

      test("reads nothing: every clock restarted", () => {
        expect(reads).toEqual([]);
      });
    });
  });

  describe("a read of one feature (POST /api/refresh with a feature)", () => {
    beforeEach(() => {
      build(60, { "Checkout v2": 60, "Search revamp": 60 });
      now += 59 * SECOND;
      schedules.read(CHECKOUT);
      reads = [];
      now += SECOND;
      schedules.tick();
    });

    test("restarts that feature's clock", () => {
      expect(readFeatures()).not.toContain("Checkout v2");
    });

    test("leaves the other features' clocks running", () => {
      expect(readFeatures()).toContain("Search revamp");
    });

    test("leaves the ports' clock running", () => {
      expect(reads).toContainEqual(PORTS_ONLY);
    });
  });

  describe("a read of some ports only (sessions)", () => {
    beforeEach(() => {
      build(60, {});
      now += 59 * SECOND;
      schedules.read({ ports: ["sessions"], features: "none" });
      reads = [];
      now += SECOND;
      schedules.tick();
    });

    test("leaves the ports' clock running", () => {
      expect(reads).toEqual([PORTS_ONLY]);
    });
  });

  describe("at the start", () => {
    beforeEach(() => {
      schedules = readSchedules({
        portsMs: 60 * SECOND,
        features: [{ name: "Checkout v2", intervalMs: 300 * SECOND }],
        now: () => now,
        watching: () => true,
        read: (scope) => void reads.push(scope),
      });
      schedules.looked();
    });

    test("the first look reads each feature, not the ports the server just read", () => {
      expect(reads).toEqual([CHECKOUT]);
    });
  });
});

describe("a schedule's clock", () => {
  let now: number;
  let schedule: ReadSchedule;
  const make = (neverRead: boolean) => {
    schedule = readSchedule({ intervalMs: MINUTE, now: () => now, watching: () => true, read: () => schedule.queued(), neverRead });
  };

  beforeEach(() => {
    now = Date.parse("2026-12-01T12:00:00Z");
  });

  describe("before its first read", () => {
    beforeEach(() => make(true));

    test("has no next read to count down to", () => {
      expect(schedule.clock().dueInMs).toBeNull();
    });
  });

  describe("20 seconds after a read", () => {
    beforeEach(() => {
      make(false);
      now += 20_000;
    });

    test("counts down what's left of the interval", () => {
      expect(schedule.clock().dueInMs).toBe(40_000);
    });

    test("gives its interval", () => {
      expect(schedule.clock().intervalMs).toBe(MINUTE);
    });
  });

  describe("past due, with no dashboard to trigger the read", () => {
    beforeEach(() => {
      make(false);
      now += 2 * MINUTE;
    });

    test("stops at zero", () => {
      expect(schedule.clock().dueInMs).toBe(0);
    });
  });
});

describe("what the dashboard is told is being read", () => {
  const CHECKOUT = "Checkout v2";
  const SEARCH = "Search revamp";
  const clock = { intervalMs: MINUTE, dueInMs: MINUTE };
  const clocks = { ports: clock, features: { [CHECKOUT]: clock, [SEARCH]: clock } };

  describe("while a timed read of every port is queued", () => {
    test("is the ports", () => {
      expect(readClock(clocks, [PORTS_ONLY]).reading.ports).toBe(true);
    });

    test("is no feature", () => {
      expect(readClock(clocks, [PORTS_ONLY]).reading.features).toEqual([]);
    });
  });

  describe("while only the sessions are read", () => {
    test("isn't the ports", () => {
      expect(readClock(clocks, [{ ports: ["sessions"], features: "none" }]).reading.ports).toBe(false);
    });
  });

  describe("while one feature is read", () => {
    test("is that feature alone", () => {
      expect(readClock(clocks, [{ ports: [], features: [CHECKOUT] }]).reading.features).toEqual([CHECKOUT]);
    });
  });

  describe("during a full Refresh now", () => {
    test("is every feature", () => {
      expect(readClock(clocks, [EVERYTHING]).reading.features).toEqual([CHECKOUT, SEARCH]);
    });
  });

  describe("with nothing queued", () => {
    test("is nothing", () => {
      expect(readClock(clocks, []).reading).toEqual({ ports: false, features: [] });
    });
  });
});

describe("the reads the Refresh button stands for", () => {
  const CHECKOUT = "Checkout v2";
  const clock = { intervalMs: MINUTE, dueInMs: MINUTE };
  const clocks = { ports: clock, features: { [CHECKOUT]: clock } };
  const SESSIONS: ReadScope = { ports: ["sessions"], features: "none" };
  let reads: ReadsInFlight;
  let changes: number;
  let finish: (ok: boolean) => void;
  let fail: (e: Error) => void;
  let read: Promise<boolean>;

  beforeEach(() => {
    changes = 0;
    reads = readsInFlight([CHECKOUT], () => changes++);
    read = new Promise<boolean>((resolve, reject) => {
      finish = resolve;
      fail = reject;
    });
  });

  const reading = () => reads.clock(clocks).reading;

  describe("a read of every port, while it runs", () => {
    beforeEach(() => {
      void reads.track(PORTS_ONLY, read);
    });

    test("is the ports being read", () => {
      expect(reading().ports).toBe(true);
    });

    test("tells the dashboard it started", () => {
      expect(changes).toBe(1);
    });
  });

  describe("a read of every port, once it ends", () => {
    beforeEach(async () => {
      const tracked = reads.track(PORTS_ONLY, read);
      finish(true);
      await tracked;
    });

    test("is no longer being read", () => {
      expect(reading().ports).toBe(false);
    });

    test("tells the dashboard it ended", () => {
      expect(changes).toBe(2);
    });
  });

  describe("a read that fails", () => {
    beforeEach(async () => {
      const tracked = reads.track(PORTS_ONLY, read);
      fail(new Error("the code host didn't answer"));
      await tracked.catch(() => {});
    });

    test("is no longer being read", () => {
      expect(reading().ports).toBe(false);
    });
  });

  describe("a read that fails, to whoever waits on it", () => {
    let tracked: Promise<boolean>;

    beforeEach(() => {
      tracked = reads.track(PORTS_ONLY, read);
      tracked.catch(() => {}); // the test asks how it failed; until then the failure is expected
      fail(new Error("the code host didn't answer"));
    });

    test("still fails", async () => {
      await expect(tracked).rejects.toThrow("the code host didn't answer");
    });
  });

  describe("a read of one feature, while it runs", () => {
    beforeEach(() => {
      void reads.track({ ports: [], features: [CHECKOUT] }, read);
    });

    test("is that feature being read", () => {
      expect(reading().features).toEqual([CHECKOUT]);
    });
  });

  describe("the same read queued twice, once the first ends", () => {
    beforeEach(async () => {
      const first = reads.track(PORTS_ONLY, read);
      void reads.track(PORTS_ONLY, new Promise<boolean>(() => {}));
      finish(true);
      await first;
    });

    test("is still being read", () => {
      expect(reading().ports).toBe(true);
    });
  });

  describe("a read of the sessions alone", () => {
    beforeEach(() => {
      void reads.track(SESSIONS, read);
    });

    test("isn't noted", () => {
      expect(reading()).toEqual({ ports: false, features: [] });
    });

    test("doesn't tell the dashboard", () => {
      expect(changes).toBe(0);
    });
  });
});
