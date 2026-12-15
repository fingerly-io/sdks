// The programs this tool starts: the project's package manager, the browser,
// and the clipboard. Every argument is a constant of this package.
import { spawn } from 'node:child_process'

/** Runs a command and collects what it prints. Never rejects: a command that cannot start has a null code. */
export function run(command, args, { input, cwd } = {}) {
  return new Promise((resolve) => {
    // Package managers are .cmd files on Windows, which need a shell.
    const child = spawn(command, args, { cwd, shell: process.platform === 'win32', stdio: ['pipe', 'pipe', 'pipe'] })
    let output = ''
    child.stdout.on('data', (chunk) => (output += chunk))
    child.stderr.on('data', (chunk) => (output += chunk))
    child.stdin.on('error', () => {}) // it may close before reading
    child.on('error', (error) => resolve({ code: null, output: error.message }))
    child.on('close', (code) => resolve({ code, output }))
    child.stdin.end(input)
  })
}

const firstThatWorks = async (commands, options) => {
  for (const [command, ...args] of commands) {
    if ((await run(command, args, options)).code === 0) return true
  }
  return false
}

export const copy = (text) =>
  firstThatWorks(
    { darwin: [['pbcopy']], win32: [['clip']] }[process.platform] ?? [['wl-copy'], ['xclip', '-selection', 'clipboard'], ['xsel', '-ib']],
    { input: text },
  )

export const open = (url) =>
  firstThatWorks([{ darwin: ['open', url], win32: ['start', '""', url] }[process.platform] ?? ['xdg-open', url]])
