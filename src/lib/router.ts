// Minimal hash router. Route params that don't fit in a URL (question lists) are kept in memory.
import { useSyncExternalStore } from 'react'

const listeners = new Set<() => void>()
let navCount = 0 // bumps on every navigation so screens remount even when the path is the same
const bump = () => {
  navCount++
  listeners.forEach((l) => l())
}
window.addEventListener('hashchange', bump)
window.addEventListener('popstate', bump)

let routeState: unknown = null

export function navigate(path: string, state?: unknown, replace = false) {
  routeState = state ?? null
  const url = '#' + path
  if (replace) history.replaceState(null, '', url)
  else history.pushState(null, '', url)
  bump()
  window.scrollTo(0, 0)
}

export const back = () => history.back()

export function routeData<T>(): T | null {
  return routeState as T | null
}

export function useRoute() {
  const hash = useSyncExternalStore(
    (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    () => `${navCount}|${location.hash}`,
  )
  const [key, rest] = [hash.slice(0, hash.indexOf('|')), hash.slice(hash.indexOf('|') + 1)]
  const [path, query = ''] = rest.replace(/^#/, '').split('?')
  return { path: path || '/', params: new URLSearchParams(query), key }
}
