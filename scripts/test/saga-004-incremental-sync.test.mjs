import test from 'node:test'
import assert from 'node:assert/strict'
import {
  acknowledgeSentOps,
  countPendingOps,
  createOutboxState,
  enqueueSenseUpsert,
  markOpsFailed,
  resetOutboxBackoff,
} from '../../src/lib/cloudOutbox.js'
import {
  computeSenseDiff,
  mergeSenses,
  serializeSenseForFirestore,
} from '../../src/lib/cloudSyncMerge.js'
import { createCloudSessionCoordinator } from '../../src/lib/cloudSessionCoordinator.js'
import {
  getActiveOwner,
  getLastCloudUid,
  getOwnerTransition,
  hasCloudDirty,
  hasLegacyCloudMarkers,
  markCloudDirty,
  readDeletedSenseMap,
  recordDeletedSense,
  replaceDeletedSenseMap,
  setActiveOwner,
  setLastCloudUid,
  setOwnerTransition,
  clearOwnerTransition,
} from '../../src/services/cloudSync.js'
import {
  createVocabStore,
  DEFAULT_PREFERENCES,
  DEFAULT_READING_PROGRESS,
  DEFAULT_READING_TELEMETRY,
} from '../../src/lib/vocabDb.js'
import { rateSense } from '../../src/lib/srs.js'

function createMemStorage() {
  const m = new Map()
  return {
    getItem: k => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)) },
    removeItem: k => { m.delete(k) },
    clear: () => { m.clear() },
  }
}

function installGlobalStorage(storage) {
  const prev = globalThis.localStorage
  globalThis.localStorage = storage
  return () => {
    if (prev === undefined) delete globalThis.localStorage
    else globalThis.localStorage = prev
  }
}

function createMeteredHarness({ online = true } = {}) {
  const storage = createMemStorage()
  const restoreStorage = installGlobalStorage(storage)
  const vocabStore = createVocabStore({ storage })
  let isOnlineFlag = online
  let activeState = {
    senses: [],
    preferences: { ...DEFAULT_PREFERENCES },
    readingProgress: { ...DEFAULT_READING_PROGRESS },
    readingTelemetry: { ...DEFAULT_READING_TELEMETRY },
    seenIds: [],
  }

  const cloudDb = new Map()
  const opsLog = { reads: 0, writes: 0, deletes: 0, netOps: 0 }
  const listeners = new Map()
  let customFlushFn = null

  const ensureCloud = uid => {
    if (!cloudDb.has(uid)) {
      cloudDb.set(uid, {
        senses: new Map(),
        preferences: { ...DEFAULT_PREFERENCES },
        readingProgress: { ...DEFAULT_READING_PROGRESS },
        readingTelemetry: { ...DEFAULT_READING_TELEMETRY },
      })
    }
    return cloudDb.get(uid)
  }

  const syncFn = async (uid, localState, { replaceLocal = false, deletedMapOverride = null, isCurrent = null } = {}) => {
    const cloud = ensureCloud(uid)
    opsLog.reads += cloud.senses.size + 3
    opsLog.netOps += 2
    if (isCurrent && !isCurrent()) return { ok: false, reason: 'stale-session' }

    const cloudSenses = [...cloud.senses.values()].map(x => structuredClone(x))
    const deletedMap = deletedMapOverride || readDeletedSenseMap(uid)
    const mergedSenses = mergeSenses(replaceLocal ? [] : localState.senses, cloudSenses, deletedMap)
    const { toUpsert, toDelete } = computeSenseDiff(mergedSenses, cloudSenses, deletedMap)

    if (toUpsert.length > 0 || toDelete.length > 0) {
      for (const s of toUpsert) {
        cloud.senses.set(s.id, structuredClone(s))
        opsLog.writes += 1
      }
      for (const id of toDelete) {
        cloud.senses.delete(id)
        opsLog.deletes += 1
      }
      opsLog.netOps += Math.ceil(toUpsert.length / 400) + toDelete.length
    }
    if (isCurrent && !isCurrent()) return { ok: false, reason: 'stale-session' }
    setLastCloudUid(uid)
    markCloudDirty(false, uid)
    return {
      ok: true,
      senses: mergedSenses,
      preferences: structuredClone(cloud.preferences),
      readingProgress: structuredClone(cloud.readingProgress),
      readingTelemetry: structuredClone(cloud.readingTelemetry),
    }
  }

  const flushFn = async (uid, { getOutbox, saveOutbox, isCurrent }) => {
    if (customFlushFn) return customFlushFn(uid, { getOutbox, saveOutbox, isCurrent })
    const outbox = await getOutbox()
    const entries = Object.entries(outbox.ops || {}).map(([key, op]) => ({ key, sentOpId: op.opId, op }))
    if (entries.length === 0) return { ok: true, flushedCount: 0, writes: 0, deletes: 0, hasMorePending: false }

    const cloud = ensureCloud(uid)
    const acked = []
    let writes = 0
    let deletes = 0
    for (const e of entries) {
      if (e.op.kind === 'upsert_sense' && e.op.payload) {
        cloud.senses.set(e.op.targetId, structuredClone(e.op.payload))
        writes += 1
        opsLog.writes += 1
      } else if (e.op.kind === 'delete_sense') {
        cloud.senses.delete(e.op.targetId)
        deletes += 1
        opsLog.deletes += 1
      } else if (e.op.kind === 'upsert_meta') {
        cloud[e.op.targetId] = structuredClone(e.op.payload)
        writes += 1
        opsLog.writes += 1
      }
      acked.push({ key: e.key, sentOpId: e.sentOpId })
    }
    opsLog.netOps += 1
    if (isCurrent && !isCurrent()) return { ok: false, reason: 'stale-session', writes, deletes }

    const latest = await getOutbox()
    const next = acknowledgeSentOps(latest, acked)
    await saveOutbox(next)
    markCloudDirty(countPendingOps(next) > 0, uid)
    return { ok: true, flushedCount: acked.length, writes, deletes, hasMorePending: countPendingOps(next) > 0 }
  }

  const coordinator = createCloudSessionCoordinator({
    vocabStore,
    getActiveState: () => activeState,
    applyActiveState: async (next, { partial = false } = {}) => {
      activeState = {
        senses: Array.isArray(next.senses) ? next.senses : activeState.senses,
        preferences: next.preferences
          ? (partial ? { ...activeState.preferences, ...next.preferences } : next.preferences)
          : activeState.preferences,
        readingProgress: next.readingProgress || activeState.readingProgress,
        readingTelemetry: next.readingTelemetry || activeState.readingTelemetry,
        seenIds: Array.isArray(next.seenIds) ? next.seenIds : (next.readingProgress?.seenIds || activeState.seenIds),
      }
    },
    getActiveOwner,
    setActiveOwner,
    getLastCloudUid,
    setLastCloudUid,
    getOwnerTransition,
    setOwnerTransition,
    clearOwnerTransition,
    hasLegacyCloudMarkers,
    readDeletedSenseMap,
    replaceDeletedSenseMap,
    hasCloudDirty,
    markCloudDirty,
    syncFn,
    flushFn,
    subscribeFn: (uid, cbs) => {
      listeners.set(uid, cbs)
      // Simulate initial server-confirmed snapshot confirming listener health
      queueMicrotask(() => cbs.onSenses?.([...ensureCloud(uid).senses.values()], { fromCache: false, hasPendingWrites: false }))
      return () => { if (listeners.get(uid) === cbs) listeners.delete(uid) }
    },
    signOutFn: async () => {},
    isOnline: () => isOnlineFlag,
  })

  return {
    storage,
    vocabStore,
    coordinator,
    cloudDb,
    opsLog,
    listeners,
    resetOps: () => { opsLog.reads = 0; opsLog.writes = 0; opsLog.deletes = 0; opsLog.netOps = 0 },
    getState: () => activeState,
    setState: fn => { activeState = fn(activeState) },
    setOnline: v => { isOnlineFlag = v },
    setCustomFlushFn: fn => { customFlushFn = fn },
    cleanup: () => {
      coordinator.dispose()
      restoreStorage()
    },
  }
}

test('FSRS Conflict Resolution: higher reps+lapses wins atomically even when other device clock is skewed ahead', () => {
  const unreviewedFastClock = {
    id: 'w1::1',
    word: 'resilient',
    status: 'learning',
    savedAt: 1000,
    updatedAt: 9_999_999, // Clock skewed far ahead!
    fsrs: { reps: 0, lapses: 0, stability: 0, difficulty: 0, state: 0 },
  }
  const reviewedNormalClock = rateSense({ id: 'w1::1', word: 'resilient', savedAt: 1000 }, 3, 2000)

  const mergedAB = mergeSenses([unreviewedFastClock], [reviewedNormalClock], {})
  const mergedBA = mergeSenses([reviewedNormalClock], [unreviewedFastClock], {})
  assert.equal(mergedAB[0].fsrs.reps, 1)
  assert.equal(mergedBA[0].fsrs.reps, 1)
  assert.equal(mergedAB[0].fsrs.stability, reviewedNormalClock.fsrs.stability)
})

test('In-flight Ack Protocol: newer mutation during in-flight flush is NOT cleared by old ack', async () => {
  let outbox = createOutboxState()
  const v1 = { id: 'w1::1', word: 'alpha', savedAt: 1000, updatedAt: 1000 }
  outbox = enqueueSenseUpsert(outbox, v1)
  const sentOpId1 = outbox.ops['sense:w1::1'].opId

  // Newer mutation arrives while op1 is in flight
  const v2 = rateSense(v1, 3, 5000)
  outbox = enqueueSenseUpsert(outbox, v2)
  const opId2 = outbox.ops['sense:w1::1'].opId
  assert.notEqual(sentOpId1, opId2)

  // Ack arrives for sentOpId1 -> must NOT remove opId2!
  const afterOldAck = acknowledgeSentOps(outbox, [{ key: 'sense:w1::1', sentOpId: sentOpId1 }])
  assert.equal(afterOldAck.removed, 0)
  assert.equal(afterOldAck.ops['sense:w1::1'].opId, opId2)

  // Failure preserves op and increments attempts
  const afterFail = markOpsFailed(afterOldAck, [{ key: 'sense:w1::1', sentOpId: opId2 }], 'permission-denied')
  assert.equal(afterFail.ops['sense:w1::1'].attempts, 1)
  assert.equal(afterFail.ops['sense:w1::1'].lastError, 'permission-denied')
})

test('BUG-003 Performance: 5,000 senses -> review 1 word = 1 write, no-op sync & healthy visibilitychange = 0 reads / 0 writes', async () => {
  const h = createMeteredHarness()
  try {
    await h.vocabStore.init()
    const cloud = h.cloudDb.get('uid5k') || (() => {
      const c = { senses: new Map(), preferences: DEFAULT_PREFERENCES, readingProgress: DEFAULT_READING_PROGRESS, readingTelemetry: DEFAULT_READING_TELEMETRY }
      h.cloudDb.set('uid5k', c)
      return c
    })()
    for (let i = 0; i < 5000; i++) {
      const s = { id: `w${i}::1`, word: `word${i}`, savedAt: 1000 + i, updatedAt: 1000 + i, fsrs: { reps: 1, lapses: 0, state: 2, due: 2000, stability: 1, difficulty: 5 } }
      cloud.senses.set(s.id, s)
    }

    // Initial login
    await h.coordinator.handleAuthResolved({ uid: 'uid5k' })
    await new Promise(r => setTimeout(r, 5))
    assert.equal(h.getState().senses.length, 5000)
    assert.equal(h.opsLog.writes, 0, 'Initial sync with identical cloud should write 0 docs')

    // Review 1 word -> only 1 write!
    h.resetOps()
    const target = rateSense(h.getState().senses[0], 3, 9000)
    await h.coordinator.enqueueSenseChanges({ upsert: [target] })
    assert.equal(h.opsLog.writes, 1)
    assert.equal(h.opsLog.reads, 0)

    // No-op visibilitychange / triggerSync when listener healthy -> 0 reads, 0 writes, 0 netOps!
    h.resetOps()
    await h.coordinator.triggerSync()
    assert.equal(h.opsLog.reads, 0)
    assert.equal(h.opsLog.writes, 0)
    assert.equal(h.opsLog.netOps, 0)
  } finally {
    h.cleanup()
  }
})

test('Mandatory Durable Outbox: UID A reviews 5 & deletes 2 offline -> logout -> UID B -> reload -> UID A online flushes exact 5+2', async () => {
  const h = createMeteredHarness()
  try {
    await h.vocabStore.init()
    const c = { senses: new Map(), preferences: DEFAULT_PREFERENCES, readingProgress: DEFAULT_READING_PROGRESS, readingTelemetry: DEFAULT_READING_TELEMETRY }
    for (let i = 0; i < 10; i++) {
      c.senses.set(`s${i}::1`, serializeSenseForFirestore({
        id: `s${i}::1`,
        word: `word${i}`,
        savedAt: 1000 + i,
        updatedAt: 1000 + i,
        fsrs: { due: 1000 + i, stability: 0, difficulty: 0, reps: 0, lapses: 0, state: 0 },
      }))
    }
    h.cloudDb.set('uidA', c)

    await h.coordinator.handleAuthResolved({ uid: 'uidA' })
    await new Promise(r => setTimeout(r, 5))
    assert.equal(h.getState().senses.length, 10)

    // Go offline: review 5 senses, delete 2 senses
    h.setOnline(false)
    const reviewed = []
    for (let i = 0; i < 5; i++) {
      reviewed.push(rateSense(h.getState().senses.find(s => s.id === `s${i}::1`), 3, 5000 + i))
    }
    const delIds = ['s5::1', 's6::1']
    for (const id of delIds) recordDeletedSense(id, 'uidA')
    await h.coordinator.enqueueSenseChanges({ upsert: reviewed, removeIds: delIds })
    assert.equal(countPendingOps(h.coordinator.getOutbox()), 7)

    // Logout offline
    const outRes = await h.coordinator.safeSignOut()
    assert.equal(outRes.ok, true)

    // UID B logs in -> must see 0 of UID A's data and 0 writes to B
    h.resetOps()
    await h.coordinator.handleAuthResolved({ uid: 'uidB' })
    assert.equal(h.getState().senses.length, 0)
    assert.equal(h.opsLog.writes, 0)
    await h.coordinator.safeSignOut()

    // UID A logs back in online -> outbox restored & flushed: exact 5 writes + 2 deletes!
    h.resetOps()
    h.setOnline(true)
    await h.coordinator.handleAuthResolved({ uid: 'uidA' })
    await new Promise(r => setTimeout(r, 5))
    assert.equal(h.opsLog.writes, 5)
    assert.equal(h.opsLog.deletes, 2)
    assert.equal(countPendingOps(h.coordinator.getOutbox()), 0)
    assert.equal(h.getState().senses.length, 8)
    assert.equal(h.cloudDb.get('uidA').senses.size, 8)
    assert.equal(h.cloudDb.get('uidA').senses.get('s0::1').fsrs.reps, 1)
  } finally {
    h.cleanup()
  }
})

test('Snapshot fromCache missing docs and pending outbox overlay do not clobber local pending mutations', async () => {
  const h = createMeteredHarness()
  try {
    await h.vocabStore.init()
    await h.coordinator.handleAuthResolved({ uid: 'uidA' })
    h.setOnline(false)
    const pendingWord = { id: 'pending::1', word: 'pending', savedAt: 3000, updatedAt: 3000 }
    await h.coordinator.enqueueSenseChanges({ upsert: [pendingWord] })
    h.setState(s => ({ ...s, senses: [pendingWord] }))

    // Simulate stale fromCache snapshot returning empty array
    const l = h.listeners.get('uidA')
    l.onSenses([], { fromCache: true, hasPendingWrites: false })
    assert.deepEqual(h.getState().senses.map(s => s.id), ['pending::1'])
  } finally {
    h.cleanup()
  }
})

test('A1: Stale account_snapshots.pendingOps cannot resurrect already-acked ops in pending_outbox', async () => {
  const h = createMeteredHarness()
  try {
    await h.vocabStore.init()
    const op = enqueueSenseUpsert(createOutboxState(), { id: 'w1::1', word: 'one', savedAt: 1000 })
    // Stale snapshot still holds op at localRev 1
    await h.vocabStore.saveAccountSnapshot('uidA', {
      senses: [{ id: 'w1::1', word: 'one', savedAt: 1000 }],
      pendingOps: op.ops,
      syncMeta: { localRev: 1, lastReconciledAt: 1000 },
      dirty: true,
    })
    // Authoritative outbox already acked op at localRev 1 (ops is now empty, hasRecord = true)
    await h.vocabStore.saveOutbox('uidA', { localRev: 1, ops: {} })

    await h.coordinator.handleAuthResolved({ uid: 'uidA' })
    assert.equal(countPendingOps(h.coordinator.getOutbox()), 0)
  } finally {
    h.cleanup()
  }
})

test('A2: Crash window journal recovers uncommitted sense mutation into pending_outbox', async () => {
  const h = createMeteredHarness()
  try {
    await h.vocabStore.init()
    // Simulate crash right after writing journal before persistUidOutbox completed
    globalThis.localStorage.setItem('sagaOutboxJournalV1:uidA', JSON.stringify({
      kind: 'senses',
      upsert: [{ id: 'crash::1', word: 'crash', savedAt: 2000 }],
      removeIds: [],
      ts: 2000,
    }))
    await h.vocabStore.saveAccountSnapshot('uidA', {
      senses: [{ id: 'crash::1', word: 'crash', savedAt: 2000 }],
      pendingOps: {},
      syncMeta: { localRev: 0, lastReconciledAt: 1000 },
    })

    await h.coordinator.handleAuthResolved({ uid: 'uidA' })
    assert.equal(h.cloudDb.get('uidA')?.senses?.has('crash::1'), true)
    assert.equal(globalThis.localStorage.getItem('sagaOutboxJournalV1:uidA'), null)
  } finally {
    h.cleanup()
  }
})

test('C1 & C2: >500 ops partial batch ack keeps only failed batch & backoff resets on reconnect without permanent drop', async () => {
  let outbox = createOutboxState()
  for (let i = 0; i < 520; i++) {
    outbox = enqueueSenseUpsert(outbox, { id: `w${i}::1`, word: `word${i}`, savedAt: 1000 + i })
  }
  const entries = Object.entries(outbox.ops)
  assert.equal(entries.length, 520)

  // Batch 1 (400) succeeds, Batch 2 (120) fails 4 times (> maxRetries=3)
  const batch1Acked = entries.slice(0, 400).map(([key, op]) => ({ key, sentOpId: op.opId }))
  const batch2Failed = entries.slice(400).map(([key, op]) => ({ key, sentOpId: op.opId }))

  outbox = acknowledgeSentOps(outbox, batch1Acked)
  assert.equal(countPendingOps(outbox), 120)

  for (let attempt = 0; attempt < 4; attempt++) {
    outbox = markOpsFailed(outbox, batch2Failed, 'unavailable', 10_000 + attempt * 1000)
  }
  const sampleOp = Object.values(outbox.ops)[0]
  assert.equal(sampleOp.attempts, 4)
  assert.ok(sampleOp.nextRetryAt > 13_000)

  // Resetting backoff on reconnect keeps all 120 ops eligible (never permanently dropped)
  const ready = resetOutboxBackoff(outbox)
  assert.equal(countPendingOps(ready), 120)
  assert.equal(Object.values(ready.ops)[0].nextRetryAt, 0)
})

test('C3: computeSenseDiff scales linearly for 5000 senses (< 500ms)', () => {
  const cloud = []
  const local = []
  for (let i = 0; i < 5000; i++) {
    const s = { id: `s${i}::1`, word: `word${i}`, savedAt: 1000 + i, updatedAt: 1000 + i, fsrs: { reps: 1, state: 2, due: 5000, stability: 1, difficulty: 5, lapses: 0 } }
    cloud.push(s)
    local.push(i < 10 ? { ...s, updatedAt: 9999 } : s)
  }
  const t0 = performance.now()
  const diff = computeSenseDiff(local, cloud, {})
  const elapsed = performance.now() - t0
  assert.equal(diff.toUpsert.length, 10)
  assert.equal(diff.toDelete.length, 0)
  assert.ok(elapsed < 500, `Expected < 500ms, got ${elapsed.toFixed(1)}ms`)
})

test('D1: FSRS Rating.Again from mastered beats stale mastered record & ignores cross-device syncRev', () => {
  const masteredLocal = {
    id: 'test::1',
    word: 'test',
    savedAt: 1000,
    updatedAt: 3000,
    syncRev: 99,
    mastered: true,
    fsrs: { state: 2, due: 9000, stability: 5, difficulty: 4, reps: 3, lapses: 0, last_review: 3000 },
  }
  const lapsedCloud = rateSense(masteredLocal, 'again', 4000)
  lapsedCloud.updatedAt = 4000
  lapsedCloud.syncRev = 1

  assert.equal(lapsedCloud.mastered, false)
  assert.equal(lapsedCloud.fsrs.reps, 4)
  assert.equal(lapsedCloud.fsrs.lapses, 1)

  const merged = mergeSenses([masteredLocal], [lapsedCloud], {})
  assert.equal(merged.length, 1)
  assert.equal(merged[0].mastered, false)
  assert.equal(merged[0].fsrs.reps, 4)
  assert.equal(merged[0].fsrs.lapses, 1)

  // Equal reps: fresher last_review wins even if stale device has higher syncRev
  const staleHighRev = { ...masteredLocal, syncRev: 500, fsrs: { ...masteredLocal.fsrs, reps: 3, last_review: 2000 } }
  const freshLowRev = { ...masteredLocal, syncRev: 2, mastered: false, fsrs: { ...masteredLocal.fsrs, reps: 3, last_review: 5000 } }
  const mergedTie = mergeSenses([staleHighRev], [freshLowRev], {})
  assert.equal(mergedTie[0].fsrs.last_review, 5000)
})

test('E1 & E2: SAGA-003 legacy upgrade, server-confirmed remote deletion, and listener error recovery', async () => {
  const h = createMeteredHarness()
  try {
    await h.vocabStore.init()
    // Seed SAGA-003 legacy dirty + deleted markers without pending_outbox
    h.cloudDb.set('uidA', {
      senses: new Map([
        ['keep::1', serializeSenseForFirestore({ id: 'keep::1', word: 'keep', savedAt: 1000, updatedAt: 1000 })],
        ['del::1', serializeSenseForFirestore({ id: 'del::1', word: 'del', savedAt: 1000, updatedAt: 1000 })],
        ['remoteDel::1', serializeSenseForFirestore({ id: 'remoteDel::1', word: 'remoteDel', savedAt: 1000, updatedAt: 1000 })],
      ]),
      meta: new Map(),
    })
    markCloudDirty(true, 'uidA')
    recordDeletedSense('del::1', 'uidA')

    await h.coordinator.handleAuthResolved({ uid: 'uidA' })
    // Legacy dirty forced full reconcile -> del::1 removed from cloud
    assert.equal(h.cloudDb.get('uidA').senses.has('del::1'), false)
    assert.equal(h.cloudDb.get('uidA').senses.has('remoteDel::1'), true)

    // Server-confirmed (!fromCache) onSenses removes remoteDel::1 deleted by another device
    const l1 = h.listeners.get('uidA')
    l1.onSenses([serializeSenseForFirestore({ id: 'keep::1', word: 'keep', savedAt: 1000, updatedAt: 1000 })], { fromCache: false })
    assert.deepEqual(h.getState().senses.map(s => s.id), ['keep::1'])

    // Listener error sets healthy=false; triggerSync re-attaches listener
    l1.onError(new Error('network-lost'))
    assert.equal(h.coordinator.isListenerHealthy(), false)
    await h.coordinator.triggerSync()
    assert.equal(h.coordinator.isListenerHealthy(), true)
  } finally {
    h.cleanup()
  }
})
