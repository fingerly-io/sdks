# Changelog

## 1.1.0

- Built on `@fingerly/web-js` 1.1.0: a slow or busy device is recognized more reliably.
- Android phones of the same model can be told apart. A page that identifies as
  soon as it opens can take up to 2.5 seconds on such a phone.

## 1.0.0

- The state and `useIdentify()` expose `visitor` (`id`, which is `null` when the
  visitor is not identifiable, `identifiable`, `isNew`, `confidence`) and `risk`
  (`score` and `level`, or `null` when unscored or hidden) beside `requestId`,
  `state` and `duplicate`. `isSuspicious` reads `risk.level`.
- `IdentifyVisitor` and `IdentifyRisk` are exported as types.
- A store passed to `FingerlyProvider` starts what its consent allows when the
  provider mounts, not at the first identification.
- From 1.0.0 the package follows semantic versioning.
- A refusal removes the values an earlier visit kept, also before the first
  identification.

## 0.8.1

- `ConsentState`, `Continuity`, `IncognitoDetection`, `AgentDetection`, `SuspectLevel` and
  `Confidence` are exported as values, not only as types: `consent={ConsentState.Granted}` needs no
  second package.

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
  `<FingerlyProvider agentDetection>` and `createFingerlyStore()`. With it on, the client is built as soon as consent is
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
- Takes the `continuity` option (`'none'` by default, or `'session'`) and
  re-exports the `Continuity` constant.

## 0.4.0

- Uses @fingerly/web-js 0.4.0, which exports runtime constants for the
  fixed contract values such as `SuspectLevel` and `Signal`.

## 0.3.0

- The store keeps no signal report; it exposes `identified` once an
  identification has answered.
- No event types are re-exported: the server SDKs type the server's event read.
- The README samples make the enforcement decision on the backend, from the
  verified event.
- Uses @fingerly/web-js 0.3.0, which sends a single-use freshness ticket with
  every report.

## 0.2.0

- Uses @fingerly/web-js 0.2.0, which keeps the browser SDK from collecting inside an app's web view.

## 0.1.2

- The `endpoint` prop and option and the `reason` state are gone; use `endpoints`.
- Uses @fingerly/web-js 0.1.2.

## 0.1.1

- `isSuspicious` comes from the server's `suspectLevel`: `true` for `medium` or `high`, `false` for `low`, `null` when the level is absent (before identification, `submit: false`, unscored, or hidden by the SDK key), never `false`. It is typed `boolean | null`.
- `useVerdict()`, `verdicts` and `triggers` are removed. `suspectScore` and `suspectLevel` can be absent even on a submitted event (the SDK key can hide them), in which case they are `null`. Read signals on your backend.
- The provider keys its store on the contents of `endpoints`, so an array literal, or one a Server Component sends again on `router.refresh()`, no longer rebuilds the store and identifies again on every render.
- A failed identification holds off the next: a `Retry-After` holds every call until it passes, and a transient failure holds automatic (`immediate`, `suspend`) identifications for 5 s, doubling to a minute. Route changes during an outage or a 429 send nothing.
- A client that cannot be built (a missing key) lands in `error` instead of unmounting the React root.
- `reason` is deprecated and always `null`, never `undefined`: a browser is no longer told why a check went unscored. Your backend reads it on the server-side event read, by `requestId`.
- Uses @fingerly/web-js 0.1.1.

## 0.1.0

- First public release.
