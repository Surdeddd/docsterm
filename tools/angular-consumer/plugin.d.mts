import type { Plugin } from 'vite'

export const SINGLETONS: readonly string[]

export function angularAot(options: { project: string; root: string; sources: string }): Plugin[]
