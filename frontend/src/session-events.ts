const channelName = 'vsph.portal.session-invalidation.v1'
// An event identifier only, not a credential, session identifier or account ID.
const documentId = Math.random().toString(36).slice(2) + Date.now().toString(36)
let sequence = 0

function openChannel(): BroadcastChannel | null {
  try {
    return typeof window.BroadcastChannel === 'function'
      ? new window.BroadcastChannel(channelName)
      : null
  } catch {
    return null
  }
}

export function subscribeSessionInvalidation(callback: () => void): () => void {
  if (typeof window === 'undefined') return () => {}
  const browser = window
  const channel = openChannel()
  const seen = new Set<string>()
  function receive(value: unknown) {
    if (typeof value !== 'string' || value.length > 100 || !/^[a-z0-9]+:[1-9][0-9]*$/.test(value)) return
    if (value.startsWith(documentId + ':') || seen.has(value)) return
    // Both transports may deliver the same signal, possibly out of order.
    seen.add(value)
    if (seen.size > 64) {
      const oldest = seen.values().next().value
      if (oldest !== undefined) seen.delete(oldest)
    }
    callback()
  }
  const onMessage = (event: MessageEvent) => receive(event.data)
  const onStorage = (event: StorageEvent) => {
    if (event.key !== channelName) return
    try {
      if (event.storageArea !== browser.localStorage) return
    } catch {
      return
    }
    receive(event.newValue)
  }
  channel?.addEventListener('message', onMessage)
  browser.addEventListener('storage', onStorage)
  return () => {
    browser.removeEventListener('storage', onStorage)
    channel?.removeEventListener('message', onMessage)
    channel?.close()
  }
}

export function notifySessionInvalidation(): void {
  if (typeof window === 'undefined') return
  const signal = documentId + ':' + ++sequence
  try {
    const channel = openChannel()
    if (channel) {
      try {
        channel.postMessage(signal)
      } finally {
        channel.close()
      }
    }
  } catch {
    // Cross-tab communication is best effort; never fail the local auth action.
  }
  // Also reach tabs where BroadcastChannel is unavailable. The opaque signal
  // is removed immediately; no identity, tokens or session data are stored.
  try {
    const storage = window.localStorage
    storage.setItem(channelName, signal)
    storage.removeItem(channelName)
  } catch {
    // Storage may be restricted or unavailable; the channel can still work.
  }
}
