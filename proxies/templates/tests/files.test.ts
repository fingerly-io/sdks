/**
 * Checks on the shipped files themselves: the console snippets match them, the
 * wording rules hold, and every template reports its own version.
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { OUTPUT, render } from '../scripts/console-snippets.mjs'

const ROOT = new URL('..', import.meta.url).pathname
const TEMPLATES = ['nginx', 'caddy', 'vercel', 'netlify', 'aws-cloudfront', 'gcp-cloud-run', 'container', 'traefik']

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (name === 'node_modules') return []
    const path = join(dir, name)
    return statSync(path).isDirectory() ? files(path) : [path]
  })
}

const shipped = [...TEMPLATES.flatMap((name) => files(join(ROOT, name))), join(ROOT, 'README.md'), join(ROOT, 'console-snippets.json')]

type Snippets = Record<string, { steps: Array<Record<string, string>> }>

/** The fenced code blocks of a Markdown file, with their list indentation removed. */
function codeBlocks(markdown: string): string[] {
  return [...markdown.matchAll(/^( *)```[^\n]*\n([\s\S]*?)^\1```$/gm)].map(([, indent, body]) =>
    body!.split('\n').map((line) => line.slice(indent!.length)).join('\n'),
  )
}

/**
 * The dashboard steps that put the proxy key in place, per template. Each one's
 * code must appear in that template's README as a code block, verbatim, so the
 * two never teach different ways of handling the key.
 */
const KEY_STEPS: Record<string, string[]> = {
  nginx: ['Store the proxy key', 'Include it in your site'],
  caddy: ['Store the proxy key', 'Give Caddy the file'],
  container: ['Store the proxy key', 'Run it'],
  'aws-cloudfront': ['Or, with CloudFormation, store the key', 'Deploy the stack and remove the file'],
  traefik: ['Store the proxy key', 'Start it'],
  'gcp-cloud-run': ['Store the proxy key', 'Let the service read the key', 'Deploy'],
}

/** A dashboard step's code. */
function snippet(kind: string, title: string): string {
  const snippets = JSON.parse(readFileSync(OUTPUT, 'utf8')) as Snippets
  const step = snippets[kind]?.steps.find((each) => each.title === title)
  if (!step?.code) throw new Error(`${kind}: no step "${title}"`)
  return step.code
}

/** The one code block of a template's README that contains `text`. */
function readmeBlock(kind: string, text: string): string {
  const blocks = codeBlocks(readFileSync(join(ROOT, kind, 'README.md'), 'utf8')).filter((block) => block.includes(text))
  if (blocks.length !== 1) throw new Error(`${kind}/README.md: ${blocks.length} blocks contain ${text}`)
  return blocks[0]!
}

/**
 * The steps that prompt for the key, run for real with the key on stdin: the
 * file they write, relative to the folder they run in once `sudo`, root
 * ownership and absolute paths are taken out, and what it must hold.
 */
const PROMPTED: Array<{ name: string; code: () => string; file: string; holds: (key: string) => string }> = [
  { name: 'nginx', code: () => snippet('nginx', 'Store the proxy key'), file: 'fingerly-proxy-key.conf', holds: (key) => `set $fingerly_proxy_key "${key}";\n` },
  { name: 'caddy', code: () => snippet('caddy', 'Store the proxy key'), file: 'fingerly.env', holds: (key) => `FINGERLY_PROXY_KEY=${key}\n` },
  { name: 'CloudFormation', code: () => snippet('aws-cloudfront', 'Or, with CloudFormation, store the key'), file: 'fingerly-params.json', holds: (key) => `["FingerlyProxyKey=${key}"]\n` },
  { name: 'container', code: () => snippet('container', 'Store the proxy key'), file: 'site-relay.env', holds: (key) => `FINGERLY_PROXY_KEY=${key}\n` },
  { name: 'traefik (compose)', code: () => snippet('traefik', 'Store the proxy key'), file: 'site-relay.env', holds: (key) => `FINGERLY_PROXY_KEY=${key}\n` },
  // A Secret value is the file's bytes: a trailing newline would make the key invalid.
  { name: 'traefik (Kubernetes)', code: () => readmeBlock('traefik', '> site-relay-key'), file: 'site-relay-key', holds: (key) => key },
]

const SHELLS = ['bash', 'zsh'].filter((shell) => spawnSync(shell, ['-c', 'true']).status === 0)

/**
 * A command that carries the key itself: any proxy key or placeholder for one,
 * a variable assigned a value, or a flag that takes the value as an argument.
 * `printf 'FINGERLY_PROXY_KEY=%s'` writing the prompted value is allowed, and so
 * is gcloud's `--set-secrets`, which names a secret and never holds its value.
 */
const KEY_ON_COMMAND = [
  /fly_px_/,
  /(?<!--set-secrets=)FINGERLY_PROXY_KEY=(?!%s)\S/,
  /--from-literal/,
  /env:set\s+FINGERLY_PROXY_KEY\s+\S/,
  /--parameter-overrides\b.*ProxyKey/,
]

/** The shell commands a README shows: its shell code blocks, and inline code that runs a command. */
function readmeCommands(markdown: string): string[] {
  const blocks = [...markdown.matchAll(/^( *)```(sh|bash|shell|console)\n([\s\S]*?)^\1```$/gm)].flatMap((match) => match[3]!.split('\n'))
  const inline = [...markdown.replace(/^( *)```[\s\S]*?^\1```$/gm, '').matchAll(/`([^`\n]+)`/g)]
    .map((match) => match[1]!)
    .filter((span) => /^(\S+=\S+\s+)*(sudo|echo|printf|export|docker|kubectl|gcloud|netlify|ntl|vercel|aws|install|tee)\s/.test(span))
  return [...blocks, ...inline]
}

describe('shipped files', () => {
  it('console-snippets.json is generated from the current templates', () => {
    expect(readFileSync(OUTPUT, 'utf8')).toBe(render())
  })

  it('console snippets use only the dashboard placeholders for path and key', () => {
    const snippets = JSON.parse(readFileSync(OUTPUT, 'utf8')) as Record<string, { steps: Array<Record<string, string>> }>
    expect(Object.keys(snippets).sort()).toEqual([...TEMPLATES].sort())
    for (const [kind, { steps }] of Object.entries(snippets)) {
      for (const step of steps) {
        expect(Object.keys(step).sort(), kind).toEqual(['code', 'label', 'text', 'title'])
        const text = `${step.text}\n${step.code}`
        for (const key of text.match(/fly_px_production_\S*/g) ?? []) expect(key, kind).toMatch(/^fly_px_production_…/)
      }
      expect(steps.map((step) => step.code).join('\n'), kind).toContain('/k7x2qm4a')
    }
  })

  it('the Vercel README and the dashboard add the proxy key with the same command', () => {
    const snippets = JSON.parse(readFileSync(OUTPUT, 'utf8')) as Record<string, { steps: Array<Record<string, string>> }>
    const command = snippets.vercel!.steps.find((step) => step.title === 'Add the proxy key')?.code?.trim()
    expect(command).toBe('vercel env add FINGERLY_PROXY_KEY production --sensitive')
    const readme = readFileSync(join(ROOT, 'vercel/README.md'), 'utf8')
    expect(readme.match(/^\s*vercel env add .*$/gm)?.map((line) => line.trim())).toEqual([command])
  })

  it('the Netlify README and the dashboard add the proxy key the same way, never on a command line', () => {
    const snippets = JSON.parse(readFileSync(OUTPUT, 'utf8')) as Record<string, { steps: Array<Record<string, string>> }>
    const step = snippets.netlify!.steps.find((each) => each.title === 'Add the proxy key')
    expect(step?.label).toBe('Project configuration > Environment variables')
    expect(step?.code).toBe('Key:    FINGERLY_PROXY_KEY\nValue:  fly_px_production_…\nScopes: Functions\n')
    const readme = readFileSync(join(ROOT, 'netlify/README.md'), 'utf8')
    expect(readme).toContain('**Project configuration > Environment')
    const block = readme.match(/```text\n((?:\s*\S.*\n)+?)\s*```/)?.[1]
    expect(block?.split('\n').map((line) => line.trim()).join('\n')).toBe(step?.code?.replace('fly_px_production_…', 'fly_px_production_...'))
    // No command that carries the key as an argument, in either place.
    for (const text of [readme, ...snippets.netlify!.steps.map((each) => each.code)]) {
      expect(text).not.toMatch(/^\s*(netlify\s+env:(set|import)|ntl\s+env:)/m)
      expect(text).not.toMatch(/env:set\s+FINGERLY_PROXY_KEY\s+\S/)
    }
  })

  it.each(Object.entries(KEY_STEPS))('the %s README and the dashboard put the proxy key in place with the same commands', (kind, titles) => {
    const snippets = JSON.parse(readFileSync(OUTPUT, 'utf8')) as Snippets
    const blocks = codeBlocks(readFileSync(join(ROOT, kind, 'README.md'), 'utf8'))
    for (const title of titles) {
      const step = snippets[kind]!.steps.find((each) => each.title === title)
      expect(step, `${kind}: ${title}`).toBeDefined()
      expect(blocks, `${kind}: ${title}`).toContain(step!.code)
    }
  })

  it.each(PROMPTED)('the $name prompt writes the key it was given, readable only by its owner', ({ code, file, holds }) => {
    const local = code().replaceAll('sudo ', '').replaceAll(' -o root -g root', '').replace(/\/etc\/\w+\//g, '')
    const key = 'fly_px_production_k3yFromThePrompt'
    expect(SHELLS.length).toBeGreaterThan(0)
    for (const shell of SHELLS) {
      const dir = mkdtempSync(join(tmpdir(), 'prompted-'))
      try {
        // A stale file with open permissions, as a second run would find.
        writeFileSync(join(dir, file), 'stale\n', { mode: 0o644 })
        const run = spawnSync(shell, ['-c', local], { cwd: dir, input: `${key}\n`, encoding: 'utf8' })
        expect(run.status, `${shell}: ${run.stderr}`).toBe(0)
        expect(run.stdout, shell).not.toContain(key)
        expect(readFileSync(join(dir, file), 'utf8'), shell).toBe(holds(key))
        expect(statSync(join(dir, file)).mode & 0o777, shell).toBe(0o600)
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  })

  it('the Cloud Run prompt pipes the key to gcloud, with nothing after it in the block', () => {
    const code = snippet('gcp-cloud-run', 'Store the proxy key')
    const key = 'fly_px_production_k3yFromThePrompt'
    for (const shell of SHELLS) {
      // A stand-in for gcloud that prints its arguments and what it read.
      const run = spawnSync(shell, ['-c', `gcloud() { echo "args: $*"; echo "read: $(cat)"; }\n${code}`], { input: `${key}\n`, encoding: 'utf8' })
      expect(run.status, `${shell}: ${run.stderr}`).toBe(0)
      expect(run.stdout, shell).toContain('args: secrets create first-party-relay-key --data-file=-\n')
      expect(run.stdout, shell).toContain(`read: ${key}\n`)
    }
    // A line pasted after the prompt would be read as the key.
    expect(code.trimEnd()).toMatch(/unset proxy_key$/)
  })

  it.each(TEMPLATES)('the %s README and dashboard steps never put the proxy key on a command line', (kind) => {
    const snippets = JSON.parse(readFileSync(OUTPUT, 'utf8')) as Snippets
    const commands = [
      ...readmeCommands(readFileSync(join(ROOT, kind, 'README.md'), 'utf8')),
      ...snippets[kind]!.steps.filter((step) => step.label === 'Terminal').flatMap((step) => step.code!.split('\n')),
    ]
    for (const line of commands) {
      for (const pattern of KEY_ON_COMMAND) expect(line, kind).not.toMatch(pattern)
    }
    // Nor in a comment that shows a command, in the files the template ships.
    for (const path of files(join(ROOT, kind))) {
      for (const line of readFileSync(path, 'utf8').split('\n')) {
        if (/\b(echo|printf|export|kubectl|gcloud|docker|netlify|vercel|aws)\b/.test(line)) {
          for (const pattern of KEY_ON_COMMAND) expect(line, relative(ROOT, path)).not.toMatch(pattern)
        }
      }
    }
  })

  it('the top-level README never puts the proxy key on a command line', () => {
    for (const line of readmeCommands(readFileSync(join(ROOT, 'README.md'), 'utf8'))) {
      for (const pattern of KEY_ON_COMMAND) expect(line).not.toMatch(pattern)
    }
  })

  it('the Caddy service override names the key file and never holds the key', () => {
    const snippets = JSON.parse(readFileSync(OUTPUT, 'utf8')) as Snippets
    const overrides = [
      ...snippets.caddy!.steps.filter((step) => step.label === 'Service override').map((step) => step.code!),
      ...[...readFileSync(join(ROOT, 'caddy/README.md'), 'utf8').matchAll(/^( *)```ini\n([\s\S]*?)^\1```$/gm)].map((match) => match[2]!),
    ]
    expect(overrides.length).toBe(2)
    for (const override of overrides) {
      expect(override).toContain('EnvironmentFile=/etc/caddy/fingerly.env')
      expect(override).not.toMatch(/FINGERLY_PROXY_KEY|fly_px_|^\s*Environment=/m)
    }
    // The file it names is the one the prompt writes.
    expect(snippet('caddy', 'Store the proxy key')).toContain('/dev/null /etc/caddy/fingerly.env')
  })

  it('the CloudFormation deploy reads the key from the parameters file and removes it', () => {
    const deploy = snippet('aws-cloudfront', 'Deploy the stack and remove the file')
    expect(deploy).toMatch(/--parameter-overrides file:\/\/fingerly-params\.json; rm -f fingerly-params\.json\n$/)
    // Every CloudFormation command, in the README and the dashboard, takes parameters only from a file.
    const readme = readFileSync(join(ROOT, 'aws-cloudfront/README.md'), 'utf8')
    const commands = [...readmeCommands(readme), ...deploy.split('\n')].join('\n').replace(/\\\n/g, ' ')
    const deploys = commands.match(/aws cloudformation .*/g) ?? []
    expect(deploys.length).toBeGreaterThanOrEqual(2)
    for (const command of deploys) {
      expect(command).not.toMatch(/(--parameter-overrides|--parameters)(?! file:\/\/)/)
      expect(command).not.toMatch(/ProxyKey|fly_px_/)
    }
  })

  it('contain no em or en dashes', () => {
    for (const path of shipped) {
      expect(readFileSync(path, 'utf8'), relative(ROOT, path)).not.toMatch(/[\u2013\u2014]/)
    }
  })

  it('never hard-code a proxy key', () => {
    for (const path of shipped) {
      expect(readFileSync(path, 'utf8'), relative(ROOT, path)).not.toMatch(/fly_px_(production|staging|development)_[A-Za-z0-9]/)
    }
  })

  it('all report their version under their own kind', () => {
    const version = (path: string) => readFileSync(join(ROOT, path), 'utf8')
    expect(version('nginx/fingerly.conf')).toContain('"nginx/1.1.0"')
    expect(version('caddy/Caddyfile')).toContain('caddy/1.1.1')
    for (const path of ['vercel/middleware.ts', 'netlify/edge-functions/relay.ts', 'container/server.mjs', 'gcp-cloud-run/server.mjs']) {
      expect(version(path), path).toMatch(/VERSION = '1\.1\.0'/)
    }
    expect(version('aws-cloudfront/function.js')).toMatch(/VERSION = '1\.1\.1'/)
    // The package carries the newest template's version, and the READMEs name each one.
    expect(JSON.parse(version('package.json')).version).toBe('1.1.1')
    for (const reported of ['nginx/1.1.0', 'caddy/1.1.1', 'vercel/1.1.0', 'netlify/1.1.0', 'aws-cloudfront/1.1.1', 'gcp-cloud-run/1.1.0', 'container/1.1.0']) {
      expect(version('README.md')).toContain(`\`${reported}\``)
      expect(version(`${reported.split('/')[0]}/README.md`)).toContain(reported)
    }
    expect(JSON.parse(version('gcp-cloud-run/package.json')).version).toBe('1.1.0')
  })

  it('keep the one upstream and enforce missing_origin without synthesizing x-fingerly-origin', () => {
    for (const path of ['nginx/fingerly.conf', 'vercel/middleware.ts', 'netlify/edge-functions/relay.ts', 'container/server.mjs', 'gcp-cloud-run/server.mjs']) {
      expect(readFileSync(join(ROOT, path), 'utf8'), path).toContain('https://api.fingerly.io/api/v1/ingest')
    }
    const nginx = readFileSync(join(ROOT, 'nginx/fingerly.conf'), 'utf8')
    expect(nginx).toContain('proxy_pass_request_headers off;')
    expect(nginx).toContain('set $fingerly_gate "${http_origin}${fingerly_platform}";')
    expect(nginx).toContain('missing_origin')
    expect(nginx).toContain('proxy_set_header X-Fingerly-Origin $http_origin;')
    expect(nginx).toContain('proxy_set_header X-Fingerly-SDK-Platform $fingerly_platform;')
    expect(nginx).toContain('proxy_set_header Sec-Fetch-Site $http_sec_fetch_site;')
    expect(nginx).toContain('proxy_set_header Sec-Fetch-Mode $http_sec_fetch_mode;')
    expect(nginx).toContain('proxy_set_header Sec-Fetch-Dest $http_sec_fetch_dest;')
    expect(nginx).toContain('proxy_set_header Sec-CH-UA-Platform $http_sec_ch_ua_platform;')
    expect(nginx).toContain('proxy_set_header Signature $http_signature;')
    expect(nginx).toContain('proxy_set_header Signature-Input $http_signature_input;')
    expect(nginx).toContain('proxy_set_header Signature-Agent $http_signature_agent;')
    expect(nginx).not.toContain('$scheme://$http_host')

    const caddy = readFileSync(join(ROOT, 'caddy/Caddyfile'), 'utf8')
    expect(caddy).toContain('reverse_proxy https://api.fingerly.io {')
    expect(caddy).toContain('missing_origin')
    expect(caddy).toContain('request_header @sentsignature Signature {http.vars.fingerly_signature}')
    expect(caddy).toContain('request_header @sentsignatureinput Signature-Input {http.vars.fingerly_signature_input}')
    expect(caddy).toContain('request_header @sentsignatureagent Signature-Agent {http.vars.fingerly_signature_agent}')
    expect(caddy).not.toContain('{scheme}://{hostport}')

    expect(readFileSync(join(ROOT, 'aws-cloudfront/cloudformation.yaml'), 'utf8')).toContain('DomainName: api.fingerly.io')
  })
})
