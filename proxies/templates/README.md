# Fingerly first-party proxy templates

Ready-made first-party proxies for sites and apps that run neither the
Cloudflare Worker (`../cloudflare`) nor one of the server SDKs. Each one
answers the one path the Fingerly dashboard issued, on your own host, and
forwards single-pass browser and native SDK submissions as raw bytes to
`https://api.fingerly.io/api/v1/ingest`.

| Template | Kind | Files |
| --- | --- | --- |
| [nginx](nginx/README.md) | `nginx/1.1.0` | `fingerly.conf`, `fingerly-proxy-key.conf.example` |
| [Caddy](caddy/README.md) | `caddy/1.1.1` | `Caddyfile` |
| [Vercel](vercel/README.md) | `vercel/1.1.0` | `middleware.ts` |
| [Netlify](netlify/README.md) | `netlify/1.1.0` | `edge-functions/relay.ts`, `netlify.toml` |
| [AWS CloudFront](aws-cloudfront/README.md) | `aws-cloudfront/1.1.1` | `function.js`, `cloudformation.yaml` |
| [Google Cloud Run](gcp-cloud-run/README.md) | `gcp-cloud-run/1.1.0` | `server.mjs`, `package.json` |
| [Container](container/README.md) | `container/1.1.0` | `server.mjs`, `Dockerfile` |
| [Traefik](traefik/README.md) | `container/1.1.0` (it runs the container) | `docker-compose.yml`, `dynamic.yml`, `kubernetes.yaml` |

The kind is what each template sends as `x-fingerly-proxy-version`, which the
dashboard shows per proxy. The container and Cloud Run templates ship the same
`server.mjs`, differing only in its `PRESET` line (kind and default client
address source); a test holds them to that. Traefik cannot copy the client
address into a header by configuration alone, so its template routes the path
to the container.

## What every template does

- Answers exactly the issued path (`/k7x2qm4a` in the examples), nothing under
  or beside it (including retired `/supplement` subpaths, which return `404`),
  and only `POST` (`405` with `Allow: POST` otherwise). The raw request target
  is compared, so a doubled slash, a dot segment such as `/x/../k7x2qm4a`, an
  encoded slash or character, or another case is not forwarded; a query string
  is ignored. Two platforms clean the path before the template sees it: Traefik
  resolves dot segments, doubled slashes and encoded characters before routing,
  and on Vercel and Netlify the request URL arrives with dot segments already
  resolved. Those forms reach the API as the issued path itself.
- Forwards raw request body bytes untouched to the one constant upstream, never
  anywhere else, and follows no redirects.
- Applies the sanitize-and-restore header sequence: captures incoming
  `x-fingerly-sdk-platform` only when it matches the exact lowercase native SDK
  allowlist, strips every incoming `x-fingerly-*` header alongside `Cookie` and
  `Authorization`, restores validated `x-fingerly-sdk-platform` only when it
  matched and `Origin` is absent (a request with `Origin` goes upstream with
  `x-fingerly-origin` only: one channel header, never both), and rejects immediately with `400` (`missing_origin`, marked `no-store`) when
  both `Origin` and validated `x-fingerly-sdk-platform` are absent (never
  synthesizing `x-fingerly-origin` from `Host` or the request URL).
- Sends only `content-type`, `x-api-key`, `idempotency-key`, `user-agent`,
  `sec-fetch-*`, `sec-ch-ua*` and the `signature`,
  `signature-input` and `signature-agent` when present (the code templates
  drop one over 4096 bytes, which the API would ignore; nginx and Caddy send
  it as is), and nothing else the visitor
  sent (no `Referer`, `Origin`, forwarding or application headers), and
  sets `x-fingerly-proxy-key`,
  `x-fingerly-client-ip` (from the platform's trusted source, never the
  left-most `X-Forwarded-For`), `x-fingerly-origin` (only when `Origin` is
  present), `x-fingerly-host`, `x-fingerly-user-agent` and
  `x-fingerly-proxy-version` itself, overwriting anything the visitor sent
  under those names.
- Answers `401` locally, before any upstream call, when `X-Api-Key` is
  missing or is not a `fly_pk_` public key of the proxy key's environment (a
  secret `fly_sk_` key included). The CloudFront function never sees the proxy
  key, so its environment is written into the function.
- Forwards nothing and answers `500` ("The client IP callback returned no
  valid address") when the trusted source does not hold exactly one IPv4 or
  IPv6 address, and logs that once rather than per request. Vercel reads only
  `x-real-ip`, Netlify `context.ip`, CloudFront `event.viewer.ip`, nginx and
  Caddy the connection address (through the realip module or
  `trusted_proxies_strict` behind a load balancer), and the container and
  Cloud Run the source `FINGERLY_CLIENT_IP_SOURCE` names, with
  `X-Forwarded-For` counted from the right.
- Never forwards cookies or `Authorization`, and caps bodies at 1 MiB where the
  platform can see them.
- Gives the whole upstream exchange one 5-second deadline and reads the answer
  in full, up to 4 MiB, before sending anything back. A timeout answers `504`
  ("Gateway timeout"); an unreachable API, a broken answer or one over the cap
  answers `502` ("Bad gateway"), never a truncated success. These apply to the
  Vercel, Netlify, container and Cloud Run templates; nginx and Caddy answer
  `504` and `502` with their own timeouts.
- Relays only `content-type`, `x-request-id`, `ratelimit-limit`,
  `ratelimit-remaining` and `retry-after`, plus `cache-control: no-store`,
  whatever the API sends: every template drops all other upstream headers
  (nginx through the njs filter in `fingerly.js`). CloudFront does not run a
  viewer response function when the origin answers `400` or higher, so there an
  API error reaches the page with the headers the API sent.
- Answers an API redirect (`3xx`), or any status outside `200` to `599`, with
  `502` ("Bad gateway") marked `no-store`, relaying none of its headers and
  never its `Location`. The CloudFront viewer response function turns the
  status into `502` and drops every header a function may change, but it cannot
  replace a body, so whatever body the origin sent with such an answer still
  reaches the page.
- Keeps the proxy key out of shipped files: an environment variable, a secret
  store, a root-only include file or a `NoEcho` parameter. No step puts it on a
  command line, where it would land in the shell history: they prompt for it,
  read it from a file only its owner can read, or use the platform's UI.

Point the browser SDK at the path with `endpoints: '/k7x2qm4a'`.

## Tests

```sh
pnpm install
pnpm --filter @fingerly/proxy-templates test
```

`tests/conformance.test.ts` runs the same cases against the Vercel, Netlify,
container, Cloud Run and CloudFront code with a stubbed upstream.
`tests/servers.test.ts` runs nginx, Caddy, the container image and Traefik
(file provider and compose labels, `traefik:v3`) for real in Docker against a
stub API, from test copies of the shipped files with only the upstream
swapped; it is skipped when Docker is not running.

`console-snippets.json` holds the steps the dashboard prints for each kind. It
is generated from the template files by `pnpm run snippets`, and a test fails
when it is out of date.
