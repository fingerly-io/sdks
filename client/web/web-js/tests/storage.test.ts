// @vitest-environment happy-dom

import type { SourceContext, StorageSignal } from '@fingerly/core'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { storageSource } from '../src/sources/storage.js'

function makeContext(remainingMs: number): SourceContext {
  const deadline = Date.now() + remainingMs
  return {
    signal: new AbortController().signal,
    budgetRemainingMs: () => deadline - Date.now(),
    completed: () => undefined,
    shared: new Map(),
  }
}

function stubStorage(getDirectory: () => Promise<unknown>): void {
  vi.stubGlobal('isSecureContext', true)
  Object.defineProperty(navigator, 'storage', {
    configurable: true,
    value: {
      estimate: () => Promise.resolve({ quota: 10_737_418_240, usage: 0 }),
      getDirectory,
    },
  })
}

function securityError(): Error {
  const error = new Error('Security error when calling GetDirectory')
  error.name = 'SecurityError'
  return error
}

async function run(ctx: SourceContext): Promise<StorageSignal> {
  return (await storageSource.run(ctx)) as StorageSignal
}

// The browser matrix, 2026-12-13: a fixed 200 ms cut lost origin_filesystem on
// every ordinary Chrome, Edge and Firefox window, inside a source that may run
// until the grace period ends.
describe('storageSource origin file system probe', () => {
  afterEach(() => {
    Reflect.deleteProperty(navigator, 'storage')
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('waits for a slow open as long as the source deadline allows', async () => {
    stubStorage(() => new Promise((resolve) => setTimeout(() => resolve({}), 300)))

    const value = await run(makeContext(2000))

    expect(value.origin_filesystem).toBe('ok')
  })

  it('classifies a refusal that arrives after 300 ms', async () => {
    stubStorage(() => new Promise((_, reject) => setTimeout(() => reject(securityError()), 300)))

    const value = await run(makeContext(2000))

    expect(value.origin_filesystem).toBe('refused')
  })

  it('keeps the quota and web-storage answers when the probe never settles', async () => {
    stubStorage(() => new Promise(() => {}))
    const started = Date.now()

    const value = await run(makeContext(250))

    expect(Date.now() - started).toBeLessThan(250)
    expect(value.origin_filesystem).toBeUndefined()
    expect(value.quota).toBe(10_737_418_240)
    expect(typeof value.local_storage).toBe('boolean')
  })
})
