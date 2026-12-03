import type { VNode } from 'preact'
import { expect, it } from 'vitest'
import type { DocsTerminalHandle, DocsTerminalProps } from '../src/preact/index.js'
import type { Backend } from '../src/types.js'

interface Rig {
  backend: Backend
  show(vnode: VNode | null): Promise<void>
  terminal(props: DocsTerminalProps): VNode
  clearsObjectRef: boolean
}

const word = (value: unknown) => (value === null ? 'null' : 'handle')

export function defineRefCountTests({ backend, show, terminal, clearsObjectRef }: Rig): void {
  it('binds the handle once to a callback ref through mount, a re-render and unmount', async () => {
    const log: string[] = []
    const ref = (value: DocsTerminalHandle | null) => void log.push(word(value))
    await show(terminal({ backend, ref }))
    expect(log).toEqual(['handle'])
    await show(terminal({ backend, ref, theme: 'dark' }))
    expect(log).toEqual(['handle'])
    await show(null)
    expect(log).toEqual(['handle', 'null'])
  })

  it('binds the handle once to each callback ref when the ref changes', async () => {
    const log: string[] = []
    const named = (name: string) => (value: DocsTerminalHandle | null) => void log.push(`${name}:${word(value)}`)
    const first = named('a')
    const second = named('b')
    await show(terminal({ backend, ref: first }))
    await show(terminal({ backend, ref: second }))
    await show(null)
    expect(log).toEqual(['a:handle', 'a:null', 'b:handle', 'b:null'])
  })

  it('runs the cleanup that a ref callback returns once, and does not call the callback with null', async () => {
    const log: string[] = []
    const ref = (value: DocsTerminalHandle | null) => {
      log.push(word(value))
      return () => void log.push('cleanup')
    }
    await show(terminal({ backend, ref }))
    await show(terminal({ backend, ref, theme: 'dark' }))
    expect(log).toEqual(['handle'])
    await show(null)
    expect(log).toEqual(['handle', 'cleanup'])
  })

  it('writes the handle to a ref object once at mount, and clears it once at unmount only where Preact 11 binds it itself', async () => {
    const writes: string[] = []
    let held: DocsTerminalHandle | null = null
    const ref = {
      get current() {
        return held
      },
      set current(value: DocsTerminalHandle | null) {
        held = value
        writes.push(word(value))
      },
    }
    await show(terminal({ backend, ref }))
    expect(writes).toEqual(['handle'])
    await show(terminal({ backend, ref, theme: 'dark' }))
    expect(writes).toEqual(['handle'])
    await show(null)
    expect(writes).toEqual(clearsObjectRef ? ['handle', 'null'] : ['handle'])
  })
}
