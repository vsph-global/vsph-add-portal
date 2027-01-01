import assert from 'node:assert/strict'
import test from 'node:test'

let nextTabId = 0
function createBrowser() {
  const tabs = new Set()
  const channels = new Set()
  const values = new Map()
  const pending = []
  function emitStorageEvent(page, key, newValue) {
    for (const other of tabs) {
      if (other !== page) {
        let storageArea
        try { storageArea = other.localStorage } catch { continue }
        pending.push(() => other.dispatchEvent(Object.assign(new Event('storage'), {
          storageArea, key, newValue,
        })))
      }
    }
  }
  async function openTab({ channel = true, storage = true, channelFails = false, sendFails = false } = {}) {
    const page = new EventTarget()
    tabs.add(page)
    class FakeChannel extends EventTarget {
      constructor(name) {
        super()
        if (channelFails) throw new Error('Channel unavailable')
        this.name = name
        channels.add(this)
      }
      postMessage(data) {
        if (sendFails) throw new Error('Channel send failed')
        for (const other of channels) {
          if (other !== this && other.name === this.name) {
            pending.push(() => {
              if (channels.has(other)) other.dispatchEvent(new MessageEvent('message', { data }))
            })
          }
        }
      }
      close() { channels.delete(this) }
    }
    if (channel) page.BroadcastChannel = FakeChannel
    if (storage) {
      page.localStorage = {
        setItem(key, value) {
          if (values.get(key) === value) return
          values.set(key, value)
          emitStorageEvent(page, key, value)
        },
        removeItem(key) {
          if (values.delete(key)) emitStorageEvent(page, key, null)
        },
      }
    } else {
      Object.defineProperty(page, 'localStorage', { get() { throw new Error('Storage blocked') } })
    }
    const api = await import('../src/session-events.ts?tab=' + ++nextTabId)
    return {
      subscribe(callback) {
        globalThis.window = page
        return api.subscribeSessionInvalidation(callback)
      },
      notify() {
        globalThis.window = page
        api.notifySessionInvalidation()
      },
    }
  }
  return {
    openTab,
    flush() { while (pending.length) pending.shift()() },
    channelCount: () => channels.size,
    values,
  }
}

test('cross-tab invalidation is delivered once, never to the sender', async (t) => {
  t.after(() => { delete globalThis.window })
  const browser = createBrowser()
  const a = await browser.openTab()
  const b = await browser.openTab()
  let countA = 0
  let countB = 0
  const stopA = a.subscribe(() => countA++)
  const stopB = b.subscribe(() => countB++)
  a.notify()
  b.notify()
  a.notify()
  browser.flush()
  assert.deepEqual([countA, countB], [1, 2])
  stopA()
  stopB()
  assert.equal(browser.channelCount(), 0)
  a.notify()
  browser.flush()
  assert.deepEqual([countA, countB], [1, 2])
})

test('storage fallback works with missing or throwing BroadcastChannel', async (t) => {
  t.after(() => { delete globalThis.window })
  const browser = createBrowser()
  const a = await browser.openTab({ channel: false })
  const b = await browser.openTab({ channelFails: true })
  let count = 0
  const stop = b.subscribe(() => count++)
  a.notify()
  a.notify()
  browser.flush()
  assert.equal(count, 2)
  assert.equal(browser.values.size, 0)
  stop()
  a.notify()
  browser.flush()
  assert.equal(count, 2)
})

test('mixed transport capability and failed channel send do not lose invalidation', async (t) => {
  t.after(() => { delete globalThis.window })
  const browser = createBrowser()
  const a = await browser.openTab()
  const b = await browser.openTab({ channel: false })
  const c = await browser.openTab({ sendFails: true })
  let countA = 0
  let countB = 0
  const stopA = a.subscribe(() => countA++)
  const stopB = b.subscribe(() => countB++)
  a.notify()
  b.notify()
  c.notify()
  browser.flush()
  assert.deepEqual([countA, countB], [2, 2])
  stopA()
  stopB()
})

test('storage exceptions do not interfere with the available channel', async (t) => {
  t.after(() => { delete globalThis.window })
  const browser = createBrowser()
  const a = await browser.openTab({ storage: false })
  const b = await browser.openTab({ storage: false })
  let count = 0
  const stop = b.subscribe(() => count++)
  a.notify()
  browser.flush()
  assert.equal(count, 1)
  assert.equal(browser.values.size, 0)
  stop()
})

test('blocked optional transports and non-browser environments are harmless', async (t) => {
  t.after(() => { delete globalThis.window })
  const browser = createBrowser()
  const a = await browser.openTab({ channelFails: true, storage: false })
  assert.doesNotThrow(() => a.subscribe(() => assert.fail('Unexpected invalidation'))())
  assert.doesNotThrow(() => a.notify())
  delete globalThis.window
  const api = await import('../src/session-events.ts')
  assert.doesNotThrow(() => api.notifySessionInvalidation())
  assert.doesNotThrow(() => api.subscribeSessionInvalidation(() => assert.fail('Unexpected invalidation'))())
})
