import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { FingerlyClient } from '../src/client.js'
import { ClockSampler, readClock } from '../src/clock.js'
import { MARK_STORAGE_KEY, SEAL_STORAGE_KEY } from '../src/continuity.js'
import { SOURCE } from '../src/signals.js'
import type { SubmitResponse, Transport } from '../src/transport.js'
import type { Continuity, IdentifySubmission } from '../src/types.js'

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)'
const SAFARI = `${IPHONE} Version/27.2 Mobile/15E148 Safari/604.1`

/**
 * Clocks that move by a set amount with every look at the monotonic one, and
 * tick in whole milliseconds as an iPhone's do.
 */
function fakeClocks(ppm: number, offset: number, stepMs = 0.0005) {
  let elapsed = 0
  return {
    clocks: {
      monotonic: () => Math.floor((elapsed += stepMs)),
      calendar: () => Math.floor(offset + elapsed * (1 + ppm / 1e6)),
    },
    sleep: (ms: number) => {
      elapsed += ms
    },
  }
}

function memoryStorage() {
  const items = new Map<string, string>()
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  }
}

describe('readClock', () => {
  it('places the calendar clock between two monotonic ticks', () => {
    const { clocks } = fakeClocks(0, 1_000_000.37)
    const reading = readClock(clocks)!
    expect(reading[1]).toBeCloseTo(1_000_000.37, 2)
  })

  it('follows the rate of the two clocks', () => {
    const { clocks, sleep } = fakeClocks(-18, 1_000_000.37)
    const first = readClock(clocks)!
    sleep(60_000)
    const last = readClock(clocks)!
    expect(((last[1] - first[1]) / (last[0] - first[0])) * 1e6).toBeCloseTo(-18, 0)
  })

  it('ends on a clock that stands still', () => {
    expect(readClock({ monotonic: () => 5, calendar: () => 7 })).toBeUndefined()
  })
})

describe('device continuity', () => {
  const sent: IdentifySubmission[] = []
  let answer: Partial<SubmitResponse>
  let local: ReturnType<typeof memoryStorage>
  let session: ReturnType<typeof memoryStorage>

  const transport: Transport = {
    submit: (submission) => {
      sent.push(submission)
      return Promise.resolve({ request_id: 'r', ...answer })
    },
  }

  function client(continuity: Continuity | undefined, extra: object = {}) {
    return new FingerlyClient({
      apiKey: 'fly_pk_test',
      consent: 'granted',
      sources: [{ id: SOURCE.canvas, stage: 'collect', run: () => ({ ok: true }) }],
      transport,
      ...(continuity === undefined ? {} : { continuity }),
      ...extra,
    })
  }

  beforeEach(() => {
    sent.length = 0
    answer = {}
    local = memoryStorage()
    session = memoryStorage()
    vi.stubGlobal('localStorage', local)
    vi.stubGlobal('sessionStorage', session)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('keeps a mark, sends it back and keeps it until another comes', async () => {
    answer = { next_mark: 'first-mark' }
    await client('device').identify()
    expect(sent[0]).toMatchObject({ continuity: 'device' })
    expect(sent[0]).not.toHaveProperty('mark')
    expect(local.items.get(MARK_STORAGE_KEY)).toBe('first-mark')

    answer = {}
    await client('device').identify()
    expect(sent[1]!.mark).toBe('first-mark')
    expect(local.items.get(MARK_STORAGE_KEY)).toBe('first-mark')

    answer = { next_mark: 'second-mark' }
    await client('device').identify()
    expect(local.items.get(MARK_STORAGE_KEY)).toBe('second-mark')
  })

  it.each(['none', 'session'] as const)('keeps no mark with continuity %s', async (mode) => {
    local.items.set(MARK_STORAGE_KEY, 'held')
    answer = { next_mark: 'another' }
    await client(mode).identify()
    expect(sent[0]).not.toHaveProperty('mark')
    expect(sent[0]).not.toHaveProperty('clock')
    expect(local.items.get(MARK_STORAGE_KEY)).toBe('held')
  })

  it('is what a page gets that does not set the option', async () => {
    answer = { next_mark: 'first-mark' }
    await client(undefined).identify()
    expect(sent[0]!.continuity).toBe('device')
    expect(local.items.get(MARK_STORAGE_KEY)).toBe('first-mark')
  })

  it('looks at nothing before consent, and starts when it is granted', async () => {
    const embedding = vi.fn(() => undefined)
    local.items.set(MARK_STORAGE_KEY, 'held')
    const pending = client(undefined, { consent: 'pending', embedding })
    expect(embedding).not.toHaveBeenCalled()
    pending.setConsent('granted')
    await pending.identify()
    expect(sent[0]!.mark).toBe('held')
  })

  it('carries the session seal as well', async () => {
    answer = { next_seal: { seal: 'sealed', expires_at: new Date(Date.now() + 1_800_000).toISOString() } }
    await client('device').identify()
    await client('device').identify()
    expect(sent[1]!.seal).toBe('sealed')
  })

  it('removes both values when consent is denied, and reads neither before it', async () => {
    local.items.set(MARK_STORAGE_KEY, 'held')
    session.items.set(SEAL_STORAGE_KEY, 'x')
    const fingerly = client('device', { consent: 'pending' })
    await expect(fingerly.identify()).rejects.toThrow()
    expect(local.items.has(MARK_STORAGE_KEY)).toBe(true)
    fingerly.setConsent('denied')
    expect(local.items.size + session.items.size).toBe(0)
  })

  it('removes what an earlier visit kept from a client built with consent denied', () => {
    local.items.set(MARK_STORAGE_KEY, 'held')
    session.items.set(SEAL_STORAGE_KEY, 'x')
    client('device', { consent: 'pending' })
    expect(local.items.size + session.items.size).toBe(2)
    client('none', { consent: 'denied' })
    expect(local.items.size + session.items.size).toBe(2)
    client('device', { consent: 'denied' })
    expect(local.items.size + session.items.size).toBe(0)
  })

  it('drops a stored value that is no mark, and a mark that is none', async () => {
    local.items.set(MARK_STORAGE_KEY, '<script>')
    answer = { next_mark: 'no mark!' }
    await client('device').identify()
    expect(sent[0]).not.toHaveProperty('mark')
    expect(local.items.size).toBe(0)
  })

  it('identifies where storage throws', async () => {
    vi.stubGlobal('localStorage', {
      getItem: () => { throw new Error('refused') },
      setItem: () => { throw new Error('refused') },
      removeItem: () => { throw new Error('refused') },
    })
    answer = { visitor: { id: 'v' }, next_mark: 'mark' }
    await expect(client('device').identify()).resolves.toMatchObject({ visitor: { id: 'v' } })
  })

  it('does nothing in the web view of an app', async () => {
    local.items.set(MARK_STORAGE_KEY, 'held')
    vi.stubGlobal('navigator', { platform: 'iPhone', userAgent: SAFARI })
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await client('device', { embedding: () => 'ios' }).identify()
    expect(sent[0]).not.toHaveProperty('continuity')
    expect(sent[0]).not.toHaveProperty('mark')
    expect(sent[0]).not.toHaveProperty('clock')
  })

  describe('touches', () => {
    function page(platform = 'iPhone', userAgent = SAFARI) {
      const listeners = new Set<(event: unknown) => void>()
      const add = vi.fn((_type: string, listener: (event: unknown) => void, _options: object) => void listeners.add(listener))
      vi.stubGlobal('navigator', { platform, userAgent })
      vi.stubGlobal('document', {
        addEventListener: add,
        removeEventListener: (_type: string, listener: (event: unknown) => void) => void listeners.delete(listener),
      })
      const touch = (identifier: number, isTrusted = true) => {
        for (const listener of listeners) listener({ isTrusted, changedTouches: [{ identifier, clientX: 7, clientY: 9 }] })
      }
      return { listeners, add, touch }
    }

    it('sends the number of the last touch and nothing else about it', async () => {
      const { add, touch } = page()
      const c = client('device')
      await c.identify()
      expect(sent[0]).not.toHaveProperty('touch')
      touch(603_173_055)
      touch(603_173_057)
      touch(4, false)
      await c.identify()
      expect(sent[1]!.touch).toBe(603_173_057)
      expect(add).toHaveBeenCalledTimes(1)
      expect(add.mock.calls[0]![2]).toMatchObject({ passive: true })
    })

    it('sends a number the browser wrote as a negative one', async () => {
      const { touch } = page()
      const c = client('device')
      touch(-2)
      await c.identify()
      expect(sent[0]!.touch).toBe(4_294_967_294)
    })

    it('listens only with consent, on an iPhone, on a page that asks', () => {
      const { listeners } = page()
      const c = client('device', { consent: 'pending' })
      expect(listeners.size).toBe(0)
      c.setConsent('granted')
      expect(listeners.size).toBe(1)
      c.setConsent('denied')
      expect(listeners.size).toBe(0)
      client('session')
      client('none')
      client('device', { embedding: () => 'ios' })
      expect(listeners.size).toBe(0)
      const mac = page('MacIntel')
      client('device')
      expect(mac.listeners.size).toBe(0)
      for (const agent of [
        `${IPHONE} CriOS/130.0.6723.90 Mobile/15E148 Safari/604.1`,
        `${IPHONE} Version/18.0 EdgiOS/130.0 Mobile/15E148 Safari/604.1`,
        `${IPHONE} Mobile/15E148 Instagram 350.0.0.0.0 (iPhone15,2; iOS 17_0)`,
      ]) {
        const other = page('iPhone', agent)
        client('device')
        expect(other.listeners.size).toBe(0)
      }
    })

    it('stops when an app shows itself after the page began', async () => {
      local.items.set(MARK_STORAGE_KEY, 'held')
      vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      const { listeners, touch } = page()
      let app: string | undefined
      const c = client('device', { embedding: () => app })
      touch(603_173_055)
      app = 'cordova'
      await c.identify()
      expect(sent[0]).not.toHaveProperty('continuity')
      expect(sent[0]).not.toHaveProperty('mark')
      expect(sent[0]).not.toHaveProperty('touch')
      expect(listeners.size).toBe(0)
    })
  })
})

describe('graphics timestamps', () => {
  /** A phone started at `started`, whose graphics work takes a millisecond. */
  function phone({ started = 1_000, platform = 'iPhone', userAgent = SAFARI, features = ['timestamp-query'] } = {}) {
    const destroyed = vi.fn()
    const worked = vi.fn()
    let hangs = false
    const requestAdapter = vi.fn(async () => ({
      features: new Set(features),
      requestDevice: async () => ({
        queue: { submit: () => undefined },
        destroy: destroyed,
        createQuerySet: () => ({}),
        createShaderModule: () => ({}),
        createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
        createBindGroup: () => ({}),
        createBuffer: () => ({
          mapAsync: () => (hangs ? new Promise(() => undefined) : Promise.resolve()),
          getMappedRange: () => {
            const ns = BigInt(Date.now() - started) * 1_000_000n
            return new Uint32Array([Number(ns & 0xffffffffn), Number(ns >> 32n), 0, 0]).buffer
          },
          destroy: () => undefined,
        }),
        createCommandEncoder: () => ({
          beginComputePass: () => ({
            setPipeline: () => undefined,
            setBindGroup: () => undefined,
            dispatchWorkgroups: worked,
            end: () => undefined,
          }),
          resolveQuerySet: () => undefined,
          copyBufferToBuffer: () => undefined,
          finish: () => ({}),
        }),
      }),
    }))
    vi.stubGlobal('navigator', { platform, userAgent, gpu: { requestAdapter } })
    return { requestAdapter, destroyed, worked, hang: (on: boolean) => void (hangs = on) }
  }
  const sent: IdentifySubmission[] = []
  const client = (extra: object = {}) =>
    new FingerlyClient({
      apiKey: 'fly_pk_test',
      consent: 'granted',
      sources: [{ id: SOURCE.canvas, stage: 'collect', run: () => ({ ok: true }) }],
      transport: { submit: (submission) => (sent.push(submission), Promise.resolve({ request_id: 'r' })) },
      ...extra,
    })
  const settle = () => new Promise((resolve) => setTimeout(resolve, 5))
  beforeEach(() => void (sent.length = 0))
  afterEach(() => void vi.unstubAllGlobals())

  it('sends a few readings and lets the device go', async () => {
    const { destroyed, worked } = phone({ started: 1_000 })
    const c = client()
    await settle()
    await c.identify()
    const uptime = sent[0]!.uptime!
    expect(uptime).toHaveLength(5)
    for (const [before, after, count] of uptime) {
      expect(after).toBeGreaterThanOrEqual(before)
      expect(Math.abs(after - count / 1000 - 1_000)).toBeLessThan(20)
    }
    await settle()
    // Once when consent was there, and once more for the report.
    expect(destroyed).toHaveBeenCalledTimes(2)
    // A pass without work has no timestamps of its own in Safari.
    expect(worked).toHaveBeenCalledTimes(10)
  })

  it('waits for the first readings of a page that identifies as it opens', async () => {
    const { requestAdapter } = phone({ started: 1_000 })
    const ready = requestAdapter.getMockImplementation()!
    requestAdapter.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60))
      return ready()
    })
    await client().identify()
    expect(sent[0]!.uptime).toHaveLength(5)
  })

  it('does not hold a report up for longer, nor one that is cancelled', async () => {
    vi.useFakeTimers()
    try {
      const { requestAdapter } = phone()
      requestAdapter.mockImplementation(() => new Promise(() => undefined))
      const report = client().identify()
      await vi.advanceTimersByTimeAsync(1_900)
      expect(sent).toHaveLength(0)
      await vi.advanceTimersByTimeAsync(200)
      await report
      expect(sent[0]).not.toHaveProperty('uptime')

      const cancel = new AbortController()
      let over = false
      void client()
        .identify({ signal: cancel.signal })
        .catch(() => undefined)
        .then(() => (over = true))
      await vi.advanceTimersByTimeAsync(100)
      expect(over).toBe(false)
      cancel.abort()
      await vi.advanceTimersByTimeAsync(1)
      expect(over).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('gives up on a browser that never answers, and reads again', async () => {
    vi.useFakeTimers()
    try {
      const { destroyed, hang } = phone()
      const c = client()
      await vi.advanceTimersByTimeAsync(5)
      expect(destroyed).toHaveBeenCalledTimes(1)
      hang(true)
      await c.identify()
      await vi.advanceTimersByTimeAsync(1_900)
      expect(destroyed).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(200)
      expect(destroyed).toHaveBeenCalledTimes(2)
      hang(false)
      const later = Date.now()
      await c.identify()
      await vi.advanceTimersByTimeAsync(5)
      await c.identify()
      expect(sent[sent.length - 1]!.uptime![0]![0]).toBeGreaterThanOrEqual(later)
    } finally {
      vi.useRealTimers()
    }
  })

  it('asks nothing before consent, elsewhere, or on a page that does not want it', async () => {
    const { requestAdapter } = phone()
    const c = client({ consent: 'pending' })
    client({ continuity: 'none' })
    client({ continuity: 'session' })
    client({ embedding: () => 'ios' })
    expect(requestAdapter).not.toHaveBeenCalled()
    c.setConsent('granted')
    expect(requestAdapter).toHaveBeenCalledTimes(1)
    const mac = phone({ platform: 'MacIntel' })
    client()
    const other = phone({ userAgent: `${IPHONE} CriOS/130.0.6723.90 Mobile/15E148 Safari/604.1` })
    client()
    expect(mac.requestAdapter).not.toHaveBeenCalled()
    expect(other.requestAdapter).not.toHaveBeenCalled()
  })

  it('forgets the readings when consent is taken back, those under way included', async () => {
    phone()
    const c = client()
    c.setConsent('denied')
    await settle()
    vi.stubGlobal('navigator', { platform: 'iPhone', userAgent: SAFARI })
    c.setConsent('granted')
    await c.identify()
    expect(sent[0]).not.toHaveProperty('uptime')
  })

  it('identifies without it where the browser keeps it or fails', async () => {
    phone({ features: [] })
    await client().identify()
    const { requestAdapter } = phone()
    requestAdapter.mockRejectedValue(new Error('refused'))
    await client().identify()
    vi.stubGlobal('navigator', { platform: 'iPhone', userAgent: SAFARI })
    await client().identify()
    await settle()
    for (const submission of sent) expect(submission).not.toHaveProperty('uptime')
    expect(sent).toHaveLength(3)
  })
})

describe('ClockSampler', () => {
  function phone(platform = 'iPhone', userAgent = SAFARI) {
    const { clocks, sleep } = fakeClocks(-18, 1_000_000.37)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    vi.stubGlobal('navigator', { platform, userAgent })
    vi.stubGlobal('performance', { now: clocks.monotonic })
    vi.spyOn(Date, 'now').mockImplementation(clocks.calendar)
    const pass = (ms: number) => {
      for (let i = 0; i < ms / 475; i++) {
        sleep(475)
        vi.advanceTimersByTime(475)
      }
    }
    return { pass, sleep }
  }
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('reads for less than a minute, slower after the first seconds, and then stops', () => {
    const { pass } = phone()
    const sampler = new ClockSampler()
    sampler.start()
    expect(sampler.readings()).toBeUndefined()
    pass(10_000)
    const early = sampler.readings()!
    expect(early.length).toBeGreaterThan(15)
    expect(early[0]![1]).toBe(0)
    pass(80_000)
    const readings = sampler.readings()!
    expect(readings.length).toBeGreaterThan(30)
    expect(readings.length).toBeLessThanOrEqual(40)
    expect(readings.slice(0, early.length)).toEqual(early)
    const span = readings[readings.length - 1]![0] - readings[0]![0]
    expect(span).toBeGreaterThan(35_000)
    expect(span).toBeLessThan(60_000)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('forgets on stop, and drops readings the page has outlived', () => {
    const { pass, sleep } = phone()
    const sampler = new ClockSampler()
    sampler.start()
    pass(12_000)
    sleep(11 * 60_000)
    expect(sampler.readings()).toBeUndefined()
    pass(12_000)
    expect(sampler.readings()).toBeDefined()
    sampler.stop()
    expect(sampler.readings()).toBeUndefined()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('reads nothing on another device', () => {
    const { pass } = phone('MacIntel')
    const sampler = new ClockSampler()
    sampler.start()
    pass(3_000)
    expect(sampler.readings()).toBeUndefined()
  })
})
