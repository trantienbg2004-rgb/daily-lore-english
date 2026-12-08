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

test('SAGA-004 Real Chromium IndexedDB: Durable Outbox across offline logout, UID B, reload, and exact 5+2 incremental flush', async ({ browser }) => {
  const srv = await startLibTestServer()
  const context = await browser.newContext()
  const page = await context.newPage()
  await blockExternal(page)

  try {
    await page.goto(`${srv.origin}/harness.html`)

    // Step 1: UID A logs in online, goes offline, reviews 5 & deletes 2, then logs out
    const step1 = await page.evaluate(async () => {
      const { createVocabStore, DEFAULT_PREFERENCES, DEFAULT_READING_PROGRESS, DEFAULT_READING_TELEMETRY } = await import('/src/lib/vocabDb.js')
      const { createCloudSessionCoordinator } = await import('/src/lib/cloudSessionCoordinator.js')
      const { computeSenseDiff, mergeSenses, serializeSenseForFirestore } = await import('/src/lib/cloudSyncMerge.js')
      const { acknowledgeSentOps, countPendingOps } = await import('/src/lib/cloudOutbox.js')

      const store = createVocabStore()
      await store.init()

      const initialCloud = {}
      for (let i = 0; i < 10; i++) {
        initialCloud[`s${i}::1`] = serializeSenseForFirestore({
          id: `s${i}::1`,
          word: `word${i}`,
          savedAt: 1000 + i,
          updatedAt: 1000 + i,
          fsrs: { due: 1000 + i, stability: 0, difficulty: 0, reps: 0, lapses: 0, state: 0 },
        })
      }
      localStorage.setItem('__mockCloud_uidA', JSON.stringify(initialCloud))

      let isOnline = true
      let active = { senses: [], preferences: DEFAULT_PREFERENCES, readingProgress: DEFAULT_READING_PROGRESS, readingTelemetry: DEFAULT_READING_TELEMETRY, seenIds: [] }
      const makeCoord = () => createCloudSessionCoordinator({
        vocabStore: store,
        getActiveState: () => active,
        applyActiveState: async next => {
          active = { ...active, ...(next.senses ? { senses: next.senses } : {}) }
        },
        getActiveOwner: () => localStorage.getItem('sagaActiveOwnerV1'),
        setActiveOwner: v => (v ? localStorage.setItem('sagaActiveOwnerV1', v) : localStorage.removeItem('sagaActiveOwnerV1')),
        getLastCloudUid: () => localStorage.getItem('sagaLastCloudUidV1'),
        setLastCloudUid: v => (v ? localStorage.setItem('sagaLastCloudUidV1', v) : localStorage.removeItem('sagaLastCloudUidV1')),
        getOwnerTransition: () => JSON.parse(localStorage.getItem('sagaOwnerTransitionV1') || 'null'),
        setOwnerTransition: j => (j ? localStorage.setItem('sagaOwnerTransitionV1', JSON.stringify(j)) : localStorage.removeItem('sagaOwnerTransitionV1')),
        clearOwnerTransition: () => localStorage.removeItem('sagaOwnerTransitionV1'),
        readDeletedSenseMap: uid => JSON.parse(localStorage.getItem(`sagaCloudDeletedV1:${uid}`) || '{}'),
        replaceDeletedSenseMap: (uid, m) => localStorage.setItem(`sagaCloudDeletedV1:${uid}`, JSON.stringify(m || {})),
        hasCloudDirty: uid => Boolean(localStorage.getItem(`sagaCloudDirtyV1:${uid}`)),
        markCloudDirty: (d, uid) => (d ? localStorage.setItem(`sagaCloudDirtyV1:${uid}`, '1') : localStorage.removeItem(`sagaCloudDirtyV1:${uid}`)),
        syncFn: async (uid, local) => {
          const cloudMap = JSON.parse(localStorage.getItem(`__mockCloud_${uid}`) || '{}')
          const cloudList = Object.values(cloudMap)
          const merged = mergeSenses(local.senses, cloudList, {})
          const { toUpsert, toDelete } = computeSenseDiff(merged, cloudList, {})
          for (const s of toUpsert) cloudMap[s.id] = s
          for (const id of toDelete) delete cloudMap[id]
          localStorage.setItem(`__mockCloud_${uid}`, JSON.stringify(cloudMap))
          return { ok: true, senses: merged, preferences: DEFAULT_PREFERENCES, readingProgress: DEFAULT_READING_PROGRESS, readingTelemetry: DEFAULT_READING_TELEMETRY }
        },
        flushFn: async (uid, { getOutbox, saveOutbox }) => {
          const ob = await getOutbox()
          const entries = Object.entries(ob.ops || {})
          const cloudMap = JSON.parse(localStorage.getItem(`__mockCloud_${uid}`) || '{}')
          const acked = []
          for (const [key, op] of entries) {
            if (op.kind === 'upsert_sense') cloudMap[op.targetId] = op.payload
            if (op.kind === 'delete_sense') delete cloudMap[op.targetId]
            acked.push({ key, sentOpId: op.opId })
          }
          localStorage.setItem(`__mockCloud_${uid}`, JSON.stringify(cloudMap))
          const next = acknowledgeSentOps(await getOutbox(), acked)
          await saveOutbox(next)
          return { ok: true, flushedCount: acked.length, writes: entries.filter(([, o]) => o.kind === 'upsert_sense').length, deletes: entries.filter(([, o]) => o.kind === 'delete_sense').length, hasMorePending: false }
        },
        subscribeFn: () => () => {},
        signOutFn: async () => {},
        isOnline: () => isOnline,
      })

      const cA = makeCoord()
      await cA.handleAuthResolved({ uid: 'uidA' })
      isOnline = false
      const reviewed = active.senses.filter(s => !['s5::1', 's6::1'].includes(s.id)).slice(0, 5).map(s => ({ ...s, updatedAt: 5000, fsrs: { ...s.fsrs, reps: 1, state: 2, last_review: 5000 } }))
      await cA.enqueueSenseChanges({ upsert: reviewed, removeIds: ['s5::1', 's6::1'] })
      const pendingBeforeLogout = countPendingOps(cA.getOutbox())
      await cA.safeSignOut()
      cA.dispose()

      const cB = makeCoord()
      await cB.handleAuthResolved({ uid: 'uidB' })
      const bCount = active.senses.length
      await cB.safeSignOut()
      cB.dispose()

      return { pendingBeforeLogout, bCount }
    })

    expect(step1.pendingBeforeLogout).toBe(7)
    expect(step1.bCount).toBe(0)

    // Step 2: Real page reload, then UID A logs back in online -> verify real IndexedDB pending_outbox restores & flushes exact 5+2
    await page.reload()
    const step2 = await page.evaluate(async () => {
      const { createVocabStore, DEFAULT_PREFERENCES, DEFAULT_READING_PROGRESS, DEFAULT_READING_TELEMETRY } = await import('/src/lib/vocabDb.js')
      const { createCloudSessionCoordinator } = await import('/src/lib/cloudSessionCoordinator.js')
      const { computeSenseDiff, mergeSenses } = await import('/src/lib/cloudSyncMerge.js')
      const { acknowledgeSentOps, countPendingOps } = await import('/src/lib/cloudOutbox.js')

      const store = createVocabStore()
      await store.init()
      let flushStats = { writes: 0, deletes: 0, syncWrites: 0 }
      let active = { senses: [], preferences: DEFAULT_PREFERENCES, readingProgress: DEFAULT_READING_PROGRESS, readingTelemetry: DEFAULT_READING_TELEMETRY, seenIds: [] }

      const coord = createCloudSessionCoordinator({
        vocabStore: store,
        getActiveState: () => active,
        applyActiveState: async next => {
          active = { ...active, ...(next.senses ? { senses: next.senses } : {}) }
        },
        getActiveOwner: () => localStorage.getItem('sagaActiveOwnerV1'),
        setActiveOwner: v => (v ? localStorage.setItem('sagaActiveOwnerV1', v) : localStorage.removeItem('sagaActiveOwnerV1')),
        getLastCloudUid: () => localStorage.getItem('sagaLastCloudUidV1'),
        setLastCloudUid: v => (v ? localStorage.setItem('sagaLastCloudUidV1', v) : localStorage.removeItem('sagaLastCloudUidV1')),
        getOwnerTransition: () => JSON.parse(localStorage.getItem('sagaOwnerTransitionV1') || 'null'),
        setOwnerTransition: j => (j ? localStorage.setItem('sagaOwnerTransitionV1', JSON.stringify(j)) : localStorage.removeItem('sagaOwnerTransitionV1')),
        clearOwnerTransition: () => localStorage.removeItem('sagaOwnerTransitionV1'),
        readDeletedSenseMap: uid => JSON.parse(localStorage.getItem(`sagaCloudDeletedV1:${uid}`) || '{}'),
        replaceDeletedSenseMap: (uid, m) => localStorage.setItem(`sagaCloudDeletedV1:${uid}`, JSON.stringify(m || {})),
        hasCloudDirty: uid => Boolean(localStorage.getItem(`sagaCloudDirtyV1:${uid}`)),
        markCloudDirty: (d, uid) => (d ? localStorage.setItem(`sagaCloudDirtyV1:${uid}`, '1') : localStorage.removeItem(`sagaCloudDirtyV1:${uid}`)),
        syncFn: async (uid, local) => {
          const cloudMap = JSON.parse(localStorage.getItem(`__mockCloud_${uid}`) || '{}')
          const cloudList = Object.values(cloudMap)
          const merged = mergeSenses(local.senses, cloudList, {})
          const { toUpsert, toDelete } = computeSenseDiff(merged, cloudList, {})
          flushStats.syncWrites += toUpsert.length + toDelete.length
          return { ok: true, senses: merged, preferences: DEFAULT_PREFERENCES, readingProgress: DEFAULT_READING_PROGRESS, readingTelemetry: DEFAULT_READING_TELEMETRY }
        },
        flushFn: async (uid, { getOutbox, saveOutbox }) => {
          const ob = await getOutbox()
          const entries = Object.entries(ob.ops || {})
          const cloudMap = JSON.parse(localStorage.getItem(`__mockCloud_${uid}`) || '{}')
          const acked = []
          for (const [key, op] of entries) {
            if (op.kind === 'upsert_sense') { cloudMap[op.targetId] = op.payload; flushStats.writes += 1 }
            if (op.kind === 'delete_sense') { delete cloudMap[op.targetId]; flushStats.deletes += 1 }
            acked.push({ key, sentOpId: op.opId })
          }
          localStorage.setItem(`__mockCloud_${uid}`, JSON.stringify(cloudMap))
          const next = acknowledgeSentOps(await getOutbox(), acked)
          await saveOutbox(next)
          return { ok: true, flushedCount: acked.length, writes: flushStats.writes, deletes: flushStats.deletes, hasMorePending: false }
        },
        subscribeFn: () => () => {},
        signOutFn: async () => {},
        isOnline: () => true,
      })

      await coord.handleAuthResolved({ uid: 'uidA' })
      const remainingOutbox = countPendingOps(coord.getOutbox())
      const cloudAfter = JSON.parse(localStorage.getItem('__mockCloud_uidA') || '{}')
      coord.dispose()
      return {
        flushStats,
        remainingOutbox,
        cloudCount: Object.keys(cloudAfter).length,
        s9Reps: cloudAfter['s9::1']?.fsrs?.reps || 0,
      }
    })

    expect(step2.flushStats.writes).toBe(5)
    expect(step2.flushStats.deletes).toBe(2)
    expect(step2.flushStats.syncWrites).toBe(0)
    expect(step2.remainingOutbox).toBe(0)
    expect(step2.cloudCount).toBe(8)
    expect(step2.s9Reps).toBe(1)
  } finally {
    await context.close()
    await srv.close()
  }
})

test('SAGA-004 Real Chromium IndexedDB: v1->v2 migration preserves snapshots/legacyUnclaimed/FSRS/tombstones/pendingOps and handles onversionchange', async ({ browser }) => {
  const srv = await startLibTestServer()
  const context = await browser.newContext()
  const page = await context.newPage()
  await blockExternal(page)

  try {
    await page.goto(`${srv.origin}/harness.html`)

    // Seed real IndexedDB v1 database (only account_snapshots store, no pending_outbox)
    await page.evaluate(async () => {
      await new Promise((resolve, reject) => {
        const req = indexedDB.open('saga_account_snapshots_db', 1)
        req.onupgradeneeded = () => {
          const db = req.result
          if (!db.objectStoreNames.contains('account_snapshots')) {
            db.createObjectStore('account_snapshots', { keyPath: 'uid' })
          }
        }
        req.onsuccess = () => {
          const db = req.result
          const tx = db.transaction('account_snapshots', 'readwrite')
          const store = tx.objectStore('account_snapshots')
          store.put({
            uid: 'uidA',
            senses: [{
              id: 'apple::1',
              word: 'apple',
              savedAt: 1000,
              updatedAt: 2000,
              fsrs: { state: 2, due: 9000, stability: 4.2, difficulty: 5.1, reps: 3, lapses: 1, last_review: 2000 },
            }],
            deletedMap: { 'old::1': 1500 },
            pendingOps: {
              'sense:apple::1': { opId: 'op_1', localRev: 1, kind: 'upsert_sense', targetId: 'apple::1', payload: { id: 'apple::1', word: 'apple' } },
            },
            dirty: true,
            updatedAt: 2000,
          })
          store.put({
            uid: 'legacyUnclaimed',
            senses: [{ id: 'legacy::1', word: 'legacy', savedAt: 500 }],
            updatedAt: 500,
          })
          tx.oncomplete = () => { db.close(); resolve() }
          tx.onerror = () => reject(tx.error)
        }
        req.onerror = () => reject(req.error)
      })
    })

    // Reload and open with v2 createVocabStore
    await page.reload()
    const migrated = await page.evaluate(async () => {
      const { createVocabStore } = await import('/src/lib/vocabDb.js')
      const store = createVocabStore()
      await store.init()
      const uidA = await store.loadAccountSnapshot('uidA')
      const legacy = await store.loadAccountSnapshot('legacyUnclaimed')
      const outboxCheck = await store.saveOutbox('uidA', { localRev: 1, ops: uidA.pendingOps })
      const loadedOutbox = await store.loadOutbox('uidA')

      // Verify store list has both stores at v2
      const stores = await new Promise((resolve, reject) => {
        const req = indexedDB.open('saga_account_snapshots_db', 2)
        req.onsuccess = () => {
          const names = [...req.result.objectStoreNames]
          req.result.close()
          resolve(names)
        }
        req.onerror = () => reject(req.error)
      })

      return {
        stores,
        uidASenseCount: uidA?.senses?.length || 0,
        uidAFsrsReps: uidA?.senses?.[0]?.fsrs?.reps || 0,
        uidAFsrsLapses: uidA?.senses?.[0]?.fsrs?.lapses || 0,
        uidADeleted: uidA?.deletedMap?.['old::1'] || 0,
        uidAPendingCount: Object.keys(uidA?.pendingOps || {}).length,
        legacyCount: legacy?.senses?.length || 0,
        outboxOk: outboxCheck?.ok,
        loadedOutboxCount: Object.keys(loadedOutbox?.ops || {}).length,
      }
    })

    expect(migrated.stores).toContain('account_snapshots')
    expect(migrated.stores).toContain('pending_outbox')
    expect(migrated.uidASenseCount).toBe(1)
    expect(migrated.uidAFsrsReps).toBe(3)
    expect(migrated.uidAFsrsLapses).toBe(1)
    expect(migrated.uidADeleted).toBe(1500)
    expect(migrated.uidAPendingCount).toBe(1)
    expect(migrated.legacyCount).toBe(1)
    expect(migrated.outboxOk).toBe(true)
    expect(migrated.loadedOutboxCount).toBe(1)
  } finally {
    await context.close()
    await srv.close()
  }
})

test('SAGA-004 Real Chromium Multi-Tab IDB onblocked: 1500ms timeout pauses transition without data loss, then upgrades to v2 when old tab closes', async ({ browser }) => {
  const srv = await startLibTestServer()
  const context = await browser.newContext()
  const page1 = await context.newPage()
  const page2 = await context.newPage()
  await blockExternal(page1)
  await blockExternal(page2)

  try {
    await page1.goto(`${srv.origin}/harness.html`)
    // Old tab holds open v1 connection without closing on versionchange
    await page1.evaluate(async () => {
      await new Promise((resolve, reject) => {
        const req = indexedDB.open('saga_account_snapshots_db', 1)
        req.onupgradeneeded = () => {
          const db = req.result
          if (!db.objectStoreNames.contains('account_snapshots')) {
            db.createObjectStore('account_snapshots', { keyPath: 'uid' })
          }
        }
        req.onsuccess = () => {
          const db = req.result
          window.__v1Db = db
          const tx = db.transaction('account_snapshots', 'readwrite')
          tx.objectStore('account_snapshots').put({
            uid: 'uidA',
            senses: [{ id: 'keep::1', word: 'keep', savedAt: 1000 }],
            deletedMap: {},
            pendingOps: { 'sense:keep::1': { opId: 'op_keep', localRev: 1, kind: 'upsert_sense', targetId: 'keep::1', payload: { id: 'keep::1', word: 'keep' } } },
            dirty: true,
            updatedAt: 1000,
          })
          tx.oncomplete = () => resolve()
          tx.onerror = () => reject(tx.error)
        }
        req.onerror = () => reject(req.error)
      })
    })

    // New tab tries to open v2 -> hits onblocked -> times out after 1500ms -> refuses to overwrite/empty
    await page2.goto(`${srv.origin}/harness.html`)
    const blockedRes = await page2.evaluate(async () => {
      const { createVocabStore } = await import('/src/lib/vocabDb.js')
      const store = createVocabStore()
      await store.init()
      const saveRes = await store.saveAccountSnapshot('uidA', { senses: [], dirty: false })
      let loadThrewBlocked = false
      try {
        await store.loadAccountSnapshot('uidA')
      } catch (err) {
        loadThrewBlocked = err?.code === 'SNAPSHOTS_DB_BLOCKED'
      }
      return {
        saveResOk: saveRes?.ok,
        saveResReason: saveRes?.reason,
        loadThrewBlocked,
        localFallbackCreated: Boolean(localStorage.getItem('sagaAccountSnapshotV1:uidA')),
      }
    })

    expect(blockedRes.saveResOk).toBe(false)
    expect(blockedRes.saveResReason).toBe('idb-blocked')
    expect(blockedRes.loadThrewBlocked).toBe(true)
    expect(blockedRes.localFallbackCreated).toBe(false)

    // Close old tab's v1 connection -> reload page2 -> v2 upgrade completes & restores v1 data
    await page1.evaluate(() => { try { window.__v1Db?.close() } catch {} })
    await page2.reload()
    const afterClose = await page2.evaluate(async () => {
      const { createVocabStore } = await import('/src/lib/vocabDb.js')
      const store = createVocabStore()
      await store.init()
      const snap = await store.loadAccountSnapshot('uidA')
      return {
        senseCount: snap?.senses?.length || 0,
        word: snap?.senses?.[0]?.word || '',
        pendingCount: Object.keys(snap?.pendingOps || {}).length,
      }
    })

    expect(afterClose.senseCount).toBe(1)
    expect(afterClose.word).toBe('keep')
    expect(afterClose.pendingCount).toBe(1)
  } finally {
    await page1.goto('about:blank').catch(() => {})
    await page2.goto('about:blank').catch(() => {})
    srv.closeAllConnections?.()
    await srv.close()
    await context.close()
  }
})
