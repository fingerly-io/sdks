/**
 * The Vue plugin, and the state every composable shares (`1.0.0`, single-pass `v: 3`).
 */

import {
  load,
  type AgentDetection,
  type ConsentState,
  type Continuity,
  type FingerlyClient,
  type IdentifyResult,
  type IdentifyRisk,
  type IdentifyVisitor,
  type IncognitoDetection,
} from '@fingerly/web-js'
import {
  readonly,
  ref,
  shallowRef,
  type App,
  type InjectionKey,
  type Plugin,
  type Ref,
  type ShallowRef,
} from 'vue'

/** Options for [[createFingerly]]. */
/**
 * What the plugin hands back from `identify()`: the result without the full
 * signal report. The report is evidence for the server; keeping it in app
 * state for the page lifetime would let any component or debugging tool read
 * or log the whole fingerprint. Call `(await client()).collect()` to inspect a
 * report locally.
 */
export type IdentifyAnswer = Omit<IdentifyResult, 'report'>

/** A copy of `result` without its `report`, whether or not the client sent one. */
export function withoutReport<T extends object>(result: T): Omit<T, 'report'> {
  const copy = { ...result } as Record<string, unknown>
  delete copy.report
  return copy as Omit<T, 'report'>
}

export interface FingerlyVueOptions {
  /** The SDK key from the dashboard. A public key is safe in a page. */
  apiKey: string
  /** API route version. Defaults to v1. */
  apiVersion?: string
  /** Ordered first-party ingestion endpoints. */
  endpoints?: string | readonly string[]
  fallbackToDefaultEndpoint?: boolean
  /**
   * Controls whether opt-in extended incognito probes (`storage_durability`)
   * execute (`'standard'` default or `'extended'`).
   */
  incognitoDetection?: IncognitoDetection
  /**
   * Whether an identified private window is carried across the reports of
   * one tab: `'none'` keeps nothing in the browser, `'session'`
   * keeps one signed value in `sessionStorage` for the life of the tab.
   * `'device'` (the default) also recognises an iPhone on later visits and across its normal
   * and private Safari windows, with one signed value in `localStorage`.
   */
  continuity?: Continuity
  /**
   * Observe how the page is operated, for recognising an assistant that
   * drives the visitor's own browser. Off by default; `'interaction'` turns it
   * on. Counts input events only once consent is `granted`.
   */
  agentDetection?: AgentDetection
  /** Whether the visitor has agreed to be identified. Defaults to `pending`. */
  consent?: ConsentState
}

/** The shared, reactive result of the app's one identification. */
export interface FingerlyState {
  requestId: ShallowRef<string | null>
  state: ShallowRef<string | null>
  duplicate: ShallowRef<boolean>
  /**
   * `null` before an identification has completed; afterwards
   * `result.visitor`, whose `id` is `null` when the visitor is not
   * identifiable.
   */
  visitor: ShallowRef<IdentifyVisitor | null>
  /**
   * `null` before an identification has completed, and when the event is
   * unscored or the SDK key hides the score.
   */
  risk: ShallowRef<IdentifyRisk | null>
  /** True once an identification has succeeded. */
  identified: ShallowRef<boolean>
  error: ShallowRef<Error | null>
  isLoading: Ref<boolean>
  consent: ShallowRef<ConsentState>
}

/** What the plugin provides. Reach it with `useFingerly()`. */
export interface FingerlyContext {
  readonly options: FingerlyVueOptions
  readonly state: FingerlyState
  client(): Promise<FingerlyClient>
  setConsent(state: ConsentState): void
  identify(options?: {
    tag?: string
    incognitoDetection?: IncognitoDetection
    force?: boolean
    automatic?: boolean
  }): Promise<IdentifyAnswer>
}

export function failureHold(
  error: unknown,
  consecutive: number,
  now: number,
): { until: number; automaticUntil: number } {
  const failure = error as { retryAfterMs?: unknown; retryable?: unknown } | null
  const retryAfter =
    typeof failure?.retryAfterMs === 'number' && failure.retryAfterMs > 0
      ? failure.retryAfterMs
      : 0
  const backoff =
    failure?.retryable === true ? Math.min(60_000, 5_000 * 2 ** Math.max(0, consecutive - 1)) : 0
  return { until: now + retryAfter, automaticUntil: now + Math.max(retryAfter, backoff) }
}

export const fingerlyKey: InjectionKey<FingerlyContext> = Symbol('fingerly')

/** Thrown when the SDK is asked to collect somewhere there is no browser. */
export class FingerlyServerError extends Error {
  override readonly name = 'FingerlyServerError'
  constructor() {
    super(
      'Fingerly collects signals from a browser and cannot run during server-side rendering. ' +
        'Call identify() from onMounted, or pass { immediate: true } to useIdentify(), ' +
        'which already waits for the client.',
    )
  }
}

function createState(consent: ConsentState): FingerlyState {
  return {
    requestId: shallowRef<string | null>(null),
    state: shallowRef<string | null>(null),
    duplicate: shallowRef(false),
    visitor: shallowRef<IdentifyVisitor | null>(null),
    risk: shallowRef<IdentifyRisk | null>(null),
    identified: shallowRef(false),
    error: shallowRef<Error | null>(null),
    isLoading: ref(false),
    consent: shallowRef(consent),
  }
}

export function createFingerly(options: FingerlyVueOptions): Plugin {
  const state = createState(options.consent ?? 'pending')

  let clientPromise: Promise<FingerlyClient> | undefined
  let loaded: FingerlyClient | undefined
  let inFlight: Promise<IdentifyAnswer> | undefined
  let completed: IdentifyAnswer | undefined
  let held: { error: Error; until: number; automaticUntil: number } | undefined
  let consecutiveFailures = 0

  const mirrorConsent = (consent: ConsentState): void => {
    state.consent.value = consent
  }

  const client = (): Promise<FingerlyClient> => {
    if (typeof window === 'undefined') return Promise.reject(new FingerlyServerError())
    clientPromise ??= Promise.resolve().then(() =>
      load({
        apiKey: options.apiKey,
        ...(options.apiVersion === undefined ? {} : { apiVersion: options.apiVersion }),
        ...(options.endpoints === undefined ? {} : { endpoints: options.endpoints }),
        ...(options.fallbackToDefaultEndpoint === undefined
          ? {}
          : { fallbackToDefaultEndpoint: options.fallbackToDefaultEndpoint }),
        ...(options.incognitoDetection === undefined
          ? {}
          : { incognitoDetection: options.incognitoDetection }),
        ...(options.continuity === undefined ? {} : { continuity: options.continuity }),
        ...(options.agentDetection === undefined
          ? {}
          : { agentDetection: options.agentDetection }),
        consent: state.consent.value,
      }).then((fingerly) => {
        if (fingerly.consent !== state.consent.value) fingerly.setConsent(state.consent.value)
        fingerly.onConsentChange(mirrorConsent)
        loaded = fingerly
        return fingerly
      }),
    )
    return clientPromise
  }

  // A page that opted into agent detection counts from the moment consent is
  // granted, and device continuity on an iPhone reads from then. Building the
  // client is what starts both, so it is built then rather than at the first
  // identify(), whose report would otherwise cover nothing from before it.
  // A refusal builds it too: the client is what removes the values an earlier
  // visit kept, and it reads nothing.
  const observeFrom = (answer: ConsentState): void => {
    if (answer === 'pending' || typeof window === 'undefined') return
    if (answer === 'denied') {
      if (options.continuity !== 'none') void client().catch(() => undefined)
      return
    }
    const reads = (options.continuity ?? 'device') === 'device' && navigator.platform === 'iPhone'
    if (options.agentDetection !== 'interaction' && !reads) return
    void client().catch(() => undefined)
  }

  const setConsent: FingerlyContext['setConsent'] = (consent) => {
    loaded?.setConsent(consent)
    mirrorConsent(consent)
    observeFrom(consent)
  }

  const identify: FingerlyContext['identify'] = (identifyOptions = {}) => {
    if (typeof window === 'undefined') return Promise.reject(new FingerlyServerError())

    if (inFlight && !identifyOptions.force) return inFlight

    if (!identifyOptions.force && completed) {
      return Promise.resolve(completed)
    }

    const now = Date.now()
    if (held && (now < held.until || (identifyOptions.automatic && now < held.automaticUntil))) {
      return Promise.reject(held.error)
    }

    state.isLoading.value = true
    state.error.value = null

    const incognitoDetection = identifyOptions.incognitoDetection ?? options.incognitoDetection

    const run = client()
      .then((fingerly) =>
        fingerly.identify({
          ...(identifyOptions.tag === undefined ? {} : { tag: identifyOptions.tag }),
          ...(incognitoDetection === undefined ? {} : { incognitoDetection }),
        }),
      )
      .then((full) => {
        const result = withoutReport(full)
        state.requestId.value = result.requestId === '' ? null : result.requestId
        state.state.value = result.state === '' ? null : result.state
        state.duplicate.value = result.duplicate
        state.visitor.value = result.visitor
        state.risk.value = result.risk
        state.identified.value = true
        completed = result
        held = undefined
        consecutiveFailures = 0
        return result
      })
      .catch((cause: unknown) => {
        const error = cause instanceof Error ? cause : new Error(String(cause))
        state.error.value = error
        consecutiveFailures += 1
        held = { error, ...failureHold(error, consecutiveFailures, Date.now()) }
        throw error
      })
      .finally(() => {
        state.isLoading.value = false
        if (inFlight === run) inFlight = undefined
      })

    inFlight = run
    return run
  }

  const context: FingerlyContext = { options, state, client, setConsent, identify }

  return {
    install(app: App) {
      app.provide(fingerlyKey, context)
      app.config.globalProperties.$fingerly = context
      observeFrom(state.consent.value)
    },
  }
}

/** Readonly views of the shared state, for returning from composables. */
export type ReadonlyState = {
  requestId: Readonly<ShallowRef<string | null>>
  state: Readonly<ShallowRef<string | null>>
  duplicate: Readonly<ShallowRef<boolean>>
  visitor: Readonly<ShallowRef<Readonly<IdentifyVisitor> | null>>
  risk: Readonly<ShallowRef<Readonly<IdentifyRisk> | null>>
  identified: Readonly<ShallowRef<boolean>>
  error: Readonly<ShallowRef<Error | null>>
  isLoading: Readonly<Ref<boolean>>
  consent: Readonly<ShallowRef<ConsentState>>
}

export function toReadonly(state: FingerlyState): ReadonlyState {
  return {
    requestId: readonly(state.requestId),
    state: readonly(state.state),
    duplicate: readonly(state.duplicate),
    visitor: readonly(state.visitor),
    risk: readonly(state.risk),
    identified: readonly(state.identified),
    error: readonly(state.error) as ReadonlyState['error'],
    isLoading: readonly(state.isLoading),
    consent: readonly(state.consent),
  }
}

declare module 'vue' {
  interface ComponentCustomProperties {
    $fingerly: FingerlyContext
  }
}
