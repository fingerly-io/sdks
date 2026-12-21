<p align="center">
  <a href="https://fingerly.io">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/fingerly-io/.github/main/assets/logo-dark.svg">
      <img src="https://raw.githubusercontent.com/fingerly-io/.github/main/assets/logo-light.svg" alt="Fingerly" height="44">
    </picture>
  </a>
</p>

<p align="center"><b>Fingerly for Angular</b><br>One identification per application injector, in one round trip, exposed as read-only signals.</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@fingerly/angular"><img src="https://img.shields.io/npm/v/@fingerly/angular?style=flat-square" alt="npm version"></a>
  <a href="https://www.npmjs.com/package/@fingerly/angular"><img src="https://img.shields.io/npm/dm/@fingerly/angular?style=flat-square" alt="npm downloads"></a>
  <a href="https://github.com/fingerly-io/sdks/blob/main/client/web/angular/LICENSE"><img src="https://img.shields.io/npm/l/@fingerly/angular?style=flat-square" alt="Apache-2.0 licence"></a>
  <img src="https://img.shields.io/badge/angular-19%2B-blue?style=flat-square" alt="Angular 19 or newer">
</p>

<p align="center"><img src="https://raw.githubusercontent.com/fingerly-io/.github/main/assets/banner.webp" alt="Fingerly" width="100%"></p>

## What is this

`@fingerly/angular` is the Angular binding for the Fingerly browser SDK.
`provideFingerly()` puts one client and one shared identification in the
application injector, and `injectIdentify()` reads it as signals, so a checkout,
a login form and a risk banner can all ask the same question and pay for one
answer. [Fingerly](https://fingerly.io) helps you protect signups, logins and
payments from fraud and abuse.

> **Not for apps.** This binding runs the browser SDK, which collects nothing
> that identifies the device inside an app's web view (`WKWebView`, Android
> `WebView`, Capacitor, Cordova, Ionic, React Native WebView, Flutter WebView,
> Electron) and answers there with no visitor (`visitor.id` is `null`). Use the Fingerly iOS or
> Android SDK, or the React Native, Flutter or Lynx bridge, in an app; see
> section 3.3 of the
> [privacy notes](https://github.com/fingerly-io/sdks/blob/main/docs/privacy.md).

## Getting started

1. **Get a key.** Create a public SDK key in the dashboard
   ([how keys work](https://docs.fingerly.io/docs/api-keys)).
2. **Install.**

   ```sh
   npm install @fingerly/angular
   # or: pnpm add @fingerly/angular
   # or: yarn add @fingerly/angular
   ```

3. **Provide it.**

   ```ts
   // app.config.ts
   import { ConsentState, provideFingerly } from '@fingerly/angular'

   export const appConfig: ApplicationConfig = {
     // ConsentState.Granted only once you have consent (or know none is required here; see Consent below)
     providers: [provideFingerly({ apiKey: 'fly_pk_production_…', consent: ConsentState.Granted })],
   }
   ```

4. **Identify, then let your backend decide.**

   ```ts
   @Component({
     template: `
       <button (click)="submit()" [disabled]="fingerly.isLoading()">
         {{ fingerly.isLoading() ? 'Checking…' : 'Continue' }}
       </button>
       @if (challenge()) { <step-up /> }
       @if (fingerly.error(); as failure) { <p>{{ failure.message }}</p> }
     `,
   })
   export class Checkout {
     readonly orderId = input.required<string>()
     readonly fingerly = injectIdentify({ tag: () => `checkout:${this.orderId()}` })
     readonly challenge = signal(false)
     private readonly http = inject(HttpClient)

     async submit() {
       const { requestId } = await this.fingerly.identify()

       // The page only forwards the request ID. Your backend reads the event with
       // the secret key and decides; the page acts on that decision.
       const { decision } = await firstValueFrom(
         this.http.post<{ decision: string }>('/api/checkout', { orderId: this.orderId(), requestId }),
       )
       this.challenge.set(decision === 'challenge')
     }
   }
   ```

The key is a **public** SDK key from the dashboard, and it belongs in the page:
it is scoped to the origins you list, which is what makes it safe there. The SDK
refuses a **secret**, proxy or management key before anything is sent, so
pasting one here does not work by design.

These are environment providers, so they belong in `bootstrapApplication` or a
route's providers and cannot be dropped into a component's, which matters
here: providing it per component would give each one its own identification,
and the one-submission-per-page rule would quietly stop holding.

Providing it collects nothing. The state is built the first time something
injects it, and it collects only when asked. Consent defaults to `pending`, and
nothing is collected or sent until it is `granted`; see [Consent](#consent).

`identify()` runs one collection pass (a 350 ms budget by default) and submits
once, in a single round trip to `POST /api/v1/ingest`, resolving with the
server's answer: the `requestId`, who the visitor is (`visitor`, with its `id`
and whether they could be identified), and the `risk` (`score` and `level`),
unless the key hides it. Nothing is decided in the page: scoring lives on the
server, under the weights you set. Each report carries a single-use freshness
ticket, held in memory only; when none is held, the ticket request runs in
parallel with collection and never holds up or fails `identify()`.

## Contents

- [Decide on your backend](#decide-on-your-backend)
- [Identify on render](#identify-on-render)
- [One identification per page](#one-identification-per-page)
- [Reading the answer](#reading-the-answer)
- [Consent](#consent)
- [First-party endpoints](#first-party-endpoints)
- [Options](#options)
- [What you get back](#what-you-get-back)
- [Errors](#errors)
- [Server rendering](#server-rendering)
- [More](#more)
- [TypeScript](#typescript)
- [Requirements](#requirements)
- [Documentation](#documentation)
- [Help](#help)
- [Licence](#licence)

## Decide on your backend

Whoever controls the page controls every branch in it, so access decisions
(allow, step up, hold, refuse) are made on your backend. The `requestId` the
page sends is untrusted form input until your backend has verified it. Read the
event with the secret key and run the checks described in
[server-side verification](https://docs.fingerly.io/docs/server-side-verification):

```ts
// server (Node.js), never in the page
import { BlockList } from 'node:net'
import { Fingerly, FingerlyAPIError, SuspectLevel } from '@fingerly/node'

const fingerly = new Fingerly({ secretKey: process.env.FINGERLY_SECRET_KEY })
const MAX_AGE_MS = 2 * 60 * 1000

// expectedTag comes from your server session (the order this visitor is
// paying for), never from the request body. clientIp is the address of this
// post, as your framework resolves it behind your own proxies.
export async function decide(requestId: string, expectedTag: string, clientIp: string) {
  let read
  try {
    read = await fingerly.events.get(requestId)                            // 1. it exists
  } catch (error) {
    if (error instanceof FingerlyAPIError && error.isPending) return 'retry'
    if (error instanceof FingerlyAPIError && error.code === 'event_not_found') return 'refuse'
    throw error
  }
  const { event } = read
  if (event.tag !== expectedTag) return 'refuse'                           // 2. this action
  if (Date.now() - Date.parse(event.occurred_at) > MAX_AGE_MS) return 'refuse' // 3. recent
  if (!event.visitor.identifiable || event.risk === null) return 'refuse'  // 4. identifiable and scored
  if (event.risk.level === SuspectLevel.High) return 'review'              // 5. your policy
  // 6. another network than this post: step up (for example a second factor)
  const network = event.network?.ip_network
  if (!network || !inNetwork(clientIp, network)) return 'challenge'
  if (event.risk.level === SuspectLevel.Medium) return 'challenge'
  return 'allow'
}

// network.ip_network is the /24 (IPv4) or /40 (IPv6) the identification came
// from; the API never returns the address itself.
function inNetwork(ip: string, cidr: string): boolean {
  const [base = '', bits = '0'] = cidr.split('/')
  const type = base.includes(':') ? 'ipv6' : 'ipv4'
  const list = new BlockList()
  list.addSubnet(base, Number(bits), type)
  return list.check(ip, type)
}
```

`isSuspicious()` and `risk()` in the page are a UI
hint only (for example, to show a spinner a little longer). Never gate an
action on them. One event can back more than one decision inside the recency
window; for a flow that must be single use, record the `requestId` with the
outcome and refuse one you have already seen.

## Identify on render

```ts
readonly fingerly = injectIdentify({ immediate: true })
```

`immediate` runs in `afterNextRender`, which is what makes it **safe under
SSR**: Angular does not run those callbacks during a server render, so a page
renders on the server and collects in the browser with no platform check of its
own.

Pass it in as many components as want it. The state is shared, so the second
and third callers get the first one's answer rather than starting their own
submission.

### Where these can be called

`injectFingerly` and `injectIdentify` use Angular's `inject()`,
so like everything that does, they run in an **injection context**: a field
initialiser, a constructor, or inside `runInInjectionContext`. That is why they
are named `inject…` rather than the `use…` the Vue, React and Svelte bindings
use: the name is the rule.

## One identification per page

The state is a single provided value, not one per component. Three components
asking whether the visitor is suspicious produce **one** submission, one
`requestId`, and one line on your bill:

```ts
// All three of Header, CheckoutForm, RiskBanner:
readonly fingerly = injectIdentify({ immediate: true })
// → one network request, one shared answer
```

To deliberately identify again (a long-lived app reaching a second checkout):

```ts
await this.fingerly.refresh() // ignores the cached result and collects afresh
```

## Reading the answer

`risk()?.level` is the server's band for this submission, under the weights you
set (`SuspectLevel.Low`, `SuspectLevel.Medium` or `SuspectLevel.High`), and
`risk()?.score` the score it bands. `risk()` is `null` before the first
identification completes, and when the submission went unscored or the SDK key
hides the score. `isSuspicious()` is `true` for `medium` or `high`, `false` for `low`, and
`null` when the level is absent: no server has answered yet, the submission went
unscored, or the SDK key hides the score from the page. Null is not a clean
result.

`visitor()` is `null` before the first identification completes, and
afterwards holds the server's answer: `id`, `identifiable`, `isNew` and
`confidence`. Its `id` is `null` (with `isNew` `false`) whenever `identifiable`
is `false`, inside an app's web view, or when the server declines to name a
high-risk visitor it has not seen before.

Signals are read on your backend, by `requestId`, never in the page: which check
tripped is what a fraudster wants to learn. See
[server-side verification](https://docs.fingerly.io/docs/server-side-verification)
and the [server SDKs](https://docs.fingerly.io/docs/sdks).

### A correlation tag

Echoed back on the finished event so you can match a submission to whatever the
page was doing. It takes a signal or getter, and is read at submission time
rather than at construction:

```ts
readonly orderId = input.required<string>()
readonly fingerly = injectIdentify({ tag: () => `checkout:${this.orderId()}` })
```

## Consent

Consent defaults to `pending`, and nothing is collected or sent until it is
`granted`. A page with a consent banner leaves it `pending` and calls
`setConsent('granted')` once the banner is accepted. If identifying a visitor
needs their consent first, provide it with `consent: 'pending'`, the default:
`injectIdentify({ immediate: true })` waits, and the client is not even built.

```ts
provideFingerly({ apiKey: 'fly_pk_production_…', consent: ConsentState.Pending })
```

Then set it from wherever your consent tool reports the answer:

```ts
readonly fingerly = injectFingerly()

onConsentAnswered(accepted: boolean) {    // the consent tool's callback
  this.fingerly.setConsent(accepted ? 'granted' : 'denied')
}
```

- `consent`: `'pending'` (the default), `'granted'` or `'denied'`, an option to
  `provideFingerly()`.
- `setConsent(state)`: on `injectFingerly()` and `injectIdentify()`, and on the
  client (`await fingerly.client()`). Synchronous, and setting the current value
  again does nothing.
- `fingerly.consent()`: the current state as a signal, for rendering a banner.

Setting `granted` starts the identification that was waiting, once. `pending`
and `denied` behave the same. Withdrawing consent while an identification is
running stops it before it submits, and it fails with a `ConsentError`.

Pass `granted` only once you have consent, or know none is required here. See
section 4 of the
[privacy notes](https://github.com/fingerly-io/sdks/blob/main/docs/privacy.md),
[privacy and consent](https://docs.fingerly.io/docs/privacy-and-consent) and
[consent tools](https://docs.fingerly.io/docs/consent-tools).

## First-party endpoints

Content blockers refuse requests to third-party hosts. Mount a first-party
proxy at the path the dashboard issued (see `@fingerly/node` or the proxy
templates) and pass that path as `endpoints`, a string or an array compared by
its contents:

```ts
provideFingerly({ apiKey: 'fly_pk_production_…', endpoints: '/k7x2qm4a', consent: ConsentState.Granted })
```

The proxy is mounted by a server SDK: see
[proxy integrations](https://docs.fingerly.io/docs/proxy-integrations) and the
[Node SDK](https://docs.fingerly.io/docs/sdks/node), or pick another language on
the [server SDK pages](https://docs.fingerly.io/docs/sdks).

## Options

`provideFingerly(options)`:

| Option | Type | Notes |
| --- | --- | --- |
| `apiKey` | `string` | Required. A public SDK key. |
| `endpoints` | `string \| string[]` | Ordered first-party ingestion paths or URLs, compared by contents. |
| `fallbackToDefaultEndpoint` | `boolean` | Try the Fingerly API only after the custom endpoints fail. |
| `consent` | `'pending' \| 'granted' \| 'denied'` | Defaults to `pending`. |
| `incognitoDetection` | `'standard' \| 'extended'` | Defaults to `standard` (see below). |
| `continuity` | `'device' \| 'session' \| 'none'` | Defaults to `device`, which keeps one signed value in `localStorage` on an iPhone, to recognise the phone on later visits and across its normal and private Safari windows, and elsewhere does what `session` does: keep one signed value in `sessionStorage` for the life of the tab, so an identified private window is carried across its reports. `none` keeps nothing in the browser. |
| `agentDetection` | `'interaction'` | Off by default. `'interaction'` counts how the page is operated once consent is `granted` (clicks by pointer type, key presses, input events by kind and the like, never a coordinate, key, field value or page text), for recognising an assistant that drives the visitor's own browser. The client is built as soon as consent is `granted`, so the counting starts then rather than at the first identification. |
| `apiVersion` | `string` | API route version. Defaults to `v1`. |

`injectIdentify()` options: `immediate`, `tag` (a string, a signal or a
getter) and `incognitoDetection` (a value, a signal or a getter).
`identify()` takes `{ tag, incognitoDetection, force }` and `refresh()` takes
`{ tag, incognitoDetection }`.

The configuration is its own token, `FINGERLY_OPTIONS`, separate from the state
(`FINGERLY`), so a test can keep the real state with a different key, or an app
can resolve its key from its own config service.

### Incognito detection

`'standard'`, the default, checks for private browsing without writing anything
to the visitor's storage. `'extended'` adds a storage timing check on Chromium
browsers. Chrome incognito is detected only with `'extended'`: from Chrome 152
on, the standard checks cannot tell an incognito window from an ordinary one in
any Chromium browser. Firefox and Safari private windows are detected with
`'standard'`. The extended check writes a few megabytes to storage once per
page and takes about a second, so it starts as soon as consent allows
collection.

### Collect without submitting

For a debug page that wants to inspect the raw `SignalReport` locally without
sending anything, call `collect()` on the underlying client:

```ts
const client = await this.fingerly.client()
const report = await client.collect()
```

`collect()` still requires `consent === 'granted'` and rejects with
`ConsentError` otherwise.

## What you get back

```ts
const fingerly = injectIdentify()

fingerly.requestId()         // string | null:        identifies this submission
fingerly.state()             // string | null:        the server's disposition
fingerly.duplicate()         // boolean:              answered before; this is the cached answer
fingerly.visitor()           // IdentifyVisitor | null: null before completion
                             //   id: string | null     null when identifiable is false
                             //   identifiable: boolean false when the signals were too thin
                             //   isNew: boolean        true only when this answer created the visitor
                             //   confidence: number    0 to 100
fingerly.risk()              // IdentifyRisk | null:  null before completion, when unscored or hidden by the key
                             //   score: number, level: low, medium, high
fingerly.identified()        // boolean:              an identification has succeeded
fingerly.error()             // Error | null
fingerly.consent()           // ConsentState        (granted, pending or denied)
fingerly.isLoading()         // boolean
fingerly.isReady()           // boolean:              finished, successfully or not
fingerly.isSuspicious()      // boolean | null:       UI hint only; true for medium or high, null when absent
fingerly.identify()          // Promise<IdentifyAnswer>
fingerly.refresh()           // Promise<IdentifyAnswer>
fingerly.setConsent(ConsentState.Granted)
```

Signals, not observables: a template reads `fingerly.isLoading()` and
re-renders, with no subscription to manage and nothing to unsubscribe from, and
it works in a zoneless application. They are read-only.

The binding never keeps the signal report: `identify()` resolves with the
server's answer (`IdentifyAnswer`, the result without `report`), and nothing of
the report stays in state. Use `collect()`
([Collect without submitting](#collect-without-submitting)) to inspect one.

## Errors

`identify()` both stores the error and rethrows it, so either style works:

```ts
try {
  await this.fingerly.identify()
} catch (error) {
  // your own handling
}
```

```html
@if (fingerly.error(); as failure) { <p>{{ failure.message }}</p> }
```

A failed identification is not repeated behind your back. When the server
answers `429` with `Retry-After`, every call, `refresh()` included, gets the
same error until that time has passed; the error carries it as `retryAfterMs`.
After a transient failure without one (a `5xx`, a network error), components
that identify automatically wait 5 seconds, doubling per consecutive failure up
to a minute, so route changes during an outage send nothing; a call you make
yourself, such as on a click, still tries at once.

`TransportError` carries a `status`. The two worth branching on are `401` (the
key is wrong, or was used from an origin it does not list) and `402` (the
organisation is not accepting traffic). Both are your configuration rather than
the visitor's.

`ConsentError` means consent is not `granted`. It carries `code:
'consent_required'` and the `state`, and lands in `error()` like any other
failure. `{ immediate: true }` waits for consent rather than producing one, so
it only sees this error when consent is withdrawn while it runs.

Calling `identify()` during a server render rejects with `FingerlyServerError`
and a message saying what to do instead. Use `{ immediate: true }`, which
already waits for the browser. The error reference is at
[docs.fingerly.io](https://docs.fingerly.io/reference/errors).

## Server rendering

`{ immediate: true }` runs in `afterNextRender`, which Angular does not run
during a server render, so a page renders on the server and collects in the
browser with no platform check of its own. Calling `identify()` directly during
a server render rejects with `FingerlyServerError`, as above.

## More

### The visitor is never asked for anything

No permission prompt, no picker, no dialog, on any browser. Reading a
permission's *state* prompts nobody and is used freely; requesting is banned
outright and enforced by a test in `@fingerly/web-js`. The one browser API that
can prompt is skipped on Tor Browser and on Firefox with fingerprinting
resistance turned on, where it would raise a doorhanger.

You can drop this into a checkout without it ever interrupting the checkout.

<details>
<summary>No decorators, and why</summary>

There is no `@Injectable` here: the state is an injection token with a factory.
That is what lets the package build with `tsc` and be consumed without an
Angular compilation step of its own: nothing in `dist` needs the Angular
compiler to have seen it.

</details>

<details>
<summary>Running the playground</summary>

`playground/` (in the
[repository](https://github.com/fingerly-io/sdks/tree/main/client/web/angular))
is this package's own providers and injectors driving the real SDK (no mocks) in
an application compiled just-in-time in the page, so it needs no second build
system.

```sh
pnpm --filter @fingerly/angular playground   # http://localhost:4177
```

The signal report is never kept in the binding's state; call `collect()` on
the client to inspect one.

</details>

## TypeScript

Types ship with the package. `Fingerly`, `FingerlyOptions`,
`InjectIdentifyOptions` and `IdentifyAnswer` are exported, together with the
types you receive or pass (`IdentifyResult`, `IdentifyOptions`,
`CollectOptions`, `SignalReport`, `SignalOutcome`, `SignalStatus`,
`IntegrityReport` and `Lie`). The named values `ConsentState`, `Continuity`,
`IncognitoDetection`, `AgentDetection`, `SuspectLevel` and `Confidence` are
exported both as a type and as an object, so `ConsentState.Granted` works. The
values `provideFingerly`, `injectFingerly`, `injectIdentify`, `createFingerly`,
`FINGERLY`, `FINGERLY_OPTIONS`, `ConsentError`, `TransportError` and
`FingerlyServerError` are exported too. The package is side-effect free.

## Requirements

Angular **19 or newer** (signals, `afterNextRender`, standalone bootstrap).
Tested against Angular 22. The browser SDK it wraps needs ES2020 with `fetch`
and `AbortController`: every current version of Chrome, Edge, Firefox and
Safari.

## Documentation

The Angular guide is at
[docs.fingerly.io](https://docs.fingerly.io/docs/sdks/angular). The browser SDK
underneath is [`@fingerly/web-js`](https://www.npmjs.com/package/@fingerly/web-js).

## Help

Open an issue on [fingerly-io/sdks](https://github.com/fingerly-io/sdks/issues),
or write to [support@fingerly.io](mailto:support@fingerly.io). Security issues:
[security@fingerly.io](mailto:security@fingerly.io).

## Licence

[Apache-2.0](https://github.com/fingerly-io/sdks/blob/main/client/web/angular/LICENSE). Fingerly is a product of Badele LLC.
