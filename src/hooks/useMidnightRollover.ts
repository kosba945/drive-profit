import { useEffect, useRef, useState } from 'react';
import { getMsUntilNextCairoMidnight, hasCairoDateChanged } from '../utils/cairoDate';

const DEFAULT_NOW_PROVIDER = (): Date => new Date();

export interface MidnightRolloverSubscriptionOptions {
  current: Date;
  getNow: () => Date;
  onRollover: (nextDate: Date) => void;
  setTimeoutFn?: (cb: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
  clearTimeoutFn?: (id: ReturnType<typeof setTimeout>) => void;
  doc?: Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>;
  win?: Pick<Window, 'addEventListener' | 'removeEventListener'>;
}

/**
 * Registers one Cairo-midnight timeout plus foreground/visibility listeners,
 * returning an unsubscribe cleanup function.
 */
export function subscribeMidnightRollover({
  current,
  getNow,
  onRollover,
  setTimeoutFn = (cb, delayMs) => window.setTimeout(cb, delayMs),
  clearTimeoutFn = (id) => window.clearTimeout(id),
  doc = document,
  win = window,
}: MidnightRolloverSubscriptionOptions): () => void {
  let active = true;
  let lastSeen = current;

  const syncIfDayChanged = () => {
    if (!active) return;
    const latest = getNow();
    if (hasCairoDateChanged(lastSeen, latest)) {
      lastSeen = latest;
      onRollover(latest);
    }
  };

  const delayMs = getMsUntilNextCairoMidnight(current);
  const timerId = setTimeoutFn(() => {
    if (!active) return;
    const latest = getNow();
    lastSeen = latest;
    onRollover(latest);
  }, delayMs);

  const handleVisibilityChange = () => {
    if (doc.visibilityState === 'visible') {
      syncIfDayChanged();
    }
  };

  doc.addEventListener('visibilitychange', handleVisibilityChange);
  win.addEventListener('focus', syncIfDayChanged);
  win.addEventListener('pageshow', syncIfDayChanged);

  return () => {
    active = false;
    clearTimeoutFn(timerId);
    doc.removeEventListener('visibilitychange', handleVisibilityChange);
    win.removeEventListener('focus', syncIfDayChanged);
    win.removeEventListener('pageshow', syncIfDayChanged);
  };
}

/**
 * Returns a Date representing the current moment and refreshes automatically
 * across Africa/Cairo midnight rollover or foreground resume without per-render listener churn.
 */
export function useMidnightRollover(nowProvider: () => Date = DEFAULT_NOW_PROVIDER): Date {
  const nowProviderRef = useRef(nowProvider);
  nowProviderRef.current = nowProvider;

  const [now, setNow] = useState<Date>(() => nowProviderRef.current());

  useEffect(() => {
    return subscribeMidnightRollover({
      current: now,
      getNow: () => nowProviderRef.current(),
      onRollover: setNow,
    });
  }, [now]);

  return now;
}
