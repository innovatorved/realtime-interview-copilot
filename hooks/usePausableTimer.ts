"use client";

import type { FocusEvent } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

export interface PausableTimerOptions {
  /** Whether the timer is currently active. Setting to false clears timers and resets state. */
  active: boolean;
  /** Default countdown duration in milliseconds. */
  durationMs: number;
  /** Called once when remaining time reaches zero while active and not paused/disabled. */
  onExpire: () => void;
  /**
   * Optional polling interval in milliseconds for updating `remainingMs` while running.
   * Defaults to `0` (no periodic re-renders; only schedules the expiration timeout).
   */
  tickIntervalMs?: number;
  /** Injectable clock for deterministic tests. Defaults to `Date.now`. */
  now?: () => number;
  /** Injectable timeout scheduler for deterministic tests. */
  scheduleTimeout?: (
    fn: () => void,
    ms: number,
  ) => ReturnType<typeof setTimeout>;
  /** Injectable timeout canceller for deterministic tests. */
  cancelTimeout?: (id: ReturnType<typeof setTimeout>) => void;
  /** Injectable interval scheduler for deterministic tests. */
  scheduleInterval?: (
    fn: () => void,
    ms: number,
  ) => ReturnType<typeof setInterval>;
  /** Injectable interval canceller for deterministic tests. */
  cancelInterval?: (id: ReturnType<typeof setInterval>) => void;
}

export interface PausableTimerPauseHandlers {
  onMouseEnter: () => void;
  onMouseLeave: () => void;
  onFocus: () => void;
  onBlur: (event: FocusEvent<HTMLElement>) => void;
}

export interface PausableTimerResult {
  remainingMs: number;
  totalDurationMs: number;
  isPaused: boolean;
  isTimeoutDisabled: boolean;
  pause: () => void;
  resume: () => void;
  extend: (additionalMs?: number) => void;
  disableTimeout: () => void;
  reset: (nextDurationMs?: number) => void;
  pauseHandlers: PausableTimerPauseHandlers;
}

const defaultNow = () => Date.now();
const defaultScheduleTimeout = (fn: () => void, ms: number) =>
  setTimeout(fn, ms);
const defaultCancelTimeout = (id: ReturnType<typeof setTimeout>) =>
  clearTimeout(id);
const defaultScheduleInterval = (fn: () => void, ms: number) =>
  setInterval(fn, ms);
const defaultCancelInterval = (id: ReturnType<typeof setInterval>) =>
  clearInterval(id);

/**
 * Shared WCAG 2.2 SC 2.2.1 compliant timer hook that pauses on pointer hover
 * or keyboard focus, supports extending or disabling the timeout, and cleans
 * up all timers on unmount.
 */
export function usePausableTimer({
  active,
  durationMs,
  onExpire,
  tickIntervalMs = 0,
  now = defaultNow,
  scheduleTimeout = defaultScheduleTimeout,
  cancelTimeout = defaultCancelTimeout,
  scheduleInterval = defaultScheduleInterval,
  cancelInterval = defaultCancelInterval,
}: PausableTimerOptions): PausableTimerResult {
  const [remainingMs, setRemainingMs] = useState(durationMs);
  const [totalDurationMs, setTotalDurationMs] = useState(durationMs);
  const [isHoverPaused, setIsHoverPaused] = useState(false);
  const [isFocusPaused, setIsFocusPaused] = useState(false);
  const [isManualPaused, setIsManualPaused] = useState(false);
  const [isTimeoutDisabled, setIsTimeoutDisabled] = useState(false);
  const [scheduleVersion, setScheduleVersion] = useState(0);

  const onExpireRef = useRef(onExpire);
  onExpireRef.current = onExpire;
  const nowRef = useRef(now);
  nowRef.current = now;
  const scheduleTimeoutRef = useRef(scheduleTimeout);
  scheduleTimeoutRef.current = scheduleTimeout;
  const cancelTimeoutRef = useRef(cancelTimeout);
  cancelTimeoutRef.current = cancelTimeout;
  const scheduleIntervalRef = useRef(scheduleInterval);
  scheduleIntervalRef.current = scheduleInterval;
  const cancelIntervalRef = useRef(cancelInterval);
  cancelIntervalRef.current = cancelInterval;

  const remainingRef = useRef(durationMs);
  const startedAtRef = useRef<number | null>(null);
  const prevActiveRef = useRef(active);

  const isPaused = isHoverPaused || isFocusPaused || isManualPaused;
  const isRunning = active && !isPaused && !isTimeoutDisabled;

  const snapshotRemaining = useCallback(() => {
    if (startedAtRef.current !== null) {
      const elapsed = Math.max(0, nowRef.current() - startedAtRef.current);
      const nextRemaining = Math.max(0, remainingRef.current - elapsed);
      remainingRef.current = nextRemaining;
      startedAtRef.current = null;
      setRemainingMs(nextRemaining);
      return nextRemaining;
    }
    return remainingRef.current;
  }, []);

  // Reset state whenever `active` toggles or `durationMs` changes while inactive.
  useEffect(() => {
    if (!active) {
      startedAtRef.current = null;
      remainingRef.current = durationMs;
      setRemainingMs(durationMs);
      setTotalDurationMs(durationMs);
      setIsHoverPaused(false);
      setIsFocusPaused(false);
      setIsManualPaused(false);
      setIsTimeoutDisabled(false);
    } else if (!prevActiveRef.current) {
      startedAtRef.current = null;
      remainingRef.current = durationMs;
      setRemainingMs(durationMs);
      setTotalDurationMs(durationMs);
      setIsManualPaused(false);
      setIsTimeoutDisabled(false);
    }
    prevActiveRef.current = active;
  }, [active, durationMs]);

  // Schedule expiration timeout and optional progress tick while running.
  useEffect(() => {
    if (!isRunning) {
      snapshotRemaining();
      return;
    }

    const currentRemaining = remainingRef.current;
    if (currentRemaining <= 0) {
      startedAtRef.current = null;
      setRemainingMs(0);
      onExpireRef.current();
      return;
    }

    startedAtRef.current = nowRef.current();

    const timeoutId = scheduleTimeoutRef.current(() => {
      startedAtRef.current = null;
      remainingRef.current = 0;
      setRemainingMs(0);
      onExpireRef.current();
    }, currentRemaining);

    let intervalId: ReturnType<typeof setInterval> | null = null;
    if (tickIntervalMs > 0) {
      intervalId = scheduleIntervalRef.current(() => {
        if (startedAtRef.current === null) return;
        const elapsed = Math.max(0, nowRef.current() - startedAtRef.current);
        setRemainingMs(Math.max(0, remainingRef.current - elapsed));
      }, tickIntervalMs);
    }

    return () => {
      cancelTimeoutRef.current(timeoutId);
      if (intervalId !== null) {
        cancelIntervalRef.current(intervalId);
      }
      if (startedAtRef.current !== null) {
        const elapsed = Math.max(0, nowRef.current() - startedAtRef.current);
        const nextRemaining = Math.max(0, remainingRef.current - elapsed);
        remainingRef.current = nextRemaining;
        startedAtRef.current = null;
      }
    };
  }, [isRunning, scheduleVersion, snapshotRemaining, tickIntervalMs]);

  const pause = useCallback(() => {
    snapshotRemaining();
    setIsManualPaused(true);
  }, [snapshotRemaining]);

  const resume = useCallback(() => {
    setIsManualPaused(false);
  }, []);

  const extend = useCallback(
    (additionalMs?: number) => {
      const delta = additionalMs ?? durationMs * 10;
      if (!Number.isFinite(delta) || delta <= 0) return;
      const base = snapshotRemaining();
      const nextRemaining = base + delta;
      remainingRef.current = nextRemaining;
      setRemainingMs(nextRemaining);
      setTotalDurationMs((prev) => Math.max(prev, nextRemaining));
      setScheduleVersion((v) => v + 1);
    },
    [durationMs, snapshotRemaining],
  );

  const disableTimeout = useCallback(() => {
    snapshotRemaining();
    setIsTimeoutDisabled(true);
  }, [snapshotRemaining]);

  const reset = useCallback(
    (nextDurationMs?: number) => {
      const next = nextDurationMs ?? durationMs;
      startedAtRef.current = null;
      remainingRef.current = next;
      setRemainingMs(next);
      setTotalDurationMs(next);
      setIsManualPaused(false);
      setIsTimeoutDisabled(false);
      setScheduleVersion((v) => v + 1);
    },
    [durationMs],
  );

  const pauseHandlers = useMemo<PausableTimerPauseHandlers>(
    () => ({
      onMouseEnter: () => {
        snapshotRemaining();
        setIsHoverPaused(true);
      },
      onMouseLeave: () => {
        setIsHoverPaused(false);
      },
      onFocus: () => {
        snapshotRemaining();
        setIsFocusPaused(true);
      },
      onBlur: (event: FocusEvent<HTMLElement>) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setIsFocusPaused(false);
        }
      },
    }),
    [snapshotRemaining],
  );

  return {
    remainingMs: isTimeoutDisabled ? Number.POSITIVE_INFINITY : remainingMs,
    totalDurationMs,
    isPaused,
    isTimeoutDisabled,
    pause,
    resume,
    extend,
    disableTimeout,
    reset,
    pauseHandlers,
  };
}
