// Fingerly first-party proxy as a CloudFront Function, version 1.1.1.
// Runtime: cloudfront-js-2.0. Associate it with BOTH the viewer request and the
// viewer response event of the cache behavior for the path the Fingerly
// dashboard issued (`/k7x2qm4a` below; the path pattern and PATH must both hold
// it). That behavior's origin is api.fingerly.io over HTTPS, and the origin's
// custom header x-fingerly-proxy-key carries the proxy key, so the key never
// appears in this code.

// The path the dashboard issued. Keep it equal to the cache behavior's path pattern.
var PATH = '/k7x2qm4a';
var VERSION = '1.1.1';
// Where the origin (api.fingerly.io) receives single-pass browser and native SDK submissions.
var UPSTREAM_URI = '/api/v1/ingest';

// The environment of the proxy key in the origin's custom header. The function
// never sees that key, so the environment is written here, inside a sample
// public key: the dashboard fills it in; if you copy this file by hand, change
// `production` to `staging` or `development` to match your proxy key. A caller
// whose X-Api-Key is not a public key of this environment (a secret `fly_sk_`
// key included) is answered 401 and nothing is forwarded.
var PUBLIC_KEY_SAMPLE = 'fly_pk_production_…';
var ENVIRONMENT = /^fly_pk_(production|staging|development)_/.exec(PUBLIC_KEY_SAMPLE);
var PUBLIC_KEY = ENVIRONMENT ? new RegExp('^fly_pk_' + ENVIRONMENT[1] + '_[A-Za-z0-9_-]+$') : null;

// The viewer request headers forwarded upstream, and nothing else: the
// contract's client allowlist (proxy.md section 3.2). `Origin` goes on only
// as `x-fingerly-origin`. Everything not named here (cookies, `Authorization`,
// `Referer`, forwarding headers, application headers) is deleted, except the
// headers a function may not change (below).
var FORWARDED_HEADERS = {
  'content-type': true,
  'x-api-key': true,
  'idempotency-key': true,
  'user-agent': true,
  'sec-fetch-site': true,
  'sec-fetch-mode': true,
  'sec-fetch-dest': true,
  'sec-ch-ua': true,
  'sec-ch-ua-mobile': true,
  'sec-ch-ua-platform': true,
  'signature': true,
  'signature-input': true,
  'signature-agent': true
};

// The headers AWS does not let a function change, from its page "Restrictions
// on all edge functions". A function that changes one fails CloudFront's
// validation, and the visitor gets a 502, so this one never adds, changes or
// deletes them. The origin request policy keeps `host` from the origin.
var READ_ONLY_IN_REQUEST = {
  'cdn-loop': true,
  'content-length': true,
  'host': true,
  'transfer-encoding': true,
  'via': true
};
// `via` and `warning`, and the three that AWS lists for Lambda@Edge.
var READ_ONLY_IN_RESPONSE = {
  'content-encoding': true,
  'content-length': true,
  'transfer-encoding': true,
  'via': true,
  'warning': true
};
// Not shown to functions, in either event.
var DISALLOWED = /^(connection|expect|keep-alive|proxy-(authenticate|authorization|connection)|trailer|upgrade|x-accel-(buffering|charset|limit-rate|redirect)|x-amz-cf-.*|x-amzn-(auth|cf-billing|cf-id|cf-xff|errortype|fle-profile|header-count|header-order|lambda-integration-tag|requestid)|x-cache|x-edge-.*|x-forwarded-proto|x-real-ip|cloudfront-viewer-cert-pem|client-cert(-chain)?)$/;

// Signature headers, kept only when at most 4096 bytes. The API ignores a
// longer one, so it is dropped here rather than refused.
var SIGNATURE_HEADERS = ['signature', 'signature-input', 'signature-agent'];
var MAX_SIGNATURE_HEADER_BYTES = 4096;

// Exact lowercase platform names accepted on the native SDK channel.
var SDK_PLATFORM = /^(ios|android|react-native|react-native-ios|react-native-android|flutter|flutter-ios|flutter-android|lynx-ios|lynx-android|capacitor|kotlin-multiplatform)$/;

// The response headers relayed to the caller. A blocker can match a response
// header by name, so an allowlist is what guarantees nothing on the way back
// names Fingerly, whatever the API sends in future.
var RELAYED_HEADERS = {
  'content-type': true,
  'x-request-id': true,
  'ratelimit-limit': true,
  'ratelimit-remaining': true,
  'retry-after': true,
  // CloudFront's own date.
  'date': true
};

// One IPv4 or IPv6 literal and nothing else.
var IPV4 = /^(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])(\.(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])){3}$/;
var IPV6 = /^[0-9A-Fa-f:.]{2,45}$/;

function isIpLiteral(value) {
  return typeof value === 'string' && value.indexOf('%') === -1 && (IPV4.test(value) || (IPV6.test(value) && value.indexOf(':') !== -1));
}

function plain(statusCode, statusDescription, extra) {
  var headers = { 'cache-control': { value: 'no-store' } };
  for (var name in extra) headers[name] = extra[name];
  return { statusCode: statusCode, statusDescription: statusDescription, headers: headers };
}

function jsonError(statusCode, statusDescription, code, message) {
  return {
    statusCode: statusCode,
    statusDescription: statusDescription,
    headers: {
      'content-type': { value: 'application/json' },
      'cache-control': { value: 'no-store' }
    },
    body: '{"error":{"code":"' + code + '","message":"' + message + '"}}'
  };
}

function relayResponse(response) {
  var headers = response.headers;
  // A redirect, or any status outside 200 to 599, is answered 502 with none
  // of the origin's headers but the read-only ones. A viewer response function
  // cannot replace the body, so whatever body the origin sent still passes.
  var status = response.statusCode;
  var relayable = status >= 200 && status <= 599 && (status < 300 || status > 399);
  for (var name in headers) {
    if (READ_ONLY_IN_RESPONSE[name] || DISALLOWED.test(name)) continue;
    if (!relayable || !RELAYED_HEADERS[name]) delete headers[name];
  }
  for (var cookie in response.cookies) delete response.cookies[cookie];
  headers['cache-control'] = { value: 'no-store' };
  if (!relayable) {
    response.statusCode = 502;
    response.statusDescription = 'Bad Gateway';
  }
  return response;
}

async function handler(event) {
  if (event.context.eventType === 'viewer-response') return relayResponse(event.response);

  var request = event.request;
  // Exactly: no trailing slash, nothing under it, case-sensitive.
  if (request.uri !== PATH) return plain(404, 'Not Found', {});
  if (request.method !== 'POST') return plain(405, 'Method Not Allowed', { 'allow': { value: 'POST' } });

  var headers = request.headers;
  // 1. Capture incoming x-fingerly-sdk-platform only if single-valued and matching exact lowercase allowlist.
  var rawPlatform = headers['x-fingerly-sdk-platform'];
  var sdkPlatform = rawPlatform && (!rawPlatform.multiValue || rawPlatform.multiValue.length === 1) && SDK_PLATFORM.test(rawPlatform.value)
    ? rawPlatform.value
    : '';

  var origin = headers.origin && headers.origin.value ? headers.origin.value : '';

  // 2. Keep only the allowlisted viewer headers: every x-fingerly-* header,
  // authorization, cookies and anything else the viewer sent is dropped.
  for (var name in headers) {
    if (READ_ONLY_IN_REQUEST[name] || DISALLOWED.test(name)) continue;
    if (!FORWARDED_HEADERS[name]) delete headers[name];
  }
  for (var cookie in request.cookies) delete request.cookies[cookie];
  for (var i = 0; i < SIGNATURE_HEADERS.length; i++) {
    var signed = headers[SIGNATURE_HEADERS[i]];
    if (!signed) continue;
    var values = signed.multiValue || [signed];
    var size = 0;
    for (var j = 0; j < values.length; j++) size += values[j].value.length;
    if (size === 0 || size > MAX_SIGNATURE_HEADER_BYTES) delete headers[SIGNATURE_HEADERS[i]];
  }

  // 3. Restore validated x-fingerly-sdk-platform only when Origin is absent:
  // one channel only, as on the API, which refuses a request carrying both.
  if (sdkPlatform && !origin) headers['x-fingerly-sdk-platform'] = { value: sdkPlatform };

  // 4. Reject with 400 missing_origin iff both Origin and validated sdkPlatform are empty.
  if (!origin && !sdkPlatform) {
    return jsonError(400, 'Bad Request', 'missing_origin', 'Origin or X-Fingerly-SDK-Platform header is required');
  }

  if (!PUBLIC_KEY) return plain(503, 'Service Unavailable', {});
  var publicKey = headers['x-api-key'];
  if (!publicKey || (publicKey.multiValue && publicKey.multiValue.length !== 1) || !PUBLIC_KEY.test(publicKey.value)) {
    return plain(401, 'Unauthorized', {});
  }

  // The address CloudFront accepted the connection from, not a header.
  // CloudFront always sets it; anything else forwards nothing.
  if (!isIpLiteral(event.viewer.ip)) {
    return plain(500, 'The client IP callback returned no valid address', {});
  }
  headers['x-fingerly-client-ip'] = { value: event.viewer.ip };
  if (origin) headers['x-fingerly-origin'] = { value: origin };
  if (headers.host && headers.host.value) headers['x-fingerly-host'] = { value: headers.host.value };
  if (headers['user-agent']) headers['x-fingerly-user-agent'] = { value: headers['user-agent'].value };
  headers['x-fingerly-proxy-version'] = { value: 'aws-cloudfront/' + VERSION };

  request.uri = UPSTREAM_URI;
  request.querystring = {};
  return request;
}
