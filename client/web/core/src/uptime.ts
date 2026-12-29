/**
 * The timestamps of a little graphics work with the calendar clock around each,
 * taken only with `continuity: 'device'`, the default, and only in Safari on an
 * iPhone or in a browser on Android.
 *
 * The readings are raw numbers. What they mean is the server's decision.
 */

import { clocksApart, isAndroid, ranOnSince } from './android.js'
import { isIPhoneSafari } from './iphone.js'

/** The calendar clock before and after, in ms, and the timestamp, in microseconds. */
export type UptimeReading = readonly [before: number, after: number, count: number]

/** The first reading of a device is slow, so it is followed by better ones. */
const READINGS = 5
/**
 * How long the readings may take in all, in ms. A browser may never answer, and
 * the first report of a page waits for them.
 */
const LIMIT = 2000

/** The parts of WebGPU this needs. The DOM library is not available here. */
interface Destroyable {
  destroy(): void
}
interface GpuBuffer extends Destroyable {
  mapAsync(mode: number): Promise<void>
  getMappedRange(): ArrayBuffer
}
interface GpuPass {
  setPipeline(pipeline: object): void
  setBindGroup(index: number, group: object): void
  dispatchWorkgroups(count: number): void
  end(): void
}
interface GpuEncoder {
  beginComputePass(descriptor: object): GpuPass
  resolveQuerySet(set: object, first: number, count: number, to: GpuBuffer, offset: number): void
  copyBufferToBuffer(from: GpuBuffer, fromOffset: number, to: GpuBuffer, toOffset: number, size: number): void
  finish(): object
}
interface GpuPipeline {
  getBindGroupLayout(index: number): object
}
interface GpuDevice extends Destroyable {
  readonly queue: { submit(commands: object[]): void }
  createQuerySet(descriptor: object): object
  createShaderModule(descriptor: object): object
  createComputePipeline(descriptor: object): GpuPipeline
  createBindGroup(descriptor: object): object
  createBuffer(descriptor: object): GpuBuffer
  createCommandEncoder(): GpuEncoder
}
interface Gpu {
  requestAdapter(): Promise<{
    readonly features: { has(name: string): boolean }
    requestDevice(descriptor: object): Promise<GpuDevice>
  } | null>
}

const FEATURE = 'timestamp-query'
/** `GPUBufferUsage` and `GPUMapMode`, whose values the standard fixes. */
const QUERY_RESOLVE_COPY_SRC = 0x0200 | 0x0004
const MAP_READ_COPY_DST = 0x0001 | 0x0008
const MAP_READ = 0x0001
const STORAGE = 0x0080
const SIZE = 16
/**
 * The work. It must never become an empty one.
 */
const WORK =
  '@group(0) @binding(0) var<storage, read_write> n: array<u32>;' +
  '@compute @workgroup_size(1) fn main() { n[0] = n[0] + 1u; }'

async function readOnce(
  device: GpuDevice,
  querySet: object,
  work: (pass: GpuPass) => void,
): Promise<UptimeReading> {
  const resolved = device.createBuffer({ size: SIZE, usage: QUERY_RESOLVE_COPY_SRC })
  const mapped = device.createBuffer({ size: SIZE, usage: MAP_READ_COPY_DST })
  try {
    const encoder = device.createCommandEncoder()
    const pass = encoder.beginComputePass({
      timestampWrites: { querySet, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 },
    })
    work(pass)
    pass.end()
    encoder.resolveQuerySet(querySet, 0, 2, resolved, 0)
    encoder.copyBufferToBuffer(resolved, 0, mapped, 0, SIZE)
    const commands = encoder.finish()
    const before = Date.now()
    device.queue.submit([commands])
    await mapped.mapAsync(MAP_READ)
    const after = Date.now()
    // Nanoseconds in 64 bits, low half first.
    const [low = 0, high = 0] = new Uint32Array(mapped.getMappedRange())
    return [before, after, Math.round((high * 2 ** 32 + low) / 1000)]
  } finally {
    resolved.destroy()
    mapped.destroy()
  }
}

/**
 * A few readings, or `undefined` where the browser has no such timestamps. Those
 * there are when the time is up, and leaves no device behind either way.
 */
export async function readUptime(stopped: () => boolean): Promise<UptimeReading[] | undefined> {
  let device: GpuDevice | undefined
  let over = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const readings: UptimeReading[] = []
  try {
    await Promise.race([
      takeReadings(
        readings,
        () => over || stopped(),
        (opened) => {
          // One that opens after the end is of no use to anybody.
          if (over) opened.destroy()
          else device = opened
        },
      ),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, LIMIT)
      }),
    ])
    // Zero is what a browser that keeps the timestamps to itself would say.
    const told = readings.filter(([, , count]) => count > 0)
    return told.length > 0 ? told : undefined
  } finally {
    over = true
    clearTimeout(timer)
    device?.destroy()
  }
}

async function takeReadings(
  readings: UptimeReading[],
  stopped: () => boolean,
  opened: (device: GpuDevice) => void,
): Promise<void> {
  const { gpu } = (globalThis as { navigator?: { gpu?: Gpu } }).navigator ?? {}
  if (typeof gpu?.requestAdapter !== 'function') return
  const adapter = await gpu.requestAdapter()
  if (stopped() || !adapter?.features.has(FEATURE)) return
  const device = await adapter.requestDevice({ requiredFeatures: [FEATURE] })
  opened(device)
  if (stopped()) return
  const querySet = device.createQuerySet({ type: 'timestamp', count: 2 })
  const module = device.createShaderModule({ code: WORK })
  const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'main' } })
  const group = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: { buffer: device.createBuffer({ size: SIZE, usage: STORAGE }) } }],
  })
  const work = (pass: GpuPass) => {
    pass.setPipeline(pipeline)
    pass.setBindGroup(0, group)
    pass.dispatchWorkgroups(1)
  }
  while (readings.length < READINGS) {
    if (stopped()) return
    readings.push(await readOnce(device, querySet, work))
  }
}

/** Keeps the latest readings. */
export class UptimeReader {
  #readings: UptimeReading[] | undefined
  /** {@link clocksApart} when they were taken. */
  #apart: number | undefined
  /** The run under way, or `undefined`. A run that is not this one has been stopped. */
  #run: object | undefined
  /** Settles with the latest run. Never rejects. */
  #done: Promise<void> = Promise.resolve()

  /** Takes new readings. Does nothing outside Safari on an iPhone and Android, or while some are being taken. */
  read(): void {
    if (this.#run || !(isIPhoneSafari() || isAndroid())) return
    const run = {}
    this.#run = run
    // On Android, readings from before the page was suspended are of no use.
    if (this.#apart !== undefined && isAndroid() && !ranOnSince(this.#apart)) this.#readings = undefined
    this.#done = readUptime(() => this.#run !== run)
      .catch(() => undefined)
      .then((readings) => {
        if (this.#run !== run) return
        this.#run = undefined
        if (!readings) return
        this.#readings = readings
        this.#apart = clocksApart()
      })
  }

  /** Forgets the readings, those being taken included. */
  stop(): void {
    this.#run = undefined
    this.#readings = undefined
  }

  /**
   * Settles when there are readings to send: at once when there are, and
   * otherwise when the run under way ends, with or without any.
   */
  async first(): Promise<void> {
    if (!this.#readings && this.#run) await this.#done
  }

  /** The latest readings, or `undefined` before the first ones. */
  readings(): UptimeReading[] | undefined {
    return this.#readings
  }
}
