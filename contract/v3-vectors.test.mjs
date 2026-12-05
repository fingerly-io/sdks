import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(fileURLToPath(import.meta.url))
const manifest = JSON.parse(readFileSync(resolve(root, 'v3-manifest.json'), 'utf8'))

function sha256(buf) {
  return createHash('sha256').update(buf).digest()
}

function formatUuid(bytes) {
  assert.equal(bytes.length, 16)
  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

function decodeTicket(challengeBase64Url, hmacKeyUtf8) {
  const raw = Buffer.from(challengeBase64Url, 'base64url')
  assert.equal(raw.toString('base64url'), challengeBase64Url, 'challenge must be canonical unpadded base64url')
  assert.ok(raw.length >= 91 && raw.length <= 128, `ticket length ${raw.length} out of bounds`)

  const version = raw.readUInt8(0)
  const keyIdLen = raw.readUInt8(1)
  assert.ok(keyIdLen <= 32, `key_id_len ${keyIdLen} exceeds 32`)
  assert.equal(raw.length, 91 + keyIdLen, 'ticket byte length must match 91 + key_id_len')

  let offset = 2
  const keyId = raw.subarray(offset, offset + keyIdLen).toString('utf8')
  offset += keyIdLen

  const offerFlags = raw.readUInt8(offset)
  offset += 1

  const issuedUnix = raw.readUInt32BE(offset)
  offset += 4

  const expUnix = raw.readUInt32BE(offset)
  offset += 4

  const organizationId = formatUuid(raw.subarray(offset, offset + 16))
  offset += 16

  const sdkKeyId = formatUuid(raw.subarray(offset, offset + 16))
  offset += 16

  const nonceHex = raw.subarray(offset, offset + 16).toString('hex')
  offset += 16

  const headerAndClaims = raw.subarray(0, offset)
  const mac = raw.subarray(offset, offset + 32)
  const expectedMac = createHmac('sha256', Buffer.from(hmacKeyUtf8, 'utf8')).update(headerAndClaims).digest()
  assert.ok(timingSafeEqual(mac, expectedMac), 'ticket HMAC-SHA256 verification failed')

  return {
    byteLength: raw.length,
    version,
    keyId,
    offerFlags,
    issuedUnix,
    expUnix,
    organizationId,
    sdkKeyId,
    nonceHex,
  }
}

// envelopeDigest = SHA256(tag 0x00 sdk.platform 0x00 sdk.version 0x00 consent 0x00 reattest_attempt 0x00)
function computeEnvelopeDigest({ tag, sdkPlatform, sdkVersion, consent, reattestAttempt }) {
  return sha256(
    Buffer.concat(
      [tag ?? '', sdkPlatform, sdkVersion, consent, String(reattestAttempt ?? 0)].map((field) =>
        Buffer.from(`${field}\x00`, 'utf8'),
      ),
    ),
  )
}

// deviceTokenDigest = SHA256(SHA256(read) || SHA256(write)); a missing token
// contributes 32 zero bytes, and with both missing the digest is 32 zero bytes.
function computeDeviceTokenDigest(readBytes, writeBytes) {
  if (!readBytes?.length && !writeBytes?.length) return Buffer.alloc(32, 0)
  const part = (bytes) => (bytes?.length ? sha256(bytes) : Buffer.alloc(32, 0))
  return sha256(Buffer.concat([part(readBytes), part(writeBytes)]))
}

function decodeToken(encoded) {
  return encoded ? Buffer.from(encoded, 'base64') : undefined
}

function computeStatement({
  domainSeparator,
  platform,
  challenge,
  installId,
  idempotencyKey,
  deviceToken,
  deviceTokenWrite,
  envelope,
  signalsBytes,
}) {
  const signalsDigest = sha256(signalsBytes)
  const deviceTokenDigest = computeDeviceTokenDigest(decodeToken(deviceToken), decodeToken(deviceTokenWrite))
  const envelopeDigest = computeEnvelopeDigest(envelope)

  const framedPreimage = Buffer.concat([
    Buffer.from(`${domainSeparator}\x00`, 'utf8'),
    Buffer.from(`${platform}\x00`, 'ascii'),
    Buffer.from(`${challenge}\x00`, 'ascii'),
    Buffer.from(`${installId}\x00`, 'utf8'),
    Buffer.from(`${idempotencyKey}\x00`, 'utf8'),
    deviceTokenDigest,
    envelopeDigest,
    signalsDigest,
  ])

  const statementDigest = sha256(framedPreimage)
  return {
    signalsDigestHex: signalsDigest.toString('hex'),
    deviceTokenDigestHex: deviceTokenDigest.toString('hex'),
    envelopeDigestHex: envelopeDigest.toString('hex'),
    preimageByteLength: framedPreimage.length,
    statementDigestHex: statementDigest.toString('hex'),
  }
}

function vectorEnvelope(vec) {
  return {
    tag: vec.tag,
    sdkPlatform: vec.sdk_platform,
    sdkVersion: vec.sdk_version,
    consent: vec.consent,
    reattestAttempt: vec.reattest_attempt,
  }
}

function vectorStatement(vec, overrides = {}) {
  return computeStatement({
    domainSeparator: manifest.domain_separator,
    platform: vec.platform,
    challenge: vec.challenge,
    installId: vec.install_id,
    idempotencyKey: vec.idempotency_key,
    deviceToken: vec.device_token,
    deviceTokenWrite: vec.device_token_write,
    envelope: { ...vectorEnvelope(vec), ...overrides },
    signalsBytes: Buffer.from(vec.signals_utf8, 'utf8'),
  })
}

test('v3-manifest metadata and golden challenge tickets', () => {
  assert.equal(manifest.schema, 3)
  assert.equal(manifest.wire_version, 3)
  assert.equal(manifest.domain_separator, 'fingerly:v3:identify')
  assert.equal(manifest.ticket_version, 3)
  assert.deepEqual(manifest.offer_flag_bits, {
    app_attest: 1,
    device_check: 2,
    play_integrity: 4,
  })
  assert.deepEqual(manifest.attest_modes, [
    'app_attest_register',
    'app_attest_assert',
    'android_key_register',
    'android_key_assert',
  ])
  assert.deepEqual(manifest.signals, {
    attestation_failed: 30,
    device_inconsistent: 18,
    report_incomplete: 16,
    tampering: 15,
    custom_root_ca: 0,
    secondary_user_profile: 0,
  })
  assert.equal(manifest.golden_vectors.length, 2)

  for (const vec of manifest.golden_vectors) {
    const decoded = decodeTicket(vec.challenge, manifest.test_hmac_key_utf8)
    assert.equal(decoded.byteLength, 93, `${vec.name}: expected 93-byte binary ticket`)
    assert.equal(decoded.version, 3, `${vec.name}: ticket version`)
    assert.equal(decoded.keyId, vec.key_id, `${vec.name}: key_id`)
    assert.equal(decoded.offerFlags, vec.offer_flags, `${vec.name}: offer_flags`)
    assert.equal(decoded.issuedUnix, vec.issued_unix, `${vec.name}: issued_unix`)
    assert.equal(decoded.expUnix, vec.exp_unix, `${vec.name}: exp_unix`)
    assert.equal(decoded.organizationId, vec.organization_id, `${vec.name}: organization_id`)
    assert.equal(decoded.sdkKeyId, vec.sdk_key_id, `${vec.name}: sdk_key_id`)
    assert.equal(decoded.nonceHex, vec.nonce_hex, `${vec.name}: nonce_hex`)
  }
})

test('v3-manifest golden vectors match signalsDigest, deviceTokenDigest, envelopeDigest, preimage length, and statementDigest', () => {
  for (const vec of manifest.golden_vectors) {
    const result = vectorStatement(vec)
    assert.equal(result.signalsDigestHex, vec.signals_digest_hex, `${vec.name}: signals_digest_hex`)
    assert.equal(result.deviceTokenDigestHex, vec.device_token_digest_hex, `${vec.name}: device_token_digest_hex`)
    assert.equal(result.envelopeDigestHex, vec.envelope_digest_hex, `${vec.name}: envelope_digest_hex`)
    assert.equal(result.preimageByteLength, vec.preimage_byte_length, `${vec.name}: preimage_byte_length`)
    assert.equal(result.statementDigestHex, vec.statement_digest_hex, `${vec.name}: statement_digest_hex`)
  }
})

test('envelopeDigest frames tag, sdk, consent and reattest_attempt with NUL terminators', () => {
  const android = manifest.golden_vectors.find((v) => v.name === 'android_no_token')
  const ios = manifest.golden_vectors.find((v) => v.name === 'ios_with_device_token')
  assert.ok(android && ios)
  assert.equal(
    computeEnvelopeDigest(vectorEnvelope(android)).toString('hex'),
    sha256(Buffer.from('order-1001\x00react-native-android\x000.3.0\x00granted\x001\x00', 'utf8')).toString('hex'),
  )
  // An omitted tag hashes as "" and an omitted reattest_attempt as "0".
  assert.equal(
    computeEnvelopeDigest({ sdkPlatform: 'ios', sdkVersion: '0.3.0', consent: 'granted' }).toString('hex'),
    ios.envelope_digest_hex,
  )
})

test('changing tag, sdk.platform, sdk.version, consent or reattest_attempt changes statementDigest', () => {
  for (const vec of manifest.golden_vectors) {
    const signed = vectorStatement(vec).statementDigestHex
    const mutations = {
      'tag changed': { tag: `${vec.tag}x` },
      'tag one byte changed': { tag: vec.tag === '' ? 'a' : `${vec.tag.slice(0, -1)}2` },
      'sdk.platform changed': { sdkPlatform: `${vec.sdk_platform}-x` },
      'sdk.version one byte changed': { sdkVersion: vec.sdk_version.replace(/0$/, '1') },
      'consent changed': { consent: 'denied' },
      'reattest_attempt changed': { reattestAttempt: vec.reattest_attempt === 1 ? 0 : 1 },
    }
    for (const [name, override] of Object.entries(mutations)) {
      assert.notEqual(vectorStatement(vec, override).statementDigestHex, signed, `${vec.name}: ${name}`)
    }
  }
})

test('JSON re-serialization mutates trailing float zeros and invalidates statementDigest', () => {
  const v1 = manifest.golden_vectors.find((v) => v.name === 'android_no_token')
  assert.ok(v1)
  assert.ok(v1.signals_utf8.includes('142.50'))

  const reserialized = JSON.stringify(JSON.parse(v1.signals_utf8))
  assert.ok(reserialized.includes('142.5'))
  assert.ok(!reserialized.includes('142.50'))
  assert.notEqual(reserialized, v1.signals_utf8)

  const mutated = computeStatement({
    domainSeparator: manifest.domain_separator,
    platform: v1.platform,
    challenge: v1.challenge,
    installId: v1.install_id,
    idempotencyKey: v1.idempotency_key,
    deviceToken: v1.device_token,
    envelope: vectorEnvelope(v1),
    signalsBytes: Buffer.from(reserialized, 'utf8'),
  })
  assert.notEqual(mutated.signalsDigestHex, v1.signals_digest_hex)
  assert.notEqual(mutated.statementDigestHex, v1.statement_digest_hex)
})

test('deviceTokenDigest binds the read and the write DeviceCheck token', () => {
  const read = Buffer.from('read-token-bytes', 'ascii')
  const write = Buffer.from('write-token-bytes', 'ascii')
  assert.equal(
    computeDeviceTokenDigest(read, write).toString('hex'),
    'c3a06cc18593f3c526c58bd7b1670f8f4ffc8fcfaeaee97460b777d6137ece23',
  )
  assert.equal(
    computeDeviceTokenDigest(read, undefined).toString('hex'),
    '88b7e591bbb678f946dcfe3deb7ef46a2d2971dbc8ae29f181c4ea2b537d9ae9',
  )
  assert.deepEqual(computeDeviceTokenDigest(undefined, undefined), Buffer.alloc(32, 0))
  assert.notEqual(
    computeDeviceTokenDigest(undefined, write).toString('hex'),
    computeDeviceTokenDigest(write, undefined).toString('hex'),
    'a write token is not interchangeable with a read token',
  )
})

test('name digests are the salted HMAC keyed by the project salt', () => {
  const salt = Buffer.from(Array.from({ length: 32 }, (_, i) => i))
  const nameDigest = (key, name) => createHmac('sha256', key).update(Buffer.from(name, 'utf8')).digest().subarray(0, 16).toString('hex')
  assert.equal(nameDigest(salt, 'libexample.so'), '3e032ea3a26cd9ecd6187b6473fd15d3')
  assert.equal(nameDigest(salt, 'com.example.app'), '86aa713c3c4d9e001dbbe3b4818ce84b')
  assert.equal(sha256(salt).subarray(0, 8).toString('hex'), '630dcd2966c43366')
  assert.notEqual(nameDigest(Buffer.alloc(32, 0), 'libexample.so'), nameDigest(salt, 'libexample.so'))
})

test('the web ticket proof of work vector: ticket abc at 8 bits first passes at 181', () => {
  const leadingZeroBits = (digest) => {
    let n = 0
    for (const byte of digest) {
      if (byte === 0) {
        n += 8
        continue
      }
      n += Math.clz32(byte) - 24
      break
    }
    return n
  }
  let first = ''
  for (let n = 0; n < 100000; n++) {
    if (leadingZeroBits(sha256(Buffer.from(`abc:${n}`, 'ascii'))) >= 8) {
      first = String(n)
      break
    }
  }
  assert.equal(first, '181')
  const envelopeDoc = readFileSync(resolve(root, 'v3-envelope.md'), 'utf8')
  for (const value of ['"op":"ticket"', 'next_ticket', 'ticket_pow', 'web_ticket_invalid', '"181"', 'device_token_write', 'digest_salt', '/consume']) {
    assert.ok(envelopeDoc.includes(value), `v3-envelope.md names ${value}`)
  }
})
