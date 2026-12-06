import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'

const DRAFT_PREFIX = 'endobridge.draft.'
/** Unfinished drafts are dropped after this long so old health notes do not linger on a device. */
export const DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000

interface StoredDraft<T> {
  v: 1
  savedAt: string
  value: T
}

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage
  } catch {
    return null
  }
}

function parse<T>(raw: string | null): StoredDraft<T> | null {
  if (raw === null) return null
  const parsed = JSON.parse(raw) as StoredDraft<T> | T
  if (parsed && typeof parsed === 'object' && (parsed as StoredDraft<T>).v === 1 && 'value' in parsed) {
    return parsed as StoredDraft<T>
  }
  // Drafts written before timestamps were added.
  return { v: 1, savedAt: new Date().toISOString(), value: parsed as T }
}

function readStored<T>(key: string, now = Date.now()): StoredDraft<T> | null {
  const store = storage()
  if (!store) return null
  try {
    const stored = parse<T>(store.getItem(DRAFT_PREFIX + key))
    if (!stored) return null
    if (now - Date.parse(stored.savedAt) > DRAFT_TTL_MS) {
      store.removeItem(DRAFT_PREFIX + key)
      return null
    }
    return stored
  } catch {
    return null
  }
}

function readDraft<T>(key: string, fallback: T): T {
  return readStored<T>(key)?.value ?? fallback
}

/** When a draft was last saved, or null when there is none. */
export function draftSavedAt(key: string | null) {
  if (!key) return null
  return readStored<unknown>(key)?.savedAt ?? null
}

/** Short "Dec 6, 3:41 PM" style label for when a draft was saved. */
export function formatSavedAt(iso: string | null) {
  if (!iso) return null
  return new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

/**
 * useState that survives a refresh, leaving the page, or closing the tab.
 *
 * Drafts are kept in this browser for up to seven days, scoped by the key
 * (callers include the user id), and wiped on logout (see clearAllDrafts).
 * Pass `null` as the key to turn persistence off, for example before a user
 * is known.
 */
export function usePersistentState<T>(
  key: string | null,
  initialValue: T,
): [T, Dispatch<SetStateAction<T>>, () => void] {
  const [state, setState] = useState<{ key: string | null; value: T }>(() => ({
    key,
    value: key ? readDraft(key, initialValue) : initialValue,
  }))
  const initialRef = useRef(initialValue)

  // The key can change after mount (for example once the signed-in user loads).
  // Re-read the stored draft for the new key during render so nothing is overwritten.
  let current = state
  if (state.key !== key) {
    current = { key, value: key ? readDraft(key, initialValue) : initialValue }
    setState(current)
  }
  const value = current.value

  const setValue = useCallback<Dispatch<SetStateAction<T>>>((next) => {
    setState((previous) => ({
      key: previous.key,
      value: typeof next === 'function' ? (next as (prev: T) => T)(previous.value) : next,
    }))
  }, [])

  useEffect(() => {
    if (!state.key) return
    const store = storage()
    if (!store) return
    try {
      const stored: StoredDraft<T> = { v: 1, savedAt: new Date().toISOString(), value: state.value }
      store.setItem(DRAFT_PREFIX + state.key, JSON.stringify(stored))
    } catch {
      // Storage can be full or blocked (private mode). The form still works.
    }
  }, [state])

  const clear = useCallback(() => {
    if (key) removeDraft(key)
    setValue(initialRef.current)
  }, [key, setValue])

  return [value, setValue, clear]
}

export function removeDraft(key: string) {
  try {
    storage()?.removeItem(DRAFT_PREFIX + key)
  } catch {
    // ignore
  }
}

export function clearAllDrafts() {
  for (const store of [storage(), typeof window === 'undefined' ? null : window.sessionStorage]) {
    try {
      if (!store) continue
      Object.keys(store)
        .filter((storageKey) => storageKey.startsWith(DRAFT_PREFIX))
        .forEach((storageKey) => store.removeItem(storageKey))
    } catch {
      // ignore
    }
  }
}
