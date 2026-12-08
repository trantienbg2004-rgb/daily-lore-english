// Pure, dependency-free Firebase env parsing, Firestore payload serialization,
// and conflict-free Local-First <-> Cloud merge helpers.

export function readFirebaseEnvConfig(env = {}) {
  const get = key => String(env?.[key] || '').trim()
  const apiKey = get('VITE_FIREBASE_API_KEY')
  const authDomain = get('VITE_FIREBASE_AUTH_DOMAIN')
  const projectId = get('VITE_FIREBASE_PROJECT_ID')
  const appId = get('VITE_FIREBASE_APP_ID')
  if (!apiKey || !authDomain || !projectId || !appId) return null
  const storageBucket = get('VITE_FIREBASE_STORAGE_BUCKET')
  const messagingSenderId = get('VITE_FIREBASE_MESSAGING_SENDER_ID')
  return {
    apiKey,
    authDomain,
    projectId,
    appId,
    ...(storageBucket ? { storageBucket } : {}),
    ...(messagingSenderId ? { messagingSenderId } : {}),
  }
}

export function sanitizeSenseDocId(senseId) {
  const raw = String(senseId || '').trim()
  if (!raw) return 'sense_unknown'
  return encodeURIComponent(raw).replace(/\./g, '%2E').slice(0, 150)
}

function recordFreshness(record) {
  if (!record || typeof record !== 'object') return 0
  return Math.max(
    Number(record.updatedAt) || 0,
    Number(record.fsrs?.last_review) || 0,
    Number(record.savedAt) || 0,
    Number(record.added) || 0,
  )
}

function pickNewerSense(localItem, cloudItem) {
  // 1. Authoritative FSRS review count (ts-fsrs increments reps on every review, including Rating.Again)
  const localReps = Number(localItem?.fsrs?.reps) || 0
  const cloudReps = Number(cloudItem?.fsrs?.reps) || 0
  if (localReps !== cloudReps) return localReps > cloudReps ? localItem : cloudItem

  // 2. Timestamp freshness (fsrs.last_review / updatedAt / savedAt) — do not compare local-only syncRev across devices
  const localLastReview = Number(localItem?.fsrs?.last_review) || 0
  const cloudLastReview = Number(cloudItem?.fsrs?.last_review) || 0
  if (localLastReview !== cloudLastReview) return localLastReview > cloudLastReview ? localItem : cloudItem

  const localTs = recordFreshness(localItem)
  const cloudTs = recordFreshness(cloudItem)
  if (localTs !== cloudTs) return localTs > cloudTs ? localItem : cloudItem

  // 3. Deterministic tie-breaker when reps and timestamps are identical
  const localMastered = (localItem?.mastered || localItem?.status === 'mastered') ? 1 : 0
  const cloudMastered = (cloudItem?.mastered || cloudItem?.status === 'mastered') ? 1 : 0
  if (localMastered !== cloudMastered) return localMastered > cloudMastered ? localItem : cloudItem
  return localItem
}

export function senseSyncSignature(sense) {
  const ser = serializeSenseForFirestore(sense)
  if (!ser) return ''
  if (ser.fsrs && typeof ser.fsrs === 'object') {
    ser.fsrs = {
      state: Number(ser.fsrs.state) || 0,
      due: Number(ser.fsrs.due) || 0,
      stability: Number(ser.fsrs.stability) || 0,
      difficulty: Number(ser.fsrs.difficulty) || 0,
      reps: Number(ser.fsrs.reps) || 0,
      lapses: Number(ser.fsrs.lapses) || 0,
      last_review: ser.fsrs.last_review ?? null,
    }
  }
  const keys = Object.keys(ser).sort()
  const ordered = {}
  for (const k of keys) ordered[k] = ser[k]
  return JSON.stringify(ordered)
}

export function computeSenseDiff(mergedSenses = [], cloudSenses = [], deletedMap = {}) {
  const cloudById = new Map()
  for (const item of Array.isArray(cloudSenses) ? cloudSenses : []) {
    if (item?.id) cloudById.set(item.id, senseSyncSignature(item))
  }
  const toUpsert = []
  const mergedIds = new Set()
  for (const item of Array.isArray(mergedSenses) ? mergedSenses : []) {
    if (!item?.id) continue
    mergedIds.add(item.id)
    const nextSig = senseSyncSignature(item)
    const prevSig = cloudById.get(item.id)
    if (!prevSig || prevSig !== nextSig) {
      toUpsert.push(item)
    }
  }
  const toDelete = []
  for (const cloudItem of Array.isArray(cloudSenses) ? cloudSenses : []) {
    if (cloudItem?.id && !mergedIds.has(cloudItem.id) && deletedMap?.[cloudItem.id]) {
      toDelete.push(cloudItem.id)
    }
  }
  return { toUpsert, toDelete }
}

/**
 * Union-merge local guest senses and cloud senses without data loss.
 * Respects tombstones only when deletedAt is strictly newer than the record.
 */
export function mergeSenses(localSenses = [], cloudSenses = [], deletedMap = {}) {
  const byId = new Map()
  for (const item of Array.isArray(cloudSenses) ? cloudSenses : []) {
    if (!item?.id) continue
    byId.set(item.id, item)
  }
  for (const item of Array.isArray(localSenses) ? localSenses : []) {
    if (!item?.id) continue
    const prev = byId.get(item.id)
    byId.set(item.id, prev ? pickNewerSense(item, prev) : item)
  }
  const merged = []
  for (const [id, item] of byId.entries()) {
    const deletedAt = Number(deletedMap?.[id]) || 0
    if (deletedAt > 0 && deletedAt > recordFreshness(item)) continue
    merged.push(item)
  }
  merged.sort((a, b) => (Number(b.savedAt || b.added || 0) - Number(a.savedAt || a.added || 0)))
  return merged
}

export function mergeReadingProgress(localProg = {}, cloudProg = {}) {
  const completed = { ...(cloudProg?.completed || {}) }
  for (const [id, entry] of Object.entries(localProg?.completed || {})) {
    const prev = completed[id]
    if (!prev || (Number(entry?.completedAt) || 0) >= (Number(prev?.completedAt) || 0)) {
      completed[id] = entry
    }
  }
  const streakDates = [...new Set([
    ...(Array.isArray(cloudProg?.streakDates) ? cloudProg.streakDates : []),
    ...(Array.isArray(localProg?.streakDates) ? localProg.streakDates : []),
  ])].filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort()

  const seenIds = [...new Set([
    ...(Array.isArray(cloudProg?.seenIds) ? cloudProg.seenIds : []),
    ...(Array.isArray(localProg?.seenIds) ? localProg.seenIds : []),
    ...Object.keys(completed),
  ])].filter(x => typeof x === 'string' && x).slice(-2000)

  const localIn = localProg?.inProgress || null
  const cloudIn = cloudProg?.inProgress || null
  const inProgress = !localIn
    ? cloudIn
    : !cloudIn
      ? localIn
      : (Number(localIn.updatedAt) || 0) >= (Number(cloudIn.updatedAt) || 0) ? localIn : cloudIn

  return { completed, streakDates, seenIds, inProgress }
}

/**
 * Builds a unified read-story lookup map from both `completed` and `seenIds`
 * so `buildFeedQueue` immediately filters out any article read on another device.
 */
export function buildCombinedReadMap(readingProgress = {}, seenIds = []) {
  const map = { ...(readingProgress?.completed || {}) }
  const allSeen = [
    ...(Array.isArray(readingProgress?.seenIds) ? readingProgress.seenIds : []),
    ...(Array.isArray(seenIds) ? seenIds : [...(seenIds || [])]),
  ]
  for (const id of allSeen) {
    if (typeof id === 'string' && id && !map[id]) {
      map[id] = { storyId: id, completedAt: 1 }
    }
  }
  return map
}

export function mergePreferences(localPrefs = {}, cloudPrefs = {}) {
  return {
    ...(cloudPrefs && typeof cloudPrefs === 'object' ? cloudPrefs : {}),
    ...(localPrefs && typeof localPrefs === 'object' ? localPrefs : {}),
  }
}

export function mergeReadingTelemetry(localTel = {}, cloudTel = {}) {
  const sessions = { ...(cloudTel?.sessions || {}) }
  for (const [key, entry] of Object.entries(localTel?.sessions || {})) {
    const prev = sessions[key]
    if (!prev) {
      sessions[key] = entry
      continue
    }
    sessions[key] = {
      ...prev,
      ...entry,
      totalWords: Math.max(Number(prev.totalWords) || 0, Number(entry.totalWords) || 0),
      tappedWords: [...new Set([
        ...(Array.isArray(prev.tappedWords) ? prev.tappedWords : []),
        ...(Array.isArray(entry.tappedWords) ? entry.tappedWords : []),
      ])],
      completed: Boolean(prev.completed || entry.completed),
      updatedAt: Math.max(Number(prev.updatedAt) || 0, Number(entry.updatedAt) || 0),
    }
  }
  const localBase = localTel?.baseline || null
  const cloudBase = cloudTel?.baseline || null
  const baseline = !localBase
    ? cloudBase
    : !cloudBase
      ? localBase
      : (Number(localBase.completedAt) || 0) >= (Number(cloudBase.completedAt) || 0) ? localBase : cloudBase
  return { sessions, baseline }
}

function stripUndefined(value) {
  if (Array.isArray(value)) return value.map(stripUndefined).filter(v => v !== undefined)
  if (value && typeof value === 'object') {
    const out = {}
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined) continue
      const clean = stripUndefined(v)
      if (clean !== undefined) out[k] = clean
    }
    return out
  }
  return value
}

/**
 * Produces a compact, rules-compliant Firestore payload for /users/{uid}/senses/{senseId}.
 * Enforces word <= 120 chars and <= 20 top-level keys to satisfy Firestore Security Rules.
 */
export function serializeSenseForFirestore(sense) {
  const word = String(sense?.word || '').trim().slice(0, 120)
  if (!word || !sense?.id) return null
  const now = Date.now()
  return stripUndefined({
    id: String(sense.id).slice(0, 150),
    word,
    lemma: String(sense.lemma || word.toLowerCase()).slice(0, 120),
    definition: String(sense.definition || '').slice(0, 800),
    meaningVi: String(sense.meaningVi || '').slice(0, 800),
    partOfSpeech: String(sense.partOfSpeech || '').slice(0, 40),
    phonetic: String(sense.phonetic || '').slice(0, 80),
    example: String(sense.example || '').slice(0, 500),
    sentence: String(sense.sentence || '').slice(0, 600),
    storyId: String(sense.storyId || '').slice(0, 120),
    storyTitle: String(sense.storyTitle || '').slice(0, 180),
    photoUrl: String(sense.photoUrl || '').slice(0, 600),
    cefr: String(sense.cefr || '').slice(0, 10),
    status: sense.status === 'mastered' ? 'mastered' : 'learning',
    savedAt: Number(sense.savedAt || sense.added) || now,
    updatedAt: Math.max(Number(sense.updatedAt) || 0, Number(sense.fsrs?.last_review) || 0, Number(sense.savedAt || sense.added) || now),
    syncRev: Number(sense.syncRev) > 0 ? Math.floor(Number(sense.syncRev)) : undefined,
    fsrs: sense.fsrs && typeof sense.fsrs === 'object' ? sense.fsrs : null,
  })
}
