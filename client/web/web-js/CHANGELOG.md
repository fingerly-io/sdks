# Changelog

## 1.1.0

- A slow or busy device is recognized more reliably. Its report could be cut
  short, and the device then got a second visitor ID.
- Android phones of the same model can be told apart in Chrome and other
  Chromium browsers, on pages with `continuity: 'device'`, the default. Nothing
  is asked of the visitor and nothing is stored on the phone. A page that identifies as soon
  as it opens can take up to 2.5 seconds on such a phone. Create the client when
  the page opens and identify a few seconds later, and there is no wait.

## 1.0.0

- `identify()` resolves with the grouped result: `requestId`, `state`,
  `duplicate`, `visitor` (`id`, which is `null` when the visitor is not
  identifiable, `identifiable`, `isNew`, `confidence`) and `risk` (`score` and
  `level`, or `null` when unscored or hidden).
- `load()` rejects secret, proxy and management keys before anything is sent.
- `Signal.InstrumentationDetected` and `Signal.Instrumentation` name the
  instrumentation group and its signal.
- The script-tag global carries the named values, `isSuspiciousLevel` and
  `SDK_VERSION`.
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
- In Safari on an iPhone the first `identify()` of a page can take a little
  longer, 2 seconds at the most, so that a page that identifies as it opens gets
  a visitor ID in a private window too.
- Firefox on a busy computer is no longer taken for one with
  `privacy.resistFingerprinting` on, which left the canvas out of the report.

## 0.7.2

- The npm page describes the package and links to its documentation. No code
  change.

## 0.7.1

- Uses @fingerly/core 0.7.1: a ticket that came back during a long collection
  is still sent with the report.

## 0.7.0

- The origin file system probe waits until 50 ms before the storage source's
  own deadline instead of a fixed 200 ms, so a cold profile's slow first open
  is answered. A probe that never settles still leaves the quota and
  web-storage fields.
- Every collector starts at once, and a report waits up to 2 seconds from the
  ticket request for its freshness ticket (see `@fingerly/core`).

## 0.6.0

- `agentDetection: 'interaction'` (off by default) observes how the page is
  operated once consent is granted, and reports integer counts of input
  events, each capped at 10,000, and the seconds they cover as the
  `interaction` source. No coordinate, key, field value, page text, element
  identifier, URL or event time is kept or sent. The listeners stop and the
  counts are dropped when consent is withdrawn on any client on the page, and
  a client that is dropped without a withdrawal lets go once it is garbage
  collected.

- A browser that has just started is no longer sent unidentifiable because an
  identity-critical source (fonts, voices, audio, codecs and the rest) was
  slower than usual: `identify()` waits for those answers, up to 2.5 s from
  the start of collection. A Safari private window's profile clears the
  server's floor by about a bit, so one missing answer was enough to leave it
  without a visitor ID. A cold WebKit now waits for the voice list for as long
  as that lasts, not 560 ms.

## 0.5.3

- Recognises standard Brave Shields across normal windows, private windows and
  browser restarts by reading 2D canvas geometry and generic-font text with the
  least-significant bit masked, rendering an offscreen WebGL scene, and
  computing scale-invariant `OfflineAudioContext` sample ratios.
- Surfaces the indicators needed to detect flag-gated strict Brave
  fingerprinting mode (`shader_blocked`, `text_metrics_width` and negative
  audio samples) while keeping the Gecko `resistFingerprinting` zero-prompt
  canvas gate intact.
- Runs synchronous browser getters and 2D canvas collection ahead of cold WebGL
  GPU initialisation so newly launched browser profiles finish within budget.

## 0.5.2

- The font sources run ahead of the slow ones. On a real HTTPS page
  Safari's Apple Pay check takes about 400 ms; with the other slow sources it
  kept the fonts from starting inside the budget, and a Safari private window
  that needs them to be recognised was reported as unidentifiable.

## 0.5.1

- With `incognitoDetection: 'extended'`, `identify()` called straight after
  `load()` waits for the private-window check instead of giving up after
  200 ms, within the collection budget and its grace period. The first
  identification of a visit in a fresh private window now carries it.

## 0.5.0

- Opt-in session continuity: `load({ continuity: 'session' })` carries an
  identified private window across the reports of one tab with a signed
  session seal in `sessionStorage`. Exports `Continuity` and
  `SEAL_STORAGE_KEY`.
- A browser that has just started identifies more reliably: the slow answers
  (speech voices, media codecs, the audio engine) are warmed as soon as
  consent allows collection, and the sources a device needs to be
  identifiable may run up to 400 ms past the default budget.
- New sources that read the same in a private window: WebGL 2 and WebGPU
  limits, speech voices, media codecs and Apple Pay availability.
- With `incognitoDetection: 'extended'`, the storage durability probe runs at
  its calibrated size and starts as soon as consent allows collection, so
  `identify()` reads its answer instead of waiting for it.
- Uses @fingerly/core 0.5.0 and @fingerly/types 0.5.0.

## 0.4.0

- Exports the runtime constants `Signal`, `SuspectLevel`, `Confidence`,
  `EventState`, `ConsentState`, `IncognitoDetection` and `SdkPlatform`, so
  `result.suspectLevel === SuspectLevel.High` works without raw strings.
- Uses @fingerly/core 0.4.0 and @fingerly/types 0.4.0.

## 0.3.0

- `identify()` collects and submits in one `v: 3` round trip and resolves
  without the signal report, which `collect()` returns.
- Sends a single-use web freshness ticket with every report and solves its
  proof of work when the key asks for one, without ever blocking or failing
  `identify()`. See `@fingerly/core` 0.3.0.
- Reads options, sources and answers as own properties only, needs no
  `unsafe-eval`, and collects only what the server reads (no `plugins`
  source). See `@fingerly/core` 0.3.0.
- No event types are exported: the server SDKs type the server's event read.
- Uses @fingerly/core 0.3.0.

## 0.2.0

- The browser SDK collects nothing inside an app's web view: iOS and macOS `WKWebView`, Android `WebView`, Capacitor, Cordova and Ionic, React Native WebView, Flutter web views and Electron. `identify()` sends only a marker naming the kind, after consent as always; use the iOS or Android SDK in apps. Other companies' in-app browsers (Instagram, Facebook, TikTok) are treated as browsers.
- `load()` always installs the detector; it cannot be turned off. `browserSources` used directly read nothing in a web view either (`unsupported`, reason `embedded`).
- New export: `detectEmbedding()`.

## 0.1.2

- `load()` takes custom ingestion URLs as `endpoints` only, and the result has no `reason`. See `@fingerly/core` 0.1.2.
- Uses @fingerly/core 0.1.2.

## 0.1.1

The SDK collects and sends; every decision moved to the server.

- The contradiction checks (`findContradictions`) and `engine.agrees` are gone from the report. The server compares the raw values itself.
- `permissions.inconsistent` is no longer sent.
- `media_devices` moved to the fast tier (120 ms cap), and the motion-sensor presence check moved onto `touch`, so the server's rules see them in the report it scores.
- `verdicts`, `triggers`, `Verdict`, `Verdicts` and `IdentifyTrigger` are removed; `suspectScore` and `suspectLevel` can be absent. See `@fingerly/core`.
- `load()` rejects for a configuration mistake (a missing key, conflicting endpoint options) instead of throwing synchronously, so a misconfiguration cannot take a page down.
- Each permission is queried once per page and read live, which stops Chromium retaining two `PermissionStatus` objects per identification.
- The README documents first-party proxies (`endpoints`), Content Security Policy and `retryAfterMs`.
- `IdentifyResult.reason` is deprecated and `undefined`: a browser is no longer told why a submission went unscored. Your backend reads `reason` on the server-side event read, by `requestId`.
- Uses @fingerly/core 0.1.1.

## 0.1.0

- First public release.
