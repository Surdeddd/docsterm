const COMPOUND = /^(?:(?:if|elif|else|for|while|try|except|finally|with|def|class|async)\b|@)/

const opensBlock = (code: string): boolean => COMPOUND.test(code) || code.endsWith(':')

export function looksComplete(source: string): boolean {
  let depth = 0
  let quote = ''
  let logical = ''
  let block = false
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index] ?? ''
    if (quote !== '') {
      if (char === '\\') index += 1
      else if (source.startsWith(quote, index)) {
        index += quote.length - 1
        quote = ''
      } else if (char === '\n' && quote.length === 1) quote = ''
      if (char !== '\n' || quote !== '') continue
    }
    if (char === '#') {
      const end = source.indexOf('\n', index)
      index = (end === -1 ? source.length : end) - 1
    } else if (char === '"' || char === "'") {
      quote = source.startsWith(char.repeat(3), index) ? char.repeat(3) : char
      index += quote.length - 1
      logical += char
    } else if (char === '\\' && source[index + 1] === '\n') {
      index += 1
    } else if (char === '\n' && depth === 0) {
      block ||= opensBlock(logical.trim())
      logical = ''
    } else {
      if ('([{'.includes(char)) depth += 1
      else if (')]}'.includes(char)) depth = Math.max(0, depth - 1)
      logical += char
    }
  }
  if (quote.length === 3 || depth > 0 || source.endsWith('\\')) return false
  block ||= opensBlock(logical.trim())
  return !block || source.slice(source.lastIndexOf('\n') + 1).trim() === ''
}
