/**
 * The number the browser gives the last touch on the page, taken only with
 * `continuity: 'device'`, the default, and only in Safari on an iPhone.
 *
 * It is the one thing read from a touch: not where it was, what was under it
 * or when. What the number means is the server's decision.
 */

import { isIPhoneSafari } from './iphone.js'

interface TouchStart {
  readonly isTrusted?: boolean
  readonly changedTouches?: ArrayLike<{ readonly identifier: number }>
}

interface TouchTarget {
  addEventListener(type: 'touchstart', listener: (event: TouchStart) => void, options: object): void
  removeEventListener(type: 'touchstart', listener: (event: TouchStart) => void, options: object): void
}

/** Passive, so a page scrolls as it would; capturing, so no page can hide a touch from it. */
const OPTIONS = { capture: true, passive: true }

/** Remembers the number of the last touch. */
export class TouchCounter {
  #last: number | undefined
  #target: TouchTarget | undefined

  readonly #listen = (event: TouchStart): void => {
    // Only the browser's own touches: a page can make up others.
    if (event.isTrusted !== true) return
    const touches = event.changedTouches
    const identifier = touches?.[touches.length - 1]?.identifier
    if (typeof identifier === 'number' && Number.isInteger(identifier)) this.#last = identifier >>> 0
  }

  /** Starts listening. Does nothing outside Safari on an iPhone, or when it already is. */
  start(): void {
    if (this.#target || !isIPhoneSafari()) return
    const target = (globalThis as { document?: unknown }).document as TouchTarget | undefined
    if (typeof target?.addEventListener !== 'function') return
    target.addEventListener('touchstart', this.#listen, OPTIONS)
    this.#target = target
  }

  /** Stops listening and forgets the number. */
  stop(): void {
    this.#target?.removeEventListener('touchstart', this.#listen, OPTIONS)
    this.#target = undefined
    this.#last = undefined
  }

  /** The number, or `undefined` before the first touch. */
  last(): number | undefined {
    // Zero is what a browser without such a number would say.
    return this.#last || undefined
  }
}
