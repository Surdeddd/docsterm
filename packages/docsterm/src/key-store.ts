const memory = new Map<string, string>()

const stored = (write: (storage: Storage) => void): boolean => {
  try {
    const storage = globalThis.localStorage
    if (!storage) return false
    write(storage)
    return true
  } catch {
    return false
  }
}

export const keyStore = {
  get(name: string): string | null {
    let value: string | null
    try {
      value = globalThis.localStorage?.getItem(name) ?? null
    } catch {
      value = null
    }
    return value ?? memory.get(name) ?? null
  },
  set(name: string, value: string): boolean {
    const saved = stored((storage) => storage.setItem(name, value))
    if (saved) memory.delete(name)
    else memory.set(name, value)
    return saved
  },
  clear(name: string): boolean {
    memory.delete(name)
    return stored((storage) => storage.removeItem(name))
  },
}
