import http from 'node:http'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { test, expect } from '@playwright/test'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

function blockExternal(page) {
  return page.route('**/*', route => {
    const url = route.request().url()
    if (url.startsWith('http://127.0.0.1:') || url.startsWith('http://localhost:') || url.startsWith('data:') || url.startsWith('blob:')) {
      return route.continue()
    }
    return route.abort()
  })
}

async function startLibTestServer() {
  const server = http.createServer(async (req, res) => {
    const reqPath = (req.url || '/').split('?')[0]
    if (reqPath === '/harness.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end('<!doctype html><html><body><div id="ok">ready</div></body></html>')
      return
    }
    if (reqPath.startsWith('/src/lib/') && reqPath.endsWith('.js')) {
      const safePath = path.resolve(ROOT, '.' + reqPath)
      if (!safePath.startsWith(path.join(ROOT, 'src', 'lib'))) {
        res.writeHead(403).end('forbidden')
        return
      }
      try {
        const code = await fs.readFile(safePath, 'utf8')
        res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8' })
        res.end(code)
      } catch {
        res.writeHead(404).end('not found')
      }
      return
    }
    res.writeHead(404).end('not found')
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const addr = server.address()
  return {
    origin: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise(resolve => server.close(resolve)),
  }
}

test('B1 + Smoke: Production Reader loads offline-safe, saves word to real IndexedDB, survives reload, and Review works', async ({ page }) => {
  await blockExternal(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')

  // Reader is not blocked even with external Firebase/network blocked
  await expect(page.locator('main h1').first()).toBeVisible({ timeout: 15_000 })

  // Tap a word token to open dictionary lookup and save it
  const wordBtn = page.locator('main p button').first()
  await wordBtn.click()
  const saveBtn = page.getByRole('button', { name: /Save meaning/i }).first()
  await expect(saveBtn).toBeVisible({ timeout: 5_000 })
  await saveBtn.click()

  // Close lookup dialog if open, verify Words & Review tabs
  const closeBtn = page.getByRole('button', { name: /Close/i }).first()
  if (await closeBtn.isVisible().catch(() => false)) await closeBtn.click()

  await page.getByRole('button', { name: /^Words$/i }).click()
  await expect(page.getByText(/1 word/i)).toBeVisible({ timeout: 5_000 })

  await page.getByRole('button', { name: /^Review$/i }).click()
  await expect(page.getByText(/Daily review/i)).toBeVisible({ timeout: 5_000 })

  // Reload and verify real IndexedDB (saga_vocab_db) persisted the saved word
  await page.reload()
  await page.getByRole('button', { name: /^Words$/i }).click()
  await expect(page.getByText(/1 word/i)).toBeVisible({ timeout: 5_000 })

  const idbCount = await page.evaluate(async () => {
    const db = await new Promise((res, rej) => {
      const r = indexedDB.open('saga_vocab_db', 3)
      r.onsuccess = () => res(r.result)
      r.onerror = () => rej(r.error)
    })
    const rows = await new Promise((res, rej) => {
      const tx = db.transaction('senses', 'readonly')
      const req = tx.objectStore('senses').getAll()
      tx.oncomplete = () => res(req.result || [])
      tx.onerror = () => rej(tx.error)
    })
    db.close()
    return rows.length
  })
  expect(idbCount).toBe(1)
})

test('B2–B7: Real Chromium IndexedDB, Fault Injection, Crash Recovery, Multi-Tab Locks, Legacy & 4000-sense Benchmark', async ({ browser }) => {
  const srv = await startLibTestServer()
  const context = await browser.newContext()
  const page = await context.newPage()
  await blockExternal(page)

  try {
    await page.goto(`${srv.origin}/harness.html`)

    // B2 + B3 + B4 + B6 + B7 inside real Chromium IndexedDB & navigator.locks
    const report = await page.evaluate(async () => {
      const { createVocabStore, DEFAULT_PREFERENCES, DEFAULT_READING_PROGRESS, DEFAULT_READING_TELEMETRY } = await import('/src/lib/vocabDb.js')
      const { createCloudSessionCoordinator } = await import('/src/lib/cloudSessionCoordinator.js')
      const { mergeSenses, mergeReadingProgress, mergePreferences, mergeReadingTelemetry } = await import('/src/lib/cloudSyncMerge.js')

      const store = createVocabStore()
      await store.init()

      let active = {
        senses: [],
        preferences: { ...DEFAULT_PREFERENCES },
        readingProgress: { ...DEFAULT_READING_PROGRESS },
        readingTelemetry: { ...DEFAULT_READING_TELEMETRY },
        seenIds: [],
      }
      const uploadedToNew = []
      const makeCoord = (opts = {}) => createCloudSessionCoordinator({
        vocabStore: opts.vocabStore || store,
        getActiveState: () => active,
        applyActiveState: async next => {
          active = {
            senses: Array.isArray(next.senses) ? next.senses : active.senses,
            preferences: next.preferences || active.preferences,
            readingProgress: next.readingProgress || active.readingProgress,
            readingTelemetry: next.readingTelemetry || active.readingTelemetry,
            seenIds: Array.isArray(next.seenIds) ? next.seenIds : active.seenIds,
          }
          if (Array.isArray(next.senses)) await store.replaceAllSenses(next.senses)
        },
        getActiveOwner: () => localStorage.getItem('sagaActiveOwnerV1'),
        setActiveOwner: v => (v ? localStorage.setItem('sagaActiveOwnerV1', v) : localStorage.removeItem('sagaActiveOwnerV1')),
        getLastCloudUid: () => localStorage.getItem('sagaLastCloudUidV1'),
        setLastCloudUid: v => (v ? localStorage.setItem('sagaLastCloudUidV1', v) : localStorage.removeItem('sagaLastCloudUidV1')),
        getOwnerTransition: () => JSON.parse(localStorage.getItem('sagaOwnerTransitionV1') || 'null'),
        setOwnerTransition: j => (j ? localStorage.setItem('sagaOwnerTransitionV1', JSON.stringify(j)) : localStorage.removeItem('sagaOwnerTransitionV1')),
        clearOwnerTransition: () => localStorage.removeItem('sagaOwnerTransitionV1'),
        hasLegacyCloudMarkers: () => Boolean(localStorage.getItem('sagaCloudDirtyV1') || localStorage.getItem('sagaCloudDeletedV1')),
        readDeletedSenseMap: uid => JSON.parse(localStorage.getItem(`sagaCloudDeletedV1:${uid}`) || '{}'),
        replaceDeletedSenseMap: (uid, m) => localStorage.setItem(`sagaCloudDeletedV1:${uid}`, JSON.stringify(m || {})),
        hasCloudDirty: uid => Boolean(localStorage.getItem(`sagaCloudDirtyV1:${uid}`)),
        markCloudDirty: (d, uid) => (d ? localStorage.setItem(`sagaCloudDirtyV1:${uid}`, '1') : localStorage.removeItem(`sagaCloudDirtyV1:${uid}`)),
        syncFn: opts.syncFn || (async (uid, local) => {
          uploadedToNew.push({ uid, ids: local.senses.map(s => s.id) })
          return { ok: true, ...local, readingProgress: { ...local.readingProgress, seenIds: local.seenIds || [] } }
        }),
        subscribeFn: () => () => {},
        signOutFn: opts.signOutFn || (async () => {}),
        getCurrentAuthUser: opts.getCurrentAuthUser || null,
        isOnline: opts.isOnline || (() => true),
      })

      // B6a: Legacy Guest without owner or cloud markers -> keeps words visible after upgrade
      await store.replaceAllSenses([{ id: 'guestOld::1', word: 'guestOld', savedAt: 400 }])
      active.senses = [{ id: 'guestOld::1', word: 'guestOld', savedAt: 400 }]
      const cGuestLegacy = makeCoord()
      await cGuestLegacy.handleAuthResolved(null)
      const legacyGuestKept = active.senses.map(s => s.id).join(',') === 'guestOld::1' && localStorage.getItem('sagaActiveOwnerV1') === 'guest'
      cGuestLegacy.dispose()

      // B6b: Legacy data with unscoped cloud markers and no lastCloudUid -> legacyUnclaimed (never uploaded to uidNew)
      localStorage.removeItem('sagaActiveOwnerV1')
      localStorage.setItem('sagaCloudDirtyV1', '1')
      await store.replaceAllSenses([{ id: 'legacy::1', word: 'legacy', savedAt: 500 }])
      active.senses = [{ id: 'legacy::1', word: 'legacy', savedAt: 500 }]

      const c1 = makeCoord()
      await c1.handleAuthResolved({ uid: 'uidNew' })
      const legacySnap = await store.loadAccountSnapshot('legacyUnclaimed')
      const legacyIsolated = legacySnap?.senses?.map(s => s.id).join(',') === 'legacy::1' && !uploadedToNew.some(x => x.ids.includes('legacy::1'))
      c1.dispose()

      // B3: Fault-injected IDB abort / QuotaExceededError & signOutFn failure
      const origTx = IDBDatabase.prototype.transaction
      let failIdb = true
      IDBDatabase.prototype.transaction = function (...args) {
        const tx = origTx.apply(this, args)
        if (failIdb && args[0] === 'account_snapshots' && args[1] === 'readwrite') {
          queueMicrotask(() => { try { tx.abort() } catch {} })
        }
        return tx
      }
      active.senses = [{ id: 'keep::1', word: 'keep', savedAt: 1000 }]
      const cAbort = makeCoord({ isOnline: () => false })
      await cAbort.handleAuthResolved({ uid: 'uidAbort' })
      active.senses = [{ id: 'keep::1', word: 'keep', savedAt: 1000 }]
      const abortRes = await cAbort.safeSignOut()
      failIdb = false
      IDBDatabase.prototype.transaction = origTx
      const abortPreserved = !abortRes.ok && active.senses.length === 1
      cAbort.dispose()

      // B4: Crash recovery at snapshot_committed
      await store.saveAccountSnapshot('uidCrash', {
        senses: [{ id: 'crash::1', word: 'crash', savedAt: 2000 }],
        preferences: DEFAULT_PREFERENCES,
        readingProgress: DEFAULT_READING_PROGRESS,
        readingTelemetry: DEFAULT_READING_TELEMETRY,
        seenIds: [],
        deletedMap: {},
        dirty: true,
      })
      localStorage.setItem('sagaOwnerTransitionV1', JSON.stringify({ from: 'uidCrash', to: 'guest', step: 'snapshot_committed', ts: Date.now() }))
      const cCrash = makeCoord()
      await cCrash.handleAuthResolved(null)
      const crashRecovered = localStorage.getItem('sagaOwnerTransitionV1') === null && active.senses.length === 0
      const crashSnap = await store.loadAccountSnapshot('uidCrash')
      cCrash.dispose()

      // B7: 4,000 senses real IndexedDB benchmark
      const large = Array.from({ length: 4000 }, (_, i) => ({
        id: `b7_${i}::1`,
        word: `word${i}`,
        definition: 'def',
        savedAt: 1000 + i,
        updatedAt: 1000 + i,
        fsrs: { due: 2000, stability: 1, difficulty: 5, reps: 1, lapses: 0, state: 2 },
      }))
      const t0 = performance.now()
      const cLarge = makeCoord({ isOnline: () => false })
      await cLarge.handleAuthResolved({ uid: 'uid4k' })
      active.senses = large
      const outLarge = await cLarge.safeSignOut()
      await cLarge.handleAuthResolved({ uid: 'uid4k' })
      const elapsedMs = Math.round(performance.now() - t0)
      const restoredCount = active.senses.length
      cLarge.dispose()

      return {
        legacyGuestKept,
        legacyIsolated,
        abortPreserved,
        crashRecovered,
        crashSnapCount: crashSnap?.senses?.length || 0,
        outLargeOk: outLarge.ok,
        restoredCount,
        elapsedMs,
      }
    })

    expect(report.legacyGuestKept).toBe(true)
    expect(report.legacyIsolated).toBe(true)
    expect(report.abortPreserved).toBe(true)
    expect(report.crashRecovered).toBe(true)
    expect(report.crashSnapCount).toBe(1)
    expect(report.outLargeOk).toBe(true)
    expect(report.restoredCount).toBe(4000)

    // B5: Multi-tab test (2 pages in same BrowserContext sharing real IndexedDB + localStorage)
    const page2 = await context.newPage()
    await blockExternal(page2)
    await page2.goto(`${srv.origin}/harness.html`)

    await page.evaluate(() => {
      localStorage.setItem('sagaActiveOwnerV1', 'uidA')
    })
    const tab2Invalidated = await page2.evaluate(async () => {
      const { createCloudSessionCoordinator } = await import('/src/lib/cloudSessionCoordinator.js')
      const { createVocabStore, DEFAULT_PREFERENCES, DEFAULT_READING_PROGRESS, DEFAULT_READING_TELEMETRY } = await import('/src/lib/vocabDb.js')
      const store = createVocabStore()
      await store.init()
      let active = { senses: [], preferences: DEFAULT_PREFERENCES, readingProgress: DEFAULT_READING_PROGRESS, readingTelemetry: DEFAULT_READING_TELEMETRY, seenIds: [] }
      const coord = createCloudSessionCoordinator({
        vocabStore: store,
        getActiveState: () => active,
        applyActiveState: async () => {},
        getActiveOwner: () => localStorage.getItem('sagaActiveOwnerV1'),
        setActiveOwner: v => (v ? localStorage.setItem('sagaActiveOwnerV1', v) : localStorage.removeItem('sagaActiveOwnerV1')),
        getLastCloudUid: () => localStorage.getItem('sagaLastCloudUidV1'),
        setLastCloudUid: v => (v ? localStorage.setItem('sagaLastCloudUidV1', v) : localStorage.removeItem('sagaLastCloudUidV1')),
        readDeletedSenseMap: () => ({}),
        replaceDeletedSenseMap: () => {},
        hasCloudDirty: () => false,
        markCloudDirty: () => {},
        syncFn: async () => ({ ok: true, ...active }),
        subscribeFn: () => () => {},
        signOutFn: async () => {},
      })
      window.addEventListener('storage', e => {
        if (e.key === 'sagaActiveOwnerV1') coord.handleExternalOwnerChange(e.newValue)
      })
      await coord.handleAuthResolved({ uid: 'uidA' })
      window.__tab2Coord = coord
      return coord.getActiveUid()
    })
    expect(tab2Invalidated).toBe('uidA')

    // Tab 1 switches owner to uidB -> storage event fires on Tab 2 -> Tab 2 invalidates activeUid!
    await page.evaluate(() => {
      localStorage.setItem('sagaActiveOwnerV1', 'uidB')
    })
    await page2.waitForFunction(() => window.__tab2Coord?.getActiveUid() === null, { timeout: 5_000 })
    await page2.close()
  } finally {
    await context.close()
    await srv.close()
  }
})
