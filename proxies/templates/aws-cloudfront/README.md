# Fingerly first-party proxy for AWS CloudFront

A CloudFront Function and a cache behavior for the distribution that already
serves your site. The behavior answers one path the Fingerly dashboard issued,
on your own domain, and sends single-pass browser and native SDK submissions as
raw bytes to the Fingerly API as its origin. It is not an open proxy: the
origin is `api.fingerly.io`, the function rewrites every request to one URL on
it, and every other method is refused.

- `function.js`: the function (runtime `cloudfront-js-2.0`), associated with
  both the viewer request and the viewer response event of the behavior.
- `cloudformation.yaml`: the same function plus the parameter, origin and cache
  behavior to merge into your distribution's template.

## Steps

1. In the dashboard, open **Integration > Proxy keys**, create a proxy and copy
   the key it shows once. Note the path it issued, such as `/k7x2qm4a`.
2. Create the function: **CloudFront > Functions > Create function**, runtime
   `cloudfront-js-2.0`. Paste `function.js`, replace `/k7x2qm4a` in `PATH` with
   your path and `production` in `PUBLIC_KEY_SAMPLE` with your proxy key's
   environment, save and publish.
3. Add an origin to your distribution: origin domain `api.fingerly.io`,
   protocol **HTTPS only**, and a custom header named `x-fingerly-proxy-key`
   whose value is the key. CloudFront always overwrites a viewer-sent header of
   that name, so a visitor cannot supply their own.
4. Add a cache behavior:
   - path pattern: your path, such as `/k7x2qm4a` (no wildcard)
   - origin: the one from step 3
   - viewer protocol policy: **HTTPS only**
   - allowed HTTP methods: **GET, HEAD, OPTIONS, PUT, POST, PATCH, DELETE**
   - cache policy: **CachingDisabled**
   - origin request policy: **AllViewerExceptHostHeader**
   - function associations: the function from step 2 on **Viewer request**
     and on **Viewer response**
5. Point the browser SDK at the path:

   ```ts
   await load({
     apiKey: 'fly_pk_production_...',
     endpoints: '/k7x2qm4a',
     consent: 'granted', // only once the visitor has agreed, or you know none is needed (docs/privacy.md §4)
   })
   ```

With CloudFormation, merge `cloudformation.yaml` into your template instead and
pass the key as the `FingerlyProxyKey` parameter. It is `NoEcho`, so the key
stays out of the template and out of version control. Anyone allowed to read
the distribution's configuration can still read the origin header, so limit
`cloudfront:GetDistributionConfig` accordingly.

Never pass the key inline with `--parameter-overrides FingerlyProxyKey=...`,
which puts it on the command line, in your shell history and the process
list. Enter it in the CloudFormation console, where the parameter field is
masked, or write it to a parameters file only you can read. The prompt does
not echo: paste the key and press Enter.

```sh
install -m 600 /dev/null fingerly-params.json
printf 'Proxy key: ' && read -rs proxy_key && echo &&
  printf '["FingerlyProxyKey=%s"]\n' "$proxy_key" > fingerly-params.json; unset proxy_key
```

Then deploy from the file and remove it. Parameters you do not name keep the
stack's current values:

```sh
aws cloudformation deploy --stack-name YOUR_STACK --template-file YOUR_TEMPLATE.yaml \
  --parameter-overrides file://fingerly-params.json; rm -f fingerly-params.json
```

## Exactly one path

CloudFront normalizes a copy of the path (dot segments, doubled slashes) only
to pick the cache behavior. The function compares `request.uri`, the path as
the viewer sent it, with `PATH` exactly, so `/x/../k7x2qm4a`, a doubled or
trailing slash, an encoded slash or character and another case answer `404`
and are not forwarded.

## How the visitor's address is trusted

The function sends `event.viewer.ip`, the address CloudFront accepted the
connection from, as `x-fingerly-client-ip`. It is not read from any header, so
the visitor cannot change it. Put nothing in front of CloudFront for this path:
behind another proxy, that address would be the proxy's. CloudFront always
sets it; should it ever not be one IPv4 or IPv6 address, the function answers
`500` and forwards nothing.

## What it sends and relays

Upstream, to `https://api.fingerly.io/api/v1/ingest` only: an allowlist of
the viewer's headers (`Content-Type`, `X-Api-Key`, `Idempotency-Key`,
`User-Agent`, `Sec-Fetch-Site`, `Sec-Fetch-Mode`, `Sec-Fetch-Dest`,
`Sec-CH-UA`, `Sec-CH-UA-Mobile`, `Sec-CH-UA-Platform`, and the
`Signature`, `Signature-Input` and `Signature-Agent` when at most 4096 bytes
each); the function deletes
every other viewer header, so cookies, `Authorization`, `Referer`, forwarding
headers, application headers and any visitor-sent `x-fingerly-*` header never
reach the API. The exceptions are the headers AWS makes
[read-only](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/edge-function-restrictions-all.html#function-restrictions-read-only-headers)
in a viewer request: `Content-Length`, `Transfer-Encoding`, `Via` and
`CDN-Loop`. CloudFront answers `502` when a function changes one, so the
function leaves them as they are, and the API does not read the last two.
Validated lowercase `x-fingerly-sdk-platform` is restored when
matched and `Origin` is absent (one channel header goes upstream, never both),
plus the `x-fingerly-*` headers the function sets (the client
address, `x-fingerly-origin` only when `Origin` is present, `x-fingerly-host`,
the user agent and `x-fingerly-proxy-version: aws-cloudfront/1.1.1`, which the
dashboard shows per proxy) and the proxy key from the origin's custom header.
CloudFront itself adds its own `X-Forwarded-For`, `Via` and `X-Amz-Cf-Id` to
every origin request; the API does not read them. Requests missing both
`Origin` and a valid `x-fingerly-sdk-platform` answer `400` (`missing_origin`)
without synthesizing `x-fingerly-origin`. Other methods answer `405` with
`Allow: POST`.

The function never sees the proxy key, so the key's environment is written
into it, in `PUBLIC_KEY_SAMPLE`. The dashboard fills it in; if you copy
`function.js` yourself, change `production` there to the environment of your
proxy key. A request whose `X-Api-Key` is missing or is not a `fly_pk_` key of
that environment (a secret `fly_sk_` key included) answers `401` and is not
forwarded.

CloudFront Functions cannot read request bodies, so the body passes through
unchanged and CloudFront's own request limits apply rather than a 1 MiB cap.
The API enforces its own limit. The proxy key lives in the origin
configuration, so unlike the code templates there is no proxy key check in the
function. Without the origin header the API refuses every call with
`401 proxy_key_missing`, because the function still sends the visitor headers
and only a proxy key may. Add it before routing traffic.

Back to the page, for an answer under `400`: the viewer response event keeps only `content-type`,
`x-request-id`, `ratelimit-limit`, `ratelimit-remaining` and `retry-after`
(and `date` and the framing headers, which AWS makes read-only), drops every
cookie and sets `cache-control: no-store`. An API redirect (`3xx`) becomes
`502` with none of the origin's headers but the read-only ones, so its
`Location` never reaches the page. A viewer response function cannot replace
the body, so whatever body the origin sent with such an answer still passes.
CloudFront does not run a viewer response function when the origin answers
`400` or higher. An error from the API, such as `401` or `429`, therefore
reaches the page with the headers the API sent, not only the ones above.
CloudFront adds its own `Via` and `X-Cache` style
headers after the function runs; none of them names Fingerly. The API itself
sends nothing naming Fingerly to proxied callers, and the server tests that, so
the allowlist is defense in depth.
