/**
 * The timestamps of the motion sensor, taken only with `continuity: 'device'`,
 * the default, and only in a browser on Android that has the sensor open to
 * pages already. The user is never asked for it.
 *
 * Only when a reading was taken is kept, never how the phone moved. The numbers
 * are raw. What they mean is the server's decision.
 */

import { clocksApart, isAndroid, ranOnSince } from './android.js'

/** Sensor timestamps, and a few of them each after the page's own clock, in ms. */
export interface MotionReadings {
  readonly at: readonly number[]
  readonly seen?: readonly (readonly [page: number, sensor: number])[]
}

/** Readings a second. */
const FREQUENCY = 60
/**
 * How much of a sample is of use, how much a report waits for, and how much is
 * taken, in ms.
 */
const USABLE_MS = 1500
const ENOUGH_MS = 2000
const SAMPLE_MS = 3000
/** The most timestamps and pairs a report carries. */
const MAX_READINGS = 400
const MAX_SEEN = 8
/**
 * A gap after which a sample begins again, in ms: a short one when the page was
 * hidden or lost the focus, which closes the sensor. A page that was only busy
 * goes on with its sample.
 */
const CLOSED_MS = 100
const PAUSE_MS = 3000
/** How long the sensor is held open at most, in ms. */
const LIMIT_MS = 10_000
/** A sample older than this is replaced in the background, in ms. */
const STALE_MS = 10 * 60_000

interface Gyroscope {
  timestamp: number | null
  onreading: (() => void) | null
  onerror: (() => void) | null
  start(): void
  stop(): void
}

interface Page {
  readonly Gyroscope?: new (options: { frequency: number }) => Gyroscope
  readonly navigator?: {
    readonly permissions?: { query(descriptor: { name: string }): Promise<{ state: string }> }
  }
  readonly document?: {
    readonly visibilityState?: string
    addEventListener(type: string, listener: () => void): void
    removeEventListener(type: string, listener: () => void): void
  }
  addEventListener?(type: string, listener: () => void): void
  removeEventListener?(type: string, listener: () => void): void
}

const rounded = (ms: number) => Math.round(ms * 1000) / 1000

interface Sample {
  readonly at: number[]
  readonly seen: [number, number][]
  /** {@link clocksApart} when the sample was taken, and when that was. */
  apart: number
  taken: number
}

/** Takes one sample of a few seconds and keeps it. */
export class MotionSampler {
  #kept: Sample | undefined
  /** Ends the sample under way. `undefined` when there is none. */
  #end: (() => void) | undefined
  /** Settles when the sample under way is enough for a report, or has ended. */
  #enough: Promise<void> = Promise.resolve()
  /**
   * Whether no report waits any more: an earlier sample was enough, or the
   * sensor said nothing for as long as it was open.
   */
  #ready = false
  /** Stops watching the page. `undefined` while it is not watched. */
  #unwatch: (() => void) | undefined
  /** Whether the page was hidden or lost the focus since the last reading. */
  #away = false

  /**
   * Begins a sample, now or when the page is next in view. Does nothing
   * elsewhere, while one is under way or while the last still holds. Never
   * throws.
   */
  start(): void {
    try {
      if (isAndroid()) this.#sample()
    } catch {
      // A page that breaks a global has no sample.
    }
  }

  #sample(): void {
    const { Gyroscope, document } = globalThis as Page
    if (this.#end || typeof Gyroscope !== 'function') return
    this.#watch()
    if (document?.visibilityState === 'hidden') return
    const kept = this.#kept
    if (kept && Date.now() - kept.taken < STALE_MS && ranOnSince(kept.apart)) return
    this.#enough = new Promise((enough) => {
      let sensor: Gyroscope | undefined
      let sample: Sample = { at: [], seen: [], apart: 0, taken: 0 }
      const end = () => {
        if (this.#end !== end) return
        this.#end = undefined
        clearTimeout(timer)
        try {
          sensor?.stop()
        } catch {
          // Already stopped.
        }
        enough()
      }
      const timer = setTimeout(() => {
        this.#ready = true
        end()
      }, LIMIT_MS)
      this.#end = end
      const read = () => {
        const at = sensor?.timestamp
        if (this.#end !== end || typeof at !== 'number') return
        const now = performance.now()
        const last = sample.at[sample.at.length - 1]
        // A sample is one piece. What a page kept from before it was hidden is
        // finished as it is when it was enough.
        const gap = last === undefined ? 0 : at - last
        const away = this.#away
        this.#away = false
        if (gap > (away ? CLOSED_MS : PAUSE_MS)) {
          if (this.#kept === sample) return end()
          sample = { at: [], seen: [], apart: 0, taken: 0 }
        }
        sample.at.push(rounded(at))
        if (sample.seen.length < MAX_SEEN) sample.seen.push([rounded(now), rounded(at)])
        sample.taken = Date.now()
        sample.apart = clocksApart()
        const span = at - sample.at[0]!
        if (span >= USABLE_MS) this.#kept = sample
        if (span >= ENOUGH_MS) {
          this.#ready = true
          enough()
        }
        if (span >= SAMPLE_MS || sample.at.length >= MAX_READINGS) end()
      }
      void allowed().then((yes) => {
        if (this.#end !== end) return
        if (!yes) return end()
        try {
          sensor = new Gyroscope({ frequency: FREQUENCY })
          sensor.onreading = read
          sensor.onerror = end
          sensor.start()
        } catch {
          end()
        }
      })
    })
  }

  /** Notes when the page is away, and samples when it is back if need be. */
  #watch(): void {
    const page = globalThis as Page
    const { document } = page
    if (this.#unwatch || !document?.addEventListener) return
    const left = () => {
      this.#away = true
    }
    const seen = () => {
      this.#away = true
      if (document.visibilityState === 'visible') this.start()
    }
    document.addEventListener('visibilitychange', seen)
    page.addEventListener?.('blur', left)
    this.#unwatch = () => {
      document.removeEventListener('visibilitychange', seen)
      page.removeEventListener?.('blur', left)
    }
  }

  /** Ends the sample under way and forgets what there is. */
  stop(): void {
    this.#unwatch?.()
    this.#unwatch = undefined
    this.#end?.()
    this.#kept = undefined
    this.#ready = false
  }

  /** Settles when there is a sample to send, or none to wait for. Never rejects. */
  async first(): Promise<void> {
    if (!this.#ready) await this.#enough
  }

  /** The last sample, or `undefined` before one is long enough to be of use. */
  readings(): MotionReadings | undefined {
    const kept = this.#kept
    if (!kept) return undefined
    try {
      return { at: [...kept.at], ...(ranOnSince(kept.apart) ? { seen: [...kept.seen] } : {}) }
    } catch {
      return undefined
    }
  }
}

/** Whether the page may read the sensor without anybody being asked. */
async function allowed(): Promise<boolean> {
  try {
    const { navigator } = globalThis as Page
    // `gyroscope` stands on its own. Anything but a plain yes is a no.
    return (await navigator?.permissions?.query({ name: 'gyroscope' }))?.state === 'granted'
  } catch {
    return false
  }
}
