import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const DOCS = 'https://docs.fingerly.io/docs'

// The first match wins, so a framework comes before the library it is built on.
const JS_STACKS = [
  { dep: 'next', name: 'Next.js', packages: ['@fingerly/next', '@fingerly/node'], guide: 'device-fingerprinting-nextjs' },
  { dep: 'nuxt', name: 'Nuxt', packages: ['@fingerly/nuxt', '@fingerly/node'], guide: 'device-fingerprinting-vue-nuxt' },
  { dep: '@sveltejs/kit', name: 'SvelteKit', packages: ['@fingerly/svelte', '@fingerly/node'], guide: 'device-fingerprinting-svelte' },
  { dep: 'svelte', name: 'Svelte', packages: ['@fingerly/svelte'], guide: 'device-fingerprinting-svelte' },
  { dep: '@angular/core', name: 'Angular', packages: ['@fingerly/angular'], guide: 'device-fingerprinting-angular' },
  { dep: 'react-native', name: 'React Native', packages: ['@fingerly/react-native'], guide: 'device-fingerprinting-react-native', after: 'cd ios && pod install' },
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

// Projects this tool does not install into: it names the guide that does.
const OTHER_STACKS = [
  { file: 'pubspec.yaml', name: 'Flutter', guide: 'device-fingerprinting-flutter' },
  { file: 'go.mod', name: 'Go', guide: 'sdks/go' },
  { file: 'pyproject.toml', name: 'Python', guide: 'sdks/python' },
  { file: 'requirements.txt', name: 'Python', guide: 'sdks/python' },
  { file: 'Cargo.toml', name: 'Rust', guide: 'sdks/rust' },
  { file: 'composer.json', name: 'PHP', guide: 'sdks/php' },
  { file: 'Gemfile', name: 'Ruby', guide: 'sdks/ruby' },
  { file: 'pom.xml', name: 'Java', guide: 'sdks/java' },
  { file: 'Package.swift', name: 'Swift', guide: 'device-fingerprinting-ios' },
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

/**
 * What to do in `dir`: the stack, the packages still missing and the guide to
 * follow. Null when there is no project here.
 */
export function detect(dir) {
  const manifest = join(dir, 'package.json')
  // A Laravel or Rails app also has a package.json, for its assets.
  const other = OTHER_STACKS.find(({ file }) => existsSync(join(dir, file)))
  if (!existsSync(manifest)) {
    return other ? { name: other.name, packages: [], installed: [], guide: `${DOCS}/${other.guide}` } : null
  }

  const pkg = JSON.parse(readFileSync(manifest, 'utf8'))
  const deps = { ...pkg.dependencies, ...pkg.devDependencies }
  const match = JS_STACKS.find(({ dep }) => dep in deps)
  if (!match && other) return { name: other.name, packages: [], installed: [], guide: `${DOCS}/${other.guide}` }

  const stack = match ?? PLAIN_WEB
  return {
    name: stack.name,
    packages: stack.packages.filter((name) => !(name in deps)),
    installed: stack.packages.filter((name) => name in deps),
    guide: `${DOCS}/${stack.guide}`,
    after: stack.after,
    manager: packageManager(dir),
  }
}

export const installArgs = (manager, packages) => [manager === 'npm' ? 'install' : 'add', ...packages]
