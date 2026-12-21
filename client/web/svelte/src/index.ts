/**
 * @fingerly/svelte - Svelte 5 bindings for the Fingerly SDK (`1.0.0`, single-pass `v: 3`).
 */

export { FINGERLY_KEY, setupFingerly, useFingerly } from './context.js'

export { createFingerly, FingerlyServerError } from './state.svelte.js'
export type { Fingerly, FingerlyOptions, IdentifyAnswer } from './state.svelte.js'

export { useIdentify } from './hooks.svelte.js'
export type { UseIdentifyOptions } from './hooks.svelte.js'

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
