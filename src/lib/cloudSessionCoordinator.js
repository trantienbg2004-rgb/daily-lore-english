import {
  mergePreferences,
  mergeReadingProgress,
  mergeReadingTelemetry,
  mergeSenses,
} from './cloudSyncMerge.js'
import {
  DEFAULT_PREFERENCES,
  DEFAULT_READING_PROGRESS,
  DEFAULT_READING_TELEMETRY,
} from './vocabDb.js'

const EMPTY_GUEST_STATE = () => ({
  senses: [],
  preferences: { ...DEFAULT_PREFERENCES },
  readingProgress: { ...DEFAULT_READING_PROGRESS },
  readingTelemetry: { ...DEFAULT_READING_TELEMETRY },
  seenIds: [],
})

function hasNonEmptyUserData(state) {
  if (!state || typeof state !== 'object') return false
  if (Array.isArray(state.senses) && state.senses.length > 0) return true
  if (Object.keys(state.readingProgress?.completed || {}).length > 0) return true
  if (Array.isArray(state.seenIds) && state.seenIds.length > 0) return true
  if (Object.keys(state.readingTelemetry?.sessions || {}).length > 0) return true
  return false
}

export function createCloudSessionCoordinator({
  vocabStore,
  getActiveState,
  applyActiveState,
  getActiveOwner,
  setActiveOwner,
  getLastCloudUid,
  setLastCloudUid,
  getOwnerTransition = () => null,
  setOwnerTransition = () => {},
  clearOwnerTransition = () => {},
  hasLegacyCloudMarkers = () => false,
  readDeletedSenseMap,
  replaceDeletedSenseMap,
  hasCloudDirty,
  markCloudDirty,
  syncFn,
  subscribeFn,
  signOutFn,
  getCurrentAuthUser = null,
  withLock = null,
  isOnline = () => (typeof navigator === 'undefined' ? true : navigator.onLine),
  onStatus = () => {},
  flushTimeoutMs = 4000,
} = {}) {
  let epoch = 0
  let activeUid = null
  let unsub = () => {}
  let inFlightSync = null
  let disposed = false
  let staleExternalSession = false

  const runWithLock = async fn => {
    if (typeof withLock === 'function') return withLock(fn)
    const locks = typeof navigator !== 'undefined' ? navigator?.locks : null
    if (locks && typeof locks.request === 'function') {
      return locks.request('saga-cloud-session-lock', fn)
    }
    return fn()
  }

  const isCurrent = (myEpoch, myUid) => !disposed && myEpoch === epoch && myUid === activeUid

  const cleanupListener = () => {
    try { unsub() } catch { /* ignore */ }
    unsub = () => {}
  }

  const snapshotOwner = async ownerUid => {
    const cur = getActiveState()
    const deletedMap = readDeletedSenseMap ? readDeletedSenseMap(ownerUid) : {}
    const dirty = hasCloudDirty ? hasCloudDirty(ownerUid) : false
    return vocabStore.saveAccountSnapshot(ownerUid, {
      ...cur,
      deletedMap,
      dirty,
      updatedAt: Date.now(),
    })
  }

  const restoreStateForOwner = async ownerKey => {
    const snap = await vocabStore.loadAccountSnapshot(ownerKey)
    const next = snap
      ? {
          senses: snap.senses || [],
          preferences: { ...DEFAULT_PREFERENCES, ...(snap.preferences || {}) },
          readingProgress: snap.readingProgress || { ...DEFAULT_READING_PROGRESS },
          readingTelemetry: snap.readingTelemetry || { ...DEFAULT_READING_TELEMETRY },
          seenIds: snap.seenIds || [],
        }
      : EMPTY_GUEST_STATE()
    await applyActiveState(next, { replaceLocal: true, ownerKey })
    if (replaceDeletedSenseMap && ownerKey !== 'guest' && ownerKey !== 'legacyUnclaimed') {
      replaceDeletedSenseMap(ownerKey, snap?.deletedMap || {})
    }
    if (markCloudDirty && ownerKey !== 'guest' && ownerKey !== 'legacyUnclaimed') {
      markCloudDirty(Boolean(snap?.dirty), ownerKey)
    }
    return { state: next, snap }
  }

  const transitionOwnerDurably = async (fromOwner, toOwner) => {
    setOwnerTransition({ from: fromOwner, to: toOwner, step: 'preparing', ts: Date.now() })
    const snapRes = await snapshotOwner(fromOwner)
    if (!snapRes?.ok) {
      clearOwnerTransition()
      return snapRes
    }
    setOwnerTransition({ from: fromOwner, to: toOwner, step: 'snapshot_committed', ts: Date.now() })
    await restoreStateForOwner(toOwner)
    setOwnerTransition({ from: fromOwner, to: toOwner, step: 'active_switched', ts: Date.now() })
    setActiveOwner?.(toOwner)
    setLastCloudUid?.(toOwner === 'guest' || toOwner === 'legacyUnclaimed' ? null : toOwner)
    clearOwnerTransition()
    return { ok: true }
  }

  const recoverInterruptedTransition = async () => {
    const journal = getOwnerTransition?.()
    if (!journal || !journal.from || !journal.to) return { recovered: false }
    if (journal.step === 'preparing') {
      const snapRes = await snapshotOwner(journal.from)
      if (!snapRes?.ok) return { recovered: false, error: snapRes }
      setOwnerTransition({ ...journal, step: 'snapshot_committed' })
      await restoreStateForOwner(journal.to)
      setOwnerTransition({ ...journal, step: 'active_switched' })
      setActiveOwner?.(journal.to)
      setLastCloudUid?.(journal.to === 'guest' || journal.to === 'legacyUnclaimed' ? null : journal.to)
      clearOwnerTransition()
      return { recovered: true, from: journal.from, to: journal.to, step: 'preparing' }
    }
    if (journal.step === 'snapshot_committed') {
      await restoreStateForOwner(journal.to)
      setOwnerTransition({ ...journal, step: 'active_switched' })
      setActiveOwner?.(journal.to)
      setLastCloudUid?.(journal.to === 'guest' || journal.to === 'legacyUnclaimed' ? null : journal.to)
      clearOwnerTransition()
      return { recovered: true, from: journal.from, to: journal.to, step: 'snapshot_committed' }
    }
    if (journal.step === 'active_switched') {
      setActiveOwner?.(journal.to)
      setLastCloudUid?.(journal.to === 'guest' || journal.to === 'legacyUnclaimed' ? null : journal.to)
      clearOwnerTransition()
      return { recovered: true, from: journal.from, to: journal.to, step: 'active_switched' }
    }
    clearOwnerTransition()
    return { recovered: false }
  }

  const attachRealtimeListener = (myEpoch, uid) => {
    if (!isCurrent(myEpoch, uid) || !subscribeFn) return
    cleanupListener()
    unsub = subscribeFn(uid, {
      onSenses: remoteSenses => {
        if (!isCurrent(myEpoch, uid)) return
        const ownerNow = getActiveOwner?.()
        if (ownerNow && ownerNow !== uid) return
        const cur = getActiveState()
        const deletedMap = readDeletedSenseMap ? readDeletedSenseMap(uid) : {}
        const merged = mergeSenses(cur.senses, remoteSenses, deletedMap)
        applyActiveState({ senses: merged }, { partial: true, ownerKey: uid })
        onStatus('synced')
      },
      onMeta: remoteMeta => {
        if (!isCurrent(myEpoch, uid) || !remoteMeta) return
        const ownerNow = getActiveOwner?.()
        if (ownerNow && ownerNow !== uid) return
        const cur = getActiveState()
        const patch = {}
        if (remoteMeta.readingProgress) {
          patch.readingProgress = mergeReadingProgress(
            { ...cur.readingProgress, seenIds: cur.seenIds || [] },
            remoteMeta.readingProgress,
          )
        }
        if (remoteMeta.preferences) {
          patch.preferences = mergePreferences(cur.preferences, remoteMeta.preferences)
        }
        if (remoteMeta.readingTelemetry) {
          patch.readingTelemetry = mergeReadingTelemetry(cur.readingTelemetry, remoteMeta.readingTelemetry)
        }
        if (Object.keys(patch).length) {
          applyActiveState(patch, { partial: true, ownerKey: uid })
        }
      },
    }) || (() => {})
  }

  const runSyncForSession = async (myEpoch, uid, { replaceLocal = false } = {}) => {
    if (!isCurrent(myEpoch, uid)) return { ok: false, reason: 'stale-session' }
    if (inFlightSync && inFlightSync.epoch === myEpoch && inFlightSync.uid === uid) {
      return inFlightSync.promise
    }
    const task = (async () => {
      if (!isOnline()) {
        if (isCurrent(myEpoch, uid)) onStatus('offline')
        return { ok: false, reason: 'offline' }
      }
      onStatus('syncing')
      try {
        const cur = getActiveState()
        const deletedMap = readDeletedSenseMap ? readDeletedSenseMap(uid) : {}
        const res = await syncFn(
          uid,
          {
            senses: cur.senses,
            preferences: cur.preferences,
            readingProgress: { ...cur.readingProgress, seenIds: (cur.seenIds || []).slice(-2000) },
            readingTelemetry: cur.readingTelemetry,
          },
          {
            replaceLocal,
            deletedMapOverride: deletedMap,
            isCurrent: () => isCurrent(myEpoch, uid),
          },
        )
        if (!isCurrent(myEpoch, uid)) return { ok: false, reason: 'stale-session' }
        if (!res?.ok) {
          onStatus(isOnline() ? 'error' : 'offline')
          return res || { ok: false, reason: 'sync-failed' }
        }
        await applyActiveState(
          {
            senses: res.senses,
            preferences: res.preferences,
            readingProgress: res.readingProgress,
            readingTelemetry: res.readingTelemetry,
            seenIds: res.readingProgress?.seenIds || [],
          },
          { replaceLocal, ownerKey: uid },
        )
        if (!isCurrent(myEpoch, uid)) return { ok: false, reason: 'stale-session' }
        onStatus('synced')
        return res
      } catch (err) {
        if (isCurrent(myEpoch, uid)) {
          onStatus(isOnline() ? 'error' : 'offline')
        }
        return { ok: false, reason: err?.code || err?.message || 'sync-error' }
      }
    })()

    const entry = { epoch: myEpoch, uid, promise: task }
    inFlightSync = entry
    try {
      return await task
    } finally {
      if (inFlightSync === entry) inFlightSync = null
    }
  }

  return {
    getEpoch: () => epoch,
    getActiveUid: () => activeUid,
    isSessionStale: () => staleExternalSession,

    handleExternalOwnerChange(newOwner) {
      if (disposed) return
      const clean = newOwner || null
      if (activeUid && clean !== activeUid) {
        staleExternalSession = true
        epoch += 1
        activeUid = null
        cleanupListener()
        onStatus('idle')
      }
    },

    async handleAuthResolved(user) {
      const myEpoch = ++epoch
      const nextUid = user?.uid || null
      activeUid = nextUid
      staleExternalSession = false
      cleanupListener()

      const prep = await runWithLock(async () => {
        if (!isCurrent(myEpoch, nextUid)) return { ok: false, reason: 'stale-session' }

        const recovery = await recoverInterruptedTransition()
        if (recovery?.error) {
          onStatus('error')
          return { ok: false, reason: recovery.error.reason || 'recovery-failed' }
        }
        if (!isCurrent(myEpoch, nextUid)) return { ok: false, reason: 'stale-session' }

        const storedOwner = getActiveOwner?.() || null
        const lastUid = getLastCloudUid?.() || null

        // A1: Legacy data without explicit owner marker
        if (!storedOwner) {
          if (lastUid) {
            setActiveOwner?.(lastUid)
          } else if (hasNonEmptyUserData(getActiveState()) && hasLegacyCloudMarkers?.()) {
            // Legacy data has unscoped cloud markers but no lastCloudUid -> preserve isolated as legacyUnclaimed
            const legacyRes = await transitionOwnerDurably('legacyUnclaimed', 'guest')
            if (!legacyRes?.ok) {
              onStatus('error')
              return { ok: false, reason: legacyRes?.reason || 'legacy-preserve-failed' }
            }
          } else {
            // No lastCloudUid and no legacy cloud markers -> valid legacy Guest data, keep visible & intact
            setActiveOwner?.('guest')
          }
        }

        if (!isCurrent(myEpoch, nextUid)) return { ok: false, reason: 'stale-session' }
        const effectiveOwner = getActiveOwner?.() || lastUid || 'guest'

        if (!nextUid) {
          if (effectiveOwner !== 'guest') {
            const trRes = await transitionOwnerDurably(effectiveOwner, 'guest')
            if (!trRes?.ok) {
              onStatus('error')
              return { ok: false, reason: trRes?.reason || 'snapshot-persist-failed' }
            }
          } else {
            setActiveOwner?.('guest')
            setLastCloudUid?.(null)
          }
          onStatus('idle')
          return { ok: true, mode: 'guest' }
        }

        if (effectiveOwner !== nextUid) {
          if (effectiveOwner !== 'guest') {
            const trRes = await transitionOwnerDurably(effectiveOwner, nextUid)
            if (!trRes?.ok) {
              onStatus('error')
              return { ok: false, reason: trRes?.reason || 'snapshot-persist-failed' }
            }
          } else {
            // Guest -> Account sign-in: merge valid guest state with any prior snapshot of nextUid
            const guestState = getActiveState()
            const prevAccountSnap = await vocabStore.loadAccountSnapshot(nextUid)
            if (!isCurrent(myEpoch, nextUid)) return { ok: false, reason: 'stale-session' }
            if (prevAccountSnap) {
              const uidDeleted = readDeletedSenseMap ? readDeletedSenseMap(nextUid) : {}
              const mergedDeleted = { ...(prevAccountSnap.deletedMap || {}), ...uidDeleted }
              if (replaceDeletedSenseMap) replaceDeletedSenseMap(nextUid, mergedDeleted)
              const hasGuestData = hasNonEmptyUserData(guestState)
              const combined = {
                senses: mergeSenses(guestState.senses, prevAccountSnap.senses || [], mergedDeleted),
                preferences: hasGuestData
                  ? mergePreferences(guestState.preferences, prevAccountSnap.preferences || {})
                  : { ...DEFAULT_PREFERENCES, ...(prevAccountSnap.preferences || {}) },
                readingProgress: mergeReadingProgress(
                  { ...guestState.readingProgress, seenIds: guestState.seenIds || [] },
                  prevAccountSnap.readingProgress || {},
                ),
                readingTelemetry: mergeReadingTelemetry(guestState.readingTelemetry, prevAccountSnap.readingTelemetry || {}),
              }
              combined.seenIds = combined.readingProgress.seenIds || []
              await applyActiveState(combined, { replaceLocal: true, ownerKey: nextUid })
              if (prevAccountSnap.dirty && markCloudDirty) markCloudDirty(true, nextUid)
            }
            setActiveOwner?.(nextUid)
            setLastCloudUid?.(nextUid)
          }
        } else {
          // Same UID reload: restore from account snapshot if active store is empty
          const cur = getActiveState()
          const snap = await vocabStore.loadAccountSnapshot(nextUid)
          if (!isCurrent(myEpoch, nextUid)) return { ok: false, reason: 'stale-session' }
          if (snap && cur.senses.length === 0 && (snap.senses?.length || 0) > 0) {
            await restoreStateForOwner(nextUid)
          }
          setActiveOwner?.(nextUid)
          setLastCloudUid?.(nextUid)
        }
        return { ok: true, mode: 'account-ready' }
      })

      if (!prep?.ok || prep.mode === 'guest') return prep
      if (!isCurrent(myEpoch, nextUid)) return { ok: false, reason: 'stale-session' }
      const syncRes = await runSyncForSession(myEpoch, nextUid, { replaceLocal: false })
      if (!isCurrent(myEpoch, nextUid)) return { ok: false, reason: 'stale-session' }
      attachRealtimeListener(myEpoch, nextUid)
      return { ok: true, mode: 'account', syncRes }
    },

    async triggerSync() {
      if (!activeUid || disposed) return { ok: false, reason: 'no-active-uid' }
      return runSyncForSession(epoch, activeUid, { replaceLocal: false })
    },

    async safeSignOut() {
      const uid = activeUid
      const flushEpoch = ++epoch
      cleanupListener()

      return runWithLock(async () => {
        if (!uid) {
          await signOutFn?.()
          setActiveOwner?.('guest')
          setLastCloudUid?.(null)
          onStatus('idle')
          return { ok: true, flushed: false }
        }

        let flushed = false
        if (isOnline() && syncFn) {
          try {
            const cur = getActiveState()
            const deletedMap = readDeletedSenseMap ? readDeletedSenseMap(uid) : {}
            const flushPromise = syncFn(
              uid,
              {
                senses: cur.senses,
                preferences: cur.preferences,
                readingProgress: { ...cur.readingProgress, seenIds: (cur.seenIds || []).slice(-2000) },
                readingTelemetry: cur.readingTelemetry,
              },
              {
                replaceLocal: false,
                deletedMapOverride: deletedMap,
                isCurrent: () => !disposed && epoch === flushEpoch,
              },
            )
            const res = await Promise.race([
              flushPromise,
              new Promise(resolve => setTimeout(() => resolve({ ok: false, reason: 'flush-timeout' }), flushTimeoutMs)),
            ])
            flushed = Boolean(res?.ok)
          } catch {
            flushed = false
          }
        }

        // Invalidate any late-resolving flushPromise after timeout
        const postFlushEpoch = ++epoch

        // Persist durable snapshot of uid before touching signOut or active store
        const cur = getActiveState()
        const deletedMap = readDeletedSenseMap ? readDeletedSenseMap(uid) : {}
        const dirtyNow = flushed ? false : (hasCloudDirty?.(uid) || !flushed)
        if (markCloudDirty) markCloudDirty(dirtyNow, uid)

        setOwnerTransition({ from: uid, to: 'guest', step: 'preparing', ts: Date.now() })
        const snapRes = await vocabStore.saveAccountSnapshot(uid, {
          ...cur,
          deletedMap,
          dirty: dirtyNow,
          updatedAt: Date.now(),
        })
        if (!snapRes?.ok) {
          clearOwnerTransition()
          activeUid = uid
          attachRealtimeListener(postFlushEpoch, uid)
          onStatus('error')
          return { ok: false, reason: snapRes?.reason || 'snapshot-persist-failed' }
        }
        setOwnerTransition({ from: uid, to: 'guest', step: 'snapshot_committed', ts: Date.now() })

        try {
          await signOutFn?.()
        } catch (err) {
          clearOwnerTransition()
          const actualAuth = typeof getCurrentAuthUser === 'function' ? getCurrentAuthUser() : { uid }
          if (actualAuth?.uid && actualAuth.uid !== uid) {
            return { ok: false, reason: err?.code || err?.message || 'sign-out-failed', authChangedTo: actualAuth.uid }
          }
          // Recover active session cleanly so user remains signed in with working listener & sync
          activeUid = uid
          attachRealtimeListener(postFlushEpoch, uid)
          runSyncForSession(postFlushEpoch, uid, { replaceLocal: false }).catch(() => {})
          return { ok: false, reason: err?.code || err?.message || 'sign-out-failed', recoveredSession: true }
        }

        activeUid = null
        await restoreStateForOwner('guest')
        setOwnerTransition({ from: uid, to: 'guest', step: 'active_switched', ts: Date.now() })
        setActiveOwner?.('guest')
        setLastCloudUid?.(null)
        clearOwnerTransition()
        onStatus('idle')
        return { ok: true, flushed }
      })
    },

    dispose() {
      disposed = true
      epoch += 1
      activeUid = null
      cleanupListener()
    },
  }
}
