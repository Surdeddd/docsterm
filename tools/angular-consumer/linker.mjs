import linker from '@angular/compiler-cli/linker/babel'
import { transformAsync } from '@babel/core'

const PARTIAL_CALL = /ɵɵngDeclare\w+\(\{/

export const angularLinker = () => ({
  name: 'docsterm-angular-linker',
  async transform(code, id) {
    if (!PARTIAL_CALL.test(code)) return null
    const result = await transformAsync(code, {
      filename: id,
      compact: false,
      sourceMaps: false,
      configFile: false,
      babelrc: false,
      plugins: [linker],
    })
    return result?.code ? { code: result.code, map: null } : null
  },
})
