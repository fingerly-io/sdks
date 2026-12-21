/**
 * The binding, in a real application injector.
 *
 * `@fingerly/web-js`'s `load()` is mocked, because what is under test is the
 * Angular layer - providers, injection context, signals, the render hook - and
 * not whether a canvas hashes. The browser SDK has its own tests for that.
 *
 * TestBed rather than a hand-built injector: `afterNextRender` needs an
 * application to render, and that is precisely the thing `immediate` depends
 * on being real.
 */

import { ApplicationRef, signal } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const identifyMock = vi.fn()
const loadMock = vi.fn()

vi.mock('@fingerly/web-js', async (importActual) => ({
  ...(await importActual<Record<string, unknown>>()),
  load: (...args: unknown[]) => loadMock(...args),
  TransportError: class TransportError extends Error {},
  ConsentError,
}))

class ConsentError extends Error {
  readonly code = 'consent_required'
  constructor(readonly state: string) {
    super(`Fingerly needs consent before it can identify this visitor (consent is ${state})`)
  }
}

/**
 * The part of a client the binding talks to.
 *
 * Consent behaves as the real client's does - notifying on a change, refusing
 * to identify unless granted - because the binding's job here is to follow it.
 * `identifyMock` counts only the identifications that were allowed to run.
 */
function fakeClient(options: { consent?: string } = {}) {
  const listeners = new Set<(state: string) => void>()
  const client = {
    consent: options.consent ?? 'pending',
    identify: (...args: unknown[]) =>
      client.consent === 'granted' ? identifyMock(...args) : Promise.reject(new ConsentError(client.consent)),
    setConsent: (state: string) => {
      if (state === client.consent) return
      client.consent = state
      for (const listener of [...listeners]) listener(state)
    },
    onConsentChange: (listener: (state: string) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
  return client
}

const { provideFingerly } = await import('../src/provide.js')
const { injectFingerly, injectIdentify } = await import('../src/inject.js')
const { createFingerly } = await import('../src/state.js')

const RESULT = {
  requestId: 'req_1',
  visitor: { id: 'vis_1', identifiable: true, isNew: false, confidence: 93 },
  duplicate: false,
  state: 'enriched',
  risk: { score: 41, level: 'medium' },
  report: { schema: 1, sources: {}, elapsed_ms: 26 },
}

/** Configure an application with the SDK provided, as an app's config would. */
function application(options: Parameters<typeof provideFingerly>[0]) {
  TestBed.configureTestingModule({ providers: [provideFingerly(options)] })
}

/** What Angular does after the first render, and what the browser then does. */
async function render(): Promise<void> {
  TestBed.inject(ApplicationRef).tick()
  await new Promise((resolve) => setTimeout(resolve, 0))
}

beforeEach(() => {
  TestBed.resetTestingModule()
  vi.clearAllMocks()
  identifyMock.mockResolvedValue(RESULT)
  loadMock.mockImplementation(async (options: { consent?: string }) => fakeClient(options))
})

describe('provideFingerly', () => {
  it('collects nothing when the application starts', () => {
    application({ apiKey: 'fly_pk_development_test', consent: 'granted' })
    TestBed.runInInjectionContext(() => injectFingerly())

    // Providing makes the client reachable and no more. A provider that
    // fingerprinted as the injector built it would collect during every server
    // render too.
    expect(loadMock).not.toHaveBeenCalled()
    expect(identifyMock).not.toHaveBeenCalled()
  })

  it('passes the endpoint through, and omits it when unset', async () => {
    application({ apiKey: 'fly_pk_development_test', consent: 'granted', endpoints: 'http://localhost:8099' })
    const fingerly = TestBed.runInInjectionContext(() => injectFingerly())

    await fingerly.identify()

    expect(loadMock).toHaveBeenCalledWith({ apiKey: 'fly_pk_development_test', endpoints: 'http://localhost:8099', consent: 'granted' })
  })

  it('passes continuity through to the client', async () => {
    application({ apiKey: 'fly_pk_development_test', consent: 'granted', continuity: 'session' })
    const fingerly = TestBed.runInInjectionContext(() => injectFingerly())

    await fingerly.identify()

    expect(loadMock).toHaveBeenCalledWith({ apiKey: 'fly_pk_development_test', continuity: 'session', consent: 'granted' })
  })

  it('builds the client once consent is granted when agentDetection is on, so counting starts then', async () => {
    // The observer starts when the client is built; built at the first
    // identify(), that report would cover nothing the visitor did before it.
    application({ apiKey: 'fly_pk_development_test', agentDetection: 'interaction' })
    const fingerly = TestBed.runInInjectionContext(() => injectFingerly())
    await render()
    expect(loadMock).not.toHaveBeenCalled()

    fingerly.setConsent('granted')
    await render()
    expect(loadMock).toHaveBeenCalledTimes(1)
    expect(identifyMock).not.toHaveBeenCalled()
  })

  it('builds the client at creation for agentDetection with consent granted', async () => {
    application({ apiKey: 'fly_pk_development_test', consent: 'granted', agentDetection: 'interaction' })
    TestBed.runInInjectionContext(() => injectFingerly())
    await render()
    expect(loadMock).toHaveBeenCalledTimes(1)
    expect(identifyMock).not.toHaveBeenCalled()
  })

  it('keeps building the client lazily when agentDetection is off', async () => {
    application({ apiKey: 'fly_pk_development_test' })
    TestBed.runInInjectionContext(() => injectFingerly()).setConsent('granted')
    await render()
    expect(loadMock).not.toHaveBeenCalled()
  })

  it('builds the client once consent is granted on an iPhone, unless device continuity is off', async () => {
    // Touches and clocks are read from when the client is built, so built at
    // the first identify() that report would carry neither.
    const platform = vi.spyOn(navigator, 'platform', 'get').mockReturnValue('iPhone')
    application({ apiKey: 'fly_pk_development_test' })
    const fingerly = TestBed.runInInjectionContext(() => injectFingerly())
    expect(loadMock).not.toHaveBeenCalled()
    fingerly.setConsent('granted')
    await render()
    expect(loadMock).toHaveBeenCalledTimes(1)
    expect(identifyMock).not.toHaveBeenCalled()

    loadMock.mockClear()
    TestBed.resetTestingModule()
    application({ apiKey: 'fly_pk_development_test', consent: 'granted', continuity: 'none' })
    TestBed.runInInjectionContext(() => injectFingerly())
    await render()
    expect(loadMock).not.toHaveBeenCalled()
    platform.mockRestore()
  })

  it('builds the client on a refusal, which is what removes stored values, unless continuity is off', async () => {
    application({ apiKey: 'fly_pk_development_test' })
    TestBed.runInInjectionContext(() => injectFingerly()).setConsent('denied')
    await render()
    expect(loadMock).toHaveBeenCalledTimes(1)
    expect(loadMock.mock.calls[0]![0]).toMatchObject({ consent: 'denied' })
    expect(identifyMock).not.toHaveBeenCalled()

    loadMock.mockClear()
    TestBed.resetTestingModule()
    application({ apiKey: 'fly_pk_development_test', consent: 'denied', continuity: 'none' })
    TestBed.runInInjectionContext(() => injectFingerly())
    await render()
    expect(loadMock).not.toHaveBeenCalled()
  })

  it('passes agentDetection through to the client', async () => {
    application({ apiKey: 'fly_pk_development_test', consent: 'granted', agentDetection: 'interaction' })
    const fingerly = TestBed.runInInjectionContext(() => injectFingerly())

    await fingerly.identify()

    expect(loadMock).toHaveBeenCalledWith({
      apiKey: 'fly_pk_development_test',
      agentDetection: 'interaction',
      consent: 'granted',
    })
  })

  it('builds the state once for the whole application', async () => {
    application({ apiKey: 'fly_pk_development_test', consent: 'granted' })

    const first = TestBed.runInInjectionContext(() => injectFingerly())
    const second = TestBed.runInInjectionContext(() => injectFingerly())

    // The same object, not two with the same values: one identification per
    // page is a property of the injector, not of a cache.
    expect(second).toBe(first)

    await first.identify()
    await second.identify()

    expect(identifyMock).toHaveBeenCalledTimes(1)
  })
})

describe('injectFingerly', () => {
  it('explains itself when nothing provided it', () => {
    TestBed.configureTestingModule({ providers: [] })

    expect(() => TestBed.runInInjectionContext(() => injectFingerly())).toThrow(
      /No Fingerly provider found/,
    )
    expect(() => TestBed.runInInjectionContext(() => injectFingerly())).toThrow(/provideFingerly/)
  })
})

describe('injectIdentify', () => {
  it('collects after the first render when immediate is set', async () => {
    application({ apiKey: 'fly_pk_development_test', consent: 'granted' })
    const fingerly = TestBed.runInInjectionContext(() => injectIdentify({ immediate: true }))

    // Nothing yet: afterNextRender has not run, which is also why a server
    // render collects nothing.
    expect(fingerly.isReady()).toBe(false)
    expect(identifyMock).not.toHaveBeenCalled()

    await render()

    expect(fingerly.isReady()).toBe(true)
    expect(fingerly.requestId()).toBe('req_1')
    expect(fingerly.isSuspicious()).toBe(true)
    expect(fingerly.isLoading()).toBe(false)
    expect(fingerly.error()).toBeNull()
  })

  it('surfaces everything the server decided', async () => {
    application({ apiKey: 'fly_pk_development_test', consent: 'granted' })
    const fingerly = TestBed.runInInjectionContext(() => injectIdentify({ immediate: true }))

    await render()

    expect(fingerly.visitor()).toEqual({ id: 'vis_1', identifiable: true, isNew: false, confidence: 93 })
    expect(fingerly).not.toHaveProperty('visitorId')
    expect(fingerly).not.toHaveProperty('suspectScore')
    expect(fingerly.duplicate()).toBe(false)
    expect(fingerly.state()).toBe('enriched')
    expect(fingerly.risk()).toEqual({ score: 41, level: 'medium' })
    expect(fingerly).not.toHaveProperty('triggers')
    expect(fingerly).not.toHaveProperty('verdicts')
    expect(fingerly).not.toHaveProperty('reason')
  })

  it('never surfaces why a check went unscored, which only a backend is told', async () => {
    identifyMock.mockResolvedValueOnce({
      ...RESULT,
      state: 'unavailable',
      // As a custom transport might pass it on. The binding does not.
      reason: 'ip-database-not-loaded',
      risk: null,
    })
    application({ apiKey: 'fly_pk_development_test', consent: 'granted' })
    const fingerly = TestBed.runInInjectionContext(() => injectIdentify({ immediate: true }))

    await render()

    expect(fingerly.state()).toBe('unavailable')
    expect(fingerly).not.toHaveProperty('reason')
  })

  it('reads isSuspicious from the server level', async () => {
    identifyMock.mockResolvedValueOnce({ ...RESULT, risk: { score: 2, level: 'low' } })
    application({ apiKey: 'fly_pk_development_test', consent: 'granted' })
    const fingerly = TestBed.runInInjectionContext(() => injectIdentify({ immediate: true }))

    await render()

    expect(fingerly.isSuspicious()).toBe(false)
  })

  it('reports isSuspicious as null when no server scored it', async () => {
    identifyMock.mockResolvedValueOnce({ ...RESULT, risk: null })
    application({ apiKey: 'fly_pk_development_test', consent: 'granted' })
    const fingerly = TestBed.runInInjectionContext(() => injectIdentify({ immediate: true }))

    await render()

    expect(fingerly.isSuspicious()).toBeNull()
  })

  it('reports an unscored, unidentifiable check with risk null and visitor.id null', async () => {
    identifyMock.mockResolvedValueOnce({
      ...RESULT,
      requestId: 'req_unidentifiable',
      visitor: { id: null, identifiable: false, isNew: false, confidence: 0 },
      risk: null,
    })
    application({ apiKey: 'fly_pk_development_test', consent: 'granted' })
    const fingerly = TestBed.runInInjectionContext(() => injectIdentify({ immediate: true }))

    await render()

    expect(fingerly.risk()).toBeNull()
    expect(fingerly.visitor()).toEqual({ id: null, identifiable: false, isNew: false, confidence: 0 })
    expect(fingerly.isSuspicious()).toBeNull()
  })

  it('shares one identification across every component that asks', async () => {
    application({ apiKey: 'fly_pk_development_test', consent: 'granted' })

    const components = [1, 2, 3].map(() =>
      TestBed.runInInjectionContext(() => injectIdentify({ immediate: true })),
    )
    await render()

    expect(identifyMock).toHaveBeenCalledTimes(1)
    for (const component of components) expect(component.requestId()).toBe('req_1')
  })

  it('reuses a finished identification rather than repeating it', async () => {
    application({ apiKey: 'fly_pk_development_test', consent: 'granted' })
    const fingerly = TestBed.runInInjectionContext(() => injectIdentify())

    await fingerly.identify()
    await fingerly.identify()

    expect(identifyMock).toHaveBeenCalledTimes(1)
  })

  it('starts a fresh one on refresh()', async () => {
    application({ apiKey: 'fly_pk_development_test', consent: 'granted' })
    const fingerly = TestBed.runInInjectionContext(() => injectIdentify())

    await fingerly.identify()
    await fingerly.refresh()

    expect(identifyMock).toHaveBeenCalledTimes(2)
  })

  it('reads a tag signal at submission time, not at construction time', async () => {
    application({ apiKey: 'fly_pk_development_test', consent: 'granted' })
    const orderId = signal('order_1')
    const fingerly = TestBed.runInInjectionContext(() => injectIdentify({ tag: orderId }))

    orderId.set('order_2')
    await fingerly.identify()

    expect(identifyMock).toHaveBeenCalledWith({ tag: 'order_2' })
  })

  it('records a failure without leaving an unhandled rejection', async () => {
    identifyMock.mockRejectedValue(new Error('collector exploded'))
    application({ apiKey: 'fly_pk_development_test', consent: 'granted' })
    const fingerly = TestBed.runInInjectionContext(() => injectIdentify({ immediate: true }))

    await render()

    expect(fingerly.error()?.message).toBe('collector exploded')
    expect(fingerly.isReady()).toBe(true)
    expect(fingerly.isLoading()).toBe(false)
  })

  it('stops loading and reports the error when the client cannot be built', async () => {
    // A synchronous throw out of load() used to reach Angular's ErrorHandler
    // instead, and isLoading() stayed true for good.
    loadMock.mockImplementation(() => {
      throw new Error('An SDK key is required')
    })
    application({ apiKey: '', consent: 'granted' })
    const fingerly = TestBed.runInInjectionContext(() => injectIdentify({ immediate: true }))

    await render()

    expect(fingerly.error()?.message).toBe('An SDK key is required')
    expect(fingerly.isLoading()).toBe(false)
  })

  it('retries after a failure rather than serving the rejection forever', async () => {
    identifyMock.mockRejectedValueOnce(new Error('collector exploded'))
    application({ apiKey: 'fly_pk_development_test', consent: 'granted' })
    const fingerly = TestBed.runInInjectionContext(() => injectIdentify())

    await fingerly.identify().catch(() => undefined)
    await fingerly.identify()

    expect(identifyMock).toHaveBeenCalledTimes(2)
    expect(fingerly.requestId()).toBe('req_1')
  })

  it('holds every identification for as long as Retry-After asked', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const limited = Object.assign(new Error('The server refused the submission (429)'), { status: 429, retryable: true, retryAfterMs: 30_000 })
      identifyMock.mockRejectedValue(limited)
      application({ apiKey: 'fly_pk_development_test', consent: 'granted' })
      const fingerly = TestBed.runInInjectionContext(() => injectIdentify())
      await expect(fingerly.identify()).rejects.toBe(limited)

      // Components created with immediate, as route changes bring them.
      for (let i = 0; i < 5; i++) TestBed.runInInjectionContext(() => injectIdentify({ immediate: true }))
      await render()
      await expect(fingerly.refresh()).rejects.toBe(limited)
      expect(identifyMock).toHaveBeenCalledTimes(1)

      vi.setSystemTime(Date.now() + 30_001)
      identifyMock.mockResolvedValue(RESULT)
      await fingerly.refresh()
      expect(identifyMock).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('holds automatic identifications after a transient failure, but not a click', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      identifyMock.mockRejectedValue(Object.assign(new Error('Failed to fetch'), { retryable: true }))
      application({ apiKey: 'fly_pk_development_test', consent: 'granted' })
      TestBed.runInInjectionContext(() => injectIdentify({ immediate: true }))
      await render()
      for (let i = 0; i < 4; i++) TestBed.runInInjectionContext(() => injectIdentify({ immediate: true }))
      await render()
      expect(identifyMock).toHaveBeenCalledTimes(1)

      const fingerly = TestBed.runInInjectionContext(() => injectIdentify())
      await expect(fingerly.identify()).rejects.toThrow('Failed to fetch')
      expect(identifyMock).toHaveBeenCalledTimes(2)

      vi.setSystemTime(Date.now() + 60_001)
      TestBed.runInInjectionContext(() => injectIdentify({ immediate: true }))
      await render()
      expect(identifyMock).toHaveBeenCalledTimes(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it('forwards incognitoDetection="extended", leaves empty requestId null, and shares one run', async () => {
    identifyMock.mockResolvedValue({ ...RESULT, requestId: '', visitor: { id: null, identifiable: false, isNew: false, confidence: 0 } })
    application({
      apiKey: 'fly_pk_development_test',
      consent: 'granted',
      incognitoDetection: 'extended',
    })

    const first = TestBed.runInInjectionContext(() => injectIdentify({ immediate: true }))
    const second = TestBed.runInInjectionContext(() => injectIdentify({ immediate: true }))
    await render()

    expect(identifyMock).toHaveBeenCalledTimes(1)
    expect(identifyMock).toHaveBeenCalledWith({ incognitoDetection: 'extended' })
    expect(first.requestId()).toBeNull()
    expect(first.visitor()?.id).toBeNull()
    expect(second.identified()).toBe(true)
  })
})

describe('the state itself', () => {
  it('hands out signals that a component cannot write to', () => {
    const fingerly = createFingerly({ apiKey: 'fly_pk_development_test' })

    // The writable signals stay in the factory's closure. The state is shared,
    // so a component that could set() it would be changing what every other
    // component sees.
    expect('set' in fingerly.requestId).toBe(false)
    expect('update' in fingerly.isLoading).toBe(false)
  })

  it('keeps no signal report and hands none back, on the first call or a reused one', async () => {
    application({ apiKey: 'fly_pk_development_test', consent: 'granted' })
    const fingerly = TestBed.runInInjectionContext(() => injectIdentify())

    const first = await fingerly.identify()
    const reused = await fingerly.identify()

    expect(first).not.toHaveProperty('report')
    expect(reused).not.toHaveProperty('report')
    expect(first.requestId).toBe(RESULT.requestId)
    expect(fingerly).not.toHaveProperty('report')
    expect(fingerly.identified()).toBe(true)
    expect(fingerly.isReady()).toBe(true)
  })
})

describe('consent', () => {
  it('defaults to pending, so nothing identifies after render until consent is granted', async () => {
    application({ apiKey: 'fly_pk_development_test' })
    const fingerly = TestBed.runInInjectionContext(() => injectIdentify({ immediate: true }))

    await render()

    expect(fingerly.consent()).toBe('pending')
    expect(loadMock).not.toHaveBeenCalled()
    await expect(fingerly.identify()).rejects.toMatchObject({ code: 'consent_required' })
    expect(identifyMock).not.toHaveBeenCalled()

    fingerly.setConsent('granted')
    await render()

    expect(identifyMock).toHaveBeenCalledTimes(1)
  })

  it('waits for consent before identifying after render, then identifies once', async () => {
    application({ apiKey: 'fly_pk_development_test', consent: 'pending' })
    const fingerly = TestBed.runInInjectionContext(() => injectIdentify({ immediate: true }))

    await render()

    // Not even the client: nothing is loaded while the visitor has not answered.
    expect(loadMock).not.toHaveBeenCalled()
    expect(fingerly.consent()).toBe('pending')
    expect(fingerly.error()).toBeNull()

    fingerly.setConsent('granted')
    await render()

    expect(loadMock).toHaveBeenCalledWith({ apiKey: 'fly_pk_development_test', consent: 'granted' })
    expect(identifyMock).toHaveBeenCalledTimes(1)
    expect(fingerly.requestId()).toBe('req_1')

    fingerly.setConsent('denied')
    await render()
    fingerly.setConsent('granted')
    await render()

    expect(identifyMock).toHaveBeenCalledTimes(1)
  })

  it("follows the client's own setConsent", async () => {
    application({ apiKey: 'fly_pk_development_test', consent: 'denied' })
    const fingerly = TestBed.runInInjectionContext(() => injectIdentify({ immediate: true }))
    await render()

    const client = await fingerly.client()
    client.setConsent('granted')
    await render()

    expect(identifyMock).toHaveBeenCalledTimes(1)
    expect(fingerly.consent()).toBe('granted')
  })

  it('surfaces a ConsentError from a manual identify through error', async () => {
    application({ apiKey: 'fly_pk_development_test', consent: 'pending' })
    const fingerly = TestBed.runInInjectionContext(() => injectIdentify())

    await expect(fingerly.identify()).rejects.toMatchObject({ code: 'consent_required' })

    expect(fingerly.error()).toBeInstanceOf(ConsentError)
    expect(identifyMock).not.toHaveBeenCalled()
  })
})

// The server's answers, through the real client rather than a fake result:
// mapping them is exactly what is under test.
const OLD_TRIGGER = { signal: 'automation', group: 'bot', weight: 9, confidence: 'high', reason: 'cdp-artifacts-1' }
const PUBLIC_ANSWERS = [
  ['a score', { risk: { score: 7, level: 'low' } }, { score: 7, level: 'low' }, false],
  ['no score', { risk: null }, null, null],
  ['a flat answer', { visitor_id: 'vis_flat', suspect_score: 7, suspect_level: 'low' }, { score: 7, level: 'low' }, false],
  [
    'a proxy passing signals through',
    { risk: { score: 22, level: 'medium', threshold: 40 }, triggers: [OLD_TRIGGER] },
    { score: 22, level: 'medium' },
    true,
  ],
] as const

async function answering(answer: Record<string, unknown>) {
  const { FingerlyClient } = await import('@fingerly/web-js')
  const transport = { submit: async () => ({ request_id: 'req_public', ...answer }) }
  loadMock.mockImplementation(
    async () => new FingerlyClient({ apiKey: 'fly_pk_development_test', consent: 'granted', transport, sources: [] }),
  )
}

describe('a public response', () => {
  it.each(PUBLIC_ANSWERS)('%s: absent stays null and no signal is surfaced', async (_name, answer, risk, suspicious) => {
    await answering(answer)
    application({ apiKey: 'fly_pk_development_test', consent: 'granted' })
    const fingerly = TestBed.runInInjectionContext(() => injectIdentify({ immediate: true }))
    await render()
    await vi.waitFor(() => expect(fingerly.isReady()).toBe(true))

    expect(fingerly.error()).toBeNull()
    expect(fingerly.requestId()).toBe('req_public')
    expect(fingerly.risk()).toEqual(risk)
    expect(fingerly.isSuspicious()).toBe(suspicious)
    expect(fingerly).not.toHaveProperty('triggers')
    expect(fingerly).not.toHaveProperty('verdicts')
  })
})
