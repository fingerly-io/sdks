import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
const root = dirname(fileURLToPath(import.meta.url))
const server = resolve(process.env.FINGERLY_SERVER_DIR ?? resolve(root, '../../server'))
const check = process.argv.includes('--check')
const hash = value => createHash('sha256').update(value).digest('hex')
const files = {}
for (const [name, command] of [['openapi.json', 'openapi'], ['fixtures.json', 'sdk-fixtures']]) {
  const generated = execFileSync('go', ['run', './cmd/cli', command], { cwd: server, maxBuffer: 16 * 1024 * 1024 })
  files[name] = hash(generated)
  if (check) {
    if (!readFileSync(resolve(root, name)).equals(generated)) throw new Error(`${name} is stale; run contract sync`)
  } else writeFileSync(resolve(root, name), generated)
}
if (check) {
  const manifest = JSON.parse(readFileSync(resolve(root, 'manifest.json')))
  if (JSON.stringify(manifest.files) !== JSON.stringify(files)) throw new Error('Contract hashes do not match the snapshot')
} else {
  const serverCommit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: server, encoding: 'utf8' }).trim()
  writeFileSync(resolve(root, 'manifest.json'), JSON.stringify({ schema: 1, serverCommit, files }, null, 2) + '\n')
}
// Each SDK repository is tested on its own, so it carries a copy of every
// contract file its tests read, under its own contract/ directory.
// The native SDKs' contract tests read every identify_* fixture (ADR 0037).
// FINGERLY_ANDROID_DIR and FINGERLY_IOS_DIR point at another checkout, such
// as a release worktree.
const copies = {
  [process.env.FINGERLY_ANDROID_DIR ?? '../client/mobile/android']: ['v3-manifest.json', 'fixtures.json'],
  [process.env.FINGERLY_IOS_DIR ?? '../client/mobile/ios']: ['v3-manifest.json', 'fixtures.json'],
}
for (const [repo, names] of Object.entries(copies)) {
  const repoDir = resolve(root, repo)
  if (!existsSync(resolve(repoDir, '.git'))) {
    console.log(`${repo} is not checked out; skipped its contract copy.`)
    continue
  }
  for (const name of names) {
    const source = readFileSync(resolve(root, name))
    const target = resolve(repoDir, 'contract', name)
    if (check) {
      if (!existsSync(target) || !readFileSync(target).equals(source)) {
        throw new Error(`${repo}/contract/${name} differs from contract/${name}; run contract sync`)
      }
    } else {
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, source)
    }
  }
}
// @fingerly/types is one repository mounted three times: at client/web/types
// here, and at packages/types inside the React Native and Lynx bridges. All
// three must name the same commit, so the bridges speak the web types exactly.
const gitlink = (repoDir, path) => {
  const entry = execFileSync('git', ['ls-tree', 'HEAD', path], { cwd: repoDir, encoding: 'utf8' }).trim()
  return entry.split(/\s+/)[2]
}
const typesCommit = gitlink(resolve(root, '..'), 'client/web/types')
for (const bridge of ['../client/mobile/react-native', '../client/mobile/lynx']) {
  const bridgeDir = resolve(root, bridge)
  if (!existsSync(resolve(bridgeDir, '.git'))) {
    console.log(`${bridge} is not checked out; skipped its @fingerly/types check.`)
    continue
  }
  const pinned = gitlink(bridgeDir, 'packages/types')
  if (pinned !== typesCommit) {
    const message = `${bridge}/packages/types is at ${pinned}, client/web/types at ${typesCommit}`
    if (check) throw new Error(`${message}; move both to one @fingerly/types commit`)
    console.log(`${message}: move both to one @fingerly/types commit.`)
  }
}
if (process.argv.includes('--docs-check')) {
  const docs = resolve(process.env.FINGERLY_PANELS_DIR ?? resolve(root, '../../panels'), 'apps/docs/public/openapi.json')
  if (hash(readFileSync(docs)) !== files['openapi.json']) throw new Error('Published docs OpenAPI differs from the server export')
}
console.log(check ? 'Contract snapshot matches the server.' : 'Contract snapshot refreshed.')
