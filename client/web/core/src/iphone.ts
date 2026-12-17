/**
 * Is this Safari itself on an iPhone? Only there do the readings of
 * `continuity: 'device'` mean anything, so nothing is read anywhere else: not
 * in another browser, nor in the one built into somebody's app.
 *
 * Only asked once consent is granted.
 */
export function isIPhoneSafari(): boolean {
  const { navigator } = globalThis as { navigator?: { platform?: unknown; userAgent?: unknown } }
  const agent = navigator?.userAgent
  return (
    navigator?.platform === 'iPhone' &&
    typeof agent === 'string' &&
    / Version\/\d.* Safari\//.test(agent) &&
    !/ (?:EdgiOS|CriOS|FxiOS|OPT|OPiOS)\//.test(agent)
  )
}
