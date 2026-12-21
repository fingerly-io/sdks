# Fingerly first-party proxy for Caddy

A `handle` block and a `handle_errors` block for the Caddy site that already serves your pages. It answers
one path the Fingerly dashboard issued, on your own host, and forwards
single-pass browser and native SDK submissions as raw bytes to the Fingerly
API. It is not an open proxy: the upstream is fixed in the configuration, and
every other path and method is refused.

## Steps

1. In the dashboard, open **Integration > Proxy keys**, create a proxy and copy
   the key it shows once. Note the path it issued, such as `/k7x2qm4a`.
2. Copy the `@fingerly` matcher, the `handle @fingerly { ... }` block and the
   `handle_errors { ... }` block from `Caddyfile` into your site block, first
   among its handlers, and replace `/k7x2qm4a` with your path in the matcher.
   If your site has its own `handle_errors`, put the inner `handle @fingerly`
   block first inside it instead of adding a second one.
3. Put the key in its own file, readable only by root, as the
   `FINGERLY_PROXY_KEY` environment variable of the Caddy process, never in
   the Caddyfile. The prompt does not echo: paste the key and press Enter.
   The key never appears on a command line, so it stays out of your shell
   history and the process list:

   ```sh
   sudo install -m 600 -o root -g root /dev/null /etc/caddy/fingerly.env
   printf 'Proxy key: ' && read -rs proxy_key && echo &&
     printf 'FINGERLY_PROXY_KEY=%s\n' "$proxy_key" | sudo tee /etc/caddy/fingerly.env >/dev/null; unset proxy_key
   ```

4. With systemd, run `sudo systemctl edit caddy` and point the service at
   the file:

   ```ini
   [Service]
   EnvironmentFile=/etc/caddy/fingerly.env
   ```

   systemd reads the file as root before it starts Caddy. Never put the key
   itself in the override with `Environment=`: unit files are readable by
   every user on the machine, and `systemctl show caddy` prints it. In a
   container, pass the same file with `--env-file` or take the key from your
   secret store.
5. Restart, so Caddy sees the new environment: `sudo systemctl restart caddy`.
6. Point the browser SDK at the path:

   ```ts
   await load({
     apiKey: 'fly_pk_production_...',
     endpoints: '/k7x2qm4a',
     consent: 'granted', // only once the visitor has agreed, or you know none is needed (docs/privacy.md §4)
   })
   ```

`header_up Host {upstream_hostport}` is automatic for HTTPS upstreams since
Caddy 2.11; it stays in the block for older versions.

## Exactly one path

Caddy's `path` matcher ignores case and matches after resolving dot segments
such as `/x/../k7x2qm4a`, merging doubled slashes and decoding characters such
as `%61`. The `@fingerly` matcher compares the raw request target,
`{http.request.orig_uri}`, instead: exactly the path, optionally followed by a
query string. Anything else falls through to the rest of your site, so no
prefix, trailing slash, doubled slash, dot segment or encoded character is
forwarded, and the match is case-sensitive.

## How the visitor's address is trusted

The proxy sends `{client_ip}` as `x-fingerly-client-ip`. With no
`trusted_proxies` configured, that is the address of the connection Caddy
accepted, and nothing the visitor sends can change it.

When Caddy sits behind a load balancer or CDN, trust only its addresses, and
parse `X-Forwarded-For` from the right so entries a visitor adds on the left
are ignored:

```caddy
{
	servers {
		trusted_proxies static 10.0.0.0/8
		trusted_proxies_strict
	}
}
```

Without `trusted_proxies_strict`, Caddy reads the header left to right, where a
visitor can write anything.

## What it sends and relays

Upstream, to `https://api.fingerly.io/api/v1/ingest` only: an allowlist of
the visitor's headers (`Content-Type`, `X-Api-Key`, `Idempotency-Key`,
`User-Agent`, `Sec-Fetch-Site`, `Sec-Fetch-Mode`, `Sec-Fetch-Dest`,
`Sec-CH-UA`, `Sec-CH-UA-Mobile`, `Sec-CH-UA-Platform` and the
`Signature`, `Signature-Input` and `Signature-Agent`, each only when sent; the
signature headers go as sent, and the API ignores one over 4096 bytes).
Every other incoming header is removed first, so cookies, `Authorization`,
`Referer`, forwarding headers, application headers and any visitor-sent
`X-Fingerly-*` header never reach the API, and Caddy's own
`X-Forwarded-*` and `Via` are removed too. Validated lowercase
`X-Fingerly-SDK-Platform` is restored when present and `Origin` was not sent
(one channel header goes upstream, never both), plus the `x-fingerly-*`
headers the proxy sets itself (the proxy key, the client address,
`X-Fingerly-Origin` only when `Origin` was sent, `X-Fingerly-Host`, the user
agent and `x-fingerly-proxy-version: caddy/1.1.1`, which the dashboard shows
per proxy). Requests missing both `Origin` and a valid
`X-Fingerly-SDK-Platform` answer `400` (`missing_origin`) without synthesizing
`X-Fingerly-Origin`. A request whose `X-Api-Key` is missing or is not a
`fly_pk_` key of the proxy key's environment (a secret `fly_sk_` key
included) answers `401` and is not forwarded. Bodies over 1 MiB are refused
with `413`, redirects are not followed, and a missing or malformed proxy key
answers `503`. Other methods answer `405` with `Allow: POST`. The API has 5
seconds to accept the connection and 5 more to start its answer; Caddy answers
`504` when it runs out of time and `502` when it cannot reach the API. Caddy
raises these two and the `413` as errors, which drop the headers set so far, so
the `handle_errors` block answers them with the same `Cache-Control: no-store`.
Errors on the rest of your site are not touched.

Back to the page: an API redirect (`3xx`), or any status outside `200` to
`599`, answers `502` marked `no-store` with none of its headers or body (a
`handle_response` matching those statuses), so `Location` never reaches the
page. Any other answer: the API's status and body with only `Content-Type`,
`X-Request-Id`, `RateLimit-Limit`, `RateLimit-Remaining` and `Retry-After`,
plus `Cache-Control: no-store`. Every other upstream header is removed
(`header_down -*`) and only those five are set again, so a header the API adds
later never reaches the page.
