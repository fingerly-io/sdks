// Everything the tool draws: colour, the mark, the rail of steps, the spinner
// and the two kinds of question. No dependency, so `npx` has nothing to fetch
// but this package.
import { emitKeypressEvents } from 'node:readline'

const out = process.stdout
/** A person at a terminal. Otherwise: no colour, no motion, no questions. */
export const interactive = Boolean(out.isTTY && process.stdin.isTTY && !process.env.CI && process.env.TERM !== 'dumb')
// Node answers for NO_COLOR, but still takes macOS Terminal for a 256-colour one.
const known = out.isTTY ? out.getColorDepth() : 1
const depth = known > 1 && /^(truecolor|24bit)$/.test(process.env.COLORTERM ?? '') ? 24 : known

const sgr = (open, close) => (text) => (depth > 1 ? `\x1b[${open}m${text}\x1b[${close}m` : String(text))
export const bold = sgr(1, 22)
export const dim = sgr(2, 22)

/** A colour as the terminal can show it: exact, the nearest of 256, or the nearest of the basic ones. */
const rgb = ([r, g, b], basic) => (text) => {
  if (depth >= 24) return `\x1b[38;2;${r};${g};${b}m${text}\x1b[39m`
  if (depth >= 8) {
    const step = (v) => Math.round((v / 255) * 5)
    return `\x1b[38;5;${16 + 36 * step(r) + 6 * step(g) + step(b)}m${text}\x1b[39m`
  }
  return sgr(basic, 39)(text)
}
export const accent = rgb([240, 106, 66], 33)
export const lime = rgb([132, 189, 32], 32)
export const red = rgb([226, 72, 61], 31)
export const link = (text) => accent(sgr(4, 24)(text))

const write = (text) => out.write(text)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const showCursor = () => interactive && write('\x1b[?25h')
const hideCursor = () => interactive && write('\x1b[?25l')
process.on('exit', showCursor)
process.on('SIGINT', () => process.exit(130))

/* ---- The mark ---- */

// The ridges of the logo in dots, numbered from the core out. The gap at the
// upper right is the logo's own. Each character shows two dots by four, as
// braille, so a line is one character wide and so is the space beside it.
const MARK = [
  '......333333......',
  '....3333333333....',
  '...333......333...',
  '..333........3....',
  '.333...2222.......',
  '.33..22222222.....',
  '33...22....22...33',
  '33..22......22..33',
  '33..22..11..22..33',
  '33..22..11..22..33',
  '33..22..11..22..33',
  '33..22..11..22..33',
  '33..22..11..22..33',
  '33..22..11..22..33',
  '33..22..11..22..33',
  '33..22..11..22..33',
  '33..22..11..22..33',
  '33..22..11..22..33',
  '33..22..11..22..33',
  '33..22..11..22..33',
]
const DOTS = [
  [0x01, 0x08],
  [0x02, 0x10],
  [0x04, 0x20],
  [0x40, 0x80],
]
const HEIGHT = MARK.length
const WIDTH = MARK[0].length
const GRADIENT = [
  [255, 196, 92],
  [255, 138, 84],
  [226, 78, 46],
  [219, 58, 112],
]

const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t))
const gradient = (t) => {
  const at = Math.min(Math.max(t, 0), 1) * (GRADIENT.length - 1)
  const i = Math.min(Math.floor(at), GRADIENT.length - 2)
  return mix(GRADIENT[i], GRADIENT[i + 1], at - i)
}

/** One frame: the ridges rise from the core out, then a light crosses them. At 1 it is the finished mark. */
function markRows(progress) {
  const lit = (x, y) => {
    const ridge = Number(MARK[y][x])
    if (!ridge) return false
    const risen = Math.min(Math.max((progress * 1.9 - (ridge - 1) * 0.22) / 0.6, 0), 1)
    return HEIGHT - y <= risen * HEIGHT + 0.01
  }
  const rows = []
  for (let y = 0; y < HEIGHT; y += 4) {
    let row = ''
    for (let x = 0; x < WIDTH; x += 2) {
      let dots = 0
      DOTS.forEach((pair, j) => pair.forEach((bit, i) => lit(x + i, y + j) && (dots |= bit)))
      const across = (x + y) / (WIDTH + HEIGHT - 6)
      const light = progress < 1 ? Math.max(0, 1 - Math.abs(across - (progress - 0.5) * 2.8) / 0.22) : 0
      row += dots ? rgb(mix(gradient(across), [255, 244, 226], light * 0.8), 33)(String.fromCodePoint(0x2800 + dots)) : ' '
    }
    rows.push(row)
  }
  return rows
}

export async function intro(title, lines) {
  if (!out.isTTY) return write(`${title}\n\n`)
  const beside = out.columns >= 56
  const text = [bold(title), ...lines.map(dim)]
  const frame = (progress) =>
    markRows(progress)
      .map((row, i) => `  ${row}${beside && text[i - 1] ? `   ${text[i - 1]}` : ''}\x1b[K\n`)
      .join('')
  write('\n')
  if (interactive && depth >= 8) {
    hideCursor()
    const start = Date.now()
    for (let t = 0; t < 1; t = (Date.now() - start) / 1100) {
      write(`${frame(t)}\x1b[${HEIGHT / 4}A`)
      await sleep(28)
    }
    showCursor()
  }
  write(`${frame(1)}\n`)
  if (!beside) write(`  ${text.join('\n  ')}\n\n`)
}

/* ---- The rail ---- */

const bar = () => (out.isTTY ? dim('│') : ' ')
const mark = (symbol, plain) => (out.isTTY ? symbol : plain)

/** A finished step, with its details on the rail under it. */
export function step(title, details = []) {
  write(`${mark(lime('◆'), '*')}  ${title}\n`)
  for (const line of details) write(`${bar()}  ${line}\n`)
  write(`${bar()}\n`)
}
/** What went wrong, with plain text under it, folded so that the rail stays whole. */
export function fail(title, details = []) {
  const room = Math.max((out.columns || 100) - 4, 20)
  write(`${mark(red('■'), 'x')}  ${title}\n`)
  for (const line of details.flatMap((text) => text.match(new RegExp(`.{1,${room}}`, 'gu')) ?? [''])) {
    write(`${bar()}  ${dim(line)}\n`)
  }
  write(`${bar()}\n`)
}
export const end = (text) => write(`${mark(dim('└'), ' ')}  ${text}\n\n`)

/** Runs `work` under a spinner and a running clock. Resolves to its result and the time it took. */
export async function spin(title, work) {
  const start = Date.now()
  const seconds = () => `${((Date.now() - start) / 1000).toFixed(1)}s`
  if (!interactive) {
    write(`${mark(dim('◇'), '*')}  ${title}\n`)
    return { result: await work(), took: seconds() }
  }
  const FRAMES = [...'⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏']
  let i = 0
  const draw = () => write(`\r${accent(FRAMES[i++ % FRAMES.length])}  ${title} ${dim(seconds())}\x1b[K`)
  hideCursor()
  draw()
  const timer = setInterval(draw, 80)
  try {
    return { result: await work(), took: seconds() }
  } finally {
    clearInterval(timer)
    write('\r\x1b[K')
    showCursor()
  }
}

/* ---- Questions ---- */

/**
 * A list to choose from with the arrow keys, a number, or a choice's own
 * `key`. Resolves to the chosen value, or to null on Escape or Ctrl+C. It
 * leaves one line behind: the question and its answer.
 */
export function select(question, choices) {
  return new Promise((resolve) => {
    const { stdin } = process
    let at = 0
    let drawn = 0
    const pad = Math.max(...choices.map(({ label }) => label.length))
    const erase = () => drawn && write(`\x1b[${drawn}A\x1b[0J`)
    const draw = () => {
      erase()
      const room = out.columns - pad - 10
      const lines = [
        `${accent('◆')}  ${bold(question)}`,
        ...choices.map(({ label, hint = '' }, i) => {
          const note = hint && hint.length <= room ? `  ${dim(hint)}` : ''
          return i === at
            ? `${accent('│')}  ${accent('●')} ${label.padEnd(pad)}${note}`
            : `${accent('│')}  ${dim('○')} ${dim(label)}`
        }),
        `${accent('└')}  ${dim('↑↓ to move, enter to choose')}`,
      ]
      write(`${lines.join('\n')}\n`)
      drawn = lines.length
    }
    const finish = (choice) => {
      stdin.off('keypress', onKey)
      stdin.setRawMode(false)
      stdin.pause()
      erase()
      showCursor()
      step(question, [dim(choice ? choice.label : 'Cancelled')])
      resolve(choice ? choice.value : null)
    }
    const onKey = (text, key) => {
      if ((key.ctrl && key.name === 'c') || key.name === 'escape') return finish(null)
      if (key.name === 'return' || key.name === 'enter') return finish(choices[at])
      const direct = choices.find((choice, i) => text && (choice.key === text.toLowerCase() || String(i + 1) === text))
      if (direct) return finish(direct)
      if (key.name === 'up' || key.name === 'k') at = (at + choices.length - 1) % choices.length
      else if (key.name === 'down' || key.name === 'j' || key.name === 'tab') at = (at + 1) % choices.length
      else return
      draw()
    }
    emitKeypressEvents(stdin)
    stdin.setRawMode(true)
    stdin.resume()
    stdin.on('keypress', onKey)
    hideCursor()
    draw()
  })
}
