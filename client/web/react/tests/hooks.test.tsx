/**
 * The hooks, rendered into a real React tree.
 *
 * `@fingerly/web-js`'s `load()` is mocked, because what is under test here is the
 * React layer - sharing, readiness, StrictMode, suspense, SSR safety - and not
 * whether a canvas hashes. The browser SDK has its own tests for that.
 *
 * `react-dom/client` and `act` directly rather than a testing library: the
 * whole surface is four hooks and a provider, and a dependency whose job is to
 * render a component is not worth carrying for that.
 */

import { Component, StrictMode, Suspense, act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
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
 * The part of a client the store talks to.
 *
 * Consent behaves as the real client's does - notifying on a change, refusing
 * to identify unless granted - because the store's job here is to follow it.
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

const { FingerlyProvider } = await import('../src/context.js')
const { useFingerly } = await import('../src/useFingerly.js')
const { useIdentify } = await import('../src/useIdentify.js')

const RESULT = {
  requestId: 'req_1',
  state: 'enriched',
  duplicate: false,
  visitor: { id: 'vis_1', identifiable: true, isNew: false, confidence: 93 },
  risk: { score: 41, level: 'medium' },
  report: { schema: 1, sources: {}, elapsed_ms: 29 },
}

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

interface Rendered {
  container: HTMLElement
  root: Root
  unmount: () => void
}

function render(ui: ReactNode): Rendered {
  const container = document.createElement('div')
  document.body.appendChild(container)

  let root!: Root
  act(() => {
    root = createRoot(container)
    root.render(ui)
  })

  return { container, root, unmount: () => act(() => root.unmount()) }
}

/**
 * The same, awaited.
 *
 * A tree that suspends has to be mounted inside an awaited `act`: React needs
 * somewhere to schedule the retry the resolved promise triggers, and a
 * synchronous `act` says outright that there will be no such opportunity.
 */
async function renderAsync(ui: ReactNode): Promise<Rendered> {
  const container = document.createElement('div')
  document.body.appendChild(container)

  let root!: Root
  await act(async () => {
    root = createRoot(container)
    root.render(ui)
  })

  return { container, root, unmount: () => act(() => root.unmount()) }
}

/**
 * Render a hook and keep the latest value it returned.
 *
 * A hook has to be called from a component, so this is that component - once,
 * rather than in every test.
 */
function probe<T>(use: () => T): { latest: () => T; element: ReactNode } {
  let latest: T
  const Probe = () => {
    latest = use()
    return null
  }
  return { latest: () => latest, element: <Probe /> }
}

/** Catches a render error so a test can assert on it rather than on a crash. */
class Boundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  override state = { error: null as Error | null }
  static getDerivedStateFromError(error: Error) {
    return { error }
  }
  override render() {
    return this.state.error ? this.state.error.message : this.props.children
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  document.body.innerHTML = ''
  identifyMock.mockResolvedValue(RESULT)
  loadMock.mockImplementation(async (options: { consent?: string }) => fakeClient(options))
})

describe('FingerlyProvider', () => {
  it('does not collect anything on mount', () => {
    const { element } = probe(() => useFingerly())
    render(<FingerlyProvider apiKey="fly_pk_development_test" consent="granted">{element}</FingerlyProvider>)

    // A provider that fingerprinted as it mounted would collect during the
    // first render of every app that installs it, whether or not the page
    // wanted an answer yet.
    expect(loadMock).not.toHaveBeenCalled()
    expect(identifyMock).not.toHaveBeenCalled()
  })

  it('passes the endpoint through, and omits it when unset', async () => {
    const { latest, element } = probe(() => useIdentify())
    render(
      <FingerlyProvider apiKey="fly_pk_development_test" consent="granted" endpoints="http://localhost:8099">
        {element}
      </FingerlyProvider>,
    )

    await act(() => latest().identify())

    expect(loadMock).toHaveBeenCalledWith({ apiKey: 'fly_pk_development_test', endpoints: 'http://localhost:8099', consent: 'granted' })
  })

  it('survives a parent re-render without rebuilding the store', async () => {
    // The props are an object literal, so a naive provider would build a new
    // store on every render of whatever is above it - discarding the
    // identification and collecting again.
    const { latest, element } = probe(() => useIdentify())
    const { root } = render(<FingerlyProvider apiKey="fly_pk_development_test" consent="granted">{element}</FingerlyProvider>)

    await act(() => latest().identify())
    act(() => root.render(<FingerlyProvider apiKey="fly_pk_development_test" consent="granted">{element}</FingerlyProvider>))
    await act(() => latest().identify())

    expect(identifyMock).toHaveBeenCalledTimes(1)
    expect(latest().requestId).toBe('req_1')
  })

  it('keeps the store when endpoints is a new array on every render', async () => {
    // An array literal, or one from a Server Component payload on each
    // router.refresh(), has a new identity per render. Keyed on identity, the
    // store was rebuilt and every component with `immediate` identified again.
    const { latest, element } = probe(() => useIdentify({ immediate: true }))
    const tree = () => (
      <FingerlyProvider apiKey="fly_pk_development_test" consent="granted" endpoints={['/k7x2qm4a']}>
        {element}
      </FingerlyProvider>
    )
    const { root } = render(tree())
    await act(async () => undefined)
    for (let i = 0; i < 5; i++) await act(async () => root.render(tree()))

    expect(loadMock).toHaveBeenCalledTimes(1)
    expect(identifyMock).toHaveBeenCalledTimes(1)
    expect(latest().requestId).toBe('req_1')
  })

  it('accepts a store built elsewhere, for one store per request', async () => {
    const { createFingerlyStore } = await import('../src/store.js')
    const store = createFingerlyStore({
      apiKey: 'pk_request',
      consent: 'granted',
      incognitoDetection: 'extended',
    })

    const { latest, element } = probe(() => useIdentify())
    render(<FingerlyProvider store={store}>{element}</FingerlyProvider>)

    await act(() => latest().identify())

    expect(loadMock).toHaveBeenCalledWith({
      apiKey: 'pk_request',
      consent: 'granted',
      incognitoDetection: 'extended',
    })
  })

  it('starts what the consent of a store built elsewhere allows', async () => {
    const { createFingerlyStore } = await import('../src/store.js')
    const granted = createFingerlyStore({
      apiKey: 'pk_request',
      consent: 'granted',
      agentDetection: 'interaction',
    })
    render(<FingerlyProvider store={granted}>{null}</FingerlyProvider>)
    await vi.waitFor(() => expect(loadMock).toHaveBeenCalledTimes(1))
    expect(granted.getState().consent).toBe('granted')

    loadMock.mockClear()
    const pending = createFingerlyStore({ apiKey: 'pk_other', agentDetection: 'interaction' })
    render(<FingerlyProvider store={pending}>{null}</FingerlyProvider>)
    await act(async () => undefined)
    expect(loadMock).not.toHaveBeenCalled()
  })

  it('passes continuity through from the provider props', async () => {
    const { latest, element } = probe(() => useIdentify())
    render(
      <FingerlyProvider apiKey="pk_sealed" consent="granted" continuity="session">
        {element}
      </FingerlyProvider>,
    )

    await act(() => latest().identify())

    expect(loadMock).toHaveBeenCalledWith({
      apiKey: 'pk_sealed',
      continuity: 'session',
      consent: 'granted',
    })
  })

  it('passes agentDetection through from the provider props', async () => {
    const { latest, element } = probe(() => useIdentify())
    render(
      <FingerlyProvider apiKey="pk_observed" consent="granted" agentDetection="interaction">
        {element}
      </FingerlyProvider>,
    )

    await act(() => latest().identify())

    expect(loadMock).toHaveBeenCalledWith({
      apiKey: 'pk_observed',
      agentDetection: 'interaction',
      consent: 'granted',
    })
  })

  it('builds the client once consent is granted when agentDetection is on, so counting starts then', async () => {
    // The observer starts when the client is built; built at the first
    // identify(), that report would cover nothing the visitor did before it.
    const { latest, element } = probe(() => useFingerly())
    render(
      <FingerlyProvider apiKey="pk_observed" agentDetection="interaction">
        {element}
      </FingerlyProvider>,
    )
    await act(async () => {})
    expect(loadMock).not.toHaveBeenCalled()

    await act(async () => latest().setConsent('granted'))
    expect(loadMock).toHaveBeenCalledTimes(1)
    expect(loadMock).toHaveBeenCalledWith({
      apiKey: 'pk_observed',
      agentDetection: 'interaction',
      consent: 'granted',
    })
    expect(identifyMock).not.toHaveBeenCalled()
  })

  it('builds the client at mount for agentDetection with consent granted as a prop, once under StrictMode', async () => {
    const { element } = probe(() => useFingerly())
    render(
      <StrictMode>
        <FingerlyProvider apiKey="pk_observed" consent="granted" agentDetection="interaction">
          {element}
        </FingerlyProvider>
      </StrictMode>,
    )
    await act(async () => {})
    expect(loadMock).toHaveBeenCalledTimes(1)
    expect(identifyMock).not.toHaveBeenCalled()
  })

  it('builds the client once consent is granted on an iPhone, unless device continuity is off', async () => {
    // Touches and clocks are read from when the client is built, so built at
    // the first identify() that report would carry neither.
    const platform = vi.spyOn(navigator, 'platform', 'get').mockReturnValue('iPhone')
    const { latest, element } = probe(() => useFingerly())
    const { unmount } = render(<FingerlyProvider apiKey="pk_phone">{element}</FingerlyProvider>)
    await act(async () => {})
    expect(loadMock).not.toHaveBeenCalled()
    await act(async () => latest().setConsent('granted'))
    expect(loadMock).toHaveBeenCalledTimes(1)
    expect(identifyMock).not.toHaveBeenCalled()
    unmount()

    loadMock.mockClear()
    render(
      <FingerlyProvider apiKey="pk_phone_without" consent="granted" continuity="none">
        {element}
      </FingerlyProvider>,
    )
    await act(async () => {})
    expect(loadMock).not.toHaveBeenCalled()
    platform.mockRestore()
  })

  it('builds the client on a refusal, which is what removes stored values, unless continuity is off', async () => {
    const { latest, element } = probe(() => useFingerly())
    const { unmount } = render(<FingerlyProvider apiKey="pk_refused">{element}</FingerlyProvider>)
    await act(async () => latest().setConsent('denied'))
    expect(loadMock).toHaveBeenCalledTimes(1)
    expect(loadMock.mock.calls[0]![0]).toMatchObject({ consent: 'denied' })
    expect(identifyMock).not.toHaveBeenCalled()
    unmount()

    loadMock.mockClear()
    render(
      <FingerlyProvider apiKey="pk_refused_without" consent="denied" continuity="none">
        {element}
      </FingerlyProvider>,
    )
    await act(async () => {})
    expect(loadMock).not.toHaveBeenCalled()
  })

  it('keeps building the client lazily when agentDetection is off', async () => {
    const { latest, element } = probe(() => useFingerly())
    render(<FingerlyProvider apiKey="pk_observed">{element}</FingerlyProvider>)
    await act(async () => latest().setConsent('granted'))
    expect(loadMock).not.toHaveBeenCalled()
  })

  it('keeps no signal report in the store and hands none back, on the first call or a reused one', async () => {
    const { createFingerlyStore } = await import('../src/store.js')
    const store = createFingerlyStore({ apiKey: 'pk_request', consent: 'granted' })

    const first = await store.identify()
    const reused = await store.identify()

    expect(first).not.toHaveProperty('report')
    expect(reused).not.toHaveProperty('report')
    expect(first.requestId).toBe('req_1')
    expect(store.getState()).not.toHaveProperty('report')
    expect(store.getState().identified).toBe(true)
  })
})

describe('useFingerly', () => {
  it('explains itself when the provider is missing', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { element } = probe(() => useFingerly())

    const { container } = render(<Boundary>{element}</Boundary>)

    expect(container.textContent).toMatch(/No <FingerlyProvider> found/)
    expect(container.textContent).toMatch(/apiKey/)
  })
})

describe('useIdentify', () => {
  it('collects on mount when immediate is set, and exposes the result', async () => {
    const { latest, element } = probe(() => useIdentify({ immediate: true }))

    await act(async () => {
      render(<FingerlyProvider apiKey="fly_pk_development_test" consent="granted">{element}</FingerlyProvider>)
    })

    expect(latest().isReady).toBe(true)
    expect(latest().isLoading).toBe(false)
    expect(latest().requestId).toBe('req_1')
    expect(latest().error).toBeNull()
  })

  it('surfaces everything the server decided', async () => {
    const { latest, element } = probe(() => useIdentify({ immediate: true }))

    await act(async () => {
      render(<FingerlyProvider apiKey="fly_pk_development_test" consent="granted">{element}</FingerlyProvider>)
    })

    expect(latest().visitor).toEqual({ id: 'vis_1', identifiable: true, isNew: false, confidence: 93 })
    expect(latest().duplicate).toBe(false)
    expect(latest().state).toBe('enriched')
    expect(latest().risk).toEqual({ score: 41, level: 'medium' })
    expect(latest()).not.toHaveProperty('visitorId')
    expect(latest()).not.toHaveProperty('suspectScore')
    expect(latest()).not.toHaveProperty('triggers')
    expect(latest()).not.toHaveProperty('verdicts')
    expect(latest()).not.toHaveProperty('reason')
  })

  it('never surfaces why a check went unscored, which only a backend is told', async () => {
    identifyMock.mockResolvedValueOnce({
      ...RESULT,
      state: 'unavailable',
      // As a custom transport might pass it on. The binding does not.
      reason: 'ip-database-not-loaded',
      risk: null,
    })
    const { latest, element } = probe(() => useIdentify({ immediate: true }))

    await act(async () => {
      render(<FingerlyProvider apiKey="fly_pk_development_test" consent="granted">{element}</FingerlyProvider>)
    })

    expect(latest().state).toBe('unavailable')
    expect(latest()).not.toHaveProperty('reason')
  })

  it('reports an unscored, unidentifiable check with risk null and visitor.id null', async () => {
    identifyMock.mockResolvedValueOnce({
      ...RESULT,
      requestId: 'req_unidentifiable',
      visitor: { id: null, identifiable: false, isNew: false, confidence: 0 },
      risk: null,
    })
    const { latest, element } = probe(() => useIdentify({ immediate: true }))

    await act(async () => {
      render(<FingerlyProvider apiKey="fly_pk_development_test" consent="granted">{element}</FingerlyProvider>)
    })

    expect(latest().risk).toBeNull()
    expect(latest().visitor).toEqual({ id: null, identifiable: false, isNew: false, confidence: 0 })
    expect(latest().isSuspicious).toBeNull()
  })

  it('shares one identification across every component that asks', async () => {
    const a = probe(() => useIdentify({ immediate: true }))
    const b = probe(() => useIdentify({ immediate: true }))
    const c = probe(() => useIdentify({ immediate: true }))

    await act(async () => {
      render(
        <FingerlyProvider apiKey="fly_pk_development_test" consent="granted">
          {a.element}
          {b.element}
          {c.element}
        </FingerlyProvider>,
      )
    })

    // One submission, one answer, three components seeing the same thing.
    expect(identifyMock).toHaveBeenCalledTimes(1)
    expect(a.latest().requestId).toBe('req_1')
    expect(b.latest().requestId).toBe('req_1')
    expect(c.latest().visitor).toEqual(a.latest().visitor)
    expect(c.latest()).not.toHaveProperty('report')
  })

  it('costs one identification under StrictMode, which mounts twice', async () => {
    // React mounts, unmounts and remounts every component in development to
    // surface effects that are not idempotent. This one is: the store hands
    // back the promise it already has.
    const { element } = probe(() => useIdentify({ immediate: true }))

    await act(async () => {
      render(
        <StrictMode>
          <FingerlyProvider apiKey="fly_pk_development_test" consent="granted">{element}</FingerlyProvider>
        </StrictMode>,
      )
    })

    expect(identifyMock).toHaveBeenCalledTimes(1)
  })

  it('reuses a finished identification rather than repeating it', async () => {
    const { latest, element } = probe(() => useIdentify())
    render(<FingerlyProvider apiKey="fly_pk_development_test" consent="granted">{element}</FingerlyProvider>)

    await act(() => latest().identify())
    await act(() => latest().identify())

    expect(identifyMock).toHaveBeenCalledTimes(1)
  })

  it('starts a fresh one on refresh()', async () => {
    const { latest, element } = probe(() => useIdentify())
    render(<FingerlyProvider apiKey="fly_pk_development_test" consent="granted">{element}</FingerlyProvider>)

    await act(() => latest().identify())
    await act(() => latest().refresh())

    expect(identifyMock).toHaveBeenCalledTimes(2)
  })

  it('reads a getter tag at submission time, not at render time', async () => {
    let orderId = 'order_1'
    const { latest, element } = probe(() => useIdentify({ tag: () => orderId }))
    render(<FingerlyProvider apiKey="fly_pk_development_test" consent="granted">{element}</FingerlyProvider>)

    orderId = 'order_2'
    await act(() => latest().identify())

    expect(identifyMock).toHaveBeenCalledWith({ tag: 'order_2' })
  })

  it('records a failure without leaving an unhandled rejection', async () => {
    identifyMock.mockRejectedValue(new Error('collector exploded'))
    const { latest, element } = probe(() => useIdentify({ immediate: true }))

    await act(async () => {
      render(<FingerlyProvider apiKey="fly_pk_development_test" consent="granted">{element}</FingerlyProvider>)
    })

    expect(latest().error?.message).toBe('collector exploded')
    expect(latest().isReady).toBe(true)
    expect(latest().isLoading).toBe(false)
  })

  it('keeps the page up when the client cannot be built', async () => {
    // A missing key used to throw synchronously out of load(), past every
    // .catch, and React unmounted the whole root.
    loadMock.mockImplementation(() => {
      throw new Error('An SDK key is required')
    })
    const { latest, element } = probe(() => useIdentify({ immediate: true }))
    let rendered!: Rendered
    await act(async () => {
      rendered = render(<FingerlyProvider apiKey="" consent="granted"><p>page</p>{element}</FingerlyProvider>)
    })

    expect(rendered.container.textContent).toBe('page')
    expect(latest().error?.message).toBe('An SDK key is required')
    expect(latest().isLoading).toBe(false)
  })

  it('retries after a failure rather than serving the rejection forever', async () => {
    identifyMock.mockRejectedValueOnce(new Error('collector exploded'))
    const { latest, element } = probe(() => useIdentify())
    render(<FingerlyProvider apiKey="fly_pk_development_test" consent="granted">{element}</FingerlyProvider>)

    await act(async () => {
      await latest().identify().catch(() => undefined)
    })
    await act(() => latest().identify())

    expect(identifyMock).toHaveBeenCalledTimes(2)
    expect(latest().requestId).toBe('req_1')
  })

  it('holds every identification for as long as Retry-After asked', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const limited = Object.assign(new Error('The server refused the submission (429)'), { status: 429, retryable: true, retryAfterMs: 30_000 })
      identifyMock.mockRejectedValue(limited)
      const remounts = probe(() => useIdentify({ immediate: true }))
      const shared = probe(() => useIdentify())
      const { root } = render(
        <FingerlyProvider apiKey="fly_pk_development_test" consent="granted">{shared.element}</FingerlyProvider>,
      )
      await act(async () => {
        await shared.latest().identify().catch(() => undefined)
      })
      for (let i = 0; i < 5; i++) {
        await act(async () => root.render(<FingerlyProvider apiKey="fly_pk_development_test" consent="granted">{shared.element}{i % 2 ? remounts.element : null}</FingerlyProvider>))
      }
      await act(async () => {
        await shared.latest().refresh().catch(() => undefined)
      })
      expect(identifyMock).toHaveBeenCalledTimes(1)
      expect(shared.latest().error).toBe(limited)

      vi.setSystemTime(Date.now() + 30_001)
      identifyMock.mockResolvedValue(RESULT)
      await act(() => shared.latest().refresh())
      expect(identifyMock).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('holds automatic identifications after a transient failure, but not a click', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      identifyMock.mockRejectedValue(Object.assign(new Error('Failed to fetch'), { retryable: true }))
      const shared = probe(() => useIdentify())
      const page = probe(() => useIdentify({ immediate: true }))
      const { root } = render(<FingerlyProvider apiKey="fly_pk_development_test" consent="granted">{page.element}</FingerlyProvider>)
      await act(async () => undefined)
      expect(identifyMock).toHaveBeenCalledTimes(1)

      // Unmount and remount the immediate consumer, as a route change does.
      for (let i = 0; i < 4; i++) {
        await act(async () => root.render(<FingerlyProvider apiKey="fly_pk_development_test" consent="granted">{shared.element}</FingerlyProvider>))
        await act(async () => root.render(<FingerlyProvider apiKey="fly_pk_development_test" consent="granted">{shared.element}{page.element}</FingerlyProvider>))
      }
      expect(identifyMock).toHaveBeenCalledTimes(1)

      await act(async () => {
        await shared.latest().identify().catch(() => undefined)
      })
      expect(identifyMock).toHaveBeenCalledTimes(2)

      vi.setSystemTime(Date.now() + 60_001)
      await act(async () => root.render(<FingerlyProvider apiKey="fly_pk_development_test" consent="granted">{shared.element}</FingerlyProvider>))
      await act(async () => root.render(<FingerlyProvider apiKey="fly_pk_development_test" consent="granted">{shared.element}{page.element}</FingerlyProvider>))
      expect(identifyMock).toHaveBeenCalledTimes(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it('forwards incognitoDetection="extended" and shares one run across components', async () => {
    identifyMock.mockResolvedValue({ ...RESULT, visitor: { id: null, identifiable: false, isNew: false, confidence: 0 } })

    const a = probe(() => useIdentify({ immediate: true }))
    const b = probe(() => useIdentify({ immediate: true }))

    await act(async () => {
      render(
        <FingerlyProvider
          apiKey="fly_pk_development_test"
          consent="granted"
          incognitoDetection="extended"
        >
          {a.element}
          {b.element}
        </FingerlyProvider>,
      )
    })

    expect(identifyMock).toHaveBeenCalledTimes(1)
    expect(identifyMock).toHaveBeenCalledWith({ incognitoDetection: 'extended' })
    expect(a.latest().visitor?.id).toBeNull()
    expect(b.latest().identified).toBe(true)
  })

  describe('isSuspicious', () => {
    const withAnswer = async (answer: Record<string, unknown>) => {
      identifyMock.mockResolvedValue({ ...RESULT, ...answer })
      const { latest, element } = probe(() => useIdentify({ immediate: true }))
      await act(async () => {
        render(<FingerlyProvider apiKey="fly_pk_development_test" consent="granted">{element}</FingerlyProvider>)
      })
      return latest
    }

    it('is true for a medium or high server level', async () => {
      expect((await withAnswer({ risk: { score: 60, level: 'high' } }))().isSuspicious).toBe(true)
    })

    it('is false for a low server level', async () => {
      const latest = await withAnswer({ risk: { score: 2, level: 'low' } })
      expect(latest().isSuspicious).toBe(false)
    })

    it('is null when no server scored it, which is not a clean result', async () => {
      expect((await withAnswer({ risk: null }))().isSuspicious).toBeNull()
    })

    it('is null before anything has been collected', () => {
      const { latest, element } = probe(() => useIdentify())
      render(<FingerlyProvider apiKey="fly_pk_development_test" consent="granted">{element}</FingerlyProvider>)

      expect(latest().isSuspicious).toBeNull()
      expect(latest().isReady).toBe(false)
    })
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
    const { latest, element } = probe(() => useIdentify({ immediate: true }))

    await act(async () => {
      render(<FingerlyProvider apiKey="fly_pk_development_test" consent="granted">{element}</FingerlyProvider>)
    })
    await vi.waitFor(() => expect(latest().isReady).toBe(true))

    expect(latest().error).toBeNull()
    expect(latest().requestId).toBe('req_public')
    expect(latest().risk).toEqual(risk)
    expect(latest().isSuspicious).toBe(suspicious)
    expect(latest()).not.toHaveProperty('triggers')
    expect(latest()).not.toHaveProperty('verdicts')
  })
})

describe('suspend', () => {
  it('shows the fallback while collecting, then the answer', async () => {
    let finish!: (result: unknown) => void
    identifyMock.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve
      }),
    )

    const Card = () => {
      const { requestId } = useIdentify({ suspend: true })
      return <span>{requestId}</span>
    }

    const { container } = await renderAsync(
      <FingerlyProvider apiKey="fly_pk_development_test" consent="granted">
        <Suspense fallback={<span>collecting</span>}>
          <Card />
        </Suspense>
      </FingerlyProvider>,
    )

    expect(container.textContent).toBe('collecting')

    await act(async () => {
      finish(RESULT)
    })

    expect(container.textContent).toBe('req_1')
    expect(identifyMock).toHaveBeenCalledTimes(1)
  })

  it('suspends once, however many components read it', async () => {
    const Card = ({ name }: { name: string }) => {
      const { risk } = useIdentify({ suspend: true })
      return <span>{`${name}:${risk?.level} `}</span>
    }

    const { container } = await renderAsync(
      <FingerlyProvider apiKey="fly_pk_development_test" consent="granted">
        <Suspense fallback={<span>collecting</span>}>
          <Card name="incognito" />
          <Card name="automation" />
        </Suspense>
      </FingerlyProvider>,
    )

    // Both components suspended on the same promise, so they came back
    // together and cost one identification between them.
    expect(identifyMock).toHaveBeenCalledTimes(1)
    expect(container.textContent).toBe('incognito:medium automation:medium ')
  })
})

describe('consent', () => {
  it('defaults to pending, so nothing identifies on mount until consent is granted', async () => {
    const identify = probe(() => useIdentify({ immediate: true }))
    const store = probe(() => useFingerly())

    await act(async () => {
      render(
        <FingerlyProvider apiKey="fly_pk_development_test">
          {identify.element}
          {store.element}
        </FingerlyProvider>,
      )
    })

    expect(identify.latest().consent).toBe('pending')
    expect(loadMock).not.toHaveBeenCalled()
    expect(identifyMock).not.toHaveBeenCalled()
    await act(async () => {
      await expect(identify.latest().identify()).rejects.toMatchObject({ code: 'consent_required' })
    })
    expect(identifyMock).not.toHaveBeenCalled()

    await act(async () => store.latest().setConsent('granted'))

    expect(identifyMock).toHaveBeenCalledTimes(1)
  })

  it('waits for consent before identifying on mount, then identifies once', async () => {
    const identify = probe(() => useIdentify({ immediate: true }))
    const store = probe(() => useFingerly())

    await act(async () => {
      render(
        <FingerlyProvider apiKey="fly_pk_development_test" consent="pending">
          {identify.element}
          {store.element}
        </FingerlyProvider>,
      )
    })

    // Not even the client: nothing is loaded while the visitor has not answered.
    expect(loadMock).not.toHaveBeenCalled()
    expect(identify.latest().consent).toBe('pending')
    expect(identify.latest().error).toBeNull()

    await act(async () => store.latest().setConsent('granted'))

    expect(loadMock).toHaveBeenCalledWith({ apiKey: 'fly_pk_development_test', consent: 'granted' })
    expect(identifyMock).toHaveBeenCalledTimes(1)
    expect(identify.latest().requestId).toBe('req_1')

    await act(async () => store.latest().setConsent('denied'))
    await act(async () => store.latest().setConsent('granted'))

    expect(identifyMock).toHaveBeenCalledTimes(1)
  })

  it('follows the consent prop without rebuilding the store', async () => {
    const { latest, element } = probe(() => useIdentify({ immediate: true }))
    let root!: Root
    await act(async () => {
      root = render(<FingerlyProvider apiKey="fly_pk_development_test" consent="pending">{element}</FingerlyProvider>).root
    })
    expect(identifyMock).not.toHaveBeenCalled()

    await act(async () => root.render(<FingerlyProvider apiKey="fly_pk_development_test" consent="granted">{element}</FingerlyProvider>))

    expect(identifyMock).toHaveBeenCalledTimes(1)
    expect(latest().consent).toBe('granted')
    expect(latest().requestId).toBe('req_1')
  })

  it("follows the client's own setConsent", async () => {
    const identify = probe(() => useIdentify({ immediate: true }))
    const store = probe(() => useFingerly())
    await act(async () => {
      render(
        <FingerlyProvider apiKey="fly_pk_development_test" consent="denied">
          {identify.element}
          {store.element}
        </FingerlyProvider>,
      )
    })

    const client = await act(() => store.latest().client())
    await act(async () => client.setConsent('granted'))

    expect(identifyMock).toHaveBeenCalledTimes(1)
    expect(identify.latest().consent).toBe('granted')
  })

  it('surfaces a ConsentError from a manual identify through error', async () => {
    const { latest, element } = probe(() => useIdentify())
    render(<FingerlyProvider apiKey="fly_pk_development_test" consent="pending">{element}</FingerlyProvider>)

    await act(async () => {
      await expect(latest().identify()).rejects.toMatchObject({ code: 'consent_required' })
    })

    expect(latest().error).toBeInstanceOf(ConsentError)
    expect(identifyMock).not.toHaveBeenCalled()
  })

  it('renders the unidentified state instead of suspending until consent is granted', async () => {
    const Card = () => {
      const { identified } = useIdentify({ suspend: true })
      return <span>{identified ? 'identified' : 'waiting'}</span>
    }

    const { container } = await renderAsync(
      <FingerlyProvider apiKey="fly_pk_development_test" consent="pending">
        <Suspense fallback={<span>collecting</span>}>
          <Card />
        </Suspense>
      </FingerlyProvider>,
    )

    expect(container.textContent).toBe('waiting')
    expect(identifyMock).not.toHaveBeenCalled()
  })
})
