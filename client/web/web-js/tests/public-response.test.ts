import { describe, expect, it } from 'vitest'

import { isSuspiciousLevel, load } from '../src/index.js'

const TRIGGER = {
  signal: 'automation' as const,
  group: 'bot',
  weight: 9,
  confidence: 'high' as const,
  reason: 'cdp-artifacts-1',
}

async function identify(answer: Record<string, unknown>) {
  const client = await load({
    apiKey: 'fly_pk_development_test',
    consent: 'granted',
    sources: [],
    transport: { submit: async () => ({ request_id: 'req_public', ...answer }) },
  })
  return client.identify()
}

describe('what a public caller is told', () => {
  it.each([
    ['a score', { risk: { score: 7, level: 'low' } }, { score: 7, level: 'low' }, false],
    ['no score', { risk: null }, null, null],
    [
      'a proxy passing signals and the threshold through',
      { risk: { score: 22, level: 'medium', threshold: 40 }, triggers: [TRIGGER] },
      { score: 22, level: 'medium' },
      true,
    ],
  ] as const)(
    '%s: absent stays null and no signal is surfaced',
    async (_name, answer, risk, suspicious) => {
      const result = await identify(answer)

      expect(result.requestId).toBe('req_public')
      expect(result.risk).toEqual(risk)
      expect(isSuspiciousLevel(result.risk?.level)).toBe(suspicious)
      expect(result).not.toHaveProperty('triggers')
      expect(result).not.toHaveProperty('verdicts')
    },
  )
})
