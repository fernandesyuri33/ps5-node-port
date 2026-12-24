import { describe, expect, it, vi } from 'vitest';
import { add, distance, fib, later } from '../src/math';
import { isMainThread, threadId } from 'node:worker_threads';

describe('math 1', () => {
  it('adds', () => { expect(add(2, 1)).toBe(2 + 1); });
  it('measures distance', () => { expect(distance({ x: 0, y: 0 }, { x: 3, y: 4 })).toBe(5); });
  it('does some work', () => { expect(fib(27)).toBe(196418); });
  it('awaits', async () => { expect(await later('ok')).toBe('ok'); });
  it('uses fake timers', () => {
    vi.useFakeTimers(); const fn = vi.fn(); setTimeout(fn, 1000); vi.advanceTimersByTime(1000);
    expect(fn).toHaveBeenCalledOnce(); vi.useRealTimers();
  });
  it('runs in a worker thread', () => { expect(isMainThread).toBe(false); expect(threadId).toBeGreaterThan(0); });
});
