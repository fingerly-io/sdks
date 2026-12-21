// Every client identification answer of the generated contract, sent through
// the real transport as the server would send it, gives the result the page
// reads; the flat answer of an older server gives the same result for the same
// verdict.

import { readFileSync } from 'node:fs'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { load, SuspectLevel, type IdentifyResult } from '../src/index.js'

interface Fixture {
  name: string
  schema: string
  body: Record<string, unknown>
}

const { responses } = JSON.parse(
  readFileSync(new URL('../../../../contract/fixtures.json', import.meta.url), 'utf8'),
) as { responses: Fixture[] }

const clientAnswers = responses.filter(
  (fixture) => fixture.name.startsWith('identify_') && fixture.schema === 'IdentifyOut',
)

type Body = Record<string, unknown>

function toFlat(body: Body): Body {
  const visitor = body.visitor as Body
  const risk = body.risk as Body | null
  return {
    request_id: body.request_id,
    state: body.state,
    duplicate: body.duplicate,
    visitor_id: visitor.id ?? '',
    visitor_is_new: visitor.is_new,
    identifiable: visitor.identifiable,
    visitor_confidence: visitor.confidence,
    suspect_score: risk?.score ?? null,
    suspect_level: risk?.level ?? null,
    next_ticket: body.next_ticket,
  }
}

async function identifyAnswering(body: Body): Promise<IdentifyResult> {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const sent = JSON.parse(String(init?.body)) as Body
      const answer = sent.op === 'ticket' ? { ticket: 'dGlja2V0', expires_at: '2099-01-01T00:00:00Z' } : body
      return new Response(JSON.stringify(answer), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }),
  )
  const fingerly = await load({
    apiKey: 'fly_pk_development_test',
    consent: 'granted',
    continuity: 'none',
    sources: [],
  })
  return fingerly.identify()
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the client answers of contract/fixtures.json', () => {
  it('are there to read', () => {
    expect(clientAnswers.map((fixture) => fixture.name)).toEqual(
      expect.arrayContaining(['identify_client', 'identify_client_hidden', 'identify_client_unidentifiable']),
    )
  })

  it.each(clientAnswers.map((fixture) => [fixture.name, fixture.body] as const))(
    '%s reads into visitor and risk, and the flat answer gives the same result',
    async (_name, body) => {
      const result = await identifyAnswering(body)
      const visitor = body.visitor as Body
      expect(result.requestId).toBe(body.request_id)
      expect(result.visitor.id).toBe(visitor.id)
      expect(result.visitor.identifiable).toBe(visitor.identifiable)
      expect(result.risk).toEqual(body.risk)
      expect(await identifyAnswering(toFlat(body))).toEqual(result)
    },
  )

  it('lets a page compare the level with the named value', async () => {
    const native = clientAnswers.find((fixture) => fixture.name === 'identify_client_native')!
    const result = await identifyAnswering(native.body)
    expect(result.risk?.level === SuspectLevel.High).toBe(true)
  })
})
