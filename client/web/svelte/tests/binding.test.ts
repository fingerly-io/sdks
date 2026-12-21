/**
 * The binding, mounted as real components.
 *
 * `@fingerly/web-js`'s `load()` is mocked, because what is under test is the
 * Svelte layer - context, sharing, reactivity, the confidence floor - and not
 * whether a canvas hashes. The browser SDK has its own tests for that.
 *
 * Components rather than direct calls to the exported functions: `$effect`
 * only runs inside a component, and context only exists inside one, so a test
 * that called `useIdentify()` on its own would be testing neither.
 */

import { flushSync, mount, unmount } from 'svelte'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { Fingerly } from '../src/state.svelte.js'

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

const Page = (await import('./fixtures/Page.svelte')).default
const Orphan = (await import('./fixtures/Orphan.svelte')).default

const RESULT = {
  requestId: 'req_1',
  visitor: { id: 'vis_1', identifiable: true, isNew: false, confidence: 93 },
  duplicate: false,
  state: 'enriched',
  risk: { score: 41, level: 'medium' },
  report: { schema: 1, sources: {}, elapsed_ms: 31 },
}

interface Mounted {
  target: HTMLElement
  text: () => string
  // The whole binding surface, not the one method the tests started with: a
  // stub type here would let a field be added to Fingerly and never asserted on.
  state: Fingerly
  /** What setupFingerly() returned: the shared state, without the hook's tag wrapper. */
  shared: Fingerly
  destroy: () => void
}

function render(props: Record<string, unknown>): Mounted {
  const target = document.createElement('div')
  document.body.appendChild(target)

  const component = mount(Page, { target, props }) as unknown as Mounted['state'] & {
    state: Mounted['state']
    shared: Mounted['shared']
  }
  flushSync()

  return {
    target,
    text: () => target.textContent?.replace(/\s+/g, ' ').trim() ?? '',
    state: component.state,
    shared: component.shared,
    destroy: () => void unmount(component),
  }
}

/**
 * Let the mocked promises settle, then let Svelte apply what changed.
 *
 * A macrotask rather than a couple of `await Promise.resolve()`: identifying
 * runs through the client promise, the identify promise and a `finally`, and
 * counting the microtasks between them is a test that breaks whenever that
 * chain gains a link.
 */
async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0))
  flushSync()
}

beforeEach(() => {
  vi.clearAllMocks()
  document.body.innerHTML = ''
  identifyMock.mockResolvedValue(RESULT)
  loadMock.mockImplementation(async (options: { consent?: string }) => fakeClient(options))
})

describe('setupFingerly', () => {
  it('collects nothing on mount', () => {
    render({ options: { apiKey: 'fly_pk_development_test', consent: 'granted' } })

    // Setting up makes the client reachable and no more. A setup that
    // fingerprinted would run during every server render as well.
    expect(loadMock).not.toHaveBeenCalled()
    expect(identifyMock).not.toHaveBeenCalled()
  })

  it('passes the endpoint through, and omits it when unset', async () => {
    const page = render({ options: { apiKey: 'fly_pk_development_test', consent: 'granted', endpoints: 'http://localhost:8099' } })
    await page.state.identify()

    expect(loadMock).toHaveBeenCalledWith({ apiKey: 'fly_pk_development_test', endpoints: 'http://localhost:8099', consent: 'granted' })
  })

  it('passes continuity through to the client', async () => {
    const page = render({ options: { apiKey: 'fly_pk_development_test', consent: 'granted', continuity: 'session' } })
    await page.state.identify()

    expect(loadMock).toHaveBeenCalledWith({ apiKey: 'fly_pk_development_test', continuity: 'session', consent: 'granted' })
  })

  it('builds the client once consent is granted when agentDetection is on, so counting starts then', async () => {
    // The observer starts when the client is built; built at the first
    // identify(), that report would cover nothing the visitor did before it.
    const page = render({ options: { apiKey: 'fly_pk_development_test', agentDetection: 'interaction' } })
    await Promise.resolve()
    expect(loadMock).not.toHaveBeenCalled()

    page.state.setConsent('granted')
    await Promise.resolve()
    expect(loadMock).toHaveBeenCalledTimes(1)
    expect(identifyMock).not.toHaveBeenCalled()
  })

  it('builds the client once consent is granted on an iPhone, unless device continuity is off', async () => {
    // Touches and clocks are read from when the client is built, so built at
    // the first identify() that report would carry neither.
    const platform = vi.spyOn(navigator, 'platform', 'get').mockReturnValue('iPhone')
    const page = render({ options: { apiKey: 'fly_pk_development_test' } })
    await Promise.resolve()
    expect(loadMock).not.toHaveBeenCalled()
    page.state.setConsent('granted')
    await Promise.resolve()
    expect(loadMock).toHaveBeenCalledTimes(1)
    expect(identifyMock).not.toHaveBeenCalled()

    loadMock.mockClear()
    render({ options: { apiKey: 'fly_pk_development_test', consent: 'granted', continuity: 'none' } })
    await Promise.resolve()
    expect(loadMock).not.toHaveBeenCalled()
    platform.mockRestore()
  })

  it('builds the client on a refusal, which is what removes stored values, unless continuity is off', async () => {
    const page = render({ options: { apiKey: 'fly_pk_development_test' } })
    page.state.setConsent('denied')
    await Promise.resolve()
    expect(loadMock).toHaveBeenCalledTimes(1)
    expect(loadMock.mock.calls[0]![0]).toMatchObject({ consent: 'denied' })
    expect(identifyMock).not.toHaveBeenCalled()

    loadMock.mockClear()
    render({ options: { apiKey: 'fly_pk_development_test', consent: 'denied', continuity: 'none' } })
    await Promise.resolve()
    expect(loadMock).not.toHaveBeenCalled()
  })

  it('builds the client at setup for agentDetection with consent granted, and lazily without it', async () => {
    render({ options: { apiKey: 'fly_pk_development_test', consent: 'granted', agentDetection: 'interaction' } })
    await Promise.resolve()
    expect(loadMock).toHaveBeenCalledTimes(1)

    loadMock.mockClear()
    const plain = render({ options: { apiKey: 'fly_pk_development_test' } })
    plain.state.setConsent('granted')
    await Promise.resolve()
    expect(loadMock).not.toHaveBeenCalled()
  })

  it('passes agentDetection through to the client', async () => {
    const page = render({
      options: { apiKey: 'fly_pk_development_test', consent: 'granted', agentDetection: 'interaction' },
    })
    await page.state.identify()

    expect(loadMock).toHaveBeenCalledWith({
      apiKey: 'fly_pk_development_test',
      agentDetection: 'interaction',
      consent: 'granted',
    })
  })
})

describe('useFingerly', () => {
  it('explains itself when nothing was set up', () => {
    const target = document.createElement('div')

    expect(() => mount(Orphan, { target })).toThrow(/No Fingerly context/)
    expect(() => mount(Orphan, { target })).toThrow(/setupFingerly/)
  })
})

describe('useIdentify', () => {
  it('collects on mount when immediate is set, and the template follows', async () => {
    const page = render({ options: { apiKey: 'fly_pk_development_test', consent: 'granted' }, immediate: true })

    expect(page.text()).toContain('ready:false')

    await settle()

    // No store, no subscription, no $ prefix: the template read a property and
    // Svelte re-rendered it.
    expect(page.text()).toContain('ready:true')
    expect(page.text()).toContain('request:req_1')
    expect(page.text()).toContain('suspicious:true')
    expect(page.text()).toContain('loading:false')
  })

  it('surfaces everything the server decided', async () => {
    const page = render({ options: { apiKey: 'fly_pk_development_test', consent: 'granted' } })

    await page.state.identify()

    expect(page.state.visitor).toEqual({ id: 'vis_1', identifiable: true, isNew: false, confidence: 93 })
    expect(page.state.duplicate).toBe(false)
    expect(page.state.state).toBe('enriched')
    expect(page.state.risk).toEqual({ score: 41, level: 'medium' })
    expect(page.state).not.toHaveProperty('visitorId')
    expect(page.state).not.toHaveProperty('suspectScore')
    expect(page.state).not.toHaveProperty('triggers')
    expect(page.state).not.toHaveProperty('verdicts')
    expect(page.state).not.toHaveProperty('reason')
  })

  it('keeps no signal report in state and hands none back, on the first call or a reused one', async () => {
    const page = render({ options: { apiKey: 'fly_pk_development_test', consent: 'granted' } })

    const first = await page.state.identify()
    const reused = await page.state.identify()

    expect(first).not.toHaveProperty('report')
    expect(reused).not.toHaveProperty('report')
    expect(first.requestId).toBe('req_1')
    expect(page.state).not.toHaveProperty('report')
    expect(page.shared).not.toHaveProperty('report')
    expect(page.state.identified).toBe(true)
    expect(page.state.isReady).toBe(true)
  })

  it('never surfaces why a check went unscored, which only a backend is told', async () => {
    identifyMock.mockResolvedValueOnce({
      ...RESULT,
      state: 'unavailable',
      // As a custom transport might pass it on. The binding does not.
      reason: 'ip-database-not-loaded',
      risk: null,
    })
    const page = render({ options: { apiKey: 'fly_pk_development_test', consent: 'granted' } })

    await page.state.identify()

    expect(page.state.state).toBe('unavailable')
    expect(page.state).not.toHaveProperty('reason')
  })

  it('reads isSuspicious from the server level', async () => {
    identifyMock.mockResolvedValueOnce({ ...RESULT, risk: { score: 2, level: 'low' } })
    const page = render({ options: { apiKey: 'fly_pk_development_test', consent: 'granted' } })

    await page.state.identify()
    await settle()

    expect(page.state.isSuspicious).toBe(false)
    expect(page.text()).toContain('suspicious:false')
  })

  it('reports isSuspicious as null when no server scored it', async () => {
    identifyMock.mockResolvedValueOnce({ ...RESULT, risk: null })
    const page = render({ options: { apiKey: 'fly_pk_development_test', consent: 'granted' } })

    await page.state.identify()
    await settle()

    expect(page.state.isSuspicious).toBeNull()
  })

  it('reports an unscored, unidentifiable check with risk null and visitor.id null', async () => {
    identifyMock.mockResolvedValueOnce({
      ...RESULT,
      requestId: 'req_unidentifiable',
      visitor: { id: null, identifiable: false, isNew: false, confidence: 0 },
      risk: null,
    })
    const page = render({ options: { apiKey: 'fly_pk_development_test', consent: 'granted' } })

    await page.state.identify()

    expect(page.state.risk).toBeNull()
    expect(page.state.visitor).toEqual({ id: null, identifiable: false, isNew: false, confidence: 0 })
    expect(page.state.isSuspicious).toBeNull()
  })

  it('shares one identification across every component that asks', async () => {
    const page = render({ options: { apiKey: 'fly_pk_development_test', consent: 'granted' }, immediate: true, children: 3 })
    await settle()

    expect(identifyMock).toHaveBeenCalledTimes(1)

    const children = [...page.target.querySelectorAll('.child')].map((node) => node.textContent)
    expect(children).toEqual(['req_1', 'req_1', 'req_1'])
  })

  it('reuses a finished identification rather than repeating it', async () => {
    const page = render({ options: { apiKey: 'fly_pk_development_test', consent: 'granted' } })

    await page.state.identify()
    await page.state.identify()

    expect(identifyMock).toHaveBeenCalledTimes(1)
  })

  it('starts a fresh one when forced', async () => {
    const page = render({ options: { apiKey: 'fly_pk_development_test', consent: 'granted' } })

    await page.state.identify()
    await page.state.identify({ force: true })

    expect(identifyMock).toHaveBeenCalledTimes(2)
  })

  it('reads a getter tag at submission time', async () => {
    let orderId = 'order_1'
    const page = render({ options: { apiKey: 'fly_pk_development_test', consent: 'granted' }, tag: () => orderId })

    orderId = 'order_2'
    await page.state.identify()

    expect(identifyMock).toHaveBeenCalledWith({ tag: 'order_2' })
  })

  it('records a failure without leaving an unhandled rejection', async () => {
    identifyMock.mockRejectedValue(new Error('collector exploded'))
    const page = render({ options: { apiKey: 'fly_pk_development_test', consent: 'granted' }, immediate: true })

    await settle()

    expect(page.text()).toContain('error:collector exploded')
    expect(page.text()).toContain('ready:true')
  })

  it('keeps working when the client cannot be built', async () => {
    // A synchronous throw out of load() used to escape the effect and leave
    // isLoading stuck at true.
    loadMock.mockImplementation(() => {
      throw new Error('An SDK key is required')
    })
    const page = render({ options: { apiKey: '', consent: 'granted' }, immediate: true })

    await settle()

    expect(page.text()).toContain('error:An SDK key is required')
    expect(page.text()).toContain('loading:false')
  })

  it('retries after a failure rather than serving the rejection forever', async () => {
    identifyMock.mockRejectedValueOnce(new Error('collector exploded'))
    const page = render({ options: { apiKey: 'fly_pk_development_test', consent: 'granted' } })

    await page.state.identify().catch(() => undefined)
    await page.state.identify()

    expect(identifyMock).toHaveBeenCalledTimes(2)
  })

  it('holds every identification for as long as Retry-After asked', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const limited = Object.assign(new Error('The server refused the submission (429)'), { status: 429, retryable: true, retryAfterMs: 30_000 })
      identifyMock.mockRejectedValue(limited)
      const page = render({ options: { apiKey: 'fly_pk_development_test', consent: 'granted' }, immediate: true })
      await settle()

      for (let i = 0; i < 5; i++) await page.shared.identify({ automatic: true }).catch(() => undefined)
      await expect(page.state.refresh()).rejects.toBe(limited)
      expect(identifyMock).toHaveBeenCalledTimes(1)

      vi.setSystemTime(Date.now() + 30_001)
      identifyMock.mockResolvedValue(RESULT)
      await page.state.refresh()
      expect(identifyMock).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('holds automatic identifications after a transient failure, but not a click', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      identifyMock.mockRejectedValue(Object.assign(new Error('Failed to fetch'), { retryable: true }))
      const page = render({ options: { apiKey: 'fly_pk_development_test', consent: 'granted' }, immediate: true })
      await settle()
      // What a component mounting with immediate does, as on a route change.
      for (let i = 0; i < 4; i++) await page.shared.identify({ automatic: true }).catch(() => undefined)
      expect(identifyMock).toHaveBeenCalledTimes(1)

      await expect(page.state.identify()).rejects.toThrow('Failed to fetch')
      expect(identifyMock).toHaveBeenCalledTimes(2)

      vi.setSystemTime(Date.now() + 60_001)
      await page.shared.identify({ automatic: true }).catch(() => undefined)
      expect(identifyMock).toHaveBeenCalledTimes(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it('forwards incognitoDetection="extended", leaves empty requestId null, and shares one run', async () => {
    identifyMock.mockResolvedValue({ ...RESULT, requestId: '', visitor: { id: null, identifiable: false, isNew: false, confidence: 0 } })
    const page = render({
      options: {
        apiKey: 'fly_pk_development_test',
        consent: 'granted',
        incognitoDetection: 'extended',
      },
      immediate: true,
      children: 2,
    })

    await settle()

    expect(identifyMock).toHaveBeenCalledTimes(1)
    expect(identifyMock).toHaveBeenCalledWith({ incognitoDetection: 'extended' })
    expect(page.state.visitor?.id).toBeNull()
    expect(page.text()).toContain('request:-')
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
    const page = render({ options: { apiKey: 'fly_pk_development_test', consent: 'granted' }, immediate: true })
    await vi.waitFor(() => {
      flushSync()
      expect(page.state.isReady).toBe(true)
    })

    expect(page.state.error).toBeNull()
    expect(page.state.requestId).toBe('req_public')
    expect(page.state.risk).toEqual(risk)
    expect(page.state.isSuspicious).toBe(suspicious)
    expect(page.state).not.toHaveProperty('triggers')
    expect(page.state).not.toHaveProperty('verdicts')
  })
})

describe('consent', () => {
  it('defaults to pending, so nothing identifies on mount until consent is granted', async () => {
    const page = render({ options: { apiKey: 'fly_pk_development_test' }, immediate: true })
    await settle()

    expect(page.state.consent).toBe('pending')
    expect(loadMock).not.toHaveBeenCalled()
    await expect(page.state.identify()).rejects.toMatchObject({ code: 'consent_required' })
    expect(identifyMock).not.toHaveBeenCalled()

    page.state.setConsent('granted')
    await settle()

    expect(identifyMock).toHaveBeenCalledTimes(1)
  })

  it('waits for consent before identifying on mount, then identifies once', async () => {
    const page = render({ options: { apiKey: 'fly_pk_development_test', consent: 'pending' }, immediate: true, children: 2 })
    await settle()

    // Not even the client: nothing is loaded while the visitor has not answered.
    expect(loadMock).not.toHaveBeenCalled()
    expect(page.state.consent).toBe('pending')
    expect(page.text()).toContain('request:-')

    page.state.setConsent('granted')
    await settle()

    expect(loadMock).toHaveBeenCalledWith({ apiKey: 'fly_pk_development_test', consent: 'granted' })
    expect(identifyMock).toHaveBeenCalledTimes(1)
    expect(page.text()).toContain('request:req_1')

    page.state.setConsent('denied')
    await settle()
    page.state.setConsent('granted')
    await settle()

    expect(identifyMock).toHaveBeenCalledTimes(1)
  })

  it("follows the client's own setConsent", async () => {
    const page = render({ options: { apiKey: 'fly_pk_development_test', consent: 'denied' }, immediate: true })

    const client = await page.state.client()
    client.setConsent('granted')
    await settle()

    expect(identifyMock).toHaveBeenCalledTimes(1)
    expect(page.state.consent).toBe('granted')
  })

  it('surfaces a ConsentError from a manual identify through error', async () => {
    const page = render({ options: { apiKey: 'fly_pk_development_test', consent: 'pending' } })

    await expect(page.state.identify()).rejects.toMatchObject({ code: 'consent_required' })
    flushSync()

    expect(page.state.error).toBeInstanceOf(ConsentError)
    expect(page.text()).toContain('error:Fingerly needs consent')
    expect(identifyMock).not.toHaveBeenCalled()
  })
})
