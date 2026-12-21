/**
 * @fingerly/web-js - the browser SDK (`v: 3`, single-pass).
 *
 * Wires the browser source set and the tamper layer into `@fingerly/core`'s
 * single-pass v3 client. Everything platform-specific is in this package;
 * scheduling and transport are in the kernel, and scoring is on the server.
 */

import { FingerlyClient, own, type FingerlyClientOptions } from '@fingerly/core'

import { detectEmbedding } from './embedding.js'
import { inspectIntegrity } from './lies/index.js'
import { browserSources } from './sources/index.js'
import { startDurabilityProbe } from './sources/durability.js'
import {
  startInteractionObserver,
  withdrawInteractionObserver,
  type InteractionHold,
} from './sources/interaction.js'
import { warmSlowSources } from './warm.js'

export interface FingerlyOptions
  extends Omit<FingerlyClientOptions, 'sources' | 'integrity' | 'platform' | 'embedding'> {
  /**
   * Replace the source set. Intended for tests and for a caller who has a
   * reason to run a subset; the default is every browser source.
   */
  sources?: FingerlyClientOptions['sources']
}

/**
 * Build a client with the browser sources installed.
 */
export function load(options: FingerlyOptions): Promise<FingerlyClient> {
  return new Promise((resolve) => {
    const sources = own(options, 'sources')
    const client = new FingerlyClient({
      ...options,
      platform: 'web',
      sources: sources ?? browserSources,
      integrity: (report) => inspectIntegrity(report.sources),
      embedding: () => detectEmbedding(),
    })
    // The slow answers are started as soon as collection is permitted, and
    // not before: a page loaded with consent pending reads nothing until it
    // is granted.
    if (sources === undefined) {
      // The durability probe takes about a second, so a page that opted into
      // extended incognito detection starts it here, once collection is
      // permitted, and identify() reads its answer. The interaction observer
      // of a page that opted into agent detection starts at the same moment,
      // and stops, dropping what it counted, when consent is withdrawn.
      // Own properties only, as the client reads them (`WEB-09`).
      const observe = own(options, 'agentDetection') === 'interaction'
      const extended = own(options, 'incognitoDetection') === 'extended'
      let hold: InteractionHold | undefined
      const warm = () => {
        warmSlowSources()
        if (extended) startDurabilityProbe()
        if (observe && hold?.current !== true && !detectEmbedding()) {
          hold = startInteractionObserver(client)
        }
      }
      const cool = () => {
        if (!observe) return
        hold?.release()
        hold = undefined
        withdrawInteractionObserver()
      }
      if (client.consent === 'granted') warm()
      client.onConsentChange((state) => (state === 'granted' ? warm() : cool()))
    }
    resolve(client)
  })
}

export { browserSources } from './sources/index.js'
export { detectEmbedding } from './embedding.js'
export { inspectIntegrity } from './lies/index.js'

export type {
  CollectOptions,
  IdentifyOptions,
  IdentifyResult,
  IdentifyRisk,
  IdentifySubmission,
  IdentifyVisitor,
  IntegrityReport,
  InteractionSignal,
  Lie,
  LieKind,
  RiskSignal,
  SignalOutcome,
  SignalReport,
  SignalStatus,
  SourceOptIn,
  SourceStage,
  WorkerRealmSignal,
} from '@fingerly/core'
export {
  AgentDetection,
  Confidence,
  ConsentError,
  ConsentState,
  Continuity,
  EventState,
  FingerlyClient,
  IncognitoDetection,
  isSuspiciousLevel,
  SdkPlatform,
  MARK_STORAGE_KEY,
  SEAL_STORAGE_KEY,
  SDK_VERSION,
  Signal,
  SOURCE,
  SuspectLevel,
  TransportError,
} from '@fingerly/core'
