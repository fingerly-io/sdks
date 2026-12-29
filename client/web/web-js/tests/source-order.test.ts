import { describe, expect, it } from 'vitest'

import { browserSources } from '../src/index.js'

/**
 * Sources that work on the main thread run one after the other, in the order of
 * the list. On a slow machine the font layout alone holds it for seconds, and
 * every critical source behind it was reported as never run. The report then
 * lacked its WebGL values and could not be matched to its own device.
 */
describe('the order of the browser sources', () => {
  const at = (id: string) => {
    const index = browserSources.findIndex((source) => source.id === id)
    expect(index, id).toBeGreaterThanOrEqual(0)
    return index
  }

  it('runs the short WebGL reads before the long canvas and font work', () => {
    for (const short of ['webgl', 'webgl2', 'font_preferences', 'voices']) {
      expect(at(short), short).toBeLessThan(at('canvas'))
      expect(at(short), short).toBeLessThan(at('fonts'))
    }
  })

  it('leaves the font layout as the last critical source', () => {
    const critical = browserSources.filter((source) => source.identityCritical === true)
    expect(critical[critical.length - 1]?.id).toBe('fonts')
  })
})
