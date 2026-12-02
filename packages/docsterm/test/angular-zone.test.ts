// @vitest-environment jsdom
import 'zone.js'
import '@angular/compiler'
import { Component, NgZone, provideZoneChangeDetection, ViewChild } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Backend, DocsTerminalEvent, DocsTerminalOptions, RunReport } from '../src/types.js'

const { FakeWidget } = vi.hoisted(() => {
  const trace: Array<[string, boolean]> = []
  const inside = () => (globalThis as { Zone?: { current: { get(key: string): unknown } } }).Zone?.current.get('isAngularZone') === true
  class FakeWidget {
    static readonly instances: FakeWidget[] = []
    static readonly trace = trace
    private finish: () => void = () => {}

    constructor(readonly options: DocsTerminalOptions) {
      trace.push(['construct', inside()])
      setTimeout(() => {}, 0)
      FakeWidget.instances.push(this)
    }

    mount(): Promise<void> {
      trace.push(['mount', inside()])
      setTimeout(() => {}, 0)
      return new Promise<void>((resolve) => {
        this.finish = resolve
      })
    }

    finishMount(): void {
      this.finish()
    }

    dispose(): void {
      trace.push(['dispose', inside()])
    }

    setOptions(): void {
      trace.push(['setOptions', inside()])
    }

    run(text: string): Promise<RunReport> {
      trace.push(['run', inside()])
      return Promise.resolve({ exitCode: 0, output: text })
    }

    insert(): void {
      trace.push(['insert', inside()])
    }

    focus(): void {
      trace.push(['focus', inside()])
    }

    clear(): void {
      trace.push(['clear', inside()])
    }
  }
  return { FakeWidget }
})

vi.mock('../src/index', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/index.js')>()
  function DocsTerminal(options: DocsTerminalOptions) {
    return new FakeWidget(options)
  }
  return { ...actual, DocsTerminal }
})

import { DocsTerminalComponent } from '../src/angular/index.js'

const backend: Backend = {
  id: 'fake',
  prompt: '$ ',
  init: async () => {},
  run: async () => ({ output: '', exitCode: 0 }),
  dispose: () => {},
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const insideAngular = () => NgZone.isInAngularZone()

TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting())

@Component({
  selector: 'zone-host',
  imports: [DocsTerminalComponent],
  template: `<docsterm-terminal
    [backend]="backend"
    [theme]="theme"
    (terminalReady)="notified.push(['ready', inside()])"
    (terminalError)="notified.push(['error', inside()])"
    (terminalEvent)="notified.push(['event', inside()])"
  />`,
})
class ZoneHost {
  @ViewChild(DocsTerminalComponent) terminal!: DocsTerminalComponent
  backend = backend
  theme = 'light'
  notified: Array<[string, boolean]> = []
  inside = insideAngular
}

beforeEach(() => {
  FakeWidget.instances.length = 0
  FakeWidget.trace.length = 0
  TestBed.resetTestingModule()
  TestBed.configureTestingModule({ providers: [provideZoneChangeDetection()] })
})

afterEach(() => {
  TestBed.resetTestingModule()
})

describe('DocsTerminalComponent in a zone-based application', () => {
  it('runs on a real NgZone', () => {
    expect(TestBed.inject(NgZone).constructor.name).toBe('NgZone')
  })

  it('creates the terminal and calls it outside the Angular zone, and notifies inside it', async () => {
    const zone = TestBed.inject(NgZone)
    const fixture = zone.run(() => TestBed.createComponent(ZoneHost))
    zone.run(() => fixture.detectChanges())
    await fixture.whenStable()
    const widget = FakeWidget.instances[0] as InstanceType<typeof FakeWidget>
    expect(FakeWidget.instances).toHaveLength(1)
    widget.finishMount()
    await sleep(0)
    zone.run(() => {
      fixture.componentInstance.theme = 'dark'
      fixture.detectChanges()
      void fixture.componentInstance.terminal.run('ls')
      fixture.componentInstance.terminal.insert('pwd')
      fixture.componentInstance.terminal.focus()
      fixture.componentInstance.terminal.clear()
    })
    const event: DocsTerminalEvent = { type: 'ready' }
    Zone.root.run(() => widget.options.onEvent?.(event))
    zone.run(() => fixture.destroy())
    expect(FakeWidget.trace).toEqual([
      ['construct', false],
      ['mount', false],
      ['setOptions', false],
      ['run', false],
      ['insert', false],
      ['focus', false],
      ['clear', false],
      ['dispose', false],
    ])
    expect(fixture.componentInstance.notified).toEqual([
      ['ready', true],
      ['event', true],
    ])
  })

  it('starts no change detection for the timers and promises the terminal creates', async () => {
    const zone = TestBed.inject(NgZone)
    let unstable = 0
    const subscription = zone.onUnstable.subscribe(() => {
      unstable += 1
    })
    const fixture = zone.run(() => TestBed.createComponent(ZoneHost))
    zone.run(() => fixture.detectChanges())
    await sleep(0)
    const settled = unstable
    await sleep(20)
    expect(FakeWidget.instances).toHaveLength(1)
    expect(unstable).toBe(settled)
    subscription.unsubscribe()
  })
})
