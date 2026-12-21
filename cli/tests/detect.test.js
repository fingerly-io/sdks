import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { detect, installArgs, latestAndroid } from '../lib/detect.js'

const project = (files) => {
  const dir = mkdtempSync(join(tmpdir(), 'fingerly-cli-'))
  mkdirSync(join(dir, '.git'))
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true })
    writeFileSync(join(dir, name), typeof content === 'string' ? content : JSON.stringify(content))
  }
  return dir
}

test('a framework wins over the library it is built on', () => {
  const found = detect(project({ 'package.json': { dependencies: { react: '19', next: '16' } } }))
  assert.equal(found.name, 'Next.js')
  assert.deepEqual(found.packages, ['@fingerly/next', '@fingerly/node'])
})

test('what is installed already is not installed again', () => {
  const found = detect(project({ 'package.json': { dependencies: { next: '16', '@fingerly/next': '0.7.1' } } }))
  assert.deepEqual(found.packages, ['@fingerly/node'])
  assert.deepEqual(found.installed, ['@fingerly/next'])
})

test('a package in a monorepo uses the package manager of its root', () => {
  const root = project({ 'pnpm-lock.yaml': '' })
  const app = join(root, 'apps', 'web')
  mkdirSync(app, { recursive: true })
  writeFileSync(join(app, 'package.json'), JSON.stringify({ dependencies: { vue: '3' } }))
  assert.equal(detect(app).manager, 'pnpm')
})

test('a server app with a package.json for its assets is named by its server', () => {
  const found = detect(project({ 'package.json': { devDependencies: { vite: '7' } }, 'composer.json': '{}' }))
  assert.equal(found.name, 'PHP')
  assert.deepEqual(found.packages, [])
})

test('no project is not a project', () => {
  assert.equal(detect(project({})), null)
})

test('npm installs, the others add', () => {
  assert.deepEqual(installArgs('npm', ['a']), ['install', 'a'])
  assert.deepEqual(installArgs('yarn', ['a']), ['add', 'a'])
})

const PUBSPEC = 'dependencies:\n  flutter:\n    sdk: flutter\n'

test('a Flutter app is installed into with flutter, once', () => {
  const found = detect(project({ 'pubspec.yaml': PUBSPEC }))
  assert.equal(found.name, 'Flutter')
  assert.deepEqual(installArgs(found.manager, found.packages), ['pub', 'add', 'fingerly_flutter'])
  assert.deepEqual(detect(project({ 'pubspec.yaml': `${PUBSPEC}  fingerly_flutter: ^0.5.1\n` })).packages, [])
})

test('a Dart package without Flutter is not a Flutter app', () => {
  assert.equal(detect(project({ 'pubspec.yaml': 'name: server\n' })), null)
})

test('native apps get the lines to add, also next to a Gemfile', async () => {
  const android = detect(project({ 'build.gradle.kts': 'plugins { alias(libs.plugins.android.application) apply false }', Gemfile: '' }))
  assert.equal(android.name, 'Android')
  assert.equal(typeof android.lines, 'function')
  const ios = detect(project({ 'App.xcodeproj/project.pbxproj': '', Gemfile: '' }))
  assert.equal(ios.name, 'iOS')
  assert.equal((await ios.lines()).length, 2)
})

test('a Gradle project that is not Android is a Java one', () => {
  assert.equal(detect(project({ 'build.gradle.kts': 'plugins { java }' })).name, 'Java')
})

test('the ios and android directories belong to the app around them', () => {
  const dir = project({ 'package.json': { dependencies: { react: '19', 'react-native': '0.80' } }, 'ios/App.xcodeproj/project.pbxproj': '' })
  const found = detect(join(dir, 'ios'))
  assert.equal(found.name, 'React Native')
  assert.equal(found.dir, dir)
})

test('the Android line has the newest release, and a known one when it cannot be asked', async () => {
  const xml = (release) => `data:text/xml,<metadata><versioning><release>${release}</release></versioning></metadata>`
  assert.equal(await latestAndroid(xml('9.8.7')), '9.8.7')
  assert.match(await latestAndroid(xml('") } evil(')), /^\d+\.\d+\.\d+$/)
  assert.match(await latestAndroid('http://127.0.0.1:1/'), /^\d+\.\d+\.\d+$/)
})

test('the version shown for Swift and Android is of the current major release', async () => {
  const web = JSON.parse(readFileSync(new URL('../../client/web/core/package.json', import.meta.url), 'utf8'))
  const major = web.version.split('.')[0]
  assert.equal((await latestAndroid('http://127.0.0.1:1/')).split('.')[0], major)
  const [[, line]] = await detect(project({ 'Package.swift': '' })).lines()
  assert.match(line, new RegExp(`from: "${major}\\.`))
})

test('a .NET project gets its guide', () => {
  for (const file of ['Shop.csproj', 'Shop.sln']) {
    const found = detect(project({ [file]: '' }))
    assert.equal(found.name, '.NET')
    assert.equal(found.source, file)
    assert.match(found.guide, /sdks\/dotnet$/)
  }
})
