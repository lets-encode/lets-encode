import { test } from "node:test";
import assert from "node:assert/strict";

import {
  REFRESH_OK,
  startAutoRefresh,
  type AutoRefreshOptions,
  type RefreshEnv,
  type RefreshStatus,
} from "../auto-refresh.ts";
import { RateLimitError } from "../forge/github-rest.ts";

// A manual clock: timers fire only when advance() passes their due time.
function fakeEnv() {
  let now = 0;
  let nextId = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  let visibility: (() => void) | null = null;
  const env = {
    hidden: false,
    pointer: false,
    now: () => now,
    setTimeout: (fn: () => void, ms: number) => {
      timers.set(nextId, { at: now + ms, fn });
      return nextId++;
    },
    clearTimeout: (id: unknown) => void timers.delete(id as number),
    watchVisibility: (fn: () => void) => {
      visibility = fn;
      return () => (visibility = null);
    },
  };
  const surface: RefreshEnv = {
    ...env,
    hidden: () => env.hidden,
    pointerDown: () => env.pointer,
  };
  const flush = () => new Promise((r) => setImmediate(r));
  return {
    env,
    surface,
    pending: () => timers.size,
    async advance(ms: number) {
      const until = now + ms;
      for (;;) {
        const due = [...timers.entries()]
          .filter(([, t]) => t.at <= until)
          .sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].fn();
        await flush();
      }
      now = until;
    },
    async setHidden(hidden: boolean) {
      env.hidden = hidden;
      visibility?.();
      await flush();
    },
  };
}

const rateLimit = (resetAt: number | null, anonymous = false) =>
  new RateLimitError({
    source: "github",
    anonymous,
    resource: "core",
    limit: 5000,
    remaining: 0,
    used: 5000,
    resetAt,
    retryAfterSeconds: null,
  });

// Refresh every 10 s on a manual clock. `polls` collects the `resumed` flag of
// each poll, and `statuses` each reported status.
function refresh(options: Partial<AutoRefreshOptions> = {}) {
  const clock = fakeEnv();
  const polls: boolean[] = [];
  const statuses: RefreshStatus[] = [];
  const stop = startAutoRefresh(
    {
      interval: () => 10_000,
      onStatus: (status) => statuses.push(status),
      ...options,
      poll: async (resumed) => {
        polls.push(resumed);
        await options.poll?.(resumed);
      },
    },
    clock.surface,
  );
  return {
    clock,
    polls,
    statuses,
    stop,
    async hideAndShow() {
      await clock.setHidden(true);
      await clock.setHidden(false);
    },
  };
}

test("polls once per interval while visible", async () => {
  const { clock, polls } = refresh();
  await clock.advance(9_999);
  assert.equal(polls.length, 0);
  await clock.advance(1);
  await clock.advance(10_000);
  assert.deepEqual(polls, [false, false]);
});

test("the first poll can come at once, the next ones after the interval", async () => {
  const { clock, polls } = refresh({ atOnce: true });
  await clock.advance(0);
  assert.equal(polls.length, 1);
  await clock.advance(9_999);
  assert.equal(polls.length, 1);
  await clock.advance(1);
  assert.equal(polls.length, 2);
});

test("a slow poll delays the next one instead of overlapping it", async () => {
  let active = 0;
  let maxActive = 0;
  let release: () => void = () => {};
  const { clock, hideAndShow } = refresh({
    poll: () => {
      maxActive = Math.max(maxActive, ++active);
      return new Promise<void>((r) => (release = r)).then(() => {
        active--;
      });
    },
  });
  await clock.advance(10_000);
  await hideAndShow();
  await clock.advance(30_000);
  release();
  await clock.advance(0);
  assert.equal(maxActive, 1);
});

test("stops while hidden and polls once on becoming visible", async () => {
  const { clock, polls } = refresh();
  await clock.setHidden(true);
  await clock.advance(60_000);
  assert.deepEqual(polls, []);
  await clock.setHidden(false);
  assert.deepEqual(polls, [true]);
  await clock.advance(10_000);
  assert.deepEqual(polls, [true, false]);
});

test("a null interval polls only on becoming visible", async () => {
  const { clock, polls, hideAndShow } = refresh({ interval: () => null });
  await clock.advance(3_600_000);
  assert.deepEqual(polls, []);
  await hideAndShow();
  assert.deepEqual(polls, [true]);
  assert.equal(clock.pending(), 0);
});

test("a held poll waits and keeps its resumed flag", async () => {
  let held = true;
  const { clock, polls, hideAndShow } = refresh({
    interval: () => null,
    held: () => held,
  });
  await hideAndShow();
  await clock.advance(5_000);
  assert.deepEqual(polls, []);
  held = false;
  await clock.advance(1_000);
  assert.deepEqual(polls, [true]);
});

test("a held pointer delays the poll until it is released", async () => {
  const { clock, polls } = refresh();
  clock.env.pointer = true;
  await clock.advance(15_000);
  assert.equal(polls.length, 0);
  clock.env.pointer = false;
  await clock.advance(1_000);
  assert.equal(polls.length, 1);
});

test("a rate-limit error pauses polling until the reset time", async () => {
  const { clock, polls, hideAndShow } = refresh({
    poll: async () => {
      if (polls.length === 1) throw rateLimit(120);
    },
    onStatus: undefined,
  });
  await clock.advance(10_000);
  assert.equal(polls.length, 1);
  await hideAndShow();
  await clock.advance(100_000);
  assert.equal(polls.length, 1);
  await clock.advance(10_000);
  assert.equal(polls.length, 2);
});

test("the returned function stops polling", async () => {
  const { clock, polls, stop, hideAndShow } = refresh();
  stop();
  await hideAndShow();
  await clock.advance(60_000);
  assert.equal(polls.length, 0);
  assert.equal(clock.pending(), 0);
});

test("reports a rate limit's pause and whose limit it was until a poll succeeds", async () => {
  const { clock, polls, statuses } = refresh({
    poll: async () => {
      if (polls.length === 1) throw rateLimit(120, true);
    },
  });
  await clock.advance(10_000);
  assert.deepEqual(statuses, [
    {
      pausedUntil: 120_000,
      limit: "anonymous",
      failingSince: null,
      failures: 0,
    },
  ]);
  await clock.advance(120_000);
  assert.deepEqual(statuses.at(-1), REFRESH_OK);
});

test("reports failed polls in a row from the time of the first", async (t) => {
  t.mock.method(console, "warn", () => {});
  const { clock, polls, statuses } = refresh({
    poll: async () => {
      if (polls.length <= 3) throw new Error("offline");
    },
  });
  await clock.advance(40_000);
  assert.deepEqual(
    statuses.map((s) => [s.failures, s.failingSince]),
    [
      [1, 10_000],
      [2, 10_000],
      [3, 10_000],
      [0, null],
    ],
  );
});

test("ends a reported pause on time while polls are held", async () => {
  let held = false;
  const { clock, statuses } = refresh({
    held: () => held,
    poll: async () => {
      held = true;
      throw rateLimit(60);
    },
  });
  await clock.advance(10_000);
  assert.equal(statuses.at(-1)?.pausedUntil, 60_000);
  await clock.advance(50_000);
  assert.deepEqual(statuses.at(-1), REFRESH_OK);
});

test("a tab shown again while a poll runs gets one resumed poll after it", async () => {
  let finish: () => void = () => {};
  const { clock, polls, hideAndShow } = refresh({
    poll: () =>
      polls.length === 1
        ? new Promise<void>((resolve) => (finish = resolve))
        : Promise.resolve(),
  });
  await clock.advance(10_000);
  await hideAndShow();
  finish();
  await new Promise((r) => setImmediate(r));
  await clock.advance(0);
  assert.deepEqual(polls, [false, true]);
});

test("a resumed poll during a rate-limit pause runs when the pause ends, also without an interval", async () => {
  const { clock, polls, hideAndShow } = refresh({
    interval: () => null,
    poll: async () => {
      if (polls.length === 1) throw rateLimit(30);
    },
  });
  await hideAndShow();
  await hideAndShow();
  assert.deepEqual(polls, [true]);
  await clock.advance(30_000);
  assert.deepEqual(polls, [true, true]);
});
