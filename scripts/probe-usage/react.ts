import { createElement, type ReactElement } from 'react'
import type { Backend } from 'docsterm'
import { DocsTerminal } from 'docsterm/react'

declare const late: Backend | undefined

export const withLateBackend: ReactElement = createElement(DocsTerminal, { backend: late })
