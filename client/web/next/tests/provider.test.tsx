/**
 * The provider and the form field, rendered into a real tree.
 *
 * `@fingerly/web-js`'s `load()` is mocked - what is under test is where the
 * configuration comes from and what reaches the server, not whether a canvas
 * hashes. It is mocked by specifier, so the copy `@fingerly/react` imports is the
 * mocked one too.
 */

import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const identifyMock = vi.fn()
const loadMock = vi.fn()

vi.mock('@fingerly/web-js', async (importActual) => ({
  ...(await importActual<Record<string, unknown>>()),
  load: (...args: unknown[]) => loadMock(...args),
  TransportError: class TransportError extends Error {},
  ConsentError: class ConsentError extends Error {},
}))

/** The part of a client the store talks to, with consent that notifies as the real one does. */
function fakeClient(options: { consent?: string } = {}) {
  const listeners = new Set<(state: string) => void>()
  const client = {
    consent: options.consent ?? 'pending',
    identify: identifyMock,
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

const { FingerlyProvider } = await import('../src/provider.js')
const { useIdentify } = await import('@fingerly/react')
const { FingerlyRequestId } = await import('../src/field.js')
const { REQUEST_ID_FIELD } = await import('../src/field-name.js')

const RESULT = {
  requestId: 'req_1',
  report: { schema: 1, sources: {}, elapsed_ms: 12 },
}

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

function render(ui: ReactNode): { container: HTMLElement; root: Root } {
  const container = document.createElement('div')
  document.body.appendChild(container)

  let root!: Root
  act(() => {
    root = createRoot(container)
    root.render(ui)
  })

  return { container, root }
}

const environment = process.env as Record<string, string | undefined>
const original = { ...environment }

beforeEach(() => {
  vi.clearAllMocks()
  document.body.innerHTML = ''
  identifyMock.mockResolvedValue(RESULT)
  loadMock.mockImplementation(async (options: { consent?: string }) => fakeClient(options))
})

afterEach(() => {
  for (const key of Object.keys(environment)) {
    if (!(key in original)) delete environment[key]
  }
  Object.assign(environment, original)
})

describe('FingerlyProvider', () => {
  it('takes the key from NEXT_PUBLIC_FINGERLY_API_KEY', async () => {
    environment.NEXT_PUBLIC_FINGERLY_API_KEY = 'pk_from_env'

    await act(async () => {
      render(
        <FingerlyProvider consent="granted">
          <FingerlyRequestId />
        </FingerlyProvider>,
      )
    })

    expect(loadMock).toHaveBeenCalledWith({ apiKey: 'pk_from_env', consent: 'granted' })
  })

  it('lets a prop override the environment', async () => {
    environment.NEXT_PUBLIC_FINGERLY_API_KEY = 'pk_from_env'

    await act(async () => {
      render(
        <FingerlyProvider apiKey="pk_from_prop" consent="granted">
          <FingerlyRequestId />
        </FingerlyProvider>,
      )
    })

    expect(loadMock).toHaveBeenCalledWith({ apiKey: 'pk_from_prop', consent: 'granted' })
  })

  it('passes continuity through to the client', async () => {
    await act(async () => {
      render(
        <FingerlyProvider apiKey="pk_from_prop" consent="granted" continuity="session">
          <FingerlyRequestId />
        </FingerlyProvider>,
      )
    })

    expect(loadMock).toHaveBeenCalledWith({
      apiKey: 'pk_from_prop',
      continuity: 'session',
      consent: 'granted',
    })
  })

  it('passes agentDetection through to the client', async () => {
    await act(async () => {
      render(
        <FingerlyProvider apiKey="pk_from_prop" consent="granted" agentDetection="interaction">
          <FingerlyRequestId />
        </FingerlyProvider>,
      )
    })

    expect(loadMock).toHaveBeenCalledWith({
      apiKey: 'pk_from_prop',
      agentDetection: 'interaction',
      consent: 'granted',
    })
  })

  it('says which variable to set when there is no key, and keeps the page up', async () => {
    delete environment.NEXT_PUBLIC_FINGERLY_API_KEY
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    loadMock.mockImplementation(async () => {
      throw new Error('An SDK key is required')
    })

    let container!: HTMLElement
    await act(async () => {
      container = render(
        <FingerlyProvider consent="granted">
          <span>page</span>
          <FingerlyRequestId />
        </FingerlyProvider>,
      ).container
    })

    // The page renders; a missing fraud-signal key must not take it down.
    expect(container.textContent).toBe('page')
    const message = logged.mock.calls.map((call) => String(call[0])).join('\n')
    // The route that always works comes first, because the other one has a
    // condition on it that a reader cannot be expected to know.
    expect(message).toMatch(/apiKey=\{process\.env/)
    expect(message).toMatch(/NEXT_PUBLIC_FINGERLY_API_KEY/)
    expect(message).toMatch(/transpilePackages/)
  })

  it('parses NEXT_PUBLIC_FINGERLY_ENDPOINTS once, so re-renders do not identify again', async () => {
    environment.NEXT_PUBLIC_FINGERLY_API_KEY = 'pk_from_env'
    environment.NEXT_PUBLIC_FINGERLY_ENDPOINTS = '["/k7x2qm4a"]'
    const tree = () => (
      <FingerlyProvider consent="granted">
        <FingerlyRequestId />
      </FingerlyProvider>
    )
    let root!: Root
    await act(async () => {
      root = render(tree()).root
    })
    for (let i = 0; i < 5; i++) await act(async () => root.render(tree()))

    expect(loadMock).toHaveBeenCalledTimes(1)
    expect(loadMock).toHaveBeenCalledWith({ apiKey: 'pk_from_env', endpoints: ['/k7x2qm4a'], consent: 'granted' })
    expect(identifyMock).toHaveBeenCalledTimes(1)
  })

  it('ignores a malformed NEXT_PUBLIC_FINGERLY_ENDPOINTS instead of throwing from render', async () => {
    environment.NEXT_PUBLIC_FINGERLY_API_KEY = 'pk_from_env'
    environment.NEXT_PUBLIC_FINGERLY_ENDPOINTS = 'not json'
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    let container!: HTMLElement
    await act(async () => {
      container = render(<FingerlyProvider consent="granted"><span>page</span></FingerlyProvider>).container
    })

    expect(container.textContent).toBe('page')
    expect(String(logged.mock.calls[0]?.[0])).toMatch(/NEXT_PUBLIC_FINGERLY_ENDPOINTS/)
  })

  it('collects nothing on its own', () => {
    environment.NEXT_PUBLIC_FINGERLY_API_KEY = 'pk_from_env'

    render(
      <FingerlyProvider>
        <span>page</span>
      </FingerlyProvider>,
    )

    expect(loadMock).not.toHaveBeenCalled()
    expect(identifyMock).not.toHaveBeenCalled()
  })
})

describe('the environment read', () => {
  it('is a literal member expression, because Next replaces nothing else', async () => {
    // The regression this pins was found by running the demo, not by a test:
    // the first version read `const env = process.env` and then
    // `env.NEXT_PUBLIC_FINGERLY_API_KEY`, which Next cannot replace while
    // bundling. The server render found the key and hydration threw.
    //
    // Asserted against the source rather than the behaviour, because the
    // behaviour is a bundler's and no unit test has one.
    const { readFile } = await import('node:fs/promises')
    // Relative to the package root, which is where vitest runs from.
    const source = await readFile('src/provider.tsx', 'utf8')

    expect(source).toContain('process.env.NEXT_PUBLIC_FINGERLY_API_KEY')
    expect(source).toContain('process.env.NEXT_PUBLIC_FINGERLY_ENDPOINTS')
    // No hoisting: `= process.env` followed by a property read is the shape
    // that survives the build and breaks in the browser.
    expect(source).not.toMatch(/=\s*process\.env\s*[;\n]/)
  })
})

describe('FingerlyRequestId', () => {
  const provider = (children: ReactNode) => {
    environment.NEXT_PUBLIC_FINGERLY_API_KEY = 'pk_from_env'
    return <FingerlyProvider consent="granted">{children}</FingerlyProvider>
  }

  it('renders the field empty and fills it once identified', async () => {
    const { container } = render(provider(<FingerlyRequestId />))

    const input = container.querySelector('input')
    expect(input?.getAttribute('type')).toBe('hidden')
    expect(input?.getAttribute('name')).toBe(REQUEST_ID_FIELD)
    // Present and empty before the answer arrives, rather than absent: a
    // server can tell "submitted too early" from "no field at all".
    expect((input as HTMLInputElement).value).toBe('')

    await act(async () => undefined)

    expect((container.querySelector('input') as HTMLInputElement).value).toBe('req_1')
  })

  it('keeps no signal report in hook state once the field is filled', async () => {
    let seen: Record<string, unknown> | undefined
    const Probe = () => {
      seen = useIdentify() as unknown as Record<string, unknown>
      return null
    }
    const { container } = render(
      provider(
        <>
          <FingerlyRequestId />
          <Probe />
        </>,
      ),
    )
    await act(async () => undefined)

    expect((container.querySelector('input') as HTMLInputElement).value).toBe('req_1')
    expect(seen?.identified).toBe(true)
    expect(seen).not.toHaveProperty('report')
  })

  it('costs one identification however many fields a page has', async () => {
    await act(async () => {
      render(
        provider(
          <>
            <form>
              <FingerlyRequestId />
            </form>
            <form>
              <FingerlyRequestId />
            </form>
          </>,
        ),
      )
    })

    expect(identifyMock).toHaveBeenCalledTimes(1)
    const values = [...document.querySelectorAll('input')].map((input) => input.value)
    expect(values).toEqual(['req_1', 'req_1'])
  })

  it('takes a field name, for a form that already uses that one', async () => {
    const { container } = render(provider(<FingerlyRequestId name="risk_ref" />))
    await act(async () => undefined)

    expect(container.querySelector('input')?.getAttribute('name')).toBe('risk_ref')
  })

  it('sends the tag the backend will check the event against', async () => {
    render(provider(<FingerlyRequestId tag="signup:att_42" />))
    await act(async () => undefined)

    expect(identifyMock).toHaveBeenCalledTimes(1)
    expect(identifyMock).toHaveBeenCalledWith({ tag: 'signup:att_42' })
  })

  it('defaults to pending, leaving the field empty and sending nothing', async () => {
    environment.NEXT_PUBLIC_FINGERLY_API_KEY = 'pk_from_env'
    const { container } = render(
      <FingerlyProvider>
        <FingerlyRequestId />
      </FingerlyProvider>,
    )
    await act(async () => undefined)

    expect(loadMock).not.toHaveBeenCalled()
    expect(identifyMock).not.toHaveBeenCalled()
    expect((container.querySelector('input') as HTMLInputElement).value).toBe('')
  })

  it('waits for consent before filling the field, then identifies once it is granted', async () => {
    const { container, root } = render(
      <FingerlyProvider apiKey="fly_pk_development_test" consent="pending">
        <FingerlyRequestId />
      </FingerlyProvider>,
    )
    await act(async () => undefined)

    expect(loadMock).not.toHaveBeenCalled()
    expect((container.querySelector('input') as HTMLInputElement).value).toBe('')

    await act(async () =>
      root.render(
        <FingerlyProvider apiKey="fly_pk_development_test" consent="granted">
          <FingerlyRequestId />
        </FingerlyProvider>,
      ),
    )

    expect(loadMock).toHaveBeenCalledWith({ apiKey: 'fly_pk_development_test', consent: 'granted' })
    expect(identifyMock).toHaveBeenCalledTimes(1)
    expect((container.querySelector('input') as HTMLInputElement).value).toBe('req_1')
  })

  it('can be told not to identify, for a form that does it at submit time', () => {
    render(provider(<FingerlyRequestId immediate={false} />))

    expect(identifyMock).not.toHaveBeenCalled()
    expect(document.querySelector('input')).not.toBeNull()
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
    environment.NEXT_PUBLIC_FINGERLY_API_KEY = 'pk_from_env'
    let seen!: { identify: ReturnType<typeof useIdentify> }
    const Probe = () => {
      seen = { identify: useIdentify({ immediate: true }) }
      return null
    }

    await act(async () => {
      render(<FingerlyProvider consent="granted"><Probe /></FingerlyProvider>)
    })
    await vi.waitFor(() => expect(seen.identify.isReady).toBe(true))

    expect(seen.identify.error).toBeNull()
    expect(seen.identify.requestId).toBe('req_public')
    expect(seen.identify.risk).toEqual(risk)
    expect(seen.identify.isSuspicious).toBe(suspicious)
    expect(seen.identify).not.toHaveProperty('triggers')
    expect(seen.identify).not.toHaveProperty('verdicts')
  })

  it('forwards incognitoDetection and exposes visitor.id null on unidentifiable answers', async () => {
    await answering({
      state: 'enriched',
      visitor: { id: null, identifiable: false, is_new: false, confidence: 0 },
      risk: { score: 40, level: 'high' },
    })
    environment.NEXT_PUBLIC_FINGERLY_API_KEY = 'pk_from_env'
    let seen!: ReturnType<typeof useIdentify>
    const Probe = () => {
      seen = useIdentify({ immediate: true })
      return null
    }

    await act(async () => {
      render(
        <FingerlyProvider consent="granted" incognitoDetection="extended">
          <Probe />
        </FingerlyProvider>,
      )
    })
    await vi.waitFor(() => expect(seen.isReady).toBe(true))

    expect(loadMock).toHaveBeenCalledWith({
      apiKey: 'pk_from_env',
      consent: 'granted',
      incognitoDetection: 'extended',
    })
    expect(seen.visitor).toEqual({ id: null, identifiable: false, isNew: false, confidence: 0 })
    expect(seen.risk).toEqual({ score: 40, level: 'high' })
  })
})
