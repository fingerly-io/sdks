/**
 * Readings of the page's clocks, taken
 * only with `continuity: 'device'`, the default, and only in Safari on an iPhone.
 *
 * The readings are raw numbers. What they mean is the server's decision.
 */

import { isIPhoneSafari } from './iphone.js'

/** When a reading was taken and the calendar clock minus the monotonic one then, in ms. */
export type ClockReading = readonly [at: number, offset: number]

/** How long one reading looks for the edges of both clocks. */
const READING_MS = 25
/** Enough turns for any phone's reading, and an end to one whose clock stands still. */
const MAX_TURNS = 5_000_000
/** The pause between two readings, so the page stays responsive. */
const PAUSE_MS = 475
/** The pause once there are enough readings for a first answer. */
const LATER_PAUSE_MS = 1575
const FIRST_READINGS = 17
/** How long a page is read for at most, and the most readings a report carries. */
const SAMPLE_MS = 50_000
const MAX_READINGS = 40
/** Readings older than this are not sent: the page has been open for long. */
const STALE_MS = 10 * 60_000

interface Clocks {
  monotonic(): number
  calendar(): number
}

/** The page's clocks, or `undefined` where there is nothing worth reading. */
function iPhoneClocks(): Clocks | undefined {
  const { performance } = globalThis as { performance?: { now(): number } }
  if (!isIPhoneSafari() || typeof performance?.now !== 'function') return undefined
  return { monotonic: () => performance.now(), calendar: () => Date.now() }
}

/**
 * One reading, or `undefined` when no edge fell where it can be placed.
 */
export function readClock(clocks: Clocks): ClockReading | undefined {
  const offsets: number[] = []
  const start = clocks.monotonic()
  let tick = start
  let calendar = clocks.calendar()
  let turns = 0
  let tickTurn = -1
  let edge: { turn: number; calendar: number } | undefined
  while (turns < MAX_TURNS) {
    const now = clocks.monotonic()
    const date = clocks.calendar()
    turns++
    if (date !== calendar) {
      calendar = date
      edge = { turn: turns, calendar: date }
    }
    if (now === tick) continue
    // Only a whole, uninterrupted tick says where the edge fell inside it.
    if (tickTurn >= 0 && edge && edge.turn >= tickTurn && now - tick <= 1.01) {
      offsets.push(edge.calendar - (tick + ((now - tick) * (edge.turn - tickTurn)) / (turns - tickTurn)))
    }
    tickTurn = turns
    tick = now
    edge = undefined
    if (now - start > READING_MS) break
  }
  offsets.sort((a, b) => a - b)
  const middle = offsets[offsets.length >> 1]
  return middle === undefined ? undefined : [tick, middle]
}

/**
 * Reads the clocks twice a second for eight seconds and then more slowly, for
 * less than a minute in all. A report sent meanwhile carries what there is.
 */
export class ClockSampler {
  #readings: ClockReading[] = []
  #timer: ReturnType<typeof setTimeout> | undefined
  #clocks: Clocks | undefined

  /** Starts a sample, replacing an earlier one. Does nothing outside Safari on an iPhone. */
  start(): void {
    this.stop()
    this.#clocks = iPhoneClocks()
    const clocks = this.#clocks
    if (!clocks) return
    const until = clocks.monotonic() + SAMPLE_MS
    const step = () => {
      this.#timer = undefined
      try {
        const reading = readClock(clocks)
        if (reading) this.#readings.push(reading)
        if (this.#readings.length >= MAX_READINGS || clocks.monotonic() >= until) return
      } catch {
        // A page that replaced a clock with one that throws has no readings.
        return
      }
      this.#timer = setTimeout(step, this.#readings.length < FIRST_READINGS ? PAUSE_MS : LATER_PAUSE_MS)
    }
    this.#timer = setTimeout(step, 0)
  }

  /** Ends the sample and forgets it. */
  stop(): void {
    if (this.#timer !== undefined) clearTimeout(this.#timer)
    this.#timer = undefined
    this.#readings = []
  }

  /**
   * The readings so far, with the first offset as zero, or `undefined` when
   * there are too few to say anything. Stale ones are dropped and a new
   * sample begins, for the next report.
   */
  readings(): ClockReading[] | undefined {
    const first = this.#readings[0]
    const last = this.#readings[this.#readings.length - 1]
    if (!first || !last || !this.#clocks) return undefined
    if (this.#clocks.monotonic() - last[0] > STALE_MS) {
      this.start()
      return undefined
    }
    if (this.#readings.length < 2) return undefined
    return this.#readings.map(([at, offset]) => [at, offset - first[1]])
  }
}
