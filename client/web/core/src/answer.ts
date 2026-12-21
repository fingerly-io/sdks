/**
 * Reading the server's identification answer into an `IdentifyResult`.
 *
 * The answer is the grouped client contract (`IdentifyOut`): `visitor` and
 * `risk` objects beside `request_id`, `state` and `duplicate`. An answer with a
 * top-level `visitor_id` is the flat shape of servers that predate it, and is
 * read from its flat keys; both give the same result for the same verdict.
 *
 * Every key is read as an own property (`WEB-09`), so a polluted
 * `Object.prototype` cannot add a visitor or a score the server did not send.
 * A key that is missing or of the wrong type reads as absent, never as an
 * error, and keys this version does not know are ignored.
 */

import { hasOwn, own } from './own.js'
import type { SubmitResponse } from './transport.js'
import type { IdentifyResult, IdentifyRisk, IdentifyVisitor } from './types.js'

type Fields = Record<string, unknown>

function field(value: unknown, key: string): unknown {
  return own(value as Fields | null | undefined, key)
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function finite(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/**
 * The visitor, with the rules that hold whichever shape it came from: an ID is
 * a non-empty string or `null`, and an answer that names no visitor has
 * `isNew: false` and `confidence: 0`.
 */
function visitorOf(id: unknown, identifiable: unknown, isNew: unknown, confidence: unknown): IdentifyVisitor {
  const visitorId = typeof id === 'string' && id !== '' ? id : null
  return {
    id: visitorId,
    identifiable: identifiable === true,
    isNew: visitorId !== null && isNew === true,
    confidence: visitorId === null ? 0 : (finite(confidence) ?? 0),
  }
}

/** The risk, or `null` unless the answer carries both a score and a level. */
function riskOf(score: unknown, level: unknown): IdentifyRisk | null {
  const value = finite(score)
  if (value === undefined || typeof level !== 'string' || level === '') return null
  return { score: value, level }
}

/** Whether the answer is the flat shape: it has a top-level `visitor_id`. */
export function isFlatAnswer(answer: unknown): boolean {
  return hasOwn(answer, 'visitor_id')
}

/**
 * The result an answer gives. The report is not part of it (`WEB-14`): it
 * describes the device, and callers that keep the result in application state
 * would keep the report too. `collect()` returns it for debugging.
 */
export function resultOf(answer: SubmitResponse | Partial<SubmitResponse>): IdentifyResult {
  const head = {
    requestId: text(field(answer, 'request_id')),
    state: text(field(answer, 'state')),
    duplicate: field(answer, 'duplicate') === true,
  }

  if (isFlatAnswer(answer)) {
    return {
      ...head,
      visitor: visitorOf(
        field(answer, 'visitor_id'),
        field(answer, 'identifiable'),
        field(answer, 'visitor_is_new'),
        field(answer, 'visitor_confidence'),
      ),
      risk: riskOf(field(answer, 'suspect_score'), field(answer, 'suspect_level')),
    }
  }

  const visitor = field(answer, 'visitor')
  const risk = field(answer, 'risk')
  return {
    ...head,
    visitor: visitorOf(
      field(visitor, 'id'),
      field(visitor, 'identifiable'),
      field(visitor, 'is_new'),
      field(visitor, 'confidence'),
    ),
    risk: riskOf(field(risk, 'score'), field(risk, 'level')),
  }
}
