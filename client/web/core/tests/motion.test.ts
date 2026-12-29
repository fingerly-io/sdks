import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { FingerlyClient } from '../src/client.js'
import { SOURCE } from '../src/signals.js'
import { readTicket, type Transport } from '../src/transport.js'
import type { IdentifySubmission } from '../src/types.js'

const ANDROID =
  'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36'
/** How far the sensor's timestamps are from the page's, in ms. */
const AHEAD = 5_000_000
const PERIOD = 16.5

describe('motion readings', () => {
  const sent: IdentifySubmission[] = []
  let sensors: FakeGyroscope[]
  let state: string
  let waitMs: number | undefined
  let listeners: Map<string, Set<() => void>>
  const page$ = {
    visibilityState: 'visible',
    addEventListener: (type: string, listener: () => void) =>
      void listeners.set(type, (listeners.get(type) ?? new Set()).add(listener)),
    removeEventListener: (type: string, listener: () => void) => void listeners.get(type)?.delete(listener),
  }
  const show = (visibilityState: string) => {
    page$.visibilityState = visibilityState
    for (const listener of listeners.get('visibilitychange') ?? []) listener()
  }

  class FakeGyroscope {
    timestamp: number | null = null
    onreading: (() => void) | null = null
    onerror: (() => void) | null = null
    timer: ReturnType<typeof setInterval> | undefined
    constructor(readonly options: { frequency: number }) {
      sensors.push(this)
    }
    start() {
      this.timer = setInterval(() => {
        this.timestamp = performance.now() + AHEAD - 2
        this.onreading?.()
      }, PERIOD)
    }
    stop() {
      clearInterval(this.timer)
      this.timer = undefined
    }
  }

  const transport: Transport = {
    submit: (submission) => {
      sent.push(submission)
      return Promise.resolve({ request_id: 'r' })
    },
    ticket: () =>
      Promise.resolve({
        ticket: 'ticket',
        expires_at: new Date(Date.now() + 300_000).toISOString(),
        ...(waitMs === undefined ? {} : { wait_ms: waitMs }),
      }),
  }

  const client = (extra: object = {}) =>
    new FingerlyClient({
      apiKey: 'fly_pk_test',
      consent: 'granted',
      sources: [{ id: SOURCE.canvas, stage: 'collect', run: () => ({ ok: true }) }],
      transport,
      ...extra,
    })

  beforeEach(() => {
    sent.length = 0
    sensors = []
    state = 'granted'
    waitMs = undefined
    listeners = new Map()
    page$.visibilityState = 'visible'
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'],
    })
    vi.stubGlobal('navigator', {
      userAgent: ANDROID,
      platform: 'Linux armv81',
      permissions: { query: () => Promise.resolve({ state }) },
    })
    vi.stubGlobal('Gyroscope', FakeGyroscope)
    vi.stubGlobal('document', page$)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('sends when the readings were taken and nothing else about them', async () => {
    const page = client()
    await vi.advanceTimersByTimeAsync(4000)
    await page.identify()
    const { at, seen } = sent[0]!.motion!
    expect(Object.keys(sent[0]!.motion!).sort()).toEqual(['at', 'seen'])
    expect(at.length).toBeGreaterThan(150)
    expect(at.length).toBeLessThanOrEqual(400)
    expect(at[at.length - 1]! - at[0]!).toBeGreaterThanOrEqual(2000)
    expect(seen).toHaveLength(8)
    expect(seen![0]![1] - seen![0]![0]).toBeCloseTo(AHEAD - 2, 0)
  })

  it('closes the sensor after a few seconds and takes one sample', async () => {
    const page = client()
    await vi.advanceTimersByTimeAsync(4000)
    expect(sensors).toHaveLength(1)
    expect(sensors[0]!.timer).toBeUndefined()
    await page.identify()
    await page.identify()
    expect(sensors).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(11 * 60_000)
    await page.identify()
    expect(sensors).toHaveLength(2)
    expect(sent[2]!.motion).toBeDefined()
  })

  it('waits only for as long as the server asks for', async () => {
    waitMs = 2500
    const begun = Date.now()
    let done = 0
    const pending = client()
      .identify()
      .then(() => (done = Date.now()))
    await vi.advanceTimersByTimeAsync(2600)
    await pending
    expect(done - begun).toBeGreaterThanOrEqual(2000)
    expect(done - begun).toBeLessThanOrEqual(2500)
    expect(sent[0]!.motion).toBeDefined()

    waitMs = undefined
    const at = Date.now()
    await client().identify()
    expect(Date.now()).toBe(at)
    expect(sent[1]).not.toHaveProperty('motion')
  })

  it('sends a shorter sample when the time is up', async () => {
    waitMs = 1700
    const pending = client().identify()
    await vi.advanceTimersByTimeAsync(1701)
    await pending
    const { at } = sent[0]!.motion!
    expect(at[at.length - 1]! - at[0]!).toBeGreaterThanOrEqual(1500)
    expect(at[at.length - 1]! - at[0]!).toBeLessThan(2000)
  })

  it('does not wait beyond the time asked for when the sensor stays silent', async () => {
    waitMs = 2500
    vi.stubGlobal('Gyroscope', class extends FakeGyroscope { override start() {} })
    let done = false
    const pending = client()
      .identify()
      .then(() => (done = true))
    await vi.advanceTimersByTimeAsync(2499)
    expect(done).toBe(false)
    await vi.advanceTimersByTimeAsync(2)
    await pending
    expect(sent[0]).not.toHaveProperty('motion')
  })

  it.each(['prompt', 'denied'])('opens no sensor when the permission is %s', async (answer) => {
    state = answer
    waitMs = 2500
    const begun = Date.now()
    await client().identify()
    expect(sensors).toHaveLength(0)
    expect(Date.now()).toBe(begun)
  })

  it('opens none before consent, elsewhere, in an app or on a page that does not want it', async () => {
    const pending = client({ consent: 'pending' })
    client({ continuity: 'session' })
    client({ embedding: () => 'android-webview' })
    await vi.advanceTimersByTimeAsync(100)
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/159.0.0.0 Safari/537.36' })
    client()
    await vi.advanceTimersByTimeAsync(100)
    expect(sensors).toHaveLength(0)
    vi.stubGlobal('navigator', { userAgent: ANDROID, permissions: { query: () => Promise.resolve({ state }) } })
    pending.setConsent('granted')
    await vi.advanceTimersByTimeAsync(100)
    expect(sensors).toHaveLength(1)
  })

  it('stops and forgets when consent is taken back', async () => {
    const page = client()
    await vi.advanceTimersByTimeAsync(2500)
    page.setConsent('denied')
    expect(sensors[0]!.timer).toBeUndefined()
    page.setConsent('granted')
    await page.identify()
    expect(sent[0]).not.toHaveProperty('motion')
  })

  it('begins again after the page was hidden for a while', async () => {
    const page = client()
    await vi.advanceTimersByTimeAsync(1000)
    const { timer } = sensors[0]!
    show('hidden')
    clearInterval(timer)
    await vi.advanceTimersByTimeAsync(800)
    show('visible')
    sensors[0]!.start()
    await vi.advanceTimersByTimeAsync(2500)
    await page.identify()
    const { at } = sent[0]!.motion!
    for (let i = 1; i < at.length; i++) expect(at[i]! - at[i - 1]!).toBeLessThan(50)
  })

  it('goes on with its sample after the page was only busy', async () => {
    const page = client()
    await vi.advanceTimersByTimeAsync(800)
    clearInterval(sensors[0]!.timer)
    await vi.advanceTimersByTimeAsync(1200)
    sensors[0]!.start()
    await vi.advanceTimersByTimeAsync(300)
    await page.identify()
    const { at } = sent[0]!.motion!
    expect(at[at.length - 1]! - at[0]!).toBeGreaterThan(2000)
  })

  it('samples a page opened in the background when it is shown, and never waits in between', async () => {
    waitMs = 2500
    page$.visibilityState = 'hidden'
    const page = client()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(sensors).toHaveLength(0)
    const begun = Date.now()
    await page.identify()
    expect(Date.now()).toBe(begun)
    show('visible')
    await vi.advanceTimersByTimeAsync(3500)
    await page.identify()
    expect(sent[1]!.motion).toBeDefined()
  })

  it('does not wait again for a sensor that stayed silent', async () => {
    waitMs = 2500
    vi.stubGlobal('Gyroscope', class extends FakeGyroscope { override start() {} })
    const page = client()
    await vi.advanceTimersByTimeAsync(11_000)
    const begun = Date.now()
    await page.identify()
    await page.identify()
    expect(Date.now()).toBe(begun)
  })

  it('opens none in the built-in browser of another app', async () => {
    vi.stubGlobal('navigator', {
      userAgent:
        'Mozilla/5.0 (Linux; Android 14; SM-S911B; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/159.0.0.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/500.0;]',
      permissions: { query: () => Promise.resolve({ state }) },
    })
    client()
    await vi.advanceTimersByTimeAsync(100)
    expect(sensors).toHaveLength(0)
  })

  it('identifies on a page whose globals throw', async () => {
    Object.defineProperty(globalThis, 'Gyroscope', { configurable: true, get: () => { throw new Error('no') } })
    await client().identify()
    expect(sent[0]).not.toHaveProperty('motion')
  })

  it('does not wait longer when the calendar clock is set back', async () => {
    waitMs = 2500
    vi.stubGlobal('Gyroscope', class extends FakeGyroscope { override start() {} })
    let done = false
    const pending = client().identify().then(() => (done = true))
    vi.setSystemTime(Date.now() - 3_600_000)
    await vi.advanceTimersByTimeAsync(2600)
    await pending
    expect(done).toBe(true)
  })

  it('leaves `seen` out after the page was suspended, and takes a new sample', async () => {
    const page = client()
    await vi.advanceTimersByTimeAsync(4000)
    vi.setSystemTime(Date.now() + 60_000)
    await page.identify()
    expect(sent[0]!.motion!.at.length).toBeGreaterThan(100)
    expect(sent[0]!.motion).not.toHaveProperty('seen')
    await vi.advanceTimersByTimeAsync(3500)
    await page.identify()
    expect(sensors).toHaveLength(2)
    expect(sent[1]!.motion).toHaveProperty('seen')
  })

  it('identifies where the sensor throws', async () => {
    vi.stubGlobal('Gyroscope', class { constructor() { throw new Error('SecurityError') } })
    waitMs = 2500
    await client().identify()
    expect(sent[0]).not.toHaveProperty('motion')
  })
})

describe('wait_ms', () => {
  const ticket = { ticket: 'abc', expires_at: '2026-12-29T12:00:00Z' }
  it.each([[2500, 2500], [60_000, 3000], [0, undefined], [-5, undefined], ['2500', undefined], [Number.NaN, undefined]])(
    'reads %s as %s',
    (sent, read) => expect(readTicket({ ...ticket, wait_ms: sent })?.wait_ms).toBe(read),
  )
})
