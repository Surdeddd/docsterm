import '../fonts'
import '@xterm/xterm/css/xterm.css'
import '../style.css'
import './page.css'
import { provideZoneChangeDetection, provideZonelessChangeDetection } from '@angular/core'
import { bootstrapApplication } from '@angular/platform-browser'
import { App } from './app'

const withZone = new URLSearchParams(location.search).has('zone')
if (withZone) await import('zone.js')

await bootstrapApplication(App, {
  providers: [withZone ? provideZoneChangeDetection() : provideZonelessChangeDetection()],
})
