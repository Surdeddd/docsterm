import { provideZonelessChangeDetection } from '@angular/core'
import { start } from './app'

void start([provideZonelessChangeDetection()])
