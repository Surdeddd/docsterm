export interface Source<T> {
  value: T
}

export function source<T>(initial: T): Source<T> {
  let value = $state.raw(initial)
  return {
    get value() {
      return value
    },
    set value(next: T) {
      value = next
    },
  }
}
