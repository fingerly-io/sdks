#!/usr/bin/env node
// npx fingerly: finds the stack in the current directory, installs the Fingerly
// packages it needs, and helps with the next step. It changes nothing else: it
// reads no .env file, and it sends nothing about the project anywhere.
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { detect, installArgs } from '../lib/detect.js'
import { copy, open, run } from '../lib/system.js'
import { accent, bold, dim, end, fail, interactive, intro, link, select, spin, step } from '../lib/ui.js'

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const PROMPT = 'Add Fingerly to my app: https://fingerly.io/get-started.md'
const DASHBOARD = 'https://dashboard.fingerly.io'

const HELP = `
${bold('Usage')}  npx fingerly ${dim('[options]')}

Finds your stack and adds the right Fingerly SDK.

  ${accent('-y, --yes')}      Install without asking
  ${accent('--dry-run')}      Show what would be installed, and stop
  ${accent('-v, --version')}  Print the version
  ${accent('-h, --help')}     Print this help
`

async function main() {
  const { values } = parseArgs({
    options: {
      yes: { type: 'boolean', short: 'y' },
      'dry-run': { type: 'boolean' },
      version: { type: 'boolean', short: 'v' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  if (values.help) return console.log(HELP)
  if (values.version) return console.log(version)

  await intro('Fingerly', ['Know the device behind every session.', `v${version}`])

  const project = detect(process.cwd())
  if (!project) {
    fail('No project here', [process.cwd()])
    end('Run this in the directory of your app.')
    process.exitCode = 1
    return
  }
  step(`Found ${bold(project.name)}`, [dim(project.source)])

  if (project.installed.length) step('Already installed', project.installed.map((name) => accent(name)))
  if (project.packages.length && !(await install(project, values))) return
  if (project.lines) {
    const lines = await project.lines()
    const pad = Math.max(...lines.map(([where]) => where.length))
    step('Add these to your project', lines.map(([where, line]) => `${dim(where.padEnd(pad))}  ${accent(line)}`))
  }
  if (values['dry-run']) return end('Nothing was changed.')

  await next(project, values)
}

/** Installs what is missing. False when the run ends here. */
async function install(project, values) {
  const { manager, packages } = project
  const command = [manager, ...installArgs(manager, packages)].join(' ')
  const pad = Math.max(...packages.map((name) => name.length))
  step(
    values['dry-run'] ? 'Would install' : 'Ready to install',
    packages.map((name) => `${accent(name.padEnd(pad))}  ${dim(name === '@fingerly/node' ? 'reads results on your server' : 'identifies visitors in your app')}`),
  )
  if (values['dry-run']) return true

  if (!values.yes) {
    if (!interactive) {
      end('Nothing was installed. Run again with --yes to install.')
      return false
    }
    const go = await select(`Install with ${manager}?`, [
      { label: 'Yes', hint: command, value: true, key: 'y' },
      { label: 'No', hint: 'leave the project as it is', value: false, key: 'n' },
    ])
    if (!go) {
      step('When you are ready', [accent(command)])
      end('Nothing was installed.')
      return false
    }
  }

  const { result, took } = await spin(`Installing with ${manager}`, () => run(manager, installArgs(manager, packages), { cwd: project.dir }))
  if (result.code !== 0) {
    fail(`${command} did not finish`, result.output.trim().split('\n').slice(-12))
    end('Fix the error above, then run this again.')
    process.exitCode = result.code || 1
    return false
  }
  step(`Installed ${dim(`in ${took}`)}`, project.notes)
  return true
}

/** The part a tool cannot do alone: keys, and the code around them. */
async function next(project, values) {
  if (interactive && !values.yes) {
    const choice = await select('How do you want to finish?', [
      { label: 'With my coding agent', hint: 'copies a prompt to paste', value: 'agent' },
      { label: 'With the guide', hint: `opens the ${project.name} guide`, value: 'guide' },
      { label: 'On my own', hint: 'prints the links', value: 'links' },
    ])
    if (choice === 'agent' && (await copy(PROMPT))) step('Prompt copied', ['Paste it into your coding agent.'])
    if (choice === 'guide') await open(project.guide)
  }
  step('Next steps', [
    `${dim('Free key')}  ${link(DASHBOARD)}`,
    `${dim('Guide')}     ${link(project.guide)}`,
    `${dim('Prompt')}    ${PROMPT}`,
  ])
  end('Development keys are free, so try it before you decide anything.')
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
