import test from 'node:test'
import assert from 'node:assert/strict'
import {
  clearDeletedSenseMap,
  clearOwnerTransition,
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
} from '../../src/services/cloudSync.js'
import { createCloudSessionCoordinator } from '../../src/lib/cloudSessionCoordinator.js'
import { mergePreferences, mergeReadingProgress, mergeReadingTelemetry, mergeSenses } from '../../src/lib/cloudSyncMerge.js'
import { createVocabStore, DEFAULT_PREFERENCES, DEFAULT_READING_PROGRESS, DEFAULT_READING_TELEMETRY } from '../../src/lib/vocabDb.js'
import { rateSense } from '../../src/lib/srs.js'

function createMemStorage({ quotaLimit = Infinity } = {}) {
  const m = new Map()
  return {
    getItem: k => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => {
      const val = String(v)
      if (val.length > quotaLimit) {
        const err = new Error('QuotaExceededError')
        err.name = 'QuotaExceededError'
        throw err
      }
      m.set(k, val)
    },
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

function createHarness({ quotaLimit = Infinity, online = true, failSnapshot = false } = {}) {
  const storage = createMemStorage({ quotaLimit })
  const restoreStorage = installGlobalStorage(storage)
  const vocabStore = createVocabStore({ storage })
  if (failSnapshot) {
    vocabStore.saveAccountSnapshot = async () => ({ ok: false, reason: 'idb-tx-failed' })
  }

  let isOnlineFlag = online
  let activeState = {
    senses: [],
    preferences: { ...DEFAULT_PREFERENCES },
    readingProgress: { ...DEFAULT_READING_PROGRESS },
    readingTelemetry: { ...DEFAULT_READING_TELEMETRY },
    seenIds: [],
  }
  const statuses = []
  const cloudDb = new Map()
  const cloudWrites = []
  const listeners = new Map()
  let signOutCalls = 0
  let customSyncFn = null

  const ensureCloud = uid => {
    if (!cloudDb.has(uid)) {
      cloudDb.set(uid, {
        senses: [],
        preferences: { ...DEFAULT_PREFERENCES },
        readingProgress: { ...DEFAULT_READING_PROGRESS },
        readingTelemetry: { ...DEFAULT_READING_TELEMETRY },
      })
    }
    return cloudDb.get(uid)
  }

  const defaultSyncFn = async (uid, localState, { replaceLocal = false, deletedMapOverride = null, isCurrent = null } = {}) => {
    if (customSyncFn) return customSyncFn(uid, localState, { replaceLocal, deletedMapOverride, isCurrent })
    const cloud = ensureCloud(uid)
    if (isCurrent && !isCurrent()) return { ok: false, reason: 'stale-session' }
    const deletedMap = deletedMapOverride || readDeletedSenseMap(uid)
    const mergedSenses = mergeSenses(replaceLocal ? [] : localState.senses, cloud.senses, deletedMap)
    const mergedProgress = mergeReadingProgress(replaceLocal ? {} : localState.readingProgress, cloud.readingProgress)
    const mergedPrefs = mergePreferences(replaceLocal ? {} : localState.preferences, cloud.preferences)
    const mergedTelemetry = mergeReadingTelemetry(replaceLocal ? {} : localState.readingTelemetry, cloud.readingTelemetry)
    if (isCurrent && !isCurrent()) return { ok: false, reason: 'stale-session' }
    cloudDb.set(uid, {
      senses: structuredClone(mergedSenses),
      preferences: structuredClone(mergedPrefs),
      readingProgress: structuredClone(mergedProgress),
      readingTelemetry: structuredClone(mergedTelemetry),
    })
    cloudWrites.push({ uid, count: mergedSenses.length })
    setLastCloudUid(uid)
    markCloudDirty(false, uid)
    return {
      ok: true,
      senses: mergedSenses,
      preferences: mergedPrefs,
      readingProgress: mergedProgress,
      readingTelemetry: mergedTelemetry,
    }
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
    syncFn: defaultSyncFn,
    subscribeFn: (uid, cbs) => {
      listeners.set(uid, cbs)
      return () => { if (listeners.get(uid) === cbs) listeners.delete(uid) }
    },
    signOutFn: async () => { signOutCalls += 1 },
    isOnline: () => isOnlineFlag,
    onStatus: s => statuses.push(s),
    flushTimeoutMs: 30,
  })

  return {
    storage,
    vocabStore,
    coordinator,
    cloudDb,
    cloudWrites,
    listeners,
    statuses,
    getState: () => activeState,
    setState: fn => { activeState = fn(activeState) },
    setOnline: v => { isOnlineFlag = v },
    setCustomSyncFn: fn => { customSyncFn = fn },
    getSignOutCalls: () => signOutCalls,
    cleanup: () => {
      coordinator.dispose()
      restoreStorage()
    },
  }
}

test('BUG-004: tombstones and dirty flags are isolated per UID and survive clearing another UID', () => {
  const restore = installGlobalStorage(createMemStorage())
  try {
    recordDeletedSense('wordA::1', 'uidA')
    recordDeletedSense('wordB::1', 'uidB')
    markCloudDirty(true, 'uidA')
    markCloudDirty(false, 'uidB')

    assert.ok(readDeletedSenseMap('uidA')['wordA::1'] > 0)
    assert.equal(readDeletedSenseMap('uidA')['wordB::1'], undefined)
    assert.ok(readDeletedSenseMap('uidB')['wordB::1'] > 0)
    assert.equal(readDeletedSenseMap('uidB')['wordA::1'], undefined)

    clearDeletedSenseMap('uidB')
    assert.ok(readDeletedSenseMap('uidA')['wordA::1'] > 0)
    assert.equal(hasCloudDirty('uidA'), true)
    assert.equal(hasCloudDirty('uidB'), false)
  } finally {
    restore()
  }
})

test('BUG-002: vocabDb exposes durable per-UID saveAccountSnapshot / loadAccountSnapshot and surfaces QuotaExceededError', async () => {
  const store = createVocabStore({ storage: createMemStorage() })
  await store.init()
  const res = await store.saveAccountSnapshot('uidA', {
    senses: [{ id: 'w1::1', word: 'resilient', savedAt: 1000 }],
    preferences: { ...DEFAULT_PREFERENCES, defaultLevel: 'C' },
    readingProgress: { completed: { s1: { completedAt: 1000 } }, streakDates: ['2026-12-08'], inProgress: null },
    readingTelemetry: { sessions: {}, baseline: null },
    seenIds: ['s1'],
    deletedMap: { 'old::1': 900 },
    dirty: true,
  })
  assert.equal(res.ok, true)

  const loaded = await store.loadAccountSnapshot('uidA')
  assert.equal(loaded.senses.length, 1)
  assert.equal(loaded.preferences.defaultLevel, 'C')
  assert.equal(loaded.dirty, true)
  assert.equal(loaded.deletedMap['old::1'], 900)

  const tinyStore = createVocabStore({ storage: createMemStorage({ quotaLimit: 20 }) })
  await tinyStore.init()
  const failRes = await tinyStore.saveAccountSnapshot('uidA', {
    senses: [{ id: 'w1::1', word: 'resilient', savedAt: 1000 }],
  })
  assert.equal(failRes.ok, false)
  assert.equal(failRes.reason, 'quota-exceeded')
})

test('A: Account Isolation (Guest -> UID A -> UID B -> Logout -> UID A) prevents mixing words, prefs, progress, telemetry', async () => {
  const h = createHarness()
  try {
    await h.vocabStore.init()
    setActiveOwner('guest')
    h.setState(s => ({ ...s, senses: [{ id: 'guest::1', word: 'guest', savedAt: 1000 }] }))
    await h.coordinator.handleAuthResolved({ uid: 'uidA' })
    assert.ok(h.getState().senses.some(w => w.id === 'guest::1'))

    h.setState(s => ({
      ...s,
      senses: [...s.senses, { id: 'aOnly::1', word: 'alpha', savedAt: 2000 }],
      preferences: { ...s.preferences, defaultLevel: 'C', readingTheme: 'night' },
      readingProgress: { completed: { storyA: { completedAt: 2000 } }, streakDates: ['2026-12-08'], inProgress: null },
      seenIds: ['storyA'],
    }))

    await h.coordinator.handleAuthResolved({ uid: 'uidB' })
    assert.equal(h.getState().senses.some(w => w.id === 'aOnly::1'), false)
    assert.equal(h.getState().preferences.defaultLevel, 'B')
    assert.equal(h.getState().readingProgress.completed.storyA, undefined)

    h.setState(s => ({ ...s, senses: [{ id: 'bOnly::1', word: 'beta', savedAt: 3000 }] }))
    await h.coordinator.safeSignOut()
    assert.equal(h.getState().senses.length, 0)
    assert.equal(h.getState().preferences.defaultLevel, 'B')

    await h.coordinator.handleAuthResolved({ uid: 'uidA' })
    assert.ok(h.getState().senses.some(w => w.id === 'aOnly::1'))
    assert.equal(h.getState().senses.some(w => w.id === 'bOnly::1'), false)
    assert.equal(h.getState().preferences.defaultLevel, 'C')
  } finally {
    h.cleanup()
  }
})

test('B: Race conditions — stale syncFn & stale onSnapshot from UID A are ignored after switching to UID B', async () => {
  const h = createHarness()
  try {
    await h.vocabStore.init()
    let resolveSyncA
    let markSyncAStarted
    const syncAStarted = new Promise(r => { markSyncAStarted = r })
    h.setCustomSyncFn(uid => {
      if (uid === 'uidA') {
        markSyncAStarted()
        return new Promise(resolve => { resolveSyncA = resolve })
      }
      return Promise.resolve({
        ok: true,
        senses: [{ id: 'b::1', word: 'bravo', savedAt: 2000 }],
        preferences: { ...DEFAULT_PREFERENCES },
        readingProgress: { ...DEFAULT_READING_PROGRESS },
        readingTelemetry: { ...DEFAULT_READING_TELEMETRY },
      })
    })

    const loginA = h.coordinator.handleAuthResolved({ uid: 'uidA' })
    await syncAStarted
    await h.coordinator.handleAuthResolved({ uid: 'uidB' })
    assert.deepEqual(h.getState().senses.map(s => s.id), ['b::1'])

    resolveSyncA({
      ok: true,
      senses: [{ id: 'aStale::1', word: 'stale', savedAt: 9999 }],
      preferences: { ...DEFAULT_PREFERENCES, defaultLevel: 'C' },
      readingProgress: { ...DEFAULT_READING_PROGRESS },
      readingTelemetry: { ...DEFAULT_READING_TELEMETRY },
    })
    const resA = await loginA
    assert.equal(resA.syncRes?.reason || resA.reason, 'stale-session')
    assert.deepEqual(h.getState().senses.map(s => s.id), ['b::1'])
    assert.equal(h.getState().preferences.defaultLevel, 'B')
  } finally {
    h.cleanup()
  }
})

test('B: Overlapping online + visibilitychange triggerSync deduplicates into single in-flight sync', async () => {
  const h = createHarness()
  try {
    await h.vocabStore.init()
    await h.coordinator.handleAuthResolved({ uid: 'uidA' })
    let syncCalls = 0
    let releaseSync
    h.setCustomSyncFn(() => {
      syncCalls += 1
      return new Promise(resolve => { releaseSync = resolve })
    })

    const p1 = h.coordinator.triggerSync()
    const p2 = h.coordinator.triggerSync()
    assert.equal(syncCalls, 1)
    releaseSync({
      ok: true,
      senses: [],
      preferences: { ...DEFAULT_PREFERENCES },
      readingProgress: { ...DEFAULT_READING_PROGRESS },
      readingTelemetry: { ...DEFAULT_READING_TELEMETRY },
    })
    await Promise.all([p1, p2])
  } finally {
    h.cleanup()
  }
})

test('C: Offline add, FSRS review, delete tombstone -> logout -> UID B login -> UID A reconnect restores all & keeps delete', async () => {
  const h = createHarness()
  try {
    await h.vocabStore.init()
    const initialWord = { id: 'keep::1', word: 'keep', savedAt: 1000, updatedAt: 1000 }
    const deletedWord = { id: 'drop::1', word: 'drop', savedAt: 1000, updatedAt: 1000 }
    h.cloudDb.set('uidA', {
      senses: [initialWord, deletedWord],
      preferences: { ...DEFAULT_PREFERENCES },
      readingProgress: { ...DEFAULT_READING_PROGRESS },
      readingTelemetry: { ...DEFAULT_READING_TELEMETRY },
    })

    await h.coordinator.handleAuthResolved({ uid: 'uidA' })
    assert.equal(h.getState().senses.length, 2)

    h.setOnline(false)
    const reviewed = rateSense(initialWord, 3, 5000)
    const offlineAdded = { id: 'offline::1', word: 'offline', savedAt: 6000, updatedAt: 6000 }
    recordDeletedSense('drop::1', 'uidA')
    markCloudDirty(true, 'uidA')
    h.setState(s => ({ ...s, senses: [reviewed, offlineAdded] }))

    const outRes = await h.coordinator.safeSignOut()
    assert.equal(outRes.ok, true)
    assert.equal(h.getState().senses.length, 0)

    await h.coordinator.handleAuthResolved({ uid: 'uidB' })
    assert.equal(h.getState().senses.length, 0)
    await h.coordinator.safeSignOut()

    h.setOnline(true)
    await h.coordinator.handleAuthResolved({ uid: 'uidA' })
    const ids = h.getState().senses.map(s => s.id).sort()
    assert.deepEqual(ids, ['keep::1', 'offline::1'])
    const keepAfter = h.getState().senses.find(s => s.id === 'keep::1')
    assert.equal(keepAfter.fsrs.reps, 1)
  } finally {
    h.cleanup()
  }
})

test('C: Persistence failure (IDB tx error / QuotaExceededError) aborts safeSignOut without wiping active data', async () => {
  const h = createHarness({ failSnapshot: true, online: false })
  try {
    await h.vocabStore.init()
    await h.coordinator.handleAuthResolved({ uid: 'uidA' })
    h.setState(s => ({ ...s, senses: [{ id: 'precious::1', word: 'precious', savedAt: 1000 }] }))

    const res = await h.coordinator.safeSignOut()
    assert.equal(res.ok, false)
    assert.equal(res.reason, 'idb-tx-failed')
    assert.equal(h.getSignOutCalls(), 0)
    assert.deepEqual(h.getState().senses.map(s => s.id), ['precious::1'])
  } finally {
    h.cleanup()
  }
})

test('C: Large dataset (4000 words) preserved cleanly across offline logout and re-login', async () => {
  const h = createHarness()
  try {
    await h.vocabStore.init()
    await h.coordinator.handleAuthResolved({ uid: 'uidLarge' })
    h.setOnline(false)
    const large = Array.from({ length: 4000 }, (_, i) => ({
      id: `w${i}::1`,
      word: `word${i}`,
      savedAt: 1000 + i,
      updatedAt: 1000 + i,
    }))
    h.setState(s => ({ ...s, senses: large }))
    const outRes = await h.coordinator.safeSignOut()
    assert.equal(outRes.ok, true)
    assert.equal(h.getState().senses.length, 0)

    await h.coordinator.handleAuthResolved({ uid: 'uidLarge' })
    assert.equal(h.getState().senses.length, 4000)
  } finally {
    h.cleanup()
  }
})

test('A1: Legacy Guest without owner or cloud markers keeps Words, FSRS, and progress after upgrade', async () => {
  const h = createHarness()
  try {
    await h.vocabStore.init()
    const guestWord = rateSense({ id: 'guestLegacy::1', word: 'legacyGuest', savedAt: 500 }, 3, 1000)
    h.setState(s => ({
      ...s,
      senses: [guestWord],
      readingProgress: { completed: { 'saga-wiki:1': { completedAt: 900 } }, streakDates: ['2026-12-08'], inProgress: null },
    }))
    // No sagaActiveOwnerV1, no lastCloudUid, no legacy cloud markers -> legitimate legacy Guest
    await h.coordinator.handleAuthResolved(null)
    assert.equal(getActiveOwner(), 'guest')
    assert.equal(h.getState().senses.length, 1)
    assert.equal(h.getState().senses[0].fsrs.reps, 1)
    assert.ok(h.getState().readingProgress.completed['saga-wiki:1'])
  } finally {
    h.cleanup()
  }
})

test('A1: Legacy data with unscoped cloud markers and no lastCloudUid is preserved as legacyUnclaimed and never auto-uploaded to new UID', async () => {
  const h = createHarness()
  try {
    await h.vocabStore.init()
    h.storage.setItem('sagaCloudDirtyV1', '12345')
    h.setState(s => ({ ...s, senses: [{ id: 'legacy::1', word: 'legacy', savedAt: 500 }] }))
    // No activeOwner and no lastCloudUid set, but legacy cloud marker present -> ambiguous owner
    await h.coordinator.handleAuthResolved({ uid: 'uidNew' })
    assert.equal(h.getState().senses.some(w => w.id === 'legacy::1'), false)
    const preserved = await h.vocabStore.loadAccountSnapshot('legacyUnclaimed')
    assert.ok(preserved)
    assert.deepEqual(preserved.senses.map(s => s.id), ['legacy::1'])
  } finally {
    h.cleanup()
  }
})

test('A2: signOutFn failure recovers active session, listener, and sync without wiping data', async () => {
  const h = createHarness()
  try {
    await h.vocabStore.init()
    await h.coordinator.handleAuthResolved({ uid: 'uidA' })
    h.setState(s => ({ ...s, senses: [{ id: 'keep::1', word: 'keep', savedAt: 1000 }] }))

    const failingCoord = createCloudSessionCoordinator({
      vocabStore: h.vocabStore,
      getActiveState: () => h.getState(),
      applyActiveState: async next => {
        h.setState(s => ({ ...s, ...(next.senses ? { senses: next.senses } : {}) }))
      },
      getActiveOwner,
      setActiveOwner,
      getLastCloudUid,
      setLastCloudUid,
      readDeletedSenseMap,
      replaceDeletedSenseMap,
      hasCloudDirty,
      markCloudDirty,
      syncFn: async () => ({
        ok: true,
        senses: h.getState().senses,
        preferences: DEFAULT_PREFERENCES,
        readingProgress: DEFAULT_READING_PROGRESS,
        readingTelemetry: DEFAULT_READING_TELEMETRY,
      }),
      subscribeFn: (uid, cbs) => {
        h.listeners.set(uid, cbs)
        return () => h.listeners.delete(uid)
      },
      signOutFn: async () => { throw new Error('network-signout-failed') },
      getCurrentAuthUser: () => ({ uid: 'uidA' }),
      onStatus: s => h.statuses.push(s),
    })

    await failingCoord.handleAuthResolved({ uid: 'uidA' })
    const res = await failingCoord.safeSignOut()
    assert.equal(res.ok, false)
    assert.equal(res.recoveredSession, true)
    assert.equal(failingCoord.getActiveUid(), 'uidA')
    assert.ok(h.listeners.has('uidA'), 'Realtime listener must be restored after signOut failure')
    assert.deepEqual(h.getState().senses.map(s => s.id), ['keep::1'])
    failingCoord.dispose()
  } finally {
    h.cleanup()
  }
})

test('A3: Crash/reload recovery finishes interrupted snapshot_committed transition without overwriting snapshot', async () => {
  const h = createHarness()
  try {
    await h.vocabStore.init()
    await h.vocabStore.saveAccountSnapshot('uidA', {
      senses: [{ id: 'aSaved::1', word: 'savedA', savedAt: 1000 }],
      preferences: { ...DEFAULT_PREFERENCES, defaultLevel: 'C' },
      readingProgress: DEFAULT_READING_PROGRESS,
      readingTelemetry: DEFAULT_READING_TELEMETRY,
      seenIds: [],
      deletedMap: {},
      dirty: true,
    })
    // Simulate crash right after snapshot_committed before active store switched to guest
    h.storage.setItem('sagaOwnerTransitionV1', JSON.stringify({ from: 'uidA', to: 'guest', step: 'snapshot_committed', ts: Date.now() }))
    h.setState(s => ({ ...s, senses: [{ id: 'aSaved::1', word: 'savedA', savedAt: 1000 }] }))

    await h.coordinator.handleAuthResolved(null)
    assert.equal(h.getState().senses.length, 0)
    assert.equal(getActiveOwner(), 'guest')
    assert.equal(h.storage.getItem('sagaOwnerTransitionV1'), null)
    const snapA = await h.vocabStore.loadAccountSnapshot('uidA')
    assert.deepEqual(snapA.senses.map(s => s.id), ['aSaved::1'])
  } finally {
    h.cleanup()
  }
})

test('A4: handleExternalOwnerChange invalidates stale tab session immediately', async () => {
  const h = createHarness()
  try {
    await h.vocabStore.init()
    await h.coordinator.handleAuthResolved({ uid: 'uidA' })
    assert.equal(h.coordinator.getActiveUid(), 'uidA')
    assert.ok(h.listeners.has('uidA'))

    h.coordinator.handleExternalOwnerChange('uidB')
    assert.equal(h.coordinator.getActiveUid(), null)
    assert.equal(h.listeners.has('uidA'), false)
  } finally {
    h.cleanup()
  }
})
