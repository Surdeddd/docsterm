import 'zone.js'
import { provideZoneChangeDetection } from '@angular/core'
import { start } from './app'

void start([provideZoneChangeDetection()])
