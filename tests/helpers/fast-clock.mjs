// A fake clock for tests that spend their time waiting, not working.
//
// On Windows a real setTimeout(0) waits for the system timer tick: 300 of them
// took 9074 ms on Joe's PC under load (2026-12-26), against 71 ms for 300
// setImmediate turns. A test that yields through setTimeout a few hundred times,
// or sits out a 5 s hold, spends seconds idle. These helpers put setTimeout and
// Date on vitest's fake clock and turn the event loop with setImmediate, which
// setTimeout faking leaves real. Time moves only when a helper moves it, so a
// "not before N ms" check stays exact.

import { vi } from "vitest";

/** Fakes setTimeout, clearTimeout and Date from now until vi.useRealTimers(). */
export function useFastClock() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
}

const turn = () => new Promise((resolve) => setImmediate(resolve));

/** One event-loop turn: the zero-delay timers that are due fire, then every queued promise callback runs. */
export async function tick() {
  vi.advanceTimersByTime(0);
  await turn();
}

/** `n` turns with no time passing: what a chain of `setTimeout(r, 0)` waits did on the real clock. */
export async function flushTurns(n) {
  for (let i = 0; i < n; i++) await tick();
}

/**
 * Lets `ms` of fake time pass in `step` ms slices with a loop turn after each,
 * so work a timer starts runs before the next timer is due, as on the real clock.
 */
export async function wait(ms, step = 1) {
  for (let left = ms; left > 0; left -= step) {
    vi.advanceTimersByTime(Math.min(step, left));
    await turn();
  }
  await tick();
}

/**
 * Like vi.waitFor on the fake clock: retries `check` until it stops throwing,
 * moving the clock `step` ms between tries, and throws its last error once
 * `timeout` ms of fake time have passed.
 */
export async function until(check, { timeout = 10_000, step = 10 } = {}) {
  for (let spent = 0; ; spent += step) {
    try {
      return await check();
    } catch (err) {
      if (spent >= timeout) throw err;
    }
    await wait(step, step);
  }
}

/** Runs `promise` to the end while turning the loop, moving the clock `step` ms a turn (the code under test yields through timers). */
export async function drive(promise, { timeout = 30_000, step = 1 } = {}) {
  let done = false;
  const settled = Promise.resolve(promise).finally(() => { done = true; });
  for (let spent = 0; !done; spent += step) {
    if (spent >= timeout) throw new Error(`drive: still pending after ${timeout} ms of fake time`);
    await wait(step, step);
  }
  return settled;
}
