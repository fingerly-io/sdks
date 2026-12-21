'use client'

/**
 * @fingerly/react - React bindings for the Fingerly SDK (`1.0.0`, single-pass `v: 3`).
 */

export { FingerlyContext, FingerlyProvider } from './context.js'
export type { FingerlyProviderProps } from './context.js'

export { createFingerlyStore, FingerlyServerError } from './store.js'
export type { FingerlyReactOptions, FingerlyState, FingerlyStore, IdentifyAnswer } from './store.js'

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
