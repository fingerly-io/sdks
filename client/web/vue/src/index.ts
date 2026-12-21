/**
 * @fingerly/vue - Vue 3 bindings for the Fingerly SDK (`1.0.0`, single-pass `v: 3`).
 */

export { createFingerly, fingerlyKey, FingerlyServerError } from './plugin.js'
export type {
  FingerlyContext,
  FingerlyState,
  FingerlyVueOptions,
  IdentifyAnswer,
  ReadonlyState,
} from './plugin.js'

export { useFingerly } from './useFingerly.js'
export { useIdentify } from './useIdentify.js'
export type { UseIdentifyOptions, UseIdentifyReturn } from './useIdentify.js'

// The named values, so an app compares with a constant without installing a
// second package.
export { AgentDetection, Confidence, ConsentState, Continuity, IncognitoDetection, SuspectLevel } from '@fingerly/web-js'
export type {
  CollectOptions,
  IdentifyOptions,
  IdentifyResult,
  IdentifyRisk,
  IdentifyVisitor,
  IntegrityReport,
  Lie,
  SignalOutcome,
  SignalReport,
  SignalStatus,
} from '@fingerly/web-js'
export { ConsentError, TransportError } from '@fingerly/web-js'
