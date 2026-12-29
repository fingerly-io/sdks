/**
 * The single-pass v3 client every browser SDK wraps.
 */

import { resultOf } from './answer.js'
import { isAndroid } from './android.js'
import { ClockSampler } from './clock.js'
import { assertConsentState, ConsentError } from './consent.js'
import {
  assertContinuity,
  clearMark,
  clearSeal,
  loadMark,
  loadSeal,
  sealUsable,
  storeMark,
  storeSeal,
} from './continuity.js'
import { collect, DEFAULT_BUDGET_MS, type ScheduleOptions } from './scheduler.js'
import { own, ownCopy } from './own.js'
import { solvePow } from './pow.js'
import { EMBEDDED_SAFE_SOURCES, SOURCE } from './signals.js'
import type { Source } from './source.js'
import {
  HttpTransport,
  INSPECT,
  readMark,
  readSeal,
  readTicket,
  REDACTED,
  TransportError,
  type SubmitResponse,
  type Transport,
} from './transport.js'
import { MotionSampler } from './motion.js'
import { TouchCounter } from './touch.js'
import { UptimeReader } from './uptime.js'
import type {
  AgentDetection,
  ConsentState,
  Continuity,
  FreshnessTicket,
  IdentifyResult,
  IdentifySubmission,
  IncognitoDetection,
  IntegrityReport,
  SdkPlatform,
  SignalOutcome,
  SignalReport,
} from './types.js'
import { SDK_VERSION } from './version.js'

export const SCHEMA_VERSION = 1

export interface FingerlyClientOptions {
  /** API route version. Defaults to v1. */
  apiVersion?: string
  /**
   * The publishable SDK key (`fly_pk_`), from the dashboard. It is safe in a
   * page. Secret, proxy and management keys are refused.
   */
  apiKey: string
  /** Ordered first-party ingestion URLs. */
  endpoints?: string | readonly string[]
  /** Explicitly use the Fingerly API after custom endpoints fail. */
  fallbackToDefaultEndpoint?: boolean
  /** Which platform this SDK reports as. Set by the wrapping package. */
  platform?: SdkPlatform
  /** The sources to run. Supplied by `@fingerly/web-js`. */
  sources?: readonly Source[]
  /** Produces the tamper findings. Supplied by `@fingerly/web-js`. */
  integrity?: (report: Pick<SignalReport, 'sources'>) => IntegrityReport
  /** Overrides for the scheduler. */
  schedule?: ScheduleOptions
  /** Replaced in tests, and by any SDK that has its own network stack. */
  transport?: Transport
  /**
   * Detects whether the page is running inside an in-app WebView. When a kind
   * is returned, only DPLA-safe non-identifying runtime/integrity sources run,
   * while device-fingerprinting sources are skipped (`F-01`).
   */
  embedding?: () => string | undefined
  /** Whether the visitor has agreed to be identified. Defaults to `pending`. */
  consent?: ConsentState
  /**
   * Whether an identified private window is carried across the reports of one
   * tab. `'none'` keeps nothing in the browser. With `'session'` every report asks for a session seal, and the one the answer
   * carries is kept in `sessionStorage` (one key, for the life of the tab)
   * and sent with the next report. It is read and written only while consent
   * is `granted`, and removed when consent is set to `denied`.
   *
   * `'device'`, the default, is `'session'`, and on iPhone Safari it also
   * recognises the phone on later visits and across its normal and private
   * windows. It keeps one signed value in `localStorage`, under the same
   * consent rules, and takes a few technical readings from when consent is
   * granted. Inside an app's web view it does nothing. Call
   * `identify()` when the visitor acts (a form sent, a sign-in) and not on
   * load, so there is something to read.
   */
  continuity?: Continuity
  /** Default incognito detection mode (`'standard'` or `'extended'`). */
  incognitoDetection?: IncognitoDetection
  /**
   * Observe how the page is operated, for recognising an assistant that
   * drives the visitor's own browser. Off by default; `'interaction'` turns it
   * on.
   *
   * Once consent is `granted`, the browser SDK keeps passive listeners on the
   * page and counts, until the next `identify()` or `collect()`: clicks by
   * pointer type (and mouse clicks with no pointer movement before them or
   * landing on the target's exact centre), pointer moves, key presses (and
   * those under 15 ms apart), input events by kind (typed, pasted, inserted
   * without a key press, replaced, other), pastes, wheel events (and those
   * in round steps of 100 px), scrolls with no wheel, touch or scroll key
   * before them, untrusted click, key and input events, trusted ones while
   * the page has no focus, viewport height steps, and full-page overlays
   * added on top of the page. The report carries those counts, each capped at
   * 10,000, and the number of seconds they cover (the `interaction` source),
   * and the counts start again from zero.
   *
   * It never keeps or sends a coordinate, a key, a field value, page text, an
   * element identifier, a URL or the time of any event. The listeners stop
   * and the counts are dropped when consent is no longer `granted`. Not read
   * inside an app's web view, and not when `sources` is replaced.
   */
  agentDetection?: AgentDetection
}

export interface CollectOptions {
  /** Cancels collection. */
  signal?: AbortSignal
  /**
   * Controls whether opt-in extended incognito probes (`storage_durability`)
   * execute. Defaults to `'standard'`.
   */
  incognitoDetection?: IncognitoDetection
}

export interface IdentifyOptions extends CollectOptions {
  /** Echoed back on the finished event, for the caller's own correlation. */
  tag?: string
}

function consentRefusal(error: unknown): unknown {
  return error instanceof TransportError && error.code === 'consent_required'
    ? new ConsentError('pending')
    : error
}

/** Refuses an `agentDetection` other than absent or `'interaction'`. */
function assertAgentDetection(mode: unknown): asserts mode is AgentDetection | undefined {
  if (mode !== undefined && mode !== 'interaction') {
    throw new TypeError(
      `Fingerly agentDetection must be 'interaction' or left out (received ${JSON.stringify(mode)})`,
    )
  }
}

function isEmbeddedSafeSource(source: Source): boolean {
  const flag = own(source, 'embeddedSafe')
  if (flag === true) return true
  if (flag === false) return false
  return EMBEDDED_SAFE_SOURCES.has(String(own(source, 'id')))
}

function budgetOf(schedule: ScheduleOptions): number {
  const budget = own(schedule, 'budgetMs')
  return typeof budget === 'number' && Number.isFinite(budget) ? budget : DEFAULT_BUDGET_MS
}

/**
 * What the report carries when the tamper layer itself failed. A getter that
 * throws during inspection is recorded as a lie, so identification still
 * submits a report instead of rejecting (`WEB-04`).
 */
function integrityFailure(): IntegrityReport {
  return {
    patched_natives: [],
    lies: [{ id: 'integrity', kind: 'unverified_realm', detail: 'inspection-threw' }],
    engine: {},
  }
}

/** Once per page is enough to tell an integrator; every call would be noise. */
let embeddingWarned = false

/** Only for tests, which need to see the warning more than once. */
export function resetEmbeddingWarning(): void {
  embeddingWarned = false
}

function warnEmbedded(kind: string): void {
  if (embeddingWarned) return
  embeddingWarned = true
  console.warn(
    `Fingerly: this page is running inside an app (${kind}), so device-fingerprinting collectors were skipped. ` +
      'Use the Fingerly iOS or Android SDK in apps.',
  )
}

const EMPTY_INTEGRITY: IntegrityReport = {
  patched_natives: [],
  lies: [],
  engine: {},
}

/** A held ticket is used only while it has at least this long left. */
export const TICKET_MARGIN_MS = 10_000

/**
 * The longest a report waits for its ticket, counted from when the ticket
 * request started. The request runs beside collection, so the wait it adds is
 * at most `max(TICKET_READ_GRACE_MS, TICKET_WAIT_MAX_MS - collection)`; a proof-of-work ticket
 * adds its own solving budget on top. After that the report goes without one
 * and the ticket, if it arrives, is held for the next report.
 *
 * Counted from the request, not from the end of collection: a fixed wait after
 * a fast collection sent the first report from a slow connection (a phone on
 * mobile data, a Tor circuit) without its ticket, every time.
 */
export const TICKET_WAIT_MAX_MS = 2000

/**
 * How long a report still gives its ticket after collection, when collection
 * itself ran past [[TICKET_WAIT_MAX_MS]].
 *
 * A ticket that came back while a slow phone was busy collecting can still be
 * waiting for the page to read it: its network task stays queued behind the
 * collection's own work, and a wait of zero lost it to the timer every time
 * (the browser matrix, 2026-12-14: the answer was in at 0.6 s, collection
 * ended at 3.2 s, and the report went without it). This gives the queue a
 * moment to drain. It costs a report nothing when its ticket is already read,
 * and at most this long when the ticket is really lost.
 */
export const TICKET_READ_GRACE_MS = 250

interface HeldTicket {
  ticket: string
  expiresAtMs: number
  /**
   * Whether the ticket answered an explicit ticket request rather than
   * arriving as an answer's `next_ticket`. A requested ticket can carry
   * evidence the server attached to that round (it may have needed a
   * challenge and a retry, so it often arrives after the report has gone),
   * so it is kept over a `next_ticket` while both are usable.
   */
  requested: boolean
  /** How long the server has a report wait for its readings, in ms. */
  waitMs?: number
  /** The proof of work, solving since the ticket arrived; never rejects. */
  pow?: Promise<string | undefined>
}

/** Whether a held ticket still has more than [[TICKET_MARGIN_MS]] left. */
function usable(ticket: HeldTicket): boolean {
  return ticket.expiresAtMs - Date.now() > TICKET_MARGIN_MS
}

/**
 * A ticket as it arrives. When it asks for proof of work, solving starts
 * here, at once, so it runs beside collection.
 */
function heldTicket(value: unknown, requested: boolean): HeldTicket | undefined {
  const read = readTicket(value)
  if (!read) return undefined
  const held: HeldTicket = { ticket: read.ticket, expiresAtMs: Date.parse(read.expires_at), requested }
  if (read.wait_ms !== undefined) held.waitMs = read.wait_ms
  const bits = read.pow_bits
  if (bits !== undefined) {
    held.pow = Promise.resolve()
      .then(() => solvePow(read.ticket, bits))
      .catch(() => undefined)
  }
  return held
}

/**
 * The ticket, or `undefined` once `deadlineMs` (a `Date.now()` time) passes or
 * the report is cancelled, whichever comes first.
 */
function ticketUnlessLate(
  pending: Promise<HeldTicket | undefined>,
  deadlineMs: number,
  signal: AbortSignal,
): Promise<HeldTicket | undefined> {
  if (signal.aborted) return Promise.resolve(undefined)
  return new Promise((resolve) => {
    const settle = (ticket: HeldTicket | undefined) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      resolve(ticket)
    }
    const abort = () => settle(undefined)
    const timer = setTimeout(abort, Math.max(0, deadlineMs - Date.now()))
    signal.addEventListener('abort', abort, { once: true })
    void pending.then(settle, abort)
  })
}

/** The proof of work, or `undefined` as soon as the report is cancelled. */
function powUnlessAborted(
  pow: Promise<string | undefined>,
  signal: AbortSignal,
): Promise<string | undefined> {
  if (signal.aborted) return Promise.resolve(undefined)
  return new Promise((resolve) => {
    const abort = () => resolve(undefined)
    signal.addEventListener('abort', abort, { once: true })
    void pow.then((value) => {
      signal.removeEventListener('abort', abort)
      resolve(value)
    })
  })
}

/** Settles with the promise, or as soon as the report is cancelled. */
function settledUnlessAborted(pending: Promise<void>, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    const settle = () => {
      signal.removeEventListener('abort', settle)
      resolve()
    }
    signal.addEventListener('abort', settle, { once: true })
    void pending.then(settle, settle)
  })
}

export class FingerlyClient {
  readonly #options: FingerlyClientOptions
  private readonly transport: Transport
  private readonly platform: SdkPlatform
  private consentState: ConsentState
  /**
   * The continuity this client asks for, or `undefined` for none and off the
   * web. Without one it reads and writes no storage, sends none of
   * `continuity`, `seal`, `mark`, `clock`, `touch`, `uptime` and `motion`, and ignores a
   * `next_seal` and a `next_mark`.
   */
  private readonly continuity: Exclude<Continuity, 'none'> | undefined
  /**
   * Present once consent is granted to a page with device continuity, outside
   * an app's web view. Whether it is one is not looked at before that.
   */
  #clock: ClockSampler | undefined
  readonly #touch = new TouchCounter()
  readonly #uptime = new UptimeReader()
  readonly #motion = new MotionSampler()
  private readonly consentListeners = new Set<(state: ConsentState) => void>()
  /**
   * The ticket for this page's next report. In memory only: a ticket is never
   * written to any storage, so it dies with the page.
   */
  #heldTicket: HeldTicket | undefined

  constructor(input: FingerlyClientOptions) {
    // Own properties only (`WEB-09`): an option the caller did not set is
    // undefined here even when `Object.prototype` carries one of that name, so
    // a polluted `endpoints` cannot redirect the report.
    const options = ownCopy(input) as FingerlyClientOptions
    const consent = options.consent ?? 'pending'
    assertConsentState(consent)
    this.consentState = consent
    const continuity = options.continuity ?? 'device'
    assertContinuity(continuity)
    assertAgentDetection(options.agentDetection)
    this.#options = options
    this.platform = options.platform ?? 'web'
    this.continuity = continuity === 'none' || this.platform !== 'web' ? undefined : continuity
    if (consent === 'granted') this.startClock()
    // The answer may be from an earlier visit's banner, or given before the
    // client was built: what an earlier page kept goes either way.
    else if (consent === 'denied') this.#forget()
    this.transport =
      options.transport ??
      new HttpTransport({
        ...(options.apiVersion === undefined ? {} : { apiVersion: options.apiVersion }),
        apiKey: options.apiKey,
        ...(options.endpoints === undefined ? {} : { endpoints: options.endpoints }),
        ...(options.fallbackToDefaultEndpoint === undefined
          ? {}
          : { fallbackToDefaultEndpoint: options.fallbackToDefaultEndpoint }),
      })
  }

  toJSON(): Record<string, unknown> {
    return {
      apiKey: REDACTED,
      platform: this.platform,
      consent: this.consentState,
      transport: this.transport instanceof HttpTransport ? this.transport : 'custom',
    }
  }

  [INSPECT](): Record<string, unknown> {
    return this.toJSON()
  }

  get consent(): ConsentState {
    return this.consentState
  }

  /** A visitor who said no keeps nothing of ours in the browser. */
  #forget(): void {
    if (!this.continuity) return
    clearSeal()
    if (this.continuity === 'device') clearMark()
  }

  setConsent(state: ConsentState): void {
    assertConsentState(state)
    if (state === this.consentState) return
    this.consentState = state
    if (state === 'denied') this.#forget()
    if (state === 'granted') this.startClock()
    else {
      this.#clock?.stop()
      this.#touch.stop()
      this.#uptime.stop()
      this.#motion.stop()
    }

    for (const listener of [...this.consentListeners]) {
      try {
        listener(state)
      } catch (error) {
        setTimeout(() => {
          throw error
        }, 0)
      }
    }
  }

  onConsentChange(listener: (state: ConsentState) => void): () => void {
    this.consentListeners.add(listener)
    return () => {
      this.consentListeners.delete(listener)
    }
  }

  private requireConsent(): void {
    if (this.consentState !== 'granted') throw new ConsentError(this.consentState)
  }

  private consentScope(signal: AbortSignal | undefined): { signal: AbortSignal; close(): void } {
    const controller = new AbortController()
    const abort = () => controller.abort()
    if (signal?.aborted) abort()
    else signal?.addEventListener('abort', abort, { once: true })
    const unsubscribe = this.onConsentChange((state) => {
      if (state !== 'granted') abort()
    })
    return {
      signal: controller.signal,
      close: () => {
        unsubscribe()
        signal?.removeEventListener('abort', abort)
      },
    }
  }

  /**
   * Collect and submit in a single `v: 3` round trip.
   */
  async identify(input: IdentifyOptions = {}): Promise<IdentifyResult> {
    this.requireConsent()
    const options = ownCopy(input) as IdentifyOptions
    const scope = this.consentScope(options.signal)
    try {
      return await this.identifyWithConsent(options, scope.signal)
    } finally {
      scope.close()
    }
  }

  /** Begins taking the readings. Only called with consent granted. */
  private startClock(): void {
    if (this.continuity !== 'device' || this.#options.embedding?.()) return
    this.#clock ??= new ClockSampler()
    this.#clock.start()
    this.#touch.start()
    this.#uptime.read()
    this.#motion.start()
  }

  /**
   * Waits for the readings of a page that identifies as it opens. On Android
   * only for as long as the server asks for, counted from when identification
   * began, so that most of it passes during collection.
   */
  #measured(began: number, waitMs: number, signal: AbortSignal): Promise<void> {
    if (!isAndroid()) return settledUnlessAborted(this.#uptime.first(), signal)
    // A calendar clock that is set back must not make it longer.
    const left = Math.min(waitMs, began + waitMs - Date.now())
    if (left <= 0) return Promise.resolve()
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, left)
    })
    const ready = Promise.all([this.#motion.first(), this.#uptime.first()]).then(() => undefined)
    return settledUnlessAborted(Promise.race([ready, late]), signal).finally(() => clearTimeout(timer))
  }

  private async identifyWithConsent(
    options: IdentifyOptions,
    signal: AbortSignal,
  ): Promise<IdentifyResult> {
    const incognitoDetection =
      options.incognitoDetection ?? this.#options.incognitoDetection ?? 'standard'
    // Read here, after the consent check in `identify()`: nothing is read from
    // the device, storage included, before consent is granted.
    // Device continuity has no clock sampler inside an app's web view, and
    // asks for nothing there. An app may show itself only after the page began.
    if (this.#clock && this.#options.embedding?.()) {
      this.#clock.stop()
      this.#clock = undefined
      this.#touch.stop()
      this.#uptime.stop()
      this.#motion.stop()
    }
    // Again, so that they are fresh. Beside collection, and waited for only
    // when there are none yet, which is a page that identifies as it opens:
    // without them a private window there often gets no visitor.
    if (this.#clock) {
      this.#uptime.read()
      this.#motion.start()
    }
    const began = Date.now()
    const continuity = this.continuity === 'device' && !this.#clock ? undefined : this.continuity
    const seal = continuity ? loadSeal() : undefined
    const mark = this.#clock ? loadMark() : undefined
    // The ticket request runs beside collection, so it adds no round trip.
    const ticketDeadline = Date.now() + TICKET_WAIT_MAX_MS
    const pendingTicket = this.ticketFor(signal)
    let sentTicket: HeldTicket | undefined
    let ticketPow: string | undefined
    let report: SignalReport
    try {
      report = await this.collectReport(incognitoDetection, signal)
      this.requireConsent()
      const waitUntil = Math.max(ticketDeadline, Date.now() + TICKET_READ_GRACE_MS)
      sentTicket = await ticketUnlessLate(pendingTicket, waitUntil, signal)
      this.requireConsent()
      // Solving started when the ticket arrived and ends by its own budget.
      if (sentTicket?.pow) ticketPow = await powUnlessAborted(sentTicket.pow, signal)
      this.requireConsent()
      if (this.#clock) await this.#measured(began, sentTicket?.waitMs ?? 0, signal)
      this.requireConsent()
    } finally {
      // A ticket this report did not send (it came too late, or collection
      // failed) is still unused, so it is kept for the next report.
      void pendingTicket.then((ticket) => {
        if (ticket !== undefined && ticket !== sentTicket) this.holdTicket(ticket)
      })
    }

    const clock = this.#clock?.readings()
    const touch = this.#touch.last()
    const uptime = this.#uptime.readings()
    const motion = this.#motion.readings()
    const submission: IdentifySubmission = {
      v: 3,
      sdk: { platform: this.platform, version: SDK_VERSION },
      consent: this.consentState,
      signals: report,
      ...(typeof options.tag === 'string' && options.tag !== '' ? { tag: options.tag } : {}),
      ...(sentTicket === undefined ? {} : { ticket: sentTicket.ticket }),
      ...(sentTicket === undefined || ticketPow === undefined ? {} : { ticket_pow: ticketPow }),
      ...(continuity === undefined ? {} : { continuity }),
      ...(seal === undefined ? {} : { seal }),
      ...(mark === undefined ? {} : { mark }),
      ...(clock === undefined ? {} : { clock }),
      ...(touch === undefined ? {} : { touch }),
      ...(uptime === undefined ? {} : { uptime }),
      ...(motion === undefined ? {} : { motion }),
    }

    let response: SubmitResponse
    try {
      response = await this.transport.submit(submission, signal)
    } catch (error) {
      this.requireConsent()
      throw consentRefusal(error)
    }

    // Own fields of the answer only (`WEB-09`): a field the server left out
    // (for example the score on a key that hides it) stays absent. The answer
    // is grouped, or flat when it has a top-level `visitor_id`.
    const answer = ownCopy(response)
    if (this.platform === 'web') {
      const next = heldTicket(answer.next_ticket, false)
      if (next) this.holdTicket(next)
    }
    // A replayed answer is the stored verdict of an earlier request and never
    // carries a seal, so it says nothing about the one held.
    if (continuity && answer.duplicate !== true) this.keepSeal(answer.next_seal)
    // A mark stays valid until the server sends another one.
    const nextMark = this.#clock && this.consentState === 'granted' ? readMark(answer.next_mark) : undefined
    if (nextMark !== undefined) storeMark(nextMark)
    return resultOf(answer)
  }

  /**
   * What an answer leaves in `sessionStorage`: its `next_seal`, replacing the
   * one held, or nothing. An answer without a usable `next_seal` means the
   * server did not honour or renew the seal, so the held one is stale and is
   * removed. Storage is left alone once consent is no longer `granted`:
   * setting it to `denied` has already removed the seal.
   */
  private keepSeal(value: unknown): void {
    if (this.consentState !== 'granted') return
    const next = readSeal(value)
    if (next && sealUsable(next)) storeSeal(next)
    else clearSeal()
  }

  /**
   * The ticket for one report: the held one while it has more than
   * [[TICKET_MARGIN_MS]] left, otherwise a fresh request. Resolves to
   * `undefined` on any failure and never rejects, so a ticket can never block
   * or fail identification. Native platforms never carry a ticket.
   */
  private ticketFor(signal: AbortSignal): Promise<HeldTicket | undefined> {
    if (this.platform !== 'web') return Promise.resolve(undefined)

    // Single use: a held ticket is taken, so a concurrent call cannot send it too.
    const held = this.#heldTicket
    this.#heldTicket = undefined
    if (held && usable(held)) return Promise.resolve(held)

    const transport = this.transport
    if (typeof transport.ticket !== 'function') return Promise.resolve(undefined)
    try {
      return Promise.resolve(
        transport.ticket({ v: 3, op: 'ticket', sdk: { platform: 'web', version: SDK_VERSION } }, signal),
      ).then(
        (answer: FreshnessTicket) => heldTicket(answer, true),
        () => undefined,
      )
    } catch {
      return Promise.resolve(undefined)
    }
  }

  /**
   * Keeps one ticket for the next report. A usable requested ticket wins over
   * a `next_ticket`, whichever arrived first and whichever expires later:
   * expiry has whole-second resolution, so a requested ticket that arrives
   * late would otherwise lose to the `next_ticket` of the report it missed.
   * Between two of the same kind, the later expiry wins.
   */
  private holdTicket(ticket: HeldTicket): void {
    const current = this.#heldTicket
    if (!current || !usable(current)) {
      this.#heldTicket = ticket
      return
    }
    if (!usable(ticket)) return
    if (ticket.requested !== current.requested) {
      if (ticket.requested) this.#heldTicket = ticket
      return
    }
    if (ticket.expiresAtMs > current.expiresAtMs) this.#heldTicket = ticket
  }

  /**
   * Run the sources and assemble the report locally, without submitting.
   */
  async collect(input: CollectOptions = {}): Promise<SignalReport> {
    this.requireConsent()
    const options = ownCopy(input) as CollectOptions
    const scope = this.consentScope(options.signal)
    try {
      const incognitoDetection =
        options.incognitoDetection ?? this.#options.incognitoDetection ?? 'standard'
      const report = await this.collectReport(incognitoDetection, scope.signal)
      this.requireConsent()
      return report
    } finally {
      scope.close()
    }
  }

  private async collectReport(
    incognitoDetection: IncognitoDetection,
    signal?: AbortSignal,
  ): Promise<SignalReport> {
    const embeddedKind = this.#options.embedding?.()
    if (embeddedKind) {
      warnEmbedded(embeddedKind)
    }

    const sources = this.#options.sources ?? []
    const outerFilter = own(this.#options.schedule, 'filter')
    const filter = embeddedKind
      ? (source: Source) =>
          isEmbeddedSafeSource(source) && (outerFilter ? outerFilter(source) : true)
      : outerFilter

    const effectiveIncognito: IncognitoDetection = embeddedKind ? 'standard' : incognitoDetection
    // Set on the client only: the observer it reads starts with the client.
    const agentDetection = embeddedKind ? undefined : this.#options.agentDetection

    const schedule: ScheduleOptions = {
      ...ownCopy(this.#options.schedule),
      incognitoDetection: effectiveIncognito,
      ...(agentDetection === undefined ? {} : { agentDetection }),
      ...(filter === undefined ? {} : { filter }),
      ...(signal === undefined ? {} : { signal }),
    }

    const result = await collect(sources, schedule)
    const outcomes: Record<string, SignalOutcome> = { ...result.outcomes }

    if (embeddedKind) {
      outcomes[SOURCE.embedding] = {
        status: 'ok',
        ms: 0,
        value: { kind: embeddedKind },
      }
    }

    // The tamper layer reads page globals that an earlier script controls. A
    // getter that throws there must not reject identification (`WEB-04`).
    let integrity: IntegrityReport
    try {
      integrity = this.#options.integrity
        ? this.#options.integrity({ sources: outcomes })
        : EMPTY_INTEGRITY
    } catch {
      integrity = integrityFailure()
    }

    return {
      schema: SCHEMA_VERSION,
      budget_ms: budgetOf(schedule),
      elapsed_ms: result.elapsedMs,
      sources: outcomes,
      integrity,
    }
  }
}
