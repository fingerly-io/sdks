// The identification answers of the generated contract (contract/fixtures.json),
// read the way the browser SDK reads them. Every `identify_*` fixture is read:
// a fixture of a shape this file does not know fails the suite, so a new one
// cannot go unread.

import { readFileSync } from 'node:fs'

import { describe, expect, it, vi } from 'vitest'

import { isFlatAnswer, resultOf } from '../src/answer.js'
import { FingerlyClient } from '../src/client.js'
import { BACKEND_KEY_CODE, HttpTransport, TransportError, type SubmitResponse } from '../src/transport.js'
import type { IdentifyResult } from '../src/types.js'

interface Fixture {
  name: string
  schema: string
  status: number
  body: Record<string, unknown>
}

const contract = JSON.parse(
  readFileSync(new URL('../../../../contract/fixtures.json', import.meta.url), 'utf8'),
) as { schema: number; responses: Fixture[] }

const identify = contract.responses.filter((fixture) => fixture.name.startsWith('identify_'))
const grouped = identify.filter((fixture) => fixture.schema === 'IdentifyOut')
const flat = identify.filter((fixture) => fixture.schema === 'IdentifyLegacyFlat')
const backend = identify.filter((fixture) => fixture.schema === 'IdentifyBackendOut')

/** The keys every client answer carries, `null` when not issued. */
const CLIENT_KEYS = [
  'request_id',
  'state',
  'duplicate',
  'visitor',
  'risk',
  'attest_key_status',
  'attest_key_id',
  'next_attestation',
  'next_ticket',
  'next_seal',
  'next_mark',
]

type Body = Record<string, unknown>

function object(value: unknown): Body {
  return value !== null && typeof value === 'object' ? (value as Body) : {}
}

/** The flat answer of a server that predates the grouped one, for the same verdict. */
function toFlat(body: Body): Body {
  const visitor = object(body.visitor)
  const risk = body.risk === null ? null : object(body.risk)
  return {
    request_id: body.request_id,
    state: body.state,
    duplicate: body.duplicate,
    visitor_id: visitor.id ?? '',
    visitor_is_new: visitor.is_new,
    identifiable: visitor.identifiable,
    visitor_confidence: visitor.confidence,
    suspect_score: risk === null ? null : risk.score,
    suspect_level: risk === null ? null : risk.level,
    next_ticket: body.next_ticket,
    next_seal: body.next_seal,
    next_mark: body.next_mark,
  }
}

/** The grouped answer for the verdict a flat answer carries. */
function toGrouped(body: Body): Body {
  const id = typeof body.visitor_id === 'string' && body.visitor_id !== '' ? body.visitor_id : null
  const scored = typeof body.suspect_score === 'number'
  return {
    request_id: body.request_id,
    state: body.state,
    duplicate: body.duplicate === true,
    visitor: {
      id,
      identifiable: body.identifiable,
      is_new: body.visitor_is_new,
      confidence: body.visitor_confidence,
    },
    risk: scored ? { score: body.suspect_score, level: body.suspect_level } : null,
    next_ticket: body.next_ticket ?? null,
    next_seal: null,
    next_mark: null,
  }
}

/** The result a grouped answer must give, written out from the fixture itself. */
function expectedOf(body: Body): IdentifyResult {
  const visitor = object(body.visitor)
  const risk = body.risk === null ? null : object(body.risk)
  const id = typeof visitor.id === 'string' ? visitor.id : null
  return {
    requestId: body.request_id as string,
    state: body.state as string,
    duplicate: body.duplicate as boolean,
    visitor: {
      id,
      identifiable: visitor.identifiable as boolean,
      isNew: id !== null && visitor.is_new === true,
      confidence: id === null ? 0 : (visitor.confidence as number),
    },
    risk: risk === null ? null : { score: risk.score as number, level: risk.level as string },
  }
}

function clientAnswering(body: Body): FingerlyClient {
  const transport = { submit: vi.fn(async () => structuredClone(body) as unknown as SubmitResponse) }
  return new FingerlyClient({ apiKey: 'fly_pk_development_test', consent: 'granted', transport, sources: [] })
}

describe('the contract fixtures', () => {
  it('are schema 2', () => {
    expect(contract.schema).toBe(2)
  })

  it('has a reader in this file for every identify fixture', () => {
    expect(identify.length).toBeGreaterThan(0)
    expect([...grouped, ...flat, ...backend].map((fixture) => fixture.name).sort()).toEqual(
      identify.map((fixture) => fixture.name).sort(),
    )
    expect(grouped.map((fixture) => fixture.name)).toEqual(
      expect.arrayContaining([
        'identify_client',
        'identify_client_hidden',
        'identify_client_unidentifiable',
        'identify_client_replay',
      ]),
    )
    expect(flat.map((fixture) => fixture.name)).toEqual(['identify_legacy_flat'])
  })
})

describe.each(grouped.map((fixture) => [fixture.name, fixture] as const))('%s', (_name, fixture) => {
  it('carries every key of the client contract', () => {
    expect(Object.keys(fixture.body).sort()).toEqual([...CLIENT_KEYS].sort())
    expect(isFlatAnswer(fixture.body)).toBe(false)
  })

  it('reads into the grouped result', async () => {
    const expected = expectedOf(fixture.body)
    expect(resultOf(fixture.body as unknown as SubmitResponse)).toEqual(expected)
    expect(await clientAnswering(fixture.body).identify()).toEqual(expected)
  })

  it('gives the same result as the flat answer for the same verdict', async () => {
    const asFlat = toFlat(fixture.body)
    expect(isFlatAnswer(asFlat)).toBe(true)
    expect(await clientAnswering(asFlat).identify()).toEqual(await clientAnswering(fixture.body).identify())
  })
})

describe.each(flat.map((fixture) => [fixture.name, fixture] as const))('%s', (_name, fixture) => {
  it('is the flat shape, which a top-level visitor_id marks', () => {
    expect(isFlatAnswer(fixture.body)).toBe(true)
  })

  it('reads from its flat keys', async () => {
    expect(await clientAnswering(fixture.body).identify()).toEqual({
      requestId: '0199a963-e400-7000-8000-000000000001',
      state: 'enriched',
      duplicate: false,
      visitor: { id: 'Kq3vT8sWm2Lx9pBn4RcY', identifiable: true, isNew: false, confidence: 96 },
      risk: { score: 30, level: 'medium' },
    })
  })

  it('gives the same result as the grouped answer for the same verdict', async () => {
    const asGrouped = toGrouped(fixture.body)
    expect(isFlatAnswer(asGrouped)).toBe(false)
    expect(await clientAnswering(asGrouped).identify()).toEqual(await clientAnswering(fixture.body).identify())
  })
})

describe.each(backend.map((fixture) => [fixture.name, fixture] as const))('%s', (_name, fixture) => {
  // The server sends this answer only to a secret key called directly, and the
  // browser SDK refuses secret keys, so a page never receives it.
  it('is never asked for: the transport refuses the secret key it answers', () => {
    let failure: unknown
    try {
      new HttpTransport({ apiKey: 'fly_sk_development_test', endpoints: '/k7x2qm4a' })
    } catch (error) {
      failure = error
    }
    expect(failure).toBeInstanceOf(TransportError)
    expect((failure as TransportError).code).toBe(BACKEND_KEY_CODE)
  })

  it('reads, if a custom transport hands it over anyway, as an answer that names no visitor', async () => {
    expect(fixture.body).toHaveProperty('event')
    expect(await clientAnswering(fixture.body).identify()).toEqual({
      requestId: fixture.body.request_id,
      state: '',
      duplicate: fixture.body.duplicate,
      visitor: { id: null, identifiable: false, isNew: false, confidence: 0 },
      risk: null,
    })
  })
})

describe('answers this version does not fully know', () => {
  const base = grouped.find((fixture) => fixture.name === 'identify_client')!.body

  it('ignores keys it does not know, at the top and inside visitor and risk', async () => {
    const extended = {
      ...base,
      later_key: { nested: true },
      visitor: { ...object(base.visitor), kind: 'human' },
      risk: { ...object(base.risk), threshold: 40 },
    }
    expect(await clientAnswering(extended).identify()).toEqual(expectedOf(base))
  })

  it('keeps a state and a level this version does not know', async () => {
    const later = { ...base, state: 'not_yet_a_state', risk: { score: 99, level: 'not_yet_a_level' } }
    const result = await clientAnswering(later).identify()
    expect(result.state).toBe('not_yet_a_state')
    expect(result.risk).toEqual({ score: 99, level: 'not_yet_a_level' })
  })
})
