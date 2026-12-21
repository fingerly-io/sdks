// @vitest-environment happy-dom

import { describe, expect, it } from 'vitest'

import { load, TransportError } from '../src/index.js'

describe('load()', () => {
  it('rejects a configuration mistake instead of throwing synchronously', async () => {
    let result: Promise<unknown> | undefined
    expect(() => {
      result = load({ apiKey: '' })
    }).not.toThrow()
    await expect(result).rejects.toBeInstanceOf(TransportError)
  })

  it('rejects a malformed endpoint the same way', async () => {
    let result: Promise<unknown> | undefined
    expect(() => {
      result = load({ apiKey: 'fly_pk_development_test', endpoints: 'k7x2qm4a' })
    }).not.toThrow()
    await expect(result).rejects.toBeInstanceOf(TypeError)
  })

  it.each(['fly_sk_development_test', 'fly_px_development_test', 'fly_mk_test'])(
    'rejects the server key %s before anything is sent',
    async (apiKey) => {
      let result: Promise<unknown> | undefined
      expect(() => {
        result = load({ apiKey, consent: 'granted' })
      }).not.toThrow()
      await expect(result).rejects.toMatchObject({ name: 'TransportError', code: 'backend_key' })
    },
  )
})
