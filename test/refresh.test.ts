import { beforeEach, describe, expect, test } from "bun:test";
import { type ReadSchedule, readSchedule } from "../src/serve/refresh";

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

  describe("a read of some sources only", () => {
    beforeEach(() => {
      now += MINUTE;
      schedule.queued(["sessions"]);
    });

    test("doesn't put off the full read", () => {
      schedule.tick();
      expect(reads).toBe(1);
    });
  });

  describe("a full read asked for another way (Refresh now)", () => {
    beforeEach(() => {
      now += MINUTE;
      schedule.queued();
    });

    test("restarts the interval", () => {
      schedule.tick();
      expect(reads).toBe(0);
    });
  });
});
