const memory = new Map<string, string | null>()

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
    const kept = memory.get(name)
    if (kept !== undefined) return kept
    try {
      return globalThis.localStorage?.getItem(name) ?? null
    } catch {
      return null
    }
  },
  set(name: string, value: string): boolean {
    const saved = stored((storage) => storage.setItem(name, value))
    if (saved) memory.delete(name)
    else memory.set(name, value)
    return saved
  },
  clear(name: string): boolean {
    const removed = stored((storage) => storage.removeItem(name))
    if (removed) memory.delete(name)
    else memory.set(name, null)
    return removed
  },
}
