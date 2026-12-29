# Changelog

## 1.1.0

- Built on `@fingerly/vue` 1.1.0: a slow or busy device is recognized more reliably.
- Android phones of the same model can be told apart. A page that identifies as
  soon as it opens can take up to 2.5 seconds on such a phone.

## 1.0.0

- Built on `@fingerly/vue` 1.0.0: the shared state and `useIdentify()` expose
  `visitor` and `risk` beside `requestId`, `state` and `duplicate`.
- From 1.0.0 the package follows semantic versioning.

## 0.8.1

- No change. Released with the framework bindings, which export the named values.

## 0.8.0

- New `continuity: 'device'`, which is now the default. In Safari on an iPhone
  the SDK keeps one signed value in `localStorage`, so that the phone is
  recognised on later visits, and its normal and private windows can answer with
  one visitor ID. It includes `'session'`, so Brave and an identified private
  Safari window keep one signed value in `sessionStorage` for the life of the
  tab. Chrome, Edge and Firefox keep nothing.
- `continuity: 'none'` keeps nothing, as the default did before. Say in your
  privacy notice that returning devices are recognised, private windows included.
- Both values are kept only while consent is `granted`, and removed when it is
  withdrawn.

## 0.7.2

- The npm page describes the package and links to its documentation. No code
  change.

## 0.7.1

- Uses @fingerly/web-js 0.7.1. No change of its own.

## 0.7.0

- Uses @fingerly/web-js 0.7.0. No change of its own.

## 0.6.0

- Uses @fingerly/web-js 0.6.0. `agentDetection: 'interaction'` passes through
  the `fingerly.agentDetection` module option and `NUXT_PUBLIC_FINGERLY_AGENT_DETECTION`. With it on, the client is built as soon as consent is
  granted, so the counting starts there rather than at the first
  identification.

## 0.5.3

- Uses @fingerly/web-js 0.5.3: standard Brave Shields windows are recognised
  across normal, private and restarted sessions, and strict Brave mode is
  surfaced as `identity_obfuscated`.

## 0.5.2

- Uses @fingerly/web-js 0.5.2: Safari private windows are recognised on
  real HTTPS pages again.

## 0.5.1

- Uses @fingerly/web-js 0.5.1: the extended private-window check is waited
  for on the first identification of a visit.

## 0.5.0

- Uses @fingerly/web-js 0.5.0: opt-in session continuity, more reliable
  identification on a browser that has just started, and the extended
  incognito probe started as soon as consent allows collection.
- Takes the `continuity` module option (`'none'` by default, or
  `'session'`), passed to the client.

## 0.4.0

- Uses @fingerly/web-js 0.4.0, which exports runtime constants for the
  fixed contract values such as `SuspectLevel` and `Signal`.

## 0.3.0

- Consent comes only from `setConsent()` at runtime. It is not published in
  the runtime config, so neither `nuxt.config` nor
  `NUXT_PUBLIC_FINGERLY_CONSENT` can grant it; a static value other than
  `pending` warns at build time and is ignored.
- The README samples make the enforcement decision on the backend, from the
  verified event.
- Uses @fingerly/vue 0.3.0.

## 0.2.0

- Uses @fingerly/vue 0.2.0, which keeps the browser SDK from collecting inside an app's web view.

## 0.1.2

- The `fingerly.endpoint` option and `NUXT_PUBLIC_FINGERLY_ENDPOINT` are gone; use `fingerly.endpoints` or `NUXT_PUBLIC_FINGERLY_ENDPOINTS`. There is no `reason` ref.
- Uses @fingerly/vue 0.1.2.

## 0.1.1

- From `@fingerly/vue` 0.1.1: `isSuspicious` comes from the server's `suspectLevel` and is `null` when the level is absent; `useVerdict()`, `verdicts` and `triggers` are removed, and `useVerdict` is no longer auto-imported. Read signals on your backend.
- `endpoints` wins over the deprecated `endpoint`, so `NUXT_PUBLIC_FINGERLY_ENDPOINT` beside `fingerly.endpoints` no longer stops the app from starting.
- The missing-key warning is logged once per process instead of twice per request.
- The README documents `NUXT_PUBLIC_FINGERLY_ENDPOINTS` and a Nitro proxy route.
- `reason` is deprecated and always `null`, from @fingerly/vue 0.1.1: a browser is no longer told why a check went unscored.
- Uses @fingerly/vue 0.1.1, with its fixes.

## 0.1.0

- First public release.
