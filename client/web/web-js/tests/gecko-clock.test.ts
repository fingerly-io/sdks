import { afterEach, describe, expect, it, vi } from 'vitest'

import { probeGeckoRfp } from '../src/sources/runtime.js'

/** A page clock of one step, on a processor that is lost for `stalls` ms at those calls. */
function clock(step: number, stalls: Record<number, number> = {}) {
  let real = 1000.2
  let calls = 0
  vi.spyOn(Date, 'now').mockImplementation(() => Math.floor(real))
  return () => {
    real += 0.01 + (stalls[calls++] ?? 0)
    return Math.floor(real / step) * step
  }
}

describe('the clock check of Firefox', () => {
  afterEach(() => vi.restoreAllMocks())

  it('reads the 1 ms clock of an ordinary window', () => {
    expect(probeGeckoRfp(clock(1))).toEqual({ resolution: 1, rfpBlocked: false })
  })

  it.each([2, 3, 40])('does not take a page that stood still for %i ms for a clamped clock', (stall) => {
    expect(probeGeckoRfp(clock(1, { 5: stall }))).toEqual({ resolution: 1, rfpBlocked: false })
  })

  it.each([16.67, 100])('keeps a clock clamped to %f ms blocked', (step) => {
    expect(probeGeckoRfp(clock(step)).rfpBlocked).toBe(true)
  })

  it.each([16.67, 100])('keeps a clock clamped to %f ms blocked on a page that stood still', (step) => {
    expect(probeGeckoRfp(clock(step, { 5: 20, 12: 120, 20: 120 })).rfpBlocked).toBe(true)
  })
})
