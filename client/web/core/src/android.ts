/**
 * Is this a browser on Android? Only asked once consent is granted. The built-in
 * browser of another company's app is not one here: it is a web view.
 */
export function isAndroid(): boolean {
  const { navigator } = globalThis as { navigator?: { userAgent?: unknown } }
  const agent = navigator?.userAgent
  return typeof agent === 'string' && / Android /.test(agent) && !/; wv\)/.test(agent)
}

/** The calendar clock less the page's, in ms. The page's stands still while the phone is suspended. */
export const clocksApart = (): number => Date.now() - performance.now()

/** How far {@link clocksApart} may move before the page was suspended in between, in ms. */
const SUSPENDED_MS = 500

/** Whether the page has run on since {@link clocksApart} was `apart`. */
export const ranOnSince = (apart: number): boolean => Math.abs(clocksApart() - apart) <= SUSPENDED_MS
