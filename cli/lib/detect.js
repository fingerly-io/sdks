import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

const DOCS = 'https://docs.fingerly.io/docs'

// The first match wins, so a framework comes before the library it is built on.
const JS_STACKS = [
  { dep: 'next', name: 'Next.js', packages: ['@fingerly/next', '@fingerly/node'], guide: 'device-fingerprinting-nextjs' },
  { dep: 'nuxt', name: 'Nuxt', packages: ['@fingerly/nuxt', '@fingerly/node'], guide: 'device-fingerprinting-vue-nuxt' },
  { dep: '@sveltejs/kit', name: 'SvelteKit', packages: ['@fingerly/svelte', '@fingerly/node'], guide: 'device-fingerprinting-svelte' },
  { dep: 'svelte', name: 'Svelte', packages: ['@fingerly/svelte'], guide: 'device-fingerprinting-svelte' },
  { dep: '@angular/core', name: 'Angular', packages: ['@fingerly/angular'], guide: 'device-fingerprinting-angular' },
  { dep: 'expo', name: 'Expo', packages: ['@fingerly/react-native'], guide: 'device-fingerprinting-react-native', notes: ['Use a development build: Expo Go cannot load native modules.'] },
  { dep: 'react-native', name: 'React Native', packages: ['@fingerly/react-native'], guide: 'device-fingerprinting-react-native', notes: ['For iOS, also run: cd ios && pod install'] },
  { dep: 'react', name: 'React', packages: ['@fingerly/react'], guide: 'device-fingerprinting-react' },
  { dep: 'vue', name: 'Vue', packages: ['@fingerly/vue'], guide: 'device-fingerprinting-vue-nuxt' },
  ...['express', 'fastify', 'hono', 'koa', '@nestjs/core'].map((dep) => ({
    dep,
    name: 'Node.js server',
    packages: ['@fingerly/node'],
    guide: 'server-side-verification',
  })),
]

const PLAIN_WEB = { name: 'JavaScript', packages: ['@fingerly/web-js'], guide: 'quick-start' }

// Gradle and Xcode projects are edited by their owners, not by a tool: these
// are the lines to add.
const androidLines = (version) => [
  ['settings.gradle.kts', 'maven { url = uri("https://maven.fingerly.io") }'],
  ['app/build.gradle.kts', `implementation("io.fingerly:fingerly:${version}")`],
]
const ANDROID_REPOSITORY = 'https://maven.fingerly.io/io/fingerly/fingerly/maven-metadata.xml'
/** The release to show when the repository cannot be asked. Gradle offers the newer ones from there. */
const KNOWN_ANDROID = '1.0.0'

/** The newest Android release, from the repository Gradle will download it from. */
export async function latestAndroid(url = ANDROID_REPOSITORY) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(3000) })
    const found = response.ok && (await response.text()).match(/<release>(\d+\.\d+\.\d+)<\/release>/)
    return found ? found[1] : KNOWN_ANDROID
  } catch {
    return KNOWN_ANDROID
  }
}

const XCODE_LINES = [
  ['Xcode', 'File > Add Package Dependencies'],
  ['Package', 'https://github.com/fingerly-io/sdk-ios'],
]
const SWIFTPM_LINES = [
  ['dependencies', '.package(url: "https://github.com/fingerly-io/sdk-ios", from: "1.0.0")'],
  ['target', '.product(name: "Fingerly", package: "sdk-ios")'],
]

// Projects this tool does not install into: it names the guide that does.
const OTHER_STACKS = [
  { file: 'go.mod', name: 'Go', guide: 'sdks/go' },
  { file: 'pyproject.toml', name: 'Python', guide: 'sdks/python' },
  { file: 'requirements.txt', name: 'Python', guide: 'sdks/python' },
  { file: 'Cargo.toml', name: 'Rust', guide: 'sdks/rust' },
  { file: 'composer.json', name: 'PHP', guide: 'sdks/php' },
  { file: 'Gemfile', name: 'Ruby', guide: 'sdks/ruby' },
  { file: 'pom.xml', name: 'Java', guide: 'sdks/java' },
  { file: 'build.gradle.kts', name: 'Java', guide: 'sdks/java' },
  { file: 'build.gradle', name: 'Java', guide: 'sdks/java' },
  { file: /\.(csproj|fsproj|sln|slnx)$/, name: '.NET', guide: 'sdks/dotnet' },
]

const LOCKFILES = [
  ['pnpm-lock.yaml', 'pnpm'],
  ['yarn.lock', 'yarn'],
  ['bun.lock', 'bun'],
  ['bun.lockb', 'bun'],
  ['package-lock.json', 'npm'],
]

/** The package manager in use, looked for upwards so a package inside a monorepo finds its root's. */
export function packageManager(from) {
  for (let dir = from; ; dir = dirname(dir)) {
    const lock = LOCKFILES.find(([file]) => existsSync(join(dir, file)))
    if (lock) return lock[1]
    if (existsSync(join(dir, '.git')) || dirname(dir) === dir) return 'npm'
  }
}

const read = (dir, file) => {
  try {
    return readFileSync(join(dir, file), 'utf8')
  } catch {
    return ''
  }
}

/** A Flutter, Android or iOS app, or null. */
function mobileStack(dir) {
  const pubspec = read(dir, 'pubspec.yaml')
  if (/^\s+sdk:\s*flutter\b/m.test(pubspec)) {
    const has = /^\s+fingerly_flutter:/m.test(pubspec)
    return {
      name: 'Flutter',
      source: 'pubspec.yaml',
      packages: has ? [] : ['fingerly_flutter'],
      installed: has ? ['fingerly_flutter'] : [],
      guide: `${DOCS}/device-fingerprinting-flutter`,
      manager: 'flutter',
      dir,
    }
  }

  const native = (name, source, guide, lines) => ({ name, source, packages: [], installed: [], guide: `${DOCS}/${guide}`, lines, dir })
  const gradle = ['build.gradle.kts', 'build.gradle', 'app/build.gradle.kts', 'app/build.gradle'].find((file) =>
    /com\.android\.|plugins\.android\b/.test(read(dir, file)),
  )
  if (gradle) return native('Android', gradle, 'device-fingerprinting-android', async () => androidLines(await latestAndroid()))

  const xcode = readdirSync(dir).find((file) => /\.(xcodeproj|xcworkspace)$/.test(file))
  if (xcode) return native('iOS', xcode, 'device-fingerprinting-ios', async () => XCODE_LINES)
  if (existsSync(join(dir, 'Package.swift'))) return native('Swift package', 'Package.swift', 'device-fingerprinting-ios', async () => SWIFTPM_LINES)
  return null
}

/** A server project in another language, or null. A pattern names a file by its extension. */
function otherStack(dir) {
  for (const { file, name, guide } of OTHER_STACKS) {
    const source = typeof file === 'string' ? existsSync(join(dir, file)) && file : readdirSync(dir).find((entry) => file.test(entry))
    if (source) return { name, source, packages: [], installed: [], guide: `${DOCS}/${guide}` }
  }
  return null
}

/**
 * What to do in `dir`: the stack, the packages still missing or the lines to
 * add by hand (`lines` resolves to them), and the guide to follow. `dir` in the answer is where to
 * install. Null when there is no project here.
 */
export function detect(dir) {
  // The native half of a cross-platform app belongs to the app around it.
  if (['ios', 'android'].includes(basename(dir))) {
    const app = detect(dirname(dir))
    if (app && ['Flutter', 'React Native', 'Expo'].includes(app.name)) return app
  }

  const manifest = join(dir, 'package.json')
  // A Laravel or Rails app also has a package.json, for its assets, and a
  // mobile app may have a Gemfile, for its release scripts.
  const other = mobileStack(dir) ?? otherStack(dir)
  if (!existsSync(manifest)) return other

  let pkg
  try {
    pkg = JSON.parse(readFileSync(manifest, 'utf8'))
  } catch (error) {
    throw new Error(`package.json could not be read: ${error.message}`)
  }
  const deps = { ...pkg.dependencies, ...pkg.devDependencies }
  const match = JS_STACKS.find(({ dep }) => dep in deps)
  if (!match && other) return other

  const stack = match ?? PLAIN_WEB
  return {
    name: stack.name,
    source: match ? `${match.dep} in package.json` : 'package.json',
    packages: stack.packages.filter((name) => !(name in deps)),
    installed: stack.packages.filter((name) => name in deps),
    guide: `${DOCS}/${stack.guide}`,
    notes: stack.notes,
    manager: packageManager(dir),
    dir,
  }
}

const ADD = { npm: ['install'], flutter: ['pub', 'add'] }
export const installArgs = (manager, packages) => [...(ADD[manager] ?? ['add']), ...packages]
