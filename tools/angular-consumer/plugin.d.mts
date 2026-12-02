import type { Plugin } from 'vite'

export const SINGLETONS: readonly string[]

export function angularAot(options: { project: string; outDir: string; sources: string; compiled: string }): Plugin[]
