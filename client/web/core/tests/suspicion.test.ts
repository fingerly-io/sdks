import { describe, expect, it, vi } from 'vitest'

import { FingerlyClient } from '../src/client.js'
import { isSuspiciousLevel } from '../src/index.js'
import type { Transport } from '../src/transport.js'

function clientAnswering(answer: Record<string, unknown>): FingerlyClient {
  const transport: Transport = { submit: vi.fn(async () => ({ request_id: 'r1', ...answer })) }
  return new FingerlyClient({ apiKey: 'public', consent: 'granted', transport, sources: [] })
}

describe('isSuspicious is the server level, nothing else', () => {
  it.each([
    ['high', true],
    ['medium', true],
    ['low', false],
    [null, null],
    [undefined, null],
    ['', null],
    ['critical', null],
  ] as const)('level %s reads as %s', (level, expected) => {
    expect(isSuspiciousLevel(level)).toBe(expected)
  })
})

describe('identify() answers come from the server', () => {
  it.each([
    ['a low score', { score: 3, level: 'low' }, { score: 3, level: 'low' }, false],
    ['a high score', { score: 90, level: 'high' }, { score: 90, level: 'high' }, true],
    ['a real zero', { score: 0, level: 'low' }, { score: 0, level: 'low' }, false],
    ['a level this version does not know', { score: 95, level: 'critical' }, { score: 95, level: 'critical' }, null],
    ['no risk', undefined, null, null],
    ['an explicit null', null, null, null],
    ['explicit null keys', { score: null, level: null }, null, null],
    ['a score with its level stripped', { score: 12 }, null, null],
    ['a level with its score stripped', { level: 'medium' }, null, null],
    ['a forged score', { score: 'high', level: 7 }, null, null],
    ['a non-finite score', { score: Number.NaN, level: 'low' }, null, null],
    ['an empty level', { score: 4, level: '' }, null, null],
    ['a risk that is not an object', 'high', null, null],
  ])('%s: absent stays null', async (_name, risk, expected, suspicious) => {
    const result = await clientAnswering(risk === undefined ? {} : { risk }).identify()

    expect(result.risk).toEqual(expected)
    expect(isSuspiciousLevel(result.risk?.level)).toBe(suspicious)
  })

  it('never surfaces signal names, even if a proxy passes them through', async () => {
    const result = await clientAnswering({
      risk: { score: 22, level: 'medium', threshold: 40 },
      triggers: [{ signal: 'automation', group: 'bot', weight: 9, confidence: 'high', reason: 'cdp-artifacts-1' }],
    }).identify()

    expect(result.risk).toEqual({ score: 22, level: 'medium' })
    expect(result).not.toHaveProperty('triggers')
    expect(result).not.toHaveProperty('verdicts')
    expect(JSON.stringify({ ...result, report: undefined })).not.toContain('automation')
  })

  it('collect() returns only the raw report without submitting or synthesising verdicts', async () => {
    const transport: Transport = { submit: vi.fn() }
    const client = new FingerlyClient({
      apiKey: 'public',
      consent: 'granted',
      transport,
      sources: [{ id: 'timing', stage: 'prerequisite', run: () => ({ now_resolution: 100 }) }],
    })

    const report = await client.collect()

    expect(transport.submit).not.toHaveBeenCalled()
    expect(report).not.toHaveProperty('triggers')
    expect(report).not.toHaveProperty('verdicts')
    expect(report.sources.timing?.status).toBe('ok')
  })

  it('reports nothing for an unscored answer rather than clean', async () => {
    const result = await clientAnswering({ state: 'unavailable', risk: null }).identify()
    expect(result.risk).toBeNull()
    expect(isSuspiciousLevel(result.risk?.level)).toBeNull()
  })
})

describe('the removed exports', () => {
  it.each([
    'BRAVE_SYNTHETIC_QUOTA',
    'canonicalize',
    'detectAll',
    'detectAutomation',
    'detectEmulator',
    'detectFarm',
    'detectIncognito',
    'detectShields',
    'detectTor',
    'farblesFingerprints',
    'trustedDeviceMemory',
    'unknown',
    'verdictsOf',
    'warnDeprecated',
    'weigh',
  ])('%s is gone', async (name) => {
    expect(await import('../src/index.js')).not.toHaveProperty(name)
  })
})
