#!/usr/bin/env node
// npx fingerly: finds the stack in the current directory, installs the Fingerly
// packages it needs, and says what is left to do. It changes nothing else: it
// reads no .env file, and it sends nothing anywhere.
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createInterface } from 'node:readline/promises'
import * as util from 'node:util'
import { detect, installArgs } from '../lib/detect.js'

// styleText arrived in Node 20.12. Older versions, and pipes, get plain text.
const paint = (format, text) => (util.styleText && process.stdout.isTTY && !process.env.NO_COLOR ? util.styleText(format, text) : text)

const HELP = `Usage: npx fingerly [options]

Finds your stack and installs the Fingerly SDK for it.

  -y, --yes      install without asking
  --dry-run      show what would be installed, and stop
  -v, --version  print the version
  -h, --help     print this help`

async function main() {
  const { values } = util.parseArgs({
    options: {
      yes: { type: 'boolean', short: 'y' },
      'dry-run': { type: 'boolean' },
      version: { type: 'boolean', short: 'v' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  if (values.help) return console.log(HELP)
  if (values.version) {
    return console.log(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version)
  }

  console.log(`\n${paint('bold', 'Fingerly')}\n`)
  const project = detect(process.cwd())
  if (!project) {
    console.error('No project found here. Run this in the directory of your app.')
    process.exitCode = 1
    return
  }
  console.log(`  Found     ${project.name}`)
  if (project.installed.length) console.log(`  Has       ${project.installed.join(', ')}`)

  if (project.packages.length) {
    const args = installArgs(project.manager, project.packages)
    const command = [project.manager, ...args].join(' ')
    console.log(`  Installs  ${command}\n`)
    if (values['dry-run']) return

    if (!values.yes) {
      if (!process.stdin.isTTY) return console.log('Nothing was installed. Run again with --yes to install.')
      const prompt = createInterface({ input: process.stdin, output: process.stdout })
      const answer = await prompt.question('Install now? (Y/n) ')
      prompt.close()
      if (!/^(y|yes)?$/i.test(answer.trim())) return console.log('Nothing was installed.')
    }
    // Package managers are .cmd files on Windows, which need a shell. Every
    // argument is a constant from lib/detect.js.
    const result = spawnSync(project.manager, args, { stdio: 'inherit', shell: process.platform === 'win32' })
    if (result.status !== 0) {
      console.error(`\n${command} did not finish.${result.error ? ` ${result.error.message}` : ''}`)
      process.exitCode = result.status || 1
      return
    }
    if (project.after) console.log(`\nFor iOS, also run: ${project.after}`)
  } else if (values['dry-run']) {
    return
  }

  console.log(`
${paint('bold', 'Next')}

  1. Create a free development key: ${paint('cyan', 'https://dashboard.fingerly.io')}
  2. Follow the guide:              ${paint('cyan', project.guide)}

  Or paste this into your coding agent:
  ${paint('bold', 'Add Fingerly to my app: https://fingerly.io/get-started.md')}
`)
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
