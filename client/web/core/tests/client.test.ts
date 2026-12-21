import { describe, expect, it, vi } from 'vitest'

import { FingerlyClient } from '../src/client.js'
import { DEFAULT_BUDGET_MS } from '../src/scheduler.js'
import { SOURCE } from '../src/signals.js'
import type { Source } from '../src/source.js'
import type { Transport } from '../src/transport.js'

describe('FingerlyClient single-pass v3 collection', () => {
  it('runs prerequisite before collect and submits a single v: 3 envelope', async () => {
    const order: string[] = []
    const sources: Source[] = [
      {
        id: SOURCE.engine,
        stage: 'prerequisite',
        run: (ctx) => {
          order.push('engine')
          ctx.shared?.set('gate', 'unlocked')
          return { observed: 'v8' }
        },
      },
      {
        id: SOURCE.canvas,
        stage: 'collect',
        run: (ctx) => {
          order.push('canvas')
          return {
            engineStatus: ctx.completed(SOURCE.engine)?.status,
            gate: ctx.shared?.get('gate'),
          }
        },
      },
      {
        id: SOURCE.storageDurability,
        stage: 'collect',
        optIn: 'extended-incognito',
        run: () => {
          order.push('durability')
          return { ratio: 1 }
        },
      },
    ]

    const submit = vi.fn<Transport['submit']>(async () => ({
      request_id: 'request-1',
      state: 'enriched',
      duplicate: false,
      visitor: { id: 'visitor-1', identifiable: true, is_new: true, confidence: 94 },
      risk: { score: 7, level: 'low' },
    }))
    const transport: Transport = { submit }

    const result = await new FingerlyClient({
      apiKey: 'public',
      consent: 'granted',
      sources,
      transport,
    }).identify({ tag: 'checkout-1' })

    expect(order).toEqual(['engine', 'canvas'])
    expect(submit).toHaveBeenCalledTimes(1)

    const sent = submit.mock.calls[0]![0]
    expect(sent).toMatchObject({
      v: 3,
      sdk: { platform: 'web', version: '1.0.0' },
      consent: 'granted',
      tag: 'checkout-1',
    })
    expect(sent).not.toHaveProperty('token')
    expect(sent).not.toHaveProperty('attest')
    expect(sent.signals).not.toHaveProperty('tiers')
    expect(sent.signals.budget_ms).toBe(DEFAULT_BUDGET_MS)
    expect(sent.signals.sources.canvas).toMatchObject({
      status: 'ok',
      value: { engineStatus: 'ok', gate: 'unlocked' },
    })
    expect(sent.signals.sources.storage_durability).toBeUndefined()

    expect(result).toEqual({
      requestId: 'request-1',
      state: 'enriched',
      duplicate: false,
      visitor: { id: 'visitor-1', identifiable: true, isNew: true, confidence: 94 },
      risk: { score: 7, level: 'low' },
    })
    expect(result).not.toHaveProperty('deferred')
  })

  it('runs opt-in extended incognito sources only when incognitoDetection is extended', async () => {
    const sources: Source[] = [
      { id: SOURCE.storage, stage: 'collect', run: () => ({ quota: 100 }) },
      {
        id: SOURCE.storageDurability,
        stage: 'collect',
        optIn: 'extended-incognito',
        run: () => ({ ratio: 0.25, rounds: 3, honored: false }),
      },
    ]
    const transport: Transport = {
      submit: vi.fn(async () => ({ request_id: 'request-2', visitor: { id: 'visitor-2', identifiable: true } })),
    }
    const client = new FingerlyClient({ apiKey: 'public', consent: 'granted', sources, transport })

    const standardReport = await client.collect()
    expect(standardReport.sources.storage?.status).toBe('ok')
    expect(standardReport.sources.storage_durability).toBeUndefined()

    const extendedReport = await client.collect({ incognitoDetection: 'extended' })
    expect(extendedReport.sources.storage_durability).toMatchObject({
      status: 'ok',
      value: { ratio: 0.25, rounds: 3, honored: false },
    })
    expect(transport.submit).not.toHaveBeenCalled()

    await client.identify({ incognitoDetection: 'extended' })
    const sent = vi.mocked(transport.submit).mock.calls[0]?.[0]
    expect(sent?.signals.sources.storage_durability?.status).toBe('ok')
    expect(transport.submit).toHaveBeenCalledTimes(1)
  })

  it('runs opt-in interaction sources only on a client built with agentDetection interaction', async () => {
    const sources: Source[] = [
      { id: SOURCE.storage, stage: 'collect', run: () => ({ quota: 100 }) },
      {
        id: SOURCE.interaction,
        stage: 'collect',
        optIn: 'agent-interaction',
        run: () => ({ span_s: 3, keydowns: 2 }),
      },
    ]
    const transport: Transport = {
      submit: vi.fn(async () => ({ request_id: 'request-3', visitor: { id: 'visitor-3', identifiable: true } })),
    }

    const off = new FingerlyClient({ apiKey: 'public', consent: 'granted', sources, transport })
    expect((await off.collect()).sources.interaction).toBeUndefined()

    const on = new FingerlyClient({
      apiKey: 'public',
      consent: 'granted',
      sources,
      transport,
      agentDetection: 'interaction',
    })
    expect((await on.collect()).sources.interaction).toMatchObject({
      status: 'ok',
      value: { span_s: 3, keydowns: 2 },
    })
    await on.identify()
    const sent = vi.mocked(transport.submit).mock.calls[0]?.[0]
    expect(sent?.signals.sources.interaction?.status).toBe('ok')

    // Never inside an app's web view.
    const embedded = new FingerlyClient({
      apiKey: 'public',
      consent: 'granted',
      sources: sources.map((source) => ({ ...source, embeddedSafe: true })),
      transport,
      agentDetection: 'interaction',
      embedding: () => 'android-webview',
    })
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    expect((await embedded.collect()).sources.interaction).toBeUndefined()
  })

  it('refuses an agentDetection mode it does not know', () => {
    expect(
      () =>
        new FingerlyClient({
          apiKey: 'public',
          agentDetection: 'everything' as unknown as 'interaction',
        }),
    ).toThrow(TypeError)
  })

  it('names no visitor when the answer has no visitor ID, whatever else it says', async () => {
    const transport: Transport = {
      submit: vi.fn(async () => ({
        request_id: 'request-unidentifiable',
        state: 'enriched',
        duplicate: false,
        visitor: { id: null, identifiable: false, is_new: true, confidence: 80 },
        risk: { score: 64, level: 'high' },
      })),
    }

    const result = await new FingerlyClient({
      apiKey: 'public',
      consent: 'granted',
      transport,
      sources: [],
    }).identify()

    expect(result.visitor).toEqual({ id: null, identifiable: false, isNew: false, confidence: 0 })
    expect(result.risk).toEqual({ score: 64, level: 'high' })
  })

  it('reads the flat answer of a server that sends a top-level visitor_id into the same result', async () => {
    const transport: Transport = {
      submit: vi.fn(async () => ({
        request_id: 'request-flat',
        visitor_id: '',
        visitor_is_new: true,
        visitor_confidence: 80,
        identifiable: false,
        state: 'enriched',
        suspect_score: 64,
        suspect_level: 'high',
      })),
    }

    const result = await new FingerlyClient({
      apiKey: 'public',
      consent: 'granted',
      transport,
      sources: [],
    }).identify()

    expect(result).toEqual({
      requestId: 'request-flat',
      state: 'enriched',
      duplicate: false,
      visitor: { id: null, identifiable: false, isNew: false, confidence: 0 },
      risk: { score: 64, level: 'high' },
    })
  })

  it('keeps the replayed visitor and risk when duplicate is true', async () => {
    const transport: Transport = {
      submit: vi.fn(async () => ({
        request_id: 'request-orig',
        state: 'enriched',
        duplicate: true,
        visitor: { id: 'visitor-replayed', identifiable: true, is_new: false, confidence: 99 },
        risk: { score: 18, level: 'medium' },
      })),
    }

    const result = await new FingerlyClient({
      apiKey: 'public',
      consent: 'granted',
      transport,
      sources: [],
    }).identify()

    expect(result).toEqual({
      requestId: 'request-orig',
      state: 'enriched',
      duplicate: true,
      visitor: { id: 'visitor-replayed', identifiable: true, isNew: false, confidence: 99 },
      risk: { score: 18, level: 'medium' },
    })
  })
})

describe('FingerlyClient unscored answers', () => {
  it('reports the state and no reason, which only a secret key is told', async () => {
    const transport: Transport = {
      submit: vi.fn(async () => ({
        request_id: 'request-1',
        state: 'unavailable',
        visitor: { id: 'visitor-1', identifiable: true, is_new: false, confidence: 90 },
        risk: null,
        reason: 'ip-database-not-loaded',
      })),
    }
    const result = await new FingerlyClient({
      apiKey: 'public',
      consent: 'granted',
      transport,
      sources: [{ id: 'a', stage: 'collect', run: () => 1 }],
    }).identify()
    expect(result.state).toBe('unavailable')
    expect(result.risk).toBeNull()
    expect('reason' in result).toBe(false)
  })
})

describe('FingerlyClient printing', () => {
  it('never shows the key in JSON or inspection', async () => {
    const { inspect } = await import('node:util')
    const client = new FingerlyClient({ apiKey: 'fly_pk_development_secretvalue', endpoints: '/k7x2qm4a' })
    expect(JSON.stringify(client)).not.toContain('secretvalue')
    expect(inspect(client, { depth: 6, showHidden: true })).not.toContain('secretvalue')
    expect(JSON.stringify(client)).toContain('[redacted]')
  })
})

describe('reported version', () => {
  it('matches the package version, which is what support asks a customer for', async () => {
    const { readFileSync } = await import('node:fs')
    const { SDK_VERSION } = await import('../src/version.js')
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
    expect(pkg.version).toBe('1.0.0')
    expect(SDK_VERSION).toBe(pkg.version)
  })
})
