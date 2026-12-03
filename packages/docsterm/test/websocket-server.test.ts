// @vitest-environment node
import { type ChildProcess, execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash, randomBytes, randomInt } from 'node:crypto'
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { request } from 'node:http'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import type { Duplex } from 'node:stream'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { excess } from './timing.js'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const serverDir = `${root}examples/websocket-server/`
const serverPath = `${serverDir}server.mjs`
const WAIT_MS = 8000
const SERVER_START_MS = 8000
const SLEEPER = "sh -c 'echo started; exec sleep 10'"

interface ServerMessage {
  type: string
  id?: number
  chunk?: string
  code?: number
  prompt?: string
  banner?: string
  protocol?: number
  features?: string[]
}

interface RunResult {
  output: string
  chunks: string[]
  code: number
  prompt: string | undefined
}

interface ScannerEvent {
  kind: 'data' | 'prompt' | 'exit'
  text?: string
  seq?: number
  code?: number
  pwd?: string
}

interface BoundaryModule {
  createBoundaryScanner(nonce: string, maxMarkerLength?: number): {
    push(chunk: string): ScannerEvent[]
    flush(): string
  }
  quoteForShell(text: string, maxLineBytes?: number): string
  markersFor(nonce: string): { start: string; end: string }
  promptFor(pwd: string, home: string): string
  initScript(nonce: string): string
  MAX_LINE_BYTES: number
}

interface NoticesModule {
  formatSeconds(ms: number, locale: 'en' | 'ru'): string
  formatBytes(bytes: number, locale: 'en' | 'ru'): string
  localeOf(value: unknown): 'en' | 'ru'
}

interface LimitsModule {
  createTokenBucket(options: { capacity: number; perSecond: number; now?: () => number }): {
    take(amount?: number): boolean
  }
  clientKey(address: unknown): string
  createLogLimiter(
    log: (event: string, fields?: Record<string, unknown>) => void,
    options?: { perWindow?: number; windowMs?: number; now?: () => number },
  ): (event: string, fields?: Record<string, unknown>) => void
}

interface SandboxModule {
  ensureSpawnHelper(): string[]
  dockerCreateArgs(config: Record<string, unknown>, name: string): string[]
  createDetachGuard(): (data: string) => string
  dockerSandbox(
    term: unknown,
    id: string,
    name: string,
    limit: number,
  ): { kind: string; name: string; write(data: string): unknown; writeInput(data: string): boolean }
  createPtyWriter(
    fd: number,
    limit: number,
    write?: PtyWrite,
  ): {
    write(data: string): () => boolean
    writeInput(data: string): boolean
    interrupt(data: string): void
    close(): void
  }
}

type PtyWriteCallback = (error: NodeJS.ErrnoException | null, written?: number) => void

type PtyWrite = (
  fd: number,
  buffer: Buffer,
  offset: number,
  length: number,
  position: null,
  callback: PtyWriteCallback,
) => void

interface ConfigModule {
  loadConfig(env: Record<string, string>): Record<string, unknown>
}

interface TestServer {
  url: string
  port: number
  pid: number
  logs(): string
  signal(name: NodeJS.Signals): Promise<number | null>
  hardKill(): Promise<void>
  stop(): Promise<void>
}

const SANDBOX_PREFIX = 'docsterm-sandbox-'
const sandboxDirsOf = (pid: number): string[] =>
  readdirSync(tmpdir()).filter((name) => name.startsWith(`${SANDBOX_PREFIX}${pid}-`))
const removeSandboxDirsOf = (pid: number): void => {
  for (const name of sandboxDirsOf(pid)) rmSync(join(tmpdir(), name), { recursive: true, force: true })
}

const baseEnv = (overrides: Record<string, string>): NodeJS.ProcessEnv => ({
  ...process.env,
  SANDBOX: 'local',
  NODE_ENV: 'test',
  PORT: '0',
  HOST: '127.0.0.1',
  TOKEN: '',
  ALLOWED_ORIGINS: '',
  BANNER: '',
  ...overrides,
})

const isRunning = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const poll = (probe: () => boolean, label: string): Promise<void> =>
  new Promise((resolve, reject) => {
    const started = Date.now()
    const tick = (): void => {
      if (probe()) resolve()
      else if (Date.now() - started > WAIT_MS) reject(new Error(`timed out waiting for ${label}`))
      else setTimeout(tick, 10)
    }
    tick()
  })

const exited = (child: ChildProcess): Promise<number | null> =>
  child.exitCode !== null || child.signalCode !== null
    ? Promise.resolve(child.exitCode)
    : new Promise((resolve) => child.once('exit', (code) => resolve(code)))

const startServer = (
  overrides: Record<string, string> = {},
  nodeArgs: string[] = [],
  entry = serverPath,
): Promise<TestServer> =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [...nodeArgs, entry], {
      env: baseEnv(overrides),
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stderr = ''
    child.stderr?.on('data', (data: Buffer) => {
      stderr += data.toString()
    })
    const startup = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error(`server did not report its address within ${SERVER_START_MS} ms: ${stderr}`))
    }, SERVER_START_MS)
    child.once('exit', (code) => {
      clearTimeout(startup)
      reject(new Error(`server exited early (${code}): ${stderr}`))
    })
    createInterface({ input: child.stdout! }).on('line', (line) => {
      let parsed: { event?: string; url?: string; port?: number }
      try {
        parsed = JSON.parse(line) as typeof parsed
      } catch {
        return
      }
      if (parsed.event !== 'listening' || !parsed.url || !parsed.port) return
      clearTimeout(startup)
      const pid = child.pid ?? 0
      const ended = exited(child)
      resolve({
        url: parsed.url,
        port: parsed.port,
        pid,
        logs: () => stderr,
        signal: (name) => {
          child.kill(name)
          return ended
        },
        hardKill: async () => {
          child.kill('SIGKILL')
          await ended
        },
        stop: async () => {
          child.kill('SIGTERM')
          const force = setTimeout(() => child.kill('SIGKILL'), 5000)
          await ended
          clearTimeout(force)
          removeSandboxDirsOf(pid)
        },
      })
    })
  })

const PROBE_HOOK = [
  "import fs from 'node:fs'",
  "import { syncBuiltinESMExports } from 'node:module'",
  'let taken = 0',
  'const write = fs.write',
  'fs.write = (fd, buffer, offset, length, position, callback) =>',
  '  write(fd, buffer, offset, length, position, (error, written) => {',
  '    if (!error) taken += written',
  '    callback(error, written)',
  '  })',
  'syncBuiltinESMExports()',
  "process.on('SIGUSR2', () => {",
  '  const { user, system } = process.cpuUsage()',
  '  globalThis.gc?.()',
  '  const { heapUsed, arrayBuffers } = process.memoryUsage()',
  '  process.stderr.write(`probe-sample ${user + system} ${taken} ${heapUsed} ${arrayBuffers}\\n`)',
  '})',
  '',
].join('\n')

interface ProbeSample {
  cpu: number
  taken: number
  heap: number
}

const writeProbeHook = (dir: string): string => {
  const file = join(dir, 'probe.mjs')
  writeFileSync(file, PROBE_HOOK)
  return pathToFileURL(file).href
}

const probeSamples = (server: TestServer): ProbeSample[] =>
  [...server.logs().matchAll(/probe-sample (\d+) (\d+) (\d+) (\d+)\n/g)].map((match) => ({
    cpu: Number(match[1]) / 1e6,
    taken: Number(match[2]),
    heap: Number(match[3]) + Number(match[4]),
  }))

const probeSample = async (server: TestServer): Promise<ProbeSample> => {
  const count = probeSamples(server).length
  process.kill(server.pid, 'SIGUSR2')
  await poll(() => probeSamples(server).length > count, 'a sample of the server')
  return probeSamples(server).at(-1) ?? { cpu: 0, taken: 0, heap: 0 }
}

class Client {
  readonly socket: WebSocket
  readonly general: ServerMessage[] = []
  readonly stray: ServerMessage[] = []
  readonly arrivals: string[] = []
  readonly closed: Promise<{ code: number; reason: string }>
  private readonly handlers = new Map<number, (message: ServerMessage) => void>()
  private readonly waiters = new Set<() => void>()
  private isClosed = false

  private constructor(socket: WebSocket) {
    this.socket = socket
    this.closed = new Promise((resolve) => {
      socket.addEventListener('close', (event) => {
        this.isClosed = true
        resolve({ code: event.code, reason: event.reason })
        this.notify()
      })
    })
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data)) as ServerMessage
      const kind = message.id === undefined ? message.type : `${message.type} ${message.id}`
      if (this.arrivals.at(-1) !== kind) this.arrivals.push(kind)
      const handler = message.id === undefined ? undefined : this.handlers.get(message.id)
      if (handler) handler(message)
      else if (message.id === undefined) this.general.push(message)
      else this.stray.push(message)
      this.notify()
    })
  }

  static open(url: string): Promise<Client> {
    const socket = new WebSocket(url)
    return new Promise((resolve, reject) => {
      socket.addEventListener('open', () => resolve(new Client(socket)), { once: true })
      socket.addEventListener('error', () => reject(new Error(`cannot connect to ${url}`)), { once: true })
    })
  }

  private notify(): void {
    for (const waiter of this.waiters) waiter()
  }

  until<T>(probe: () => T | undefined, label: string, limit = WAIT_MS): Promise<T> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters.delete(check)
        reject(new Error(`timed out waiting for ${label}`))
      }, limit)
      const check = (): void => {
        const value = probe()
        if (value === undefined && !this.isClosed) return
        clearTimeout(timer)
        this.waiters.delete(check)
        if (value === undefined) reject(new Error(`the connection closed while waiting for ${label}`))
        else resolve(value)
      }
      this.waiters.add(check)
      check()
    })
  }

  nextGeneral(type: string, limit = WAIT_MS): Promise<ServerMessage> {
    return this.until(
      () => {
        const index = this.general.findIndex((message) => message.type === type)
        return index === -1 ? undefined : this.general.splice(index, 1)[0]
      },
      type,
      limit,
    )
  }

  ready(): Promise<ServerMessage> {
    return this.nextGeneral('ready')
  }

  send(message: unknown): void {
    this.socket.send(JSON.stringify(message))
  }

  start(id: number, command: string, extra: Record<string, unknown> = {}, limit = WAIT_MS) {
    let output = ''
    const chunks: string[] = []
    let result: RunResult | undefined
    this.handlers.set(id, (message) => {
      if (message.type === 'output' && typeof message.chunk === 'string') {
        output += message.chunk
        chunks.push(message.chunk)
      } else if (message.type === 'exit' && typeof message.code === 'number') {
        result = { output, chunks, code: message.code, prompt: message.prompt }
        this.handlers.delete(id)
      }
    })
    this.send({ type: 'run', id, command, ...extra })
    const done = this.until(() => result, `exit of run ${id}`, limit)
    done.catch(() => undefined)
    return {
      done,
      output: () => output,
      waitFor: (text: string) => this.until(() => (output.includes(text) ? true : undefined), `"${text}"`),
      stdin: (data: string) => this.send({ type: 'stdin', id, data }),
      cancel: () => this.send({ type: 'cancel', id }),
    }
  }

  run(id: number, command: string, extra: Record<string, unknown> = {}): Promise<RunResult> {
    return this.start(id, command, extra).done
  }

  close(): Promise<{ code: number; reason: string }> {
    if (this.socket.readyState < WebSocket.CLOSING) this.socket.close()
    return this.closed
  }
}

const upgrade = (port: number, path: string, headers: Record<string, string> = {}): Promise<number> =>
  new Promise((resolve, reject) => {
    const outgoing = request({
      host: '127.0.0.1',
      port,
      path,
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': randomBytes(16).toString('base64'),
        ...headers,
      },
    })
    outgoing.on('upgrade', (response, socket) => {
      socket.destroy()
      resolve(response.statusCode ?? 0)
    })
    outgoing.on('response', (response) => {
      response.resume()
      resolve(response.statusCode ?? 0)
    })
    outgoing.on('error', reject)
    outgoing.end()
  })

const upgradeSocket = (port: number): Promise<Duplex> =>
  new Promise((resolve, reject) => {
    const outgoing = request({
      host: '127.0.0.1',
      port,
      path: '/',
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': randomBytes(16).toString('base64'),
      },
    })
    outgoing.on('upgrade', (_response, socket) => resolve(socket))
    outgoing.on('response', (response) => reject(new Error(`upgrade refused with ${response.statusCode}`)))
    outgoing.on('error', reject)
    outgoing.end()
  })

const maskedTextFrame = (text: string): Buffer => {
  const payload = Buffer.from(text)
  const mask = randomBytes(4)
  const header =
    payload.length < 126
      ? Buffer.from([0x81, 0x80 | payload.length])
      : Buffer.from([0x81, 0x80 | 126, payload.length >> 8, payload.length & 0xff])
  const masked = Buffer.alloc(payload.length)
  for (let index = 0; index < payload.length; index += 1) masked[index] = payload[index]! ^ mask[index % 4]!
  return Buffer.concat([header, mask, masked])
}

const maskedPingFrame = (length: number): Buffer => {
  const mask = randomBytes(4)
  const masked = Buffer.alloc(length)
  for (let index = 0; index < length; index += 1) masked[index] = mask[index % 4]!
  return Buffer.concat([Buffer.from([0x89, 0x80 | length]), mask, masked])
}

const clients: Client[] = []
const connect = async (url: string): Promise<Client> => {
  const client = await Client.open(url)
  clients.push(client)
  return client
}
const connectReady = async (url: string): Promise<Client> => {
  const client = await connect(url)
  await client.ready()
  return client
}

afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()))
})

describe('websocket reference server: boundary module', () => {
  let boundary: BoundaryModule
  const nonce = '0123456789abcdef0123456789abcdef'

  let notices: NoticesModule

  beforeAll(async () => {
    const specifier = pathToFileURL(`${serverDir}boundary.mjs`).href
    boundary = (await import(specifier)) as BoundaryModule
    notices = (await import(pathToFileURL(`${serverDir}notices.mjs`).href)) as NoticesModule
  })

  it('never writes a complete marker or a raw separator into the shell', () => {
    const { start, end } = boundary.markersFor(nonce)
    const script = boundary.initScript(nonce)
    expect(script).not.toContain(start)
    expect(script).not.toContain(end)
    expect(script).not.toMatch(/[\u001e\u001f]/)
    expect(script).toContain("PS1='${__dt_a}${__dt_n}P$?${__dt_n}${__dt_b}'")
  })

  it('formats notice units per locale and maps run locales to en or ru', () => {
    expect(notices.formatSeconds(1000, 'en')).toBe('1 s')
    expect(notices.formatSeconds(1500, 'ru')).toBe('1,5 с')
    expect(notices.formatBytes(5 * 1024 * 1024, 'en')).toBe('5 MB')
    expect(notices.formatBytes(4096, 'ru')).toBe('4 КБ')
    expect(notices.formatBytes(1500, 'ru')).toBe('1500 байт')
    expect(['ru', 'ru-RU', 'RU_ru', 'en', 'de', undefined, 42, 'russian'].map(notices.localeOf)).toEqual([
      'ru',
      'ru',
      'ru',
      'en',
      'en',
      'en',
      'en',
      'en',
    ])
  })

  it('strips a sentinel split at every position without touching the output around it', () => {
    const { start, end } = boundary.markersFor(nonce)
    const stream = `out\r\nno newline${start}X7;3;/work/app${end}${start}P130${end}after`
    for (let cut = 0; cut <= stream.length; cut += 1) {
      const scanner = boundary.createBoundaryScanner(nonce)
      const events = [...scanner.push(stream.slice(0, cut)), ...scanner.push(stream.slice(cut))]
      const data = events
        .filter((event) => event.kind === 'data')
        .map((event) => event.text)
        .join('')
      expect(data).toBe('out\r\nno newlineafter')
      expect(events.filter((event) => event.kind !== 'data')).toEqual([
        { kind: 'exit', seq: 7, code: 3, pwd: '/work/app' },
        { kind: 'prompt', status: 130 },
      ])
      expect(scanner.flush()).toBe('')
    }
  })

  it('handles byte-at-a-time chunks, stray separators and foreign nonces', () => {
    const { start, end } = boundary.markersFor(nonce)
    const foreign = boundary.markersFor('f'.repeat(32))
    const stream = `a\u001eb${foreign.start}X1;0;/x${foreign.end}${start}X2;0;/dir\r\nwith newline${end}`
    const scanner = boundary.createBoundaryScanner(nonce)
    const events = [...stream].flatMap((char) => scanner.push(char))
    const data = events
      .filter((event) => event.kind === 'data')
      .map((event) => event.text)
      .join('')
    expect(data).toBe(`a\u001eb${foreign.start}X1;0;/x${foreign.end}`)
    expect(events.at(-1)).toEqual({ kind: 'exit', seq: 2, code: 0, pwd: '/dir\nwith newline' })
  })

  it('releases an unterminated marker once it exceeds the marker limit', () => {
    const { start } = boundary.markersFor(nonce)
    const scanner = boundary.createBoundaryScanner(nonce, 64)
    expect(scanner.push(`x${start}`)).toEqual([{ kind: 'data', text: 'x' }])
    const events = scanner.push('y'.repeat(100))
    expect(events).toEqual([{ kind: 'data', text: `${start}${'y'.repeat(100)}` }])
  })

  it('quotes commands so that a POSIX shell reads them back byte for byte in short lines', () => {
    const samples = [
      "it's a 'quoted' \\ string",
      'line one\nline two\n',
      `${'é日本🙂'.repeat(200)}'${'x'.repeat(900)}`,
      'trailing backslash \\',
      '',
    ]
    for (const text of samples) {
      const quoted = boundary.quoteForShell(text)
      for (const line of quoted.split('\n')) {
        expect(Buffer.byteLength(line)).toBeLessThanOrEqual(boundary.MAX_LINE_BYTES)
      }
      expect(execFileSync('/bin/sh', ['-c', `printf %s ${quoted}`]).toString()).toBe(text)
    }
  })

  it('derives a short prompt from the working directory', () => {
    expect(boundary.promptFor('/work', '/work')).toBe('sandbox:~$ ')
    expect(boundary.promptFor('/work/app', '/work')).toBe('sandbox:~/app$ ')
    expect(boundary.promptFor('/', '/work')).toBe('sandbox:/$ ')
    expect(boundary.promptFor('/work/a\u001b[31mb', '/work')).toBe('sandbox:~/a?[31mb$ ')
    expect(boundary.promptFor('/usr/local/share/very/long/path/to/some/thing', '/work')).toBe('sandbox:…/some/thing$ ')
    expect(boundary.promptFor(`/work/${'d'.repeat(30)}/${'e'.repeat(30)}`, '/work')).toBe(
      `sandbox:…${'d'.repeat(8)}/${'e'.repeat(30)}$ `,
    )
  })
})

describe('websocket reference server: limits module', () => {
  let limits: LimitsModule

  beforeAll(async () => {
    limits = (await import(pathToFileURL(`${serverDir}limits.mjs`).href)) as LimitsModule
  })

  it('refills a token bucket over time', () => {
    let now = 0
    const bucket = limits.createTokenBucket({ capacity: 2, perSecond: 1, now: () => now })
    expect([bucket.take(), bucket.take(), bucket.take()]).toEqual([true, true, false])
    now = 500
    expect(bucket.take()).toBe(false)
    now = 1000
    expect(bucket.take()).toBe(true)
    now = 10_000
    expect(bucket.take(5)).toBe(false)
    expect(bucket.take(2)).toBe(true)
  })

  it('groups clients by IPv4 address and by IPv6 /64', () => {
    expect(limits.clientKey('127.0.0.1')).toBe('127.0.0.1')
    expect(limits.clientKey('::ffff:10.0.0.7')).toBe('10.0.0.7')
    expect(limits.clientKey('2001:db8:0:1:aaaa::1')).toBe('2001:db8:0:1::/64')
    expect(limits.clientKey('2001:DB8:0:1:ffff:2::9%en0')).toBe('2001:db8:0:1::/64')
    expect(limits.clientKey('::1')).toBe('0:0:0:0::/64')
    expect(limits.clientKey(undefined)).toBe('unknown')
  })

  it('rate-limits repeated log lines and reports how many were suppressed', () => {
    let now = 0
    const lines: string[] = []
    const limited = limits.createLogLimiter((event, fields) => lines.push(`${event} ${JSON.stringify(fields)}`), {
      perWindow: 2,
      windowMs: 1000,
      now: () => now,
    })
    for (let index = 0; index < 5; index += 1) limited('refused', { index })
    now = 1000
    limited('refused', { index: 5 })
    expect(lines).toEqual([
      'refused {"index":0}',
      'refused {"index":1}',
      'refused-suppressed {"count":3}',
      'refused {"index":5}',
    ])
  })
})

const fakePty = (initial: { open?: boolean; accept?: number; budget?: number } = {}) => {
  const state = {
    open: initial.open ?? true,
    accept: initial.accept ?? Infinity,
    budget: initial.budget ?? Infinity,
    failWith: '',
    calls: 0,
    accepted: 0,
  }
  const written: Buffer[] = []
  const write: PtyWrite = (_fd, buffer, offset, length, _position, callback) => {
    state.calls += 1
    setImmediate(() => {
      if (state.failWith) {
        callback(Object.assign(new Error(state.failWith), { code: state.failWith }))
        return
      }
      const taken = state.open ? Math.min(length, state.accept, state.budget) : 0
      if (taken === 0) {
        callback(Object.assign(new Error('EAGAIN'), { code: 'EAGAIN' }))
        return
      }
      state.budget -= taken
      state.accepted += 1
      written.push(Buffer.from(buffer.subarray(offset, offset + taken)))
      callback(null, taken)
    })
  }
  const bytes = (): number => written.reduce((sum, part) => sum + part.length, 0)
  return { state, write, bytes, text: () => Buffer.concat(written).toString('utf8') }
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

setFlagsFromString('--expose-gc')
const collect = runInNewContext('gc') as () => void

describe('websocket reference server: pty writer', () => {
  let sandbox: SandboxModule

  beforeAll(async () => {
    sandbox = (await import(pathToFileURL(`${serverDir}sandbox.mjs`).href)) as SandboxModule
  })

  it('writes lines and input in the order they came, through partial writes that end inside a character', async () => {
    const pty = fakePty({ accept: 3 })
    const writer = sandbox.createPtyWriter(99, 1000, pty.write)
    const text = 'a é € 😀\r'.repeat(40)
    writer.write('LINE 1\n')
    const accepted = writer.writeInput(text)
    writer.write('LINE 2\n')
    await poll(() => pty.text().endsWith('LINE 2\n'), 'everything to be written')
    writer.close()
    expect({ accepted, written: pty.text() }).toEqual({ accepted: true, written: `LINE 1\n${text}LINE 2\n` })
  })

  it('joins a surrogate pair split between two waiting messages, also on the edge of a write', async () => {
    const pty = fakePty({ open: false })
    const writer = sandbox.createPtyWriter(99, 100_000, pty.write)
    writer.writeInput('first ')
    writer.writeInput('ab\ud83d')
    writer.writeInput('\ude00cd')
    pty.state.open = true
    await poll(() => pty.text() === 'first ab😀cd', 'the first pair')
    pty.state.open = false
    for (let index = 0; index < 4096; index += 1) writer.writeInput('x')
    writer.writeInput('\ud83d')
    writer.writeInput('\ude00z')
    pty.state.open = true
    await poll(() => pty.text().endsWith('z'), 'the second pair')
    writer.close()
    expect(pty.text()).toBe(`first ab😀cd${'x'.repeat(4096)}😀z`)
  })

  it('writes a hundred thousand waiting keystrokes in a few writes, not one each', async () => {
    const pty = fakePty({ open: false })
    const writer = sandbox.createPtyWriter(99, 1_000_000, pty.write)
    for (let index = 0; index < 100_000; index += 1) writer.writeInput(String(index % 10))
    pty.state.open = true
    await poll(() => pty.bytes() === 100_000, 'the keystrokes to be written')
    writer.close()
    const expected = Array.from({ length: 100_000 }, (_, index) => String(index % 10)).join('')
    expect({ same: pty.text() === expected, fewWrites: pty.state.accepted <= 200 }).toEqual({
      same: true,
      fewWrites: true,
    })
  })

  it('discards waiting keystrokes for the interrupt of the server in a time that does not grow with their square', async () => {
    const queue = (interrupt: boolean) => async (): Promise<void> => {
      const pty = fakePty({ open: false })
      const writer = sandbox.createPtyWriter(99, 10_000_000, pty.write)
      for (let index = 0; index < 60_000; index += 1) writer.writeInput('a')
      if (interrupt) writer.interrupt('\u0003')
      writer.close()
    }
    expect(await excess(queue(true), queue(false), 3, 20)).toBeLessThan(1)
  }, 60_000)

  it('drops only waiting input for the interrupt of the server and writes it after the lines already queued', async () => {
    const pty = fakePty({ open: false })
    const writer = sandbox.createPtyWriter(99, 1000, pty.write)
    writer.write('LINE 1\n')
    writer.writeInput('typed ahead')
    writer.write('LINE 2\n')
    writer.writeInput('more')
    writer.interrupt('\u0003')
    const after = writer.writeInput('next')
    pty.state.open = true
    await poll(() => pty.text().endsWith('next'), 'the rest to be written')
    writer.close()
    expect({ after, written: pty.text() }).toEqual({ after: true, written: 'LINE 1\nLINE 2\n\u0003next' })
  })

  it('keeps a signal key typed by the reader in its place', async () => {
    const pty = fakePty({ open: false })
    const writer = sandbox.createPtyWriter(99, 1000, pty.write)
    writer.writeInput('before')
    writer.writeInput('\u0003')
    writer.writeInput('after\u001a')
    writer.writeInput('end')
    pty.state.open = true
    await poll(() => pty.text().endsWith('end'), 'the input to be written')
    writer.close()
    expect(pty.text()).toBe('before\u0003after\u001aend')
  })

  it('never ends a discarded write inside a character', async () => {
    const pty = fakePty({ accept: 1, budget: 1 })
    const writer = sandbox.createPtyWriter(99, 1000, pty.write)
    writer.writeInput('€€€')
    await poll(() => pty.bytes() === 1, 'the first byte')
    writer.interrupt('\u0003')
    pty.state.budget = Infinity
    await poll(() => pty.text().endsWith('\u0003'), 'the interrupt to be written')
    writer.close()
    expect(pty.text()).toBe('€\u0003')
  })

  it('refuses input beyond the bound, a signal key included, and accepts again once the terminal took some', async () => {
    const pty = fakePty({ open: false })
    const writer = sandbox.createPtyWriter(99, 1000, pty.write)
    const first = writer.writeInput('a'.repeat(1000))
    const over = writer.writeInput('b')
    const key = writer.writeInput('\u0003')
    pty.state.open = true
    await poll(() => pty.bytes() === 1000, 'the first thousand to be written')
    const later = writer.writeInput('c')
    await poll(() => pty.bytes() === 1001, 'the next key')
    writer.close()
    expect({ first, over, key, later, written: pty.text() }).toEqual({
      first: true,
      over: false,
      key: false,
      later: true,
      written: `${'a'.repeat(1000)}c`,
    })
  })

  it('keeps its own copy of what waits, so a short piece cut from a long text does not keep that text', () => {
    const pty = fakePty({ open: false })
    const writer = sandbox.createPtyWriter(99, 1_000_000, pty.write)
    collect()
    const before = process.memoryUsage().heapUsed
    for (let index = 0; index < 300; index += 1) {
      const held = `${String(index).padStart(6, '0')}${'k'.repeat(300_000)}`
      writer.writeInput(held.slice(0, 14))
    }
    collect()
    const kept = process.memoryUsage().heapUsed - before
    writer.close()
    expect(kept).toBeLessThan(8 * 1024 * 1024)
  })

  it('tells whether a line still waits for the terminal, so that a repeated line needs one waiting copy', async () => {
    const pty = fakePty({ open: false })
    const writer = sandbox.createPtyWriter(99, 1000, pty.write)
    const first = writer.write('REPEATED\n')
    const second = writer.write('REPEATED\n')
    const states = [first(), second()]
    writer.interrupt('\u0003')
    states.push(second())
    pty.state.open = true
    await poll(() => pty.text() === 'REPEATED\nREPEATED\n\u0003', 'both lines and the interrupt')
    states.push(first(), second())
    const late = writer.write('REPEATED\n')
    writer.close()
    states.push(late())
    expect(states).toEqual([false, true, true, false, false, false])
  })

  it('drains alternating keystrokes and lines in a time that does not grow with their square', async () => {
    const drain =
      (count: number) =>
      (): Promise<void> =>
        new Promise((resolve) => {
          let bytes = 0
          const write: PtyWrite = (_fd, _buffer, _offset, length, _position, callback) => {
            queueMicrotask(() => {
              bytes += length
              callback(null, length)
              if (bytes === count * 3) resolve()
            })
          }
          const writer = sandbox.createPtyWriter(99, 10_000_000, write)
          for (let index = 0; index < count; index += 1) {
            writer.writeInput('k')
            writer.write('L\n')
          }
        })
    expect(await excess(drain(16_000), drain(4000), 8, 20)).toBeLessThan(1)
  }, 60_000)

  it('counts both halves of a pair split between two messages against the bound, and nothing once they are written', async () => {
    const pty = fakePty({ open: false })
    const writer = sandbox.createPtyWriter(99, 4, pty.write)
    const first = writer.writeInput('a')
    const high = writer.writeInput('b\ud83d')
    const low = writer.writeInput('\ude00')
    const over = writer.writeInput('c')
    pty.state.open = true
    await poll(() => pty.text() === 'ab😀', 'the pair')
    const whole = writer.writeInput('cccc')
    const more = writer.writeInput('d')
    await poll(() => pty.text() === 'ab😀cccc', 'the next four')
    writer.close()
    expect({ first, high, low, over, whole, more }).toEqual({
      first: true,
      high: true,
      low: true,
      over: false,
      whole: true,
      more: false,
    })
  })

  it('writes a half of a pair that nothing completes as U+FFFD', async () => {
    const pty = fakePty()
    const writer = sandbox.createPtyWriter(99, 1000, pty.write)
    writer.writeInput('a\ud83d')
    await poll(() => pty.text() === 'a�', 'the lone first half')
    writer.writeInput('\ude00b')
    await poll(() => pty.text() === 'a��b', 'the lone second half')
    writer.close()
    expect(pty.text()).toBe('a��b')
  })

  it('hands a long line over in blocks of at most 4096 bytes and answers that it waits until the last of them is taken', async () => {
    const pty = fakePty({ budget: 4096 })
    const lengths: number[] = []
    const write: PtyWrite = (fd, buffer, offset, length, position, callback) => {
      lengths.push(length)
      pty.write(fd, buffer, offset, length, position, callback)
    }
    const writer = sandbox.createPtyWriter(99, 1000, write)
    const line = `${'L'.repeat(9999)}\n`
    const waits = writer.write(line)
    const states = [waits()]
    await poll(() => pty.bytes() === 4096, 'the first block')
    states.push(waits())
    pty.state.budget = 4096
    await poll(() => pty.bytes() === 8192, 'the second block')
    states.push(waits())
    pty.state.budget = Infinity
    await poll(() => pty.bytes() === 10_000, 'the last block')
    writer.close()
    expect({ states, largest: Math.max(...lengths), written: pty.text() === line }).toEqual({
      states: [true, true, false],
      largest: 4096,
      written: true,
    })
  })

  it('answers that nothing waits once it is closed', () => {
    const pty = fakePty({ open: false })
    const writer = sandbox.createPtyWriter(99, 1000, pty.write)
    writer.write('FIRST\n')
    const waits = writer.write('SECOND\n')
    const before = waits()
    writer.close()
    expect({ before, after: waits() }).toEqual({ before: true, after: false })
  })

  it('cuts an input write at the end of its character when the interrupt comes while the terminal refuses that write', async () => {
    const pty = fakePty({ accept: 1, budget: 1 })
    let calls = 0
    const write: PtyWrite = (fd, buffer, offset, length, position, callback) => {
      calls += 1
      pty.write(fd, buffer, offset, length, position, callback)
      if (calls === 2) writer.interrupt('\u0003')
    }
    const writer = sandbox.createPtyWriter(99, 1000, write)
    writer.writeInput('€€€')
    await poll(() => calls > 2, 'the refused write to be answered')
    pty.state.accept = Infinity
    pty.state.budget = Infinity
    await poll(() => pty.text().endsWith('\u0003'), 'the interrupt to be written')
    writer.close()
    expect(pty.text()).toBe('€\u0003')
  })

  it('keeps counting an input write that the interrupt cut until the terminal took the rest of its character', async () => {
    const pty = fakePty({ accept: 1, budget: 1 })
    const writer = sandbox.createPtyWriter(99, 4, pty.write)
    writer.writeInput('€€€€')
    await poll(() => pty.bytes() === 1, 'the first byte')
    writer.interrupt('\u0003')
    const during = writer.writeInput('bbbb')
    pty.state.budget = Infinity
    await poll(() => pty.text().endsWith('\u0003'), 'the cut character and the interrupt')
    const after = writer.writeInput('cccc')
    const more = writer.writeInput('d')
    await poll(() => pty.text().endsWith('cccc'), 'the next four')
    writer.close()
    expect({ during, after, more, written: pty.text() }).toEqual({
      during: false,
      after: true,
      more: false,
      written: '€\u0003cccc',
    })
  })

  it('drops a first half of a pair that waits alone when the server interrupts', async () => {
    const pty = fakePty({ open: false })
    const writer = sandbox.createPtyWriter(99, 1000, pty.write)
    writer.write('LINE\n')
    writer.writeInput('\ud83d')
    writer.interrupt('\u0003')
    pty.state.open = true
    await poll(() => pty.text().endsWith('\u0003'), 'the interrupt to be written')
    writer.close()
    expect(pty.text()).toBe('LINE\n\u0003')
  })

  it('waits on a timer while the terminal is full', async () => {
    const pty = fakePty({ open: false })
    const writer = sandbox.createPtyWriter(99, 1000, pty.write)
    writer.writeInput('a')
    await pause(400)
    const calls = pty.state.calls
    writer.close()
    expect({ retried: calls >= 3, noBusyLoop: calls <= 20 }).toEqual({ retried: true, noBusyLoop: true })
  })

  it('closes on a write error and takes nothing more', async () => {
    const pty = fakePty()
    pty.state.failWith = 'EIO'
    const writer = sandbox.createPtyWriter(99, 1000, pty.write)
    writer.writeInput('a')
    await poll(() => pty.state.calls === 1, 'the failing write')
    await pause(20)
    pty.state.failWith = ''
    const accepted = writer.writeInput('b')
    writer.write('LINE\n')
    writer.interrupt('\u0003')
    await pause(50)
    expect({ accepted, calls: pty.state.calls, written: pty.text() }).toEqual({ accepted: true, calls: 1, written: '' })
  })
})

describe('websocket reference server: docker sandbox arguments', () => {
  let sandbox: SandboxModule
  let config: ConfigModule

  beforeAll(async () => {
    sandbox = (await import(pathToFileURL(`${serverDir}sandbox.mjs`).href)) as SandboxModule
    config = (await import(pathToFileURL(`${serverDir}config.mjs`).href)) as ConfigModule
  })

  it('creates an isolated container whose output is never logged on the host', () => {
    expect(sandbox.dockerCreateArgs(config.loadConfig({}), 'docsterm-test')).toEqual([
      'create',
      '--rm',
      '-i',
      '-t',
      '--pull',
      'never',
      '--network',
      'none',
      '--log-driver',
      'none',
      '--memory',
      '256m',
      '--memory-swap',
      '256m',
      '--cpus',
      '0.5',
      '--pids-limit',
      '128',
      '--ulimit',
      'nofile=1024:1024',
      '--shm-size',
      '8m',
      '--read-only',
      '--tmpfs',
      '/work:rw,exec,size=64m,uid=65534,gid=65534,mode=0700',
      '--tmpfs',
      '/tmp:rw,size=16m,uid=65534,gid=65534,mode=1777',
      '-w',
      '/work',
      '--user',
      '65534:65534',
      '--cap-drop',
      'ALL',
      '--security-opt',
      'no-new-privileges',
      '-e',
      'HOME=/work',
      '-e',
      'TERM=xterm-256color',
      '--label',
      'docsterm.sandbox=1',
      '--label',
      `docsterm.owner=${hostname()}/${process.pid}`,
      '--name',
      'docsterm-test',
      'alpine:3',
      'sh',
    ])
  })

  it("never lets Docker's detach keys Ctrl+^ Ctrl+_ reach the attached CLI as a pair", () => {
    const guard = sandbox.createDetachGuard()
    const written = ['a\u001e\u001fb', '\u001e', '\u001f\u001fc', '\u001e\u001e\u001f', '\u001e', '\u001f', 'x\u001f']
    expect(written.map(guard)).toEqual(['a\u001eb', '\u001e', 'c', '\u001e\u001e', '\u001e', '', 'x\u001f'])
  })

  it('sends every write of a Docker sandbox through the detach guard', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'docsterm-guard-'))
    const file = join(dir, 'pty')
    const fd = openSync(file, 'w')
    try {
      const term = {
        pid: 4242,
        fd,
        on: () => undefined,
        onData: () => undefined,
        onExit: () => undefined,
        resize: () => undefined,
        pause: () => undefined,
        resume: () => undefined,
        kill: () => undefined,
      }
      const box = sandbox.dockerSandbox(term, 'abc123', 'docsterm-test', 1000)
      box.write('echo a\u001e')
      box.writeInput('\u001f\u001fb\r')
      box.write('\u001e\u001fc')
      const expected = 'echo a\u001eb\r\u001ec'
      await poll(() => readFileSync(file, 'utf8') === expected, 'the guarded writes')
      expect({ kind: box.kind, name: box.name, written: readFileSync(file, 'utf8') }).toEqual({
        kind: 'docker',
        name: 'docsterm-test',
        written: expected,
      })
    } finally {
      closeSync(fd)
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('websocket reference server: node-pty guard', () => {
  const copies: string[] = []

  const serverNextTo = (pty: { version: string; source?: string } | null): string => {
    const dir = mkdtempSync(join(tmpdir(), 'docsterm-pty-'))
    copies.push(dir)
    for (const name of readdirSync(serverDir)) {
      if (name.endsWith('.mjs') || name === 'package.json') copyFileSync(join(serverDir, name), join(dir, name))
    }
    mkdirSync(join(dir, 'node_modules'))
    symlinkSync(realpathSync(join(serverDir, 'node_modules', 'ws')), join(dir, 'node_modules', 'ws'))
    if (pty) {
      const ptyDir = join(dir, 'node_modules', 'node-pty')
      mkdirSync(ptyDir)
      writeFileSync(join(ptyDir, 'package.json'), JSON.stringify({ name: 'node-pty', version: pty.version, main: 'index.js' }))
      writeFileSync(join(ptyDir, 'index.js'), pty.source ?? '')
    }
    return join(dir, 'server.mjs')
  }

  const refusal = (entry: string) => {
    const result = spawnSync(process.execPath, [entry], { env: baseEnv({ NODE_PATH: '' }), encoding: 'utf8', timeout: 20_000 })
    return { status: result.status, stdout: result.stdout, lines: result.stderr.split('\n').filter((line) => line !== '') }
  }

  beforeAll(async () => {
    const sandbox = (await import(pathToFileURL(`${serverDir}sandbox.mjs`).href)) as SandboxModule
    sandbox.ensureSpawnHelper()
  })

  afterAll(() => {
    for (const dir of copies.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it('refuses to start next to another version of node-pty with one line and exit 1', () => {
    expect(refusal(serverNextTo({ version: '1.2.0' }))).toEqual({
      status: 1,
      stdout: '',
      lines: ['docsterm-server: node-pty 1.1.0 is required (found 1.2.0): the server writes to its pty file descriptor itself'],
    })
  })

  it('refuses to start without node-pty with one line and exit 1, not a stack trace', () => {
    expect(refusal(serverNextTo(null))).toEqual({
      status: 1,
      stdout: '',
      lines: ['docsterm-server: node-pty 1.1.0 is required: it is not installed'],
    })
  })

  it('logs once why a sandbox could not be created when node-pty hides the pty file descriptor, and closes with 1011', async () => {
    const real = realpathSync(join(serverDir, 'node_modules', 'node-pty'))
    const source = [
      `const real = require(${JSON.stringify(real)})`,
      'exports.spawn = (...args) => {',
      '  const term = real.spawn(...args)',
      '  return new Proxy(term, {',
      "    get: (target, key) => (key === 'fd' ? undefined : typeof target[key] === 'function' ? target[key].bind(target) : target[key]),",
      '  })',
      '}',
    ].join('\n')
    const hidden = await startServer({ READY_WAIT_MS: '1000' }, [], serverNextTo({ version: '1.1.0', source }))
    try {
      const client = await connect(hidden.url)
      expect(await client.closed).toEqual({ code: 1011, reason: 'sandbox unavailable' })
      const failed = hidden
        .logs()
        .split('\n')
        .filter((line) => line.includes(' sandbox-failed '))
        .map((line) => line.replace(/^docsterm-server \S+ /, ''))
      expect({ failed, sandboxDirs: sandboxDirsOf(hidden.pid) }).toEqual({
        failed: ['sandbox-failed conn=1 reason=node-pty 1.1.0 is required: the pty file descriptor is not available'],
        sandboxDirs: [],
      })
    } finally {
      await hidden.stop()
    }
  })
})

describe('websocket reference server: sessions', () => {
  let server: TestServer

  beforeAll(async () => {
    server = await startServer({ READY_WAIT_MS: '1000' })
  })

  afterAll(async () => {
    await server?.stop()
  })

  it('announces protocol 2 with its features and prompt', async () => {
    const client = await connect(server.url)
    expect(await client.ready()).toEqual({
      type: 'ready',
      protocol: 2,
      features: ['pty', 'resize', 'prompt', 'ping'],
      prompt: 'sandbox:~$ ',
    })
    client.send({ type: 'ping' })
    expect(await client.nextGeneral('pong')).toEqual({ type: 'pong' })
  })

  it('keeps cd and export between runs and updates the prompt', async () => {
    const client = await connectReady(server.url)
    const first = await client.run(1, 'mkdir -p app && cd app && export GREETING=hello')
    expect(first).toMatchObject({ output: '', code: 0, prompt: 'sandbox:~/app$ ' })
    const second = await client.run(2, 'echo "$GREETING" "${PWD##*/}"')
    expect(second).toMatchObject({ output: 'hello app\r\n', code: 0, prompt: 'sandbox:~/app$ ' })
    expect(await client.run(3, 'cd /')).toMatchObject({ code: 0, prompt: 'sandbox:/$ ' })
    expect(await client.run(4, 'cd')).toMatchObject({ code: 0, prompt: 'sandbox:~$ ' })
  })

  it('streams chunks in order and reports exit codes', async () => {
    const client = await connectReady(server.url)
    const streamed = await client.run(1, 'echo one; sleep 0.3; echo two')
    expect(streamed.output).toBe('one\r\ntwo\r\n')
    const one = streamed.chunks.findIndex((chunk) => chunk.includes('one'))
    const two = streamed.chunks.findIndex((chunk) => chunk.includes('two'))
    expect(one).toBeGreaterThanOrEqual(0)
    expect(two).toBeGreaterThan(one)
    expect(await client.run(2, 'false')).toMatchObject({ output: '', code: 1 })
    expect(await client.run(3, "sh -c 'exit 42'")).toMatchObject({ output: '', code: 42 })
    expect(await client.run(4, 'printf no-newline')).toMatchObject({ output: 'no-newline', code: 0 })
    const long = await client.run(5, `s='${'x'.repeat(3000)}'; echo "\${#s}" ü日本`)
    expect(long).toMatchObject({ output: '3000 ü日本\r\n', code: 0 })
  })

  it('runs multi-line commands and commands ending in a comment', async () => {
    const client = await connectReady(server.url)
    const loop = await client.run(1, 'for i in 1 2 3\ndo\n  echo "n$i"\ndone # count')
    expect(loop).toMatchObject({ output: 'n1\r\nn2\r\nn3\r\n', code: 0 })
    expect(await client.run(2, 'echo kept # trailing comment')).toMatchObject({ output: 'kept\r\n', code: 0 })
    const heredoc = await client.run(3, 'cat <<EOF\nfrom heredoc\nEOF')
    expect(heredoc).toMatchObject({ output: 'from heredoc\r\n', code: 0 })
  })

  it('answers read through forwarded keystrokes, with echo while the command runs', async () => {
    const client = await connectReady(server.url)
    const run = client.start(1, 'printf "name? "; read name; echo "hello $name"')
    await run.waitFor('name? ')
    run.stdin('Ada\r')
    expect(await run.done).toMatchObject({ output: 'name? Ada\r\nhello Ada\r\n', code: 0 })
    const multi = client.start(2, 'read a\nread b\necho "$b-$a"')
    multi.stdin('first\r')
    multi.stdin('second\r')
    expect((await multi.done).output.endsWith('second-first\r\n')).toBe(true)
  }, 20_000)

  it('forwards raw keys to a program in non-canonical mode', async () => {
    const client = await connectReady(server.url)
    const run = client.start(
      1,
      'stty -echo -icanon min 1 time 0; printf "ready>"; k=$(dd bs=1 count=1 2>/dev/null); stty icanon echo; printf "\\nkey=%s\\n" "$k"',
    )
    await run.waitFor('ready>')
    run.stdin('q')
    expect(await run.done).toMatchObject({ output: 'ready>\r\nkey=q\r\n', code: 0 })
  })

  it('settles Ctrl+C sent as stdin with 130 quickly and keeps the session usable', async () => {
    const client = await connectReady(server.url)
    const run = client.start(1, SLEEPER)
    await run.waitFor('started')
    const sent = Date.now()
    run.stdin('\u0003')
    const result = await run.done
    expect(result.code).toBe(130)
    expect(Date.now() - sent).toBeLessThan(1500)
    expect(await client.run(2, 'echo alive')).toMatchObject({ output: 'alive\r\n', code: 0 })
  })

  it('cancels through the cancel message and queues a run sent right after it', async () => {
    const client = await connectReady(server.url)
    const run = client.start(1, SLEEPER)
    await run.waitFor('started')
    run.cancel()
    const next = client.start(2, 'echo after')
    expect((await run.done).code).toBe(130)
    expect(await next.done).toMatchObject({ output: 'after\r\n', code: 0 })
  })

  it('answers a second concurrent run as busy', async () => {
    const client = await connectReady(server.url)
    const run = client.start(1, SLEEPER)
    await run.waitFor('started')
    const second = await client.run(2, 'echo second')
    expect(second).toMatchObject({ output: 'docsterm-server: another command is still running\r\n', code: 1 })
    run.cancel()
    expect((await run.done).code).toBe(130)
  })

  it('passes escape sequences of full-screen programs through untouched', async () => {
    const client = await connectReady(server.url)
    const result = await client.run(
      1,
      "printf '\\033[?1049h\\033[2J\\033[H\\033[1;31mfull\\033[0m\\033]0;title\\007\\033[?1049l'",
    )
    expect(result).toMatchObject({
      output: '\u001b[?1049h\u001b[2J\u001b[H\u001b[1;31mfull\u001b[0m\u001b]0;title\u0007\u001b[?1049l',
      code: 0,
    })
  })

  it('answers a burst of pings with one pong', async () => {
    const client = await connectReady(server.url)
    for (let index = 0; index < 10; index += 1) client.send({ type: 'ping' })
    expect(await client.run(1, 'echo ok')).toMatchObject({ output: 'ok\r\n', code: 0 })
    expect(client.general).toEqual([{ type: 'pong' }])
  })

  it('coalesces a burst of resizes into the latest size', async () => {
    const client = await connectReady(server.url)
    for (let columns = 60; columns <= 90; columns += 1) client.send({ type: 'resize', columns, rows: 25 })
    expect(await client.run(1, 'stty size')).toMatchObject({ output: '25 90\r\n', code: 0 })
  })

  it('applies resize messages and run sizes to the pty', async () => {
    const client = await connectReady(server.url)
    client.send({ type: 'resize', columns: 100, rows: 30 })
    expect(await client.run(1, 'stty size')).toMatchObject({ output: '30 100\r\n', code: 0 })
    expect(await client.run(2, 'stty size', { columns: 72, rows: 12 })).toMatchObject({
      output: '12 72\r\n',
      code: 0,
    })
  })

  it('never runs keys that arrive in the last moments of a command as commands', async () => {
    const client = await connectReady(server.url)
    for (let round = 0; round < 5; round += 1) {
      const run = client.start(round + 1, 'sleep 0.2')
      let finished = false
      void run.done.then(() => {
        finished = true
      })
      await new Promise((resolve) => setTimeout(resolve, 170))
      for (let sent = 0; !finished && sent < 150; sent += 1) {
        run.stdin(`touch STRAY${round}_${sent}\r`)
        await new Promise((resolve) => setTimeout(resolve, 1))
      }
      await run.done
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
    expect(await client.run(10, 'ls')).toMatchObject({ output: '', code: 0 })
  }, 20_000)

  it('starts the next command only once a slow boundary has finished, so its prompt and input stay intact', async () => {
    const client = await connectReady(server.url)
    expect(await client.run(1, 'stty() { sleep 0.7; command stty "$@"; }')).toMatchObject({ output: '', code: 0 })
    const asking = client.start(2, 'printf "name? "; read name; echo "hello $name"')
    await asking.waitFor('name? ')
    asking.stdin('Ada\r')
    expect(await asking.done).toMatchObject({ output: 'name? Ada\r\nhello Ada\r\n', code: 0 })
    expect(await client.run(3, 'echo three')).toMatchObject({ output: 'three\r\n', code: 0 })
  }, 30_000)

  it('holds the keys of a queued command until it has started, so a Ctrl+C among them cannot flush its line', async () => {
    const client = await connectReady(server.url)
    const sleeper = client.start(1, SLEEPER)
    await sleeper.waitFor('started')
    sleeper.cancel()
    const next = client.start(2, 'echo two')
    next.stdin('\u0003')
    next.stdin('touch HELD\r')
    expect((await sleeper.done).code).toBe(130)
    expect(await next.done).toMatchObject({ output: 'two\r\n', code: 0 })
    expect(await client.run(3, 'ls')).toMatchObject({ output: '', code: 0 })
  }, 20_000)

  it('replaces the sandbox only for a prompt marker that comes after the recovery line started', async () => {
    const client = await connectReady(server.url)
    const forged = 'p() { printf "%s%sP%s%s" "$__dt_a" "$__dt_n" "$__dt_n" "$__dt_b"; }; p; p; echo kept > notes.txt'
    expect(await client.run(1, forged)).toMatchObject({ output: '', code: 0 })
    expect(await client.run(2, 'cat notes.txt')).toMatchObject({ output: 'kept\r\n', code: 0 })
  })

  it('replaces the sandbox with a notice when a command ends without its start marker', async () => {
    const client = await connectReady(server.url)
    expect(await client.run(1, 'unset -f __dt_s')).toMatchObject({ output: '', code: 0 })
    expect(await client.run(2, 'echo run2')).toMatchObject({
      output: 'docsterm-server: the shell lost its command boundary; started a fresh sandbox\r\n',
      code: 0,
    })
    expect(await client.run(3, 'echo run3')).toMatchObject({ output: 'run3\r\n', code: 0 })
  })

  it('replaces the sandbox with a notice when a command never starts', async () => {
    const client = await connectReady(server.url)
    expect(await client.run(1, '__dt_s() { sleep 30; }')).toMatchObject({ output: '', code: 0 })
    const stuck = client.start(2, 'echo run2', {}, 20_000)
    expect(await stuck.done).toMatchObject({
      output: 'docsterm-server: the shell lost its command boundary; started a fresh sandbox\r\n',
      code: 130,
    })
    expect(await client.run(3, 'echo run3')).toMatchObject({ output: 'run3\r\n', code: 0 })
  }, 30_000)

  it('keeps held input beyond MAX_STDIN_LENGTH and writes all of it when the hold ends', async () => {
    const client = await connectReady(server.url)
    const block = (char: string) => `${char.repeat(199)}\r`.repeat(100)
    const counts: string[] = []
    for (const [id, withCtrlC] of [
      [1, true],
      [2, false],
    ] as const) {
      const run = client.start(id, "stty -echo; trap '' INT; sleep 1; wc -c | tr -d ' '", {}, 20_000)
      await new Promise((resolve) => setTimeout(resolve, 400))
      if (withCtrlC) run.stdin('\u0003')
      await new Promise((resolve) => setTimeout(resolve, 5))
      run.stdin(block('x'))
      run.stdin(block('y'))
      await new Promise((resolve) => setTimeout(resolve, 2000))
      run.stdin('\u0004')
      counts.push((await run.done).output)
    }
    expect(counts).toEqual(['40000\r\n', '40000\r\n'])
  }, 30_000)

  it('drops signal-dense input beyond STDIN_BURST_BYTES plus MAX_STDIN_LENGTH held for a started command', async () => {
    const bounded = await startServer({
      STDIN_BURST_BYTES: '1024',
      STDIN_BYTES_PER_SECOND: '4096',
      MAX_STDIN_LENGTH: '1000',
      CANCEL_GRACE_MS: '300',
    })
    const bound = 1024 + 1000
    const segment = `${'a'.repeat(99)}\u0003`
    const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
    try {
      const client = await connectReady(bounded.url)
      const counter =
        'stty raw -echo; perl -e \'$| = 1; print "ready\\r\\n"; while (sysread(STDIN, $b, 65536)) { $n += length $b; print "$n\\r\\n" }\''
      const run = client.start(1, counter, {}, 60_000)
      await run.waitFor('ready\r\n')
      const counted = () => Number([...run.output().matchAll(/(\d+)\r\n/g)].at(-1)?.[1] ?? 0)
      let sent = 0
      for (const started = Date.now(); Date.now() - started < 3000; sent += segment.length) {
        run.stdin(segment)
        await sleep(33)
      }
      const atStop = counted()
      for (let last = -1; counted() !== last; ) {
        last = counted()
        await sleep(1500)
      }
      const delivered = counted()
      run.cancel()
      const notice = 'docsterm-server: too much input at once; some of it was dropped'
      const result = await run.done
      expect({
        notices: result.output.split(notice).length - 1,
        code: result.code,
        heldAtStopWithinBound: delivered - atStop <= bound + segment.length,
        dropped: delivered < sent,
      }).toEqual({ notices: 1, code: 130, heldAtStopWithinBound: true, dropped: true })
    } finally {
      await bounded.stop()
    }
  }, 60_000)

  describe('input the program does not read', () => {
    const counter =
      'perl -MDigest::SHA=sha256_hex -e \'$| = 1; my ($n, $all, $r) = (0, "", ""); vec($r, fileno(STDIN), 1) = 1; while (select(my $w = $r, undef, undef, 2) > 0) { my $got = sysread(STDIN, my $b, 65536); last unless $got; $n += $got; $all .= $b } print "n=$n sha=" . sha256_hex($all) . "\\r\\n"\''
    const notice = 'docsterm-server: too much input at once; some of it was dropped'
    const fast = { STDIN_BYTES_PER_SECOND: '1048576', MAX_STDIN_LENGTH: '1000', MESSAGE_BURST: '1000', MESSAGES_PER_SECOND: '1000' }
    const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
    const randomText = (length: number): string => randomBytes(length).toString('base64').slice(0, length)
    const MIXED = [...'abcdefghijklmnopqrstuvwxyz0123456789 \r\n\u0004éß€😀']
    const randomMixed = (units: number): string => {
      let text = ''
      for (;;) {
        const char = MIXED[randomInt(MIXED.length)] as string
        if (text.length + char.length > units) return text
        text += char
      }
    }
    const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex')
    const flood = async (send: (data: string) => void, ms: number): Promise<number> => {
      let sent = 0
      for (const started = Date.now(); Date.now() - started < ms; sent += 1000) {
        send('a'.repeat(1000))
        await sleep(5)
      }
      return sent
    }

    it('drops it beyond STDIN_BURST_BYTES plus MAX_STDIN_LENGTH and idles while the terminal is full', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'docsterm-cpu-'))
      const bounded = await startServer({ ...fast, STDIN_BURST_BYTES: '4096' }, ['--import', writeProbeHook(dir)])
      const bound = 4096 + 1000
      try {
        const client = await connectReady(bounded.url)
        const run = client.start(1, `stty raw -echo; printf ready; sleep 4; ${counter}`, {}, 60_000)
        await run.waitFor('ready')
        const before = await probeSample(bounded)
        const sent = await flood((data) => run.stdin(data), 1500)
        const full = await probeSample(bounded)
        await sleep(1000)
        const idle = (await probeSample(bounded)).cpu - full.cpu
        const result = await run.done
        const received = Number(/n=(\d+)/.exec(result.output)?.[1])
        const waiting = received - (full.taken - before.taken)
        expect(
          {
            notices: result.output.split(notice).length - 1,
            logged: bounded.logs().includes(' unread-input-dropped '),
            idleBelowOneFifthOfACore: idle < 0.2,
            waitingWithinTheBound: waiting <= bound,
            waitingFillsTheBound: waiting > bound - 2000,
            dropped: received < sent / 2,
          },
          `${waiting} bytes waited in the server, the bound is ${bound}`,
        ).toEqual({
          notices: 1,
          logged: true,
          idleBelowOneFifthOfACore: true,
          waitingWithinTheBound: true,
          waitingFillsTheBound: true,
          dropped: true,
        })
      } finally {
        await bounded.stop()
        rmSync(dir, { recursive: true, force: true })
      }
    }, 60_000)

    it('still ends such a command within the cancel grace', async () => {
      const bounded = await startServer({ ...fast, STDIN_BURST_BYTES: '4096', CANCEL_GRACE_MS: '500' })
      try {
        const client = await connectReady(bounded.url)
        const run = client.start(1, 'stty raw -echo; printf ready; sleep 30', {}, 30_000)
        await run.waitFor('ready')
        await flood((data) => run.stdin(data), 1000)
        const cancelled = Date.now()
        run.cancel()
        const result = await run.done
        expect({ code: result.code, withinGrace: Date.now() - cancelled < 500 + 3000 }).toEqual({
          code: 130,
          withinGrace: true,
        })
        expect(await client.run(2, 'echo after')).toMatchObject({ output: 'after\r\n', code: 0 })
      } finally {
        await bounded.stop()
      }
    }, 30_000)

    it('prints nothing but its own log lines when the shell exits with input it did not read', async () => {
      const exiting = await startServer({ READY_WAIT_MS: '1000' })
      try {
        const client = await connectReady(exiting.url)
        const run = client.start(1, 'stty raw -echo; printf started; sleep 1; exit 7')
        await run.waitFor('started')
        for (let index = 0; index < 8; index += 1) run.stdin(`${index}${'x'.repeat(3999)}`)
        expect((await run.done).code).toBe(7)
        expect(await client.run(2, 'echo after')).toMatchObject({ output: 'after\r\n', code: 0 })
        expect(
          exiting
            .logs()
            .split('\n')
            .filter((line) => line !== '' && !line.startsWith('docsterm-server')),
        ).toEqual([])
      } finally {
        await exiting.stop()
      }
    }, 30_000)

    it('delivers random input whole and in order to a program that reads it', async () => {
      const reading = await startServer({ ...fast, STDIN_BURST_BYTES: '65536' })
      try {
        const client = await connectReady(reading.url)
        const run = client.start(1, `stty raw -echo; printf ready; ${counter}`, {}, 60_000)
        await run.waitFor('ready')
        const typed: string[] = []
        for (const started = Date.now(); Date.now() - started < 3000; ) {
          const message = randomMixed(1000)
          typed.push(message)
          run.stdin(message)
          await sleep(5)
        }
        const all = typed.join('')
        expect((await run.done).output).toBe(`readyn=${Buffer.byteLength(all)} sha=${sha256(all)}\r\n`)
      } finally {
        await reading.stop()
      }
    }, 60_000)

    it('ends a program that reads 10 KB a second long before its grace runs out, because the interrupt discards 250 KB of waiting input', async () => {
      const grace = 20_000
      const slow = await startServer({ READY_WAIT_MS: '1000', CANCEL_GRACE_MS: String(grace) })
      try {
        const client = await connectReady(slow.url)
        const run = client.start(1, 'printf ready; while IFS= read -r l; do sleep 0.01; done', {}, 3 * grace)
        await run.waitFor('ready')
        const lines = Array.from({ length: 2500 }, (_, index) => `${String(index).padStart(4, '0')} ${'x'.repeat(94)}\r`)
        for (let at = 0; at < lines.length; at += 80) run.stdin(lines.slice(at, at + 80).join(''))
        await sleep(1000)
        const cancelled = Date.now()
        run.cancel()
        const result = await run.done
        const took = Date.now() - cancelled
        expect(
          { code: result.code, beforeTheGraceRanOut: took < grace, killedForeground: slow.logs().includes(' kill-foreground ') },
          `the command ended ${took} ms after the cancel`,
        ).toEqual({ code: 130, beforeTheGraceRanOut: true, killedForeground: false })
        expect(await client.run(2, 'echo after')).toMatchObject({ output: 'after\r\n', code: 0 })
      } finally {
        await slow.stop()
      }
    }, 5 * 20_000)

    it('writes its interrupt a second time halfway through the grace while the command still runs', async () => {
      const again = await startServer({ READY_WAIT_MS: '1000', CANCEL_GRACE_MS: '2000' })
      try {
        const client = await connectReady(again.url)
        const counting = `perl -e '$| = 1; $SIG{INT} = sub { print "int" . ++$n . " " }; print "ready "; sleep 1 while 1'`
        const run = client.start(1, counting, {}, 20_000)
        await run.waitFor('ready')
        run.cancel()
        const result = await run.done
        expect({
          code: result.code,
          interrupts: result.output.match(/int\d+/g),
          killedForeground: again.logs().includes(' kill-foreground '),
        }).toEqual({ code: 130, interrupts: ['int1', 'int2'], killedForeground: true })
      } finally {
        await again.stop()
      }
    }, 30_000)

    it('delivers every character around a Ctrl+C the reader types, in order, to a program that reads it as data', async () => {
      const typing = await startServer({ READY_WAIT_MS: '1000' })
      try {
        const client = await connectReady(typing.url)
        const run = client.start(1, `stty raw -echo; printf ready; sleep 1; ${counter}`, {}, 60_000)
        await run.waitFor('ready')
        const before = randomText(50_000)
        const after = randomText(50_000)
        for (let at = 0; at < before.length; at += 4096) run.stdin(before.slice(at, at + 4096))
        await sleep(500)
        run.stdin('\u0003')
        for (let at = 0; at < after.length; at += 4096) run.stdin(after.slice(at, at + 4096))
        const typed = `${before}\u0003${after}`
        const result = await run.done
        expect({ output: result.output, code: result.code }).toEqual({
          output: `readyn=${typed.length} sha=${sha256(typed)}\r\n`,
          code: 0,
        })
        expect(typing.logs()).not.toContain(' unread-input-dropped ')
      } finally {
        await typing.stop()
      }
    }, 60_000)

    it('answers another connection within 200 ms of a cancel that discards 160 000 waiting keystrokes', async () => {
      const flooded = await startServer({ MESSAGE_BURST: '1000000', MESSAGES_PER_SECOND: '1000000', CANCEL_GRACE_MS: '500' })
      try {
        const typist = await connectReady(flooded.url)
        const observer = await connectReady(flooded.url)
        const run = typist.start(1, 'stty raw -echo; printf ready; sleep 60', {}, 60_000)
        await run.waitFor('ready')
        for (let sent = 0; sent < 160_000; sent += 1) {
          run.stdin('a')
          if (sent % 10_000 === 9999) await sleep(10)
        }
        typist.send({ type: 'ping' })
        await typist.nextGeneral('pong', 30_000)
        run.cancel()
        const answered: number[] = []
        for (let sample = 0; sample < 3; sample += 1) {
          await sleep(sample === 0 ? 30 : 520)
          const pinged = Date.now()
          observer.send({ type: 'ping' })
          await observer.nextGeneral('pong', 60_000)
          answered.push(Date.now() - pinged)
        }
        const result = await run.done
        expect({ pongsAtOrAbove200ms: answered.filter((ms) => ms >= 200), code: result.code }).toEqual({
          pongsAtOrAbove200ms: [],
          code: 130,
        })
        expect(flooded.logs()).not.toContain(' unread-input-dropped ')
      } finally {
        await flooded.stop()
      }
    }, 60_000)

    it('keeps what the server holds flat while a reader keeps a long Ctrl+C-separated text held and types one key per hold cycle', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'docsterm-heap-'))
      const holding = await startServer(
        { READY_WAIT_MS: '1000', STDIN_BURST_BYTES: '1048576', CANCEL_GRACE_MS: '500' },
        ['--expose-gc', '--import', writeProbeHook(dir)],
      )
      try {
        const client = await connectReady(holding.url)
        const run = client.start(1, 'stty raw -echo; printf ready; sleep 60', {}, 60_000)
        await run.waitFor('ready')
        run.stdin('y'.repeat(30_000))
        await sleep(500)
        const before = await probeSample(holding)
        const piece = `${'a'.repeat(13)}\u0003`
        const text = piece.repeat(Math.floor(32_768 / piece.length))
        for (let index = 0; index < 8; index += 1) run.stdin(text)
        for (let index = 0; index < 100; index += 1) {
          run.stdin('x')
          await sleep(100)
        }
        const after = await probeSample(holding)
        run.cancel()
        const result = await run.done
        const grew = after.heap - before.heap
        expect(
          { grewByLessThan2MB: grew < 2 * 1024 * 1024, code: result.code, dropped: holding.logs().includes(' unread-input-dropped ') },
          `the heap and array buffers grew by ${grew} bytes`,
        ).toEqual({ grewByLessThan2MB: true, code: 130, dropped: false })
      } finally {
        await holding.stop()
        rmSync(dir, { recursive: true, force: true })
      }
    }, 60_000)

    it('keeps one waiting copy of the release line while a program forges boundary events and nothing reads the terminal', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'docsterm-forge-'))
      const forged = await startServer({ READY_WAIT_MS: '1000', CANCEL_GRACE_MS: '300' }, ['--import', writeProbeHook(dir)])
      const forge = `i=0; while [ $i -lt 20000 ]; do printf '%s%sX%s;%s;%s%s%s' "$__dt_a" "$__dt_n" 9 0 / "$__dt_n" "$__dt_b"; i=$((i+1)); done`
      try {
        const client = await connectReady(forged.url)
        const run = client.start(1, `stty raw -echo; printf started; ${forge}; printf looped; cat >/dev/null`, {}, 60_000)
        await run.waitFor('started')
        const from = await probeSample(forged)
        await client.until(() => (run.output().includes('looped') ? true : undefined), 'the forging loop to end', 60_000)
        let last = await probeSample(forged)
        for (let steady = 0; steady < 3; ) {
          await sleep(300)
          const next = await probeSample(forged)
          steady = next.taken === last.taken ? steady + 1 : 0
          last = next
        }
        const took = last.taken - from.taken
        run.cancel()
        const result = await run.done
        expect(
          { terminalTookSomething: took > 0, terminalTookLessThan100KB: took < 100_000, code: result.code },
          `the terminal took ${took} bytes between started and the end of the forging`,
        ).toEqual({ terminalTookSomething: true, terminalTookLessThan100KB: true, code: 130 })
      } finally {
        await forged.stop()
        rmSync(dir, { recursive: true, force: true })
      }
    }, 120_000)
  })

  it('pauses a background job that floods the terminal between commands until the next command', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'docsterm-slow-shell-'))
    const env = join(dir, 'env.sh')
    const shell = join(dir, 'sh')
    writeFileSync(env, 'stty() { case "$*" in *icrnl*) sleep 0.3 ;; esac; command stty "$@"; }\n')
    writeFileSync(shell, `#!/bin/sh\nENV=${env} exec /bin/sh "$@"\n`, { mode: 0o755 })
    const flooded = await startServer({
      LOCAL_SHELL: shell,
      READY_WAIT_MS: '1000',
      OUTPUT_LIMIT_BYTES: String(1024 * 1024 * 1024),
    })
    try {
      const client = await connectReady(flooded.url)
      expect(await client.run(1, 'yes docsterm-flood > /dev/tty &')).toMatchObject({ code: 0 })
      await poll(() => flooded.logs().includes(' paused-idle-output '), 'the idle output pause')
      expect((await client.run(2, 'kill $!; wait; echo two')).output.endsWith('two\r\n')).toBe(true)
      expect(await client.run(3, 'echo three')).toMatchObject({ output: 'three\r\n', code: 0 })
    } finally {
      await flooded.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  }, 30_000)

  it('reports exit N and continues in a fresh sandbox', async () => {
    const client = await connectReady(server.url)
    await client.run(1, 'export MARK=old; mkdir -p sub; cd sub')
    const result = await client.run(2, 'exit 3')
    expect(result.code).toBe(3)
    expect(result.prompt).toBe('sandbox:~$ ')
    expect(result.output.endsWith('docsterm-server: the shell exited with code 3; started a fresh sandbox\r\n')).toBe(true)
    expect(await client.run(3, 'echo "[$MARK]"; ls')).toMatchObject({
      output: '[]\r\n',
      code: 0,
      prompt: 'sandbox:~$ ',
    })
  })

  it('survives printing its own prompt and shell variables', async () => {
    const client = await connectReady(server.url)
    expect(await client.run(1, 'export KEEP=yes; cd /tmp')).toMatchObject({ code: 0, prompt: 'sandbox:/tmp$ ' })
    const listed = await client.run(2, 'set | grep -a -E "^(PS1|__dt_[a-z]+)="')
    expect(listed).toMatchObject({ code: 0, prompt: 'sandbox:/tmp$ ' })
    expect(listed.output).toContain('PS1=')
    expect(await client.run(3, 'echo "$PS1"; echo visible-after; sleep 0.3; echo end')).toMatchObject({
      output: '${__dt_a}${__dt_n}P$?${__dt_n}${__dt_b}\r\nvisible-after\r\nend\r\n',
      code: 0,
    })
    const dumped = await client.run(
      4,
      'set; env; declare -p 2>/dev/null; declare -f 2>/dev/null; typeset 2>/dev/null; echo tail-ok',
    )
    expect(dumped.code).toBe(0)
    expect(dumped.output.endsWith('tail-ok\r\n')).toBe(true)
    expect(await client.run(5, 'echo "$KEEP" "$PWD"')).toMatchObject({
      output: 'yes /tmp\r\n',
      code: 0,
      prompt: 'sandbox:/tmp$ ',
    })
  })

  it('writes its notices in the language of the run', async () => {
    const client = await connectReady(server.url)
    expect(await client.run(1, 'echo \u0007', { locale: 'ru' })).toMatchObject({
      output: 'docsterm-server: команда содержит управляющие символы\r\n',
      code: 2,
    })
    expect(await client.run(2, 'echo \u0007', { locale: 'de' })).toMatchObject({
      output: 'docsterm-server: the command contains control characters\r\n',
      code: 2,
    })
    const run = client.start(3, SLEEPER)
    await run.waitFor('started')
    expect(await client.run(4, 'echo busy', { locale: 'ru-RU' })).toMatchObject({
      output: 'docsterm-server: другая команда ещё выполняется\r\n',
      code: 1,
    })
    run.cancel()
    expect((await run.done).code).toBe(130)
    const exited = await client.run(5, 'exit 4', { locale: 'ru' })
    expect(exited.code).toBe(4)
    expect(exited.output.endsWith('docsterm-server: оболочка завершилась с кодом 4; запущена новая песочница\r\n')).toBe(
      true,
    )
  })

  it('ignores malformed, unknown and oversized frames and rejects control characters', async () => {
    const client = await connectReady(server.url)
    client.socket.send('not json')
    client.socket.send('{"type":')
    client.socket.send('[1,2,3]')
    client.socket.send('"run"')
    client.socket.send(new Uint8Array([1, 2, 3]))
    client.send({ type: 'bogus', id: 9 })
    client.send({ type: 'run', id: 'x', command: 'echo bad' })
    client.send({ type: 'run', id: 1.5, command: 'echo bad' })
    client.send({ type: 'resize', columns: 0, rows: 99999 })
    client.send({ type: 'stdin', id: 4, data: 42 })
    client.send({ type: 'run', id: 99, command: `echo ${'x'.repeat(70_000)}` })
    expect(await client.run(5, 'echo \u0007')).toMatchObject({
      output: 'docsterm-server: the command contains control characters\r\n',
      code: 2,
    })
    expect(await client.run(6, 'echo ok')).toMatchObject({ output: 'ok\r\n', code: 0 })
    expect(client.stray).toEqual([])
    expect(client.general).toEqual([])
  })

  it('rejects cross-site origins and accepts loopback origins by default', async () => {
    expect(await upgrade(server.port, '/', { Origin: 'https://evil.example' })).toBe(403)
    expect(await upgrade(server.port, '/', { Origin: 'http://localhost:5173' })).toBe(101)
    expect(await upgrade(server.port, '/', {})).toBe(101)
  })
})

describe('websocket reference server: limits', () => {
  let server: TestServer

  beforeAll(async () => {
    server = await startServer({
      COMMAND_TIMEOUT_MS: '1000',
      OUTPUT_LIMIT_BYTES: '4096',
      CANCEL_GRACE_MS: '300',
      IDLE_TIMEOUT_MS: '1000',
      STDIN_BURST_BYTES: '1024',
      STDIN_BYTES_PER_SECOND: '1024',
    })
  })

  afterAll(async () => {
    await server?.stop()
  })

  it('times an unattended command out with 124 and a notice', async () => {
    const client = await connectReady(server.url)
    const started = Date.now()
    const result = await client.run(1, 'echo started; sleep 30')
    const elapsed = Date.now() - started
    expect(result.code).toBe(124)
    expect(elapsed).toBeGreaterThanOrEqual(1000)
    expect(elapsed).toBeLessThan(6000)
    expect(result.output.startsWith('started\r\ndocsterm-server: command timed out after 1 s without input\r\n')).toBe(
      true,
    )
  }, 20_000)

  it('measures the timeout from the last keystroke of the reader', async () => {
    const client = await connectReady(server.url)
    const run = client.start(1, 'for i in 1 2 3 4 5 6; do read k; s="$s$k"; done; echo "got $s"')
    for (const key of ['a\r', 'b\r', 'c\r', 'd\r', 'e\r', 'f\r']) {
      await new Promise((resolve) => setTimeout(resolve, 250))
      run.stdin(key)
    }
    const result = await run.done
    expect(result.code).toBe(0)
    expect(result.output).not.toContain('timed out')
    expect(result.output.endsWith('got abcdef\r\n')).toBe(true)
  }, 20_000)

  it('caps output per command with a notice and discards the rest', async () => {
    const client = await connectReady(server.url)
    const result = await client.run(1, "yes | tr -d '\\n'")
    const notice = 'docsterm-server: output limit of 4 KB reached; the rest is discarded\r\n'
    expect(result.output).toBe(`${'y'.repeat(4096)}\r\n${notice}`)
    expect(result.code).toBe(130)
    expect(await client.run(2, 'echo next')).toMatchObject({ output: 'next\r\n', code: 0 })
  })

  it('counts the output limit in JSON-encoded bytes', async () => {
    const client = await connectReady(server.url)
    const notice = 'docsterm-server: output limit of 4 KB reached; the rest is discarded\r\n'
    const zeros = await client.run(1, 'cat /dev/zero')
    expect(zeros.output).toBe(`${'\u0000'.repeat(682)}\r\n${notice}`)
    expect(await client.run(2, 'echo next')).toMatchObject({ output: 'next\r\n', code: 0 })
  })

  it('drops stdin above the byte rate without restarting the timeout', async () => {
    const client = await connectReady(server.url)
    const run = client.start(
      1,
      'stty -icanon -echo min 1 time 0; printf ready; n=$(dd bs=1 count=1800 2>/dev/null | wc -c); stty icanon echo; echo " got=$n"',
    )
    await run.waitFor('ready')
    for (let index = 0; index < 3; index += 1) run.stdin('a'.repeat(600))
    const result = await run.done
    expect(result.code).toBe(124)
    expect(result.output).not.toContain('got=1800')
    expect(await client.run(2, 'echo ok')).toMatchObject({ output: 'ok\r\n', code: 0 })
  }, 20_000)

  it('writes the timeout and output limit notices in Russian for a Russian run', async () => {
    const client = await connectReady(server.url)
    const capped = await client.run(1, 'yes', { locale: 'ru' })
    expect(capped.output.endsWith('docsterm-server: достигнут лимит вывода 4 КБ; остальное отброшено\r\n')).toBe(true)
    const timed = await client.run(2, 'echo started; sleep 30', { locale: 'ru' })
    expect(timed.code).toBe(124)
    expect(timed.output.startsWith('started\r\ndocsterm-server: команда остановлена: 1 с без ввода\r\n')).toBe(true)
  })

  it('kills a foreground job that ignores SIGINT after the grace period', async () => {
    const client = await connectReady(server.url)
    const run = client.start(1, "(trap '' INT; echo started; sleep 30)")
    await run.waitFor('started')
    const sent = Date.now()
    run.cancel()
    expect((await run.done).code).toBe(130)
    expect(Date.now() - sent).toBeLessThan(5000)
    expect(await client.run(2, 'echo alive')).toMatchObject({ output: 'alive\r\n', code: 0 })
  })

  it('closes an idle connection', async () => {
    const client = await connectReady(server.url)
    expect(await client.closed).toEqual({ code: 1000, reason: 'idle limit reached' })
  })
})

describe('websocket reference server: flow control and abuse limits', () => {
  it('stops reading the sandbox and closes the connection when the client stops reading', async () => {
    const flow = await startServer({ STALL_TIMEOUT_MS: '1000', OUTPUT_LIMIT_BYTES: String(64 * 1024 * 1024) })
    const socket = await upgradeSocket(flow.port)
    try {
      socket.pause()
      socket.write(maskedTextFrame(JSON.stringify({ type: 'run', id: 1, command: 'yes' })))
      await poll(() => flow.logs().includes(' stalled-close '), 'the stalled connection to be closed')
    } finally {
      socket.destroy()
      await flow.stop()
    }
  }, 20_000)

  it('closes a connection that floods ping frames and reads none of the answers', async () => {
    const cap = 64 * 1024 * 1024
    const pings = Buffer.concat(Array.from({ length: 512 }, () => maskedPingFrame(125)))
    const flooded = await startServer({ READY_WAIT_MS: '1000' })
    const socket = await upgradeSocket(flooded.port)
    socket.on('error', () => undefined)
    try {
      await new Promise<void>((resolve) => {
        let seen = ''
        const read = (data: Buffer): void => {
          seen += data.toString('latin1')
          if (!seen.includes('"type":"ready"')) return
          socket.off('data', read)
          socket.pause()
          resolve()
        }
        socket.on('data', read)
      })
      const sent = await new Promise<number>((resolve) => {
        let bytes = 0
        socket.once('close', () => resolve(bytes))
        const pump = (): void => {
          while (!socket.destroyed && bytes < cap) {
            bytes += pings.length
            if (!socket.write(pings)) {
              socket.once('drain', pump)
              return
            }
          }
          if (!socket.destroyed) resolve(bytes)
        }
        pump()
      })
      expect(sent).toBeLessThan(cap)
      await poll(() => flooded.logs().includes(' close conn=1 code=1006\n'), 'the flooding connection to be closed')
      const client = await connectReady(flooded.url)
      expect(await client.run(1, 'echo ok')).toMatchObject({ output: 'ok\r\n', code: 0 })
    } finally {
      socket.destroy()
      await flooded.stop()
    }
  }, 60_000)

  it('limits the connection rate per client address', async () => {
    const rated = await startServer({ CONNECTS_PER_MINUTE_PER_IP: '3' })
    try {
      for (let index = 0; index < 3; index += 1) expect(await upgrade(rated.port, '/', {})).toBe(101)
      expect(await upgrade(rated.port, '/', {})).toBe(429)
    } finally {
      await rated.stop()
    }
  })

  it('ends a session after MAX_SESSION_MS with a notice', async () => {
    const short = await startServer({ MAX_SESSION_MS: '1500', READY_WAIT_MS: '1000' })
    try {
      const client = await connectReady(short.url)
      const run = client.start(1, SLEEPER)
      await run.waitFor('started')
      expect(await client.closed).toEqual({ code: 1000, reason: 'session limit reached' })
      expect(run.output()).toBe('started\r\ndocsterm-server: session time limit of 1.5 s reached\r\n')
    } finally {
      await short.stop()
    }
  })

  it('drops messages above the per-connection rate', async () => {
    const rated = await startServer({ MESSAGE_BURST: '20', MESSAGES_PER_SECOND: '5', READY_WAIT_MS: '1000' })
    try {
      const client = await connectReady(rated.url)
      for (let columns = 31; columns <= 55; columns += 1) client.send({ type: 'resize', columns, rows: 10 })
      await poll(() => rated.logs().includes(' messages-dropped '), 'the rate limit to drop messages')
      await new Promise((resolve) => setTimeout(resolve, 500))
      expect(await client.run(1, 'stty size')).toMatchObject({ output: '10 50\r\n', code: 0 })
    } finally {
      await rated.stop()
    }
  })

  it('never lets a Ctrl+C among the late keys of a command break out of the boundary code', async () => {
    const fast = await startServer({ MESSAGE_BURST: '100000', MESSAGES_PER_SECOND: '100000', READY_WAIT_MS: '1000' })
    try {
      const client = await connectReady(fast.url)
      const setup = 'export KEEP=1; echo keep > notes.txt; stty() { [ "$1" = -echo ] && sleep 0.3; command stty "$@"; }'
      expect(await client.run(99, setup)).toMatchObject({ output: '', code: 0 })
      const outputs: string[] = []
      for (let round = 0; round < 3; round += 1) {
        const run = client.start(round * 2 + 1, 'true')
        let finished = false
        void run.done.then(() => {
          finished = true
        })
        await new Promise((resolve) => setTimeout(resolve, 100))
        for (let sent = 0; !finished && sent < 300; sent += 1) {
          run.stdin('\u0003')
          run.stdin(`touch STRAY${round}_${sent}\r`)
          await new Promise((resolve) => setTimeout(resolve, 1))
        }
        await run.done
        await new Promise((resolve) => setTimeout(resolve, 300))
        outputs.push((await client.run(round * 2 + 2, 'echo ok')).output)
      }
      expect(outputs).toEqual(['ok\r\n', 'ok\r\n', 'ok\r\n'])
      expect(await client.run(100, 'ls; echo "KEEP=$KEEP"')).toMatchObject({ output: 'notes.txt\r\nKEEP=1\r\n', code: 0 })
      expect(fast.logs()).not.toContain(' sandbox-restart ')
    } finally {
      await fast.stop()
    }
  }, 60_000)

  it('tells the reader when a stdin message is longer than MAX_STDIN_LENGTH', async () => {
    const capped = await startServer({ MAX_STDIN_LENGTH: '1000', READY_WAIT_MS: '1000' })
    try {
      const client = await connectReady(capped.url)
      const run = client.start(1, 'stty -echo; printf ready; sleep 1; echo end')
      await run.waitFor('ready')
      run.stdin('x'.repeat(1500))
      expect(await run.done).toMatchObject({
        output: 'ready\r\ndocsterm-server: too much input at once; some of it was dropped\r\nend\r\n',
        code: 0,
      })
    } finally {
      await capped.stop()
    }
  })

  it('tells a queued command, once it starts, that some of its input went over MAX_STDIN_LENGTH', async () => {
    const capped = await startServer({ MAX_STDIN_LENGTH: '1000', READY_WAIT_MS: '1000' })
    try {
      const client = await connectReady(capped.url)
      const outputs: string[] = []
      for (const [round, pieces] of [[600, 600], [1500]].entries()) {
        const sleeper = client.start(round * 2 + 1, SLEEPER)
        await sleeper.waitFor('started')
        sleeper.cancel()
        const next = client.start(round * 2 + 2, 'echo two')
        for (const length of pieces) next.stdin('x'.repeat(length))
        await sleeper.done
        outputs.push((await next.done).output)
      }
      const dropped = 'docsterm-server: too much input at once; some of it was dropped\r\n'
      expect(outputs).toEqual([`${dropped}two\r\n`, `${dropped}two\r\n`])
    } finally {
      await capped.stop()
    }
  }, 20_000)

  it('recovers on its own when a program in the shell takes the line that ends the discard', async () => {
    const strict = await startServer({ COMMAND_TIMEOUT_MS: '2000', CANCEL_GRACE_MS: '300', READY_WAIT_MS: '1000' })
    try {
      const client = await connectReady(strict.url)
      const setup = 'echo keep > notes.txt; stty() { command stty "$@"; case "$*" in *-icanon*) head -n 1 >/dev/null ;; esac; }'
      expect(await client.run(1, setup)).toMatchObject({ output: '', code: 0 })
      expect(await client.run(2, 'echo hi')).toMatchObject({ output: 'hi\r\n', code: 0 })
      expect(await client.run(3, 'cat notes.txt')).toMatchObject({ output: 'keep\r\n', code: 0 })
      expect(strict.logs()).not.toContain(' sandbox-restart ')
    } finally {
      await strict.stop()
    }
  }, 40_000)

  it('replaces a sandbox whose boundary never ends, with a notice on the next command', async () => {
    const strict = await startServer({ COMMAND_TIMEOUT_MS: '2000', CANCEL_GRACE_MS: '300', READY_WAIT_MS: '1000' })
    try {
      const client = await connectReady(strict.url)
      const setup = 'stty() { command stty "$@"; case "$*" in *-icanon*) while :; do head -n 1 >/dev/null; done ;; esac; }'
      expect(await client.run(1, setup)).toMatchObject({ output: '', code: 0 })
      const started = Date.now()
      await new Promise((resolve) => setTimeout(resolve, 9000))
      expect(await client.run(2, 'echo hi')).toMatchObject({
        output: 'docsterm-server: the shell lost its command boundary; started a fresh sandbox\r\nhi\r\n',
        code: 0,
      })
      expect(Date.now() - started).toBeLessThan(15_000)
    } finally {
      await strict.stop()
    }
  }, 40_000)

  it('answers the waiting command and closes when the fresh sandbox loses its first boundary too', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'docsterm-slow-shell-'))
    const env = join(dir, 'env.sh')
    const shell = join(dir, 'sh')
    writeFileSync(env, 'stty() { sleep 1.2; command stty "$@"; }\n')
    writeFileSync(shell, `#!/bin/sh\nENV=${env} exec /bin/sh "$@"\n`, { mode: 0o755 })
    const slow = await startServer({ LOCAL_SHELL: shell, BOUNDARY_TIMEOUT_MS: '2000', READY_WAIT_MS: '1000' })
    try {
      const client = await connect(slow.url)
      await client.ready()
      const first = client.start(1, 'echo first', {}, 40_000)
      expect(await first.done).toMatchObject({
        output: 'docsterm-server: the sandbox could not be restarted\r\n',
        code: 125,
      })
      expect(await client.closed).toEqual({ code: 1011, reason: 'sandbox unavailable' })
    } finally {
      await slow.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  }, 60_000)

  it('gives up a prompt marker that comes later than a BOUNDARY_TIMEOUT_MS of 1500', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'docsterm-slow-shell-'))
    const env = join(dir, 'env.sh')
    const shell = join(dir, 'sh')
    writeFileSync(env, 'stty() { sleep 0.8; command stty "$@"; }\n')
    writeFileSync(shell, `#!/bin/sh\nENV=${env} exec /bin/sh "$@"\n`, { mode: 0o755 })
    const slow = await startServer({ LOCAL_SHELL: shell, BOUNDARY_TIMEOUT_MS: '1500', READY_WAIT_MS: '1000' })
    try {
      const client = await connect(slow.url)
      await client.ready()
      const first = client.start(1, 'echo first', {}, 40_000)
      expect(await first.done).toMatchObject({
        output: 'docsterm-server: the sandbox could not be restarted\r\n',
        code: 125,
      })
      expect(await client.closed).toEqual({ code: 1011, reason: 'sandbox unavailable' })
    } finally {
      await slow.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  }, 60_000)

  it('answers the waiting command when the sandbox that replaces a lost one cannot start', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'docsterm-slow-shell-'))
    const env = join(dir, 'env.sh')
    const marker = join(dir, 'started')
    const shell = join(dir, 'sh')
    writeFileSync(env, 'stty() { sleep 0.8; command stty "$@"; }\n')
    writeFileSync(shell, `#!/bin/sh\n[ -e '${marker}' ] && exit 1\n: > '${marker}'\nENV=${env} exec /bin/sh "$@"\n`, {
      mode: 0o755,
    })
    const slow = await startServer({ LOCAL_SHELL: shell, BOUNDARY_TIMEOUT_MS: '1500', READY_WAIT_MS: '1000' })
    try {
      const client = await connect(slow.url)
      await client.ready()
      const first = client.start(1, 'echo first', {}, 40_000)
      expect(await first.done).toMatchObject({
        output: 'docsterm-server: the sandbox could not be restarted\r\n',
        code: 125,
      })
      expect(await client.closed).toEqual({ code: 1011, reason: 'sandbox unavailable' })
    } finally {
      await slow.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  }, 60_000)

  it('gives the cancelled command 130 and the queued one 125 when the sandbox that replaces an exited one cannot start', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'docsterm-once-shell-'))
    const marker = join(dir, 'started')
    const shell = join(dir, 'sh')
    writeFileSync(shell, `#!/bin/sh\n[ -e '${marker}' ] && exit 1\n: > '${marker}'\nexec /bin/sh "$@"\n`, { mode: 0o755 })
    const once = await startServer({ LOCAL_SHELL: shell, READY_WAIT_MS: '1000', CANCEL_GRACE_MS: '6000' })
    try {
      const client = await connectReady(once.url)
      const first = client.start(1, "(trap '' INT; printf started; sleep 1); exit 3")
      await first.waitFor('started')
      first.cancel()
      const second = client.start(2, 'echo second')
      const notice = 'docsterm-server: the sandbox could not be restarted\r\n'
      const cancelled = await first.done
      expect([`started^Cexit\r\n${notice}`, `started^C\r\n${notice}`]).toContain(cancelled.output)
      expect(cancelled.code).toBe(130)
      expect(await second.done).toMatchObject({
        output: 'docsterm-server: the sandbox could not be restarted\r\n',
        code: 125,
      })
      expect(await client.closed).toEqual({ code: 1011, reason: 'sandbox unavailable' })
    } finally {
      await once.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  }, 30_000)

  it('answers the queued command when the shell exits while the server waits for its prompt marker', async () => {
    const exiting = await startServer({ READY_WAIT_MS: '1000', CANCEL_GRACE_MS: '6000' })
    try {
      const client = await connectReady(exiting.url)
      const setup = 'stty() { if [ -e armed ]; then case "$*" in *-icanon*) exit 9;; esac; fi; command stty "$@"; }'
      expect(await client.run(1, setup)).toMatchObject({ output: '', code: 0 })
      const second = client.start(2, ": > armed; (trap '' INT; printf started; sleep 1)")
      await second.waitFor('started')
      second.cancel()
      const third = client.start(3, 'echo third')
      expect(await second.done).toMatchObject({ output: 'started^C', code: 130 })
      expect(await third.done).toMatchObject({
        output: 'docsterm-server: the sandbox ended before the command could start\r\n',
        code: 125,
      })
      expect(await client.closed).toEqual({ code: 1011, reason: 'sandbox ended' })
    } finally {
      await exiting.stop()
    }
  }, 30_000)

  it('writes the release line again before a BOUNDARY_TIMEOUT_MS of 1000 runs out', async () => {
    const strict = await startServer({ BOUNDARY_TIMEOUT_MS: '1000', READY_WAIT_MS: '1000' })
    try {
      const client = await connectReady(strict.url)
      const setup = 'stty() { command stty "$@"; case "$*" in *-icanon*) head -n 1 >/dev/null ;; esac; }'
      expect(await client.run(1, setup)).toMatchObject({ output: '', code: 0 })
      expect(await client.run(2, 'echo two')).toMatchObject({ output: 'two\r\n', code: 0 })
      expect(await client.run(3, 'echo three')).toMatchObject({ output: 'three\r\n', code: 0 })
    } finally {
      await strict.stop()
    }
  }, 30_000)

  it('gives the notice for rate-limited input to the queued command it was meant for', async () => {
    const rated = await startServer({ MESSAGE_BURST: '12', MESSAGES_PER_SECOND: '1', READY_WAIT_MS: '1000', CANCEL_GRACE_MS: '6000' })
    try {
      const client = await connectReady(rated.url)
      const first = client.start(1, "(trap '' INT; printf started; sleep 1.5)", {}, 20_000)
      await first.waitFor('started')
      first.cancel()
      const second = client.start(2, 'stty -echo; cat', {}, 20_000)
      for (let index = 0; index < 20; index += 1) second.stdin(`line${index}\r`)
      const cancelled = await first.done
      await new Promise((resolve) => setTimeout(resolve, 2500))
      second.stdin('\u0004')
      const lines = Array.from({ length: 9 }, (_, index) => `line${index}\r\n`).join('')
      expect({ first: cancelled.output, second: (await second.done).output }).toEqual({
        first: 'started^C',
        second: `docsterm-server: too much input at once; some of it was dropped\r\n${lines}`,
      })
    } finally {
      await rated.stop()
    }
  }, 30_000)

  it('reads the id of a dropped message only from the start of its raw text', async () => {
    const rated = await startServer({ MESSAGE_BURST: '4', MESSAGES_PER_SECOND: '2', READY_WAIT_MS: '1000' })
    const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
    const padding = ' '.repeat(65_000)
    try {
      const client = await connectReady(rated.url)
      const outputs: string[] = []
      for (const [id, frame] of [
        [1, `{"type":"pad","pad":"${padding}","id":1}`],
        [2, `{"type":"pad","id":2,"pad":"${padding}"}`],
      ] as const) {
        const run = client.start(id, 'stty -echo; cat', {}, 20_000)
        await sleep(2000)
        for (let index = 0; index < 10; index += 1) client.socket.send(frame)
        await sleep(1000)
        run.stdin('\u0004')
        outputs.push((await run.done).output)
      }
      expect(outputs).toEqual(['', 'docsterm-server: too much input at once; some of it was dropped\r\n'])
    } finally {
      await rated.stop()
    }
  }, 30_000)

  it('charges a message dropped by the message limit to the command its id names', async () => {
    const rated = await startServer({ MESSAGE_BURST: '12', MESSAGES_PER_SECOND: '1', READY_WAIT_MS: '1000' })
    try {
      const client = await connectReady(rated.url)
      const first = client.start(1, "(trap '' INT; stty -echo; echo started; cat)", {}, 20_000)
      await first.waitFor('started')
      first.cancel()
      const second = client.start(2, 'stty -echo; cat', {}, 20_000)
      for (let index = 0; index < 20; index += 1) first.stdin(`one${index}\r`)
      const cancelled = await first.done
      await new Promise((resolve) => setTimeout(resolve, 2500))
      second.stdin('\u0004')
      const notice = 'docsterm-server: too much input at once; some of it was dropped'
      expect({ notices: cancelled.output.split(notice).length - 1, second: (await second.done).output }).toEqual({
        notices: 1,
        second: '',
      })
    } finally {
      await rated.stop()
    }
  }, 30_000)

  it('tells the reader once when input to a running command is dropped by a limit', async () => {
    const rated = await startServer({ MESSAGE_BURST: '20', MESSAGES_PER_SECOND: '5', READY_WAIT_MS: '1000' })
    try {
      const client = await connectReady(rated.url)
      const run = client.start(1, 'stty -echo; printf ready; sleep 1; echo end')
      await run.waitFor('ready')
      for (let index = 0; index < 40; index += 1) run.stdin('x')
      expect(await run.done).toMatchObject({
        output: 'ready\r\ndocsterm-server: too much input at once; some of it was dropped\r\nend\r\n',
        code: 0,
      })
    } finally {
      await rated.stop()
    }
  })
})

describe.skipIf(!existsSync('/bin/dash'))('websocket reference server: lines dash aborts', () => {
  let server: TestServer

  beforeAll(async () => {
    server = await startServer({
      LOCAL_SHELL: '/bin/dash',
      READY_WAIT_MS: '1000',
      MESSAGE_BURST: '100000',
      MESSAGES_PER_SECOND: '100000',
    })
  })

  afterAll(async () => {
    await server?.stop()
  })

  it('reports the status of the aborted line, not of what ran at the prompt after it', async () => {
    const client = await connectReady(server.url)
    const run = client.start(1, 'readonly X=1; sleep 0.4; X=2')
    await new Promise((resolve) => setTimeout(resolve, 250))
    run.stdin('true\r')
    expect(await run.done).toMatchObject({ code: 2 })
    expect(await client.run(2, 'echo ok')).toMatchObject({ output: 'ok\r\n', code: 0 })
  }, 20_000)

  it('never runs the keys typed after a Ctrl+C that ended the command', async () => {
    const client = await connectReady(server.url)
    const codes: number[] = []
    for (let round = 0; round < 5; round += 1) {
      const run = client.start(round + 1, 'sleep 3')
      let finished = false
      void run.done.then(() => {
        finished = true
      })
      await new Promise((resolve) => setTimeout(resolve, 300))
      run.stdin('\u0003')
      for (let sent = 0; !finished && sent < 300; sent += 1) {
        run.stdin(`touch STRAY${round}_${sent}\r`)
        await new Promise((resolve) => setTimeout(resolve, 1))
      }
      codes.push((await run.done).code)
    }
    expect(codes).toEqual([130, 130, 130, 130, 130])
    expect(await client.run(10, 'ls; echo ok')).toMatchObject({ output: 'ok\r\n', code: 0 })
  }, 30_000)

  it('never runs keys typed ahead of a command that the shell rejects as a syntax error', async () => {
    const client = await connectReady(server.url)
    const codes: number[] = []
    for (let round = 0; round < 5; round += 1) {
      const run = client.start(round + 1, 'echo (')
      run.stdin(`touch SYN${round}\r`)
      codes.push((await run.done).code)
    }
    expect(codes).toEqual([2, 2, 2, 2, 2])
    expect(await client.run(10, 'ls; echo ok')).toMatchObject({ output: 'ok\r\n', code: 0 })
  }, 30_000)

  it('drops a paste over MAX_STDIN_LENGTH that arrives within the hold after a Ctrl+C that ends the program', async () => {
    const client = await connectReady(server.url)
    const block = (part: string) => {
      let text = ''
      for (let index = 0; text.length < 19_990; index += 1) text += `:>Q${part}${String(index).padStart(5, '0')}\r`
      return text
    }
    const dying = "perl -e '$SIG{INT}=sub{select(undef,undef,undef,0.05); $SIG{INT}=\"DEFAULT\"; kill \"INT\", $$}; sleep 5'"
    const run = client.start(1, dying, {}, 20_000)
    await new Promise((resolve) => setTimeout(resolve, 400))
    run.stdin('\u0003')
    run.stdin(block('a'))
    run.stdin(block('b'))
    expect((await run.done).code).toBe(130)
    expect(await client.run(2, 'ls | wc -l | tr -d " "')).toMatchObject({ output: '0\r\n', code: 0 })
  }, 30_000)

  it('starts holding typed-ahead keys right before the command is parsed, however slow the line is before it', async () => {
    const client = await connectReady(server.url)
    expect(await client.run(1, 'stty() { sleep 0.3; command stty "$@"; }')).toMatchObject({ output: '', code: 0 })
    const run = client.start(2, 'echo (', {}, 20_000)
    run.stdin('touch LATE\r')
    expect((await run.done).code).toBe(2)
    expect(await client.run(3, 'ls; echo ok')).toMatchObject({ output: 'ok\r\n', code: 0 })
  }, 30_000)
})

describe('websocket reference server: slow sandbox start', () => {
  let server: TestServer

  beforeAll(async () => {
    server = await startServer({ LOCAL_START_DELAY_MS: '1200', READY_WAIT_MS: '100' })
  })

  afterAll(async () => {
    await server?.stop()
  })

  it('sends ready before the sandbox is up and holds an early run until the shell is ready', async () => {
    const client = await connect(server.url)
    const run = client.start(1, 'echo hi')
    expect(await client.ready()).toEqual({ type: 'ready', protocol: 2, features: ['pty', 'resize', 'prompt', 'ping'] })
    expect(await run.done).toMatchObject({ output: 'hi\r\n', code: 0, prompt: 'sandbox:~$ ' })
    expect(client.arrivals).toEqual(['ready', 'output 1', 'exit 1'])
  })

  it('answers a waiting run and closes with 1011 when the sandbox cannot start', async () => {
    const broken = await startServer({ LOCAL_SHELL: '/nonexistent/sh', LOCAL_START_DELAY_MS: '1000', READY_WAIT_MS: '50' })
    try {
      const client = await connect(broken.url)
      const run = client.start(1, 'echo never')
      expect(await client.ready()).toEqual({ type: 'ready', protocol: 2, features: ['pty', 'resize', 'prompt', 'ping'] })
      expect(await run.done).toEqual({
        output: 'docsterm-server: the sandbox could not be started\r\n',
        chunks: ['docsterm-server: the sandbox could not be started\r\n'],
        code: 125,
        prompt: undefined,
      })
      expect(await client.closed).toEqual({ code: 1011, reason: 'sandbox unavailable' })
      expect(client.arrivals).toEqual(['ready', 'output 1', 'exit 1'])
    } finally {
      await broken.stop()
    }
  })
})

describe('websocket reference server: token and origin allowlist', () => {
  const token = 'test-token-0123456789'
  let server: TestServer

  beforeAll(async () => {
    server = await startServer({ TOKEN: token, ALLOWED_ORIGINS: 'https://docs.example.com' })
  })

  afterAll(async () => {
    await server?.stop()
  })

  it('checks origins against ALLOWED_ORIGINS and the query token', async () => {
    const path = `/?token=${token}`
    expect(await upgrade(server.port, path, { Origin: 'https://docs.example.com' })).toBe(101)
    expect(await upgrade(server.port, path, { Origin: 'http://localhost:5173' })).toBe(403)
    expect(await upgrade(server.port, '/?token=wrong', {})).toBe(401)
    const client = await connect(`${server.url}/?token=${token}`)
    expect((await client.ready()).type).toBe('ready')
  })

  it('counts wrong query tokens against CONNECTS_PER_MINUTE_PER_IP', async () => {
    const rated = await startServer({ TOKEN: token, CONNECTS_PER_MINUTE_PER_IP: '3' })
    try {
      const statuses: number[] = []
      for (let index = 0; index < 5; index += 1) statuses.push(await upgrade(rated.port, `/?token=guess${index}`, {}))
      statuses.push(await upgrade(rated.port, `/?token=${token}`, {}))
      expect(statuses).toEqual([401, 401, 401, 429, 429, 429])
    } finally {
      await rated.stop()
    }
  })

  it('accepts the token as the first message and refuses anything else', async () => {
    const good = await connect(server.url)
    good.send({ type: 'auth', token })
    expect((await good.ready()).type).toBe('ready')
    const wrong = await connect(server.url)
    wrong.send({ type: 'auth', token: 'nope' })
    expect(await wrong.closed).toEqual({ code: 1008, reason: 'unauthorized' })
    const early = await connect(server.url)
    early.send({ type: 'ping' })
    expect(await early.closed).toEqual({ code: 1008, reason: 'unauthorized' })
  })
})

describe('websocket reference server: connection limits and startup', () => {
  let server: TestServer

  beforeAll(async () => {
    server = await startServer({ MAX_CONNECTIONS_PER_IP: '2' })
  })

  afterAll(async () => {
    await server?.stop()
  })

  it('limits connections per IP', async () => {
    await connectReady(server.url)
    await connectReady(server.url)
    expect(await upgrade(server.port, '/', {})).toBe(429)
  })

  it('refuses the local sandbox outside NODE_ENV=test', async () => {
    const child = spawn(process.execPath, [serverPath], {
      env: baseEnv({ NODE_ENV: 'production' }),
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stderr = ''
    child.stderr?.on('data', (data: Buffer) => {
      stderr += data.toString()
    })
    expect(await exited(child)).toBe(1)
    expect(stderr).toContain('only allowed with NODE_ENV=test')
  })

  it('shuts a local test server down when the process that started it dies', async () => {
    const launcher = spawn(
      process.execPath,
      [
        '-e',
        `const child = require('node:child_process').spawn(process.execPath, [${JSON.stringify(serverPath)}], { env: process.env, stdio: ['ignore', 'pipe', 'ignore'], detached: true }); child.stdout.once('data', () => { console.log(child.pid); process.exit(0) })`,
      ],
      { env: baseEnv({}), stdio: ['ignore', 'pipe', 'ignore'] },
    )
    let printed = ''
    launcher.stdout?.on('data', (data: Buffer) => {
      printed += data.toString()
    })
    await exited(launcher)
    const pid = Number(printed.trim())
    try {
      expect(pid).toBeGreaterThan(0)
      await poll(() => !isRunning(pid), 'the orphaned server to exit')
    } finally {
      if (pid > 0 && isRunning(pid)) process.kill(pid, 'SIGKILL')
      if (pid > 0) removeSandboxDirsOf(pid)
    }
  })

  it.each(['SIGTERM', 'SIGHUP'] as const)('removes its sandboxes and exits with 0 on %s', async (signal) => {
    const signalled = await startServer()
    try {
      const client = await connectReady(signalled.url)
      const shellPid = Number((await client.run(1, 'echo $$')).output.trim())
      expect(sandboxDirsOf(signalled.pid)).toHaveLength(1)
      expect(await signalled.signal(signal)).toBe(0)
      expect(sandboxDirsOf(signalled.pid)).toEqual([])
      await poll(() => !isRunning(shellPid), 'the shell to exit')
    } finally {
      removeSandboxDirsOf(signalled.pid)
    }
  })

  it('removes its sandboxes and exits with 1 on an uncaught error', async () => {
    const crashOnSignal = "data:text/javascript,process.on('SIGUSR2',()=>{throw new Error('injected crash')})"
    const crashing = await startServer({}, ['--import', crashOnSignal])
    try {
      const client = await connectReady(crashing.url)
      const shellPid = Number((await client.run(1, 'echo $$')).output.trim())
      expect(sandboxDirsOf(crashing.pid)).toHaveLength(1)
      expect(await crashing.signal('SIGUSR2')).toBe(1)
      expect(sandboxDirsOf(crashing.pid)).toEqual([])
      expect(crashing.logs()).toMatch(/ crash error=Error code=none\n/)
      await poll(() => !isRunning(shellPid), 'the shell to exit')
    } finally {
      removeSandboxDirsOf(crashing.pid)
    }
  })

  it.each([
    ['an error with frame-shaped lines in its message', 'plain', 'Error', true],
    ['an error whose message changed after its stack was formatted', 'message', 'Error', true],
    ['an error whose stack was replaced', 'stack', 'Error', false],
    ['a thrown object with a stack', 'object', 'Thrown', false],
  ] as const)('logs the stack frames of %s without reader text', async (_, kind, name, serverFrame) => {
    const dir = mkdtempSync(join(tmpdir(), 'docsterm-crash-'))
    const inject = join(dir, 'inject.mjs')
    writeFileSync(
      inject,
      [
        'const now = Date.now',
        'let armed = false',
        "process.on('SIGUSR2', () => { armed = true })",
        "const fake = '\\n    at READERfn (/reader/READER.mjs:1:1)'",
        'Date.now = () => {',
        '  if (!armed) return now()',
        '  armed = false',
        "  if (process.env.CRASH_KIND === 'object') throw { name: 'Thrown', stack: `Thrown${fake}` }",
        '  const error = new Error(`typed by a READER${fake}`)',
        "  if (process.env.CRASH_KIND === 'stack') error.stack = `Error: x${fake}${fake}`",
        "  if (process.env.CRASH_KIND === 'message') {",
        '    void error.stack',
        "    error.message = 'short'",
        '  }',
        '  throw error',
        '}',
        '',
      ].join('\n'),
    )
    const crashing = await startServer({ CRASH_KIND: kind }, ['--import', pathToFileURL(inject).href])
    try {
      const client = await connectReady(crashing.url)
      const ended = crashing.signal('SIGUSR2')
      await new Promise((resolve) => setTimeout(resolve, 300))
      client.send({ type: 'ping' })
      expect(await ended).toBe(1)
      const logs = crashing.logs()
      expect({
        crash: logs.includes(` crash error=${name} code=none\n`),
        serverFrame: / crash-frame function=\S+ at=(?:server|session|limits|sandbox)\.mjs:\d+\n/.test(logs),
        readerText: logs.includes('READER'),
      }).toEqual({ crash: true, serverFrame, readerText: false })
    } finally {
      removeSandboxDirsOf(crashing.pid)
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('shuts down and removes its sandboxes when its output pipes are closed', async () => {
    const child = spawn(process.execPath, [serverPath], { env: baseEnv({}), stdio: ['ignore', 'pipe', 'pipe'] })
    const pid = child.pid ?? 0
    const ended = exited(child)
    try {
      const port = await new Promise<number>((resolve) => {
        createInterface({ input: child.stdout! }).on('line', (line) => {
          const match = /"port":(\d+)/.exec(line)
          if (match) resolve(Number(match[1]))
        })
      })
      const client = await connectReady(`ws://127.0.0.1:${port}`)
      const shellPid = Number((await client.run(1, 'echo $$')).output.trim())
      expect(sandboxDirsOf(pid)).toHaveLength(1)
      child.stdout?.destroy()
      child.stderr?.destroy()
      const socket = new WebSocket(`ws://127.0.0.1:${port}`)
      socket.addEventListener('error', () => undefined)
      const outcome = await Promise.race([
        ended,
        new Promise((resolve) => setTimeout(() => resolve('still running'), 5000)),
      ])
      expect(outcome).toBe(1)
      expect(sandboxDirsOf(pid)).toEqual([])
      await poll(() => !isRunning(shellPid), 'the shell to exit')
    } finally {
      if (isRunning(pid)) child.kill('SIGKILL')
      await ended
      removeSandboxDirsOf(pid)
    }
  }, 20_000)

  it('removes its sandboxes and exits with 1 on an unhandled rejection', async () => {
    const rejectOnSignal = "data:text/javascript,process.on('SIGUSR2',()=>{Promise.reject(new Error('injected rejection'))})"
    const crashing = await startServer({}, ['--import', rejectOnSignal])
    try {
      const client = await connectReady(crashing.url)
      const shellPid = Number((await client.run(1, 'echo $$')).output.trim())
      expect(sandboxDirsOf(crashing.pid)).toHaveLength(1)
      expect(await crashing.signal('SIGUSR2')).toBe(1)
      expect(sandboxDirsOf(crashing.pid)).toEqual([])
      expect(crashing.logs()).toMatch(/ crash error=Error code=none\n/)
      await poll(() => !isRunning(shellPid), 'the shell to exit')
    } finally {
      removeSandboxDirsOf(crashing.pid)
    }
  })

  it('sweeps the sandboxes of a hard-killed server at the next start and keeps those of live servers', async () => {
    const live = join(tmpdir(), `${SANDBOX_PREFIX}${process.pid}-live`)
    const untaggedOld = join(tmpdir(), `${SANDBOX_PREFIX}${randomBytes(3).toString('hex')}`)
    const untaggedFresh = join(tmpdir(), `${SANDBOX_PREFIX}${randomBytes(3).toString('hex')}`)
    for (const dir of [live, untaggedOld, untaggedFresh]) mkdirSync(dir, { recursive: true })
    const hourAgo = new Date(Date.now() - 60 * 60 * 1000)
    utimesSync(untaggedOld, hourAgo, hourAgo)
    const killed = await startServer()
    let next: TestServer | undefined
    try {
      const client = await connectReady(killed.url)
      const shellPid = Number((await client.run(1, 'echo $$')).output.trim())
      expect(sandboxDirsOf(killed.pid)).toHaveLength(1)
      await killed.hardKill()
      await client.closed
      await poll(() => !isRunning(shellPid), 'the orphaned shell to exit')
      next = await startServer()
      expect(sandboxDirsOf(killed.pid)).toEqual([])
      expect(existsSync(live)).toBe(true)
      expect(existsSync(untaggedOld)).toBe(false)
      expect(existsSync(untaggedFresh)).toBe(true)
    } finally {
      for (const dir of [live, untaggedOld, untaggedFresh]) rmSync(dir, { recursive: true, force: true })
      removeSandboxDirsOf(killed.pid)
      await next?.stop()
    }
  })
})
