import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { svelte } from '@sveltejs/vite-plugin-svelte'
import react from '@vitejs/plugin-react'
import { defineConfig, type Connect, type Plugin } from 'vite'
import { angularAot } from '../tools/angular-consumer/plugin.mjs'

const require = createRequire(import.meta.url)
const manifest = require('docsterm/package.json') as { version: string; exports: Record<string, unknown> }

const entries = Object.keys(manifest.exports)
  .filter((key) => key !== './package.json')
  .map((key) => (key === '.' ? 'docsterm' : `docsterm/${key.slice(2)}`))

const isolate: Connect.NextHandleFunction = (request, response, next) => {
  const url = new URL(request.url ?? '/', 'http://demo.local')
  if (url.searchParams.has('isolated')) {
    response.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
    response.setHeader('Cross-Origin-Embedder-Policy', 'require-corp')
  }
  next()
}

const crossOriginIsolation = (): Plugin => ({
  name: 'docsterm-demo-isolation',
  configureServer(server) {
    server.middlewares.use(isolate)
  },
  configurePreviewServer(server) {
    server.middlewares.use(isolate)
  },
})

const page = (name: string) => fileURLToPath(new URL(name, import.meta.url))

export default defineConfig({
  plugins: [
    react(),
    svelte(),
    crossOriginIsolation(),
    ...angularAot({
      project: fileURLToPath(new URL('../tools/angular-consumer/tsconfig.demo.json', import.meta.url)),
      root: fileURLToPath(new URL('./src', import.meta.url)),
      sources: fileURLToPath(new URL('./src/angular', import.meta.url)),
    }),
  ],
  define: {
    __DOCSTERM_VERSION__: JSON.stringify(manifest.version),
    __DOCSTERM_ENTRIES__: JSON.stringify(entries),
    __VUE_OPTIONS_API__: false,
    __VUE_PROD_DEVTOOLS__: false,
    __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: false,
  },
  build: {
    target: 'es2022',
    rolldownOptions: {
      input: {
        main: page('index.html'),
        react: page('react.html'),
        vue: page('vue.html'),
        svelte: page('svelte.html'),
        solid: page('solid.html'),
        preact: page('preact.html'),
        angular: page('angular.html'),
      },
    },
  },
})
