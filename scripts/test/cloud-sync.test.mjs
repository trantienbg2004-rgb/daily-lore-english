import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildCombinedReadMap,
  mergePreferences,
  mergeReadingProgress,
  mergeReadingTelemetry,
  mergeSenses,
  readFirebaseEnvConfig,
  sanitizeSenseDocId,
  serializeSenseForFirestore,
} from '../../src/lib/cloudSyncMerge.js'
import { buildFeedQueue } from '../../src/lib/feedQueue.js'

test('readFirebaseEnvConfig returns null when VITE_FIREBASE_* env vars are missing (Local-First fallback)', () => {
  assert.equal(readFirebaseEnvConfig({}), null)
  assert.equal(readFirebaseEnvConfig({ VITE_FIREBASE_API_KEY: 'k' }), null)
  const valid = readFirebaseEnvConfig({
    VITE_FIREBASE_API_KEY: 'AIzaTest',
    VITE_FIREBASE_AUTH_DOMAIN: 'saga-english.firebaseapp.com',
    VITE_FIREBASE_PROJECT_ID: 'saga-english',
    VITE_FIREBASE_APP_ID: '1:123:web:abc',
  })
  assert.equal(valid.projectId, 'saga-english')
  assert.equal(valid.authDomain, 'saga-english.firebaseapp.com')
})

test('mergeSenses preserves guest words on first sign-in and keeps newer FSRS review progress', () => {
  const guest = [
    { id: 'w1::def1', word: 'resilient', savedAt: 1000, status: 'learning', fsrs: { reps: 1, last_review: 1500 } },
    { id: 'w2::def2', word: 'archive', savedAt: 1100, status: 'learning', fsrs: { reps: 0 } },
    { id: 'w3::def3', word: 'civic', savedAt: 1200, status: 'learning', fsrs: { reps: 0 } },
  ]
  const cloud = [
    { id: 'w1::def1', word: 'resilient', savedAt: 1000, status: 'mastered', fsrs: { reps: 4, last_review: 2500 } },
    { id: 'w4::def4', word: 'sovereign', savedAt: 900, status: 'learning', fsrs: { reps: 1 } },
  ]
  const merged = mergeSenses(guest, cloud)
  assert.equal(merged.length, 4)
  const w1 = merged.find(x => x.id === 'w1::def1')
  assert.equal(w1.status, 'mastered')
  assert.equal(w1.fsrs.reps, 4)
  assert.ok(merged.some(x => x.id === 'w2::def2'))
  assert.ok(merged.some(x => x.id === 'w3::def3'))
  assert.ok(merged.some(x => x.id === 'w4::def4'))
})

test('mergeSenses respects newer deletion tombstones without deleting freshly re-saved words', () => {
  const local = [{ id: 'a::1', word: 'alpha', savedAt: 2000 }]
  const cloud = [
    { id: 'a::1', word: 'alpha', savedAt: 1000 },
    { id: 'b::1', word: 'beta', savedAt: 1000 },
  ]
  const merged = mergeSenses(local, cloud, { 'a::1': 1500, 'b::1': 1500 })
  assert.deepEqual(merged.map(x => x.id), ['a::1'])
})

test('mergeReadingProgress, mergePreferences, mergeReadingTelemetry union cleanly', () => {
  const prog = mergeReadingProgress(
    { completed: { s1: { completedAt: 10 } }, streakDates: ['2026-12-01'], inProgress: { storyId: 's2', updatedAt: 50 } },
    { completed: { s3: { completedAt: 20 } }, streakDates: ['2026-12-02'], inProgress: { storyId: 's1', updatedAt: 40 } },
  )
  assert.deepEqual(Object.keys(prog.completed).sort(), ['s1', 's3'])
  assert.deepEqual(prog.streakDates, ['2026-12-01', '2026-12-02'])
  assert.equal(prog.inProgress.storyId, 's2')

  const prefs = mergePreferences({ defaultLevel: 'C' }, { defaultLevel: 'B', speechRate: 1.25 })
  assert.equal(prefs.defaultLevel, 'C')
  assert.equal(prefs.speechRate, 1.25)

  const tel = mergeReadingTelemetry(
    { sessions: { k1: { totalWords: 300, tappedWords: ['a'], completed: false, updatedAt: 10 } } },
    { sessions: { k1: { totalWords: 320, tappedWords: ['b'], completed: true, updatedAt: 20 } } },
  )
  assert.equal(tel.sessions.k1.totalWords, 320)
  assert.deepEqual(tel.sessions.k1.tappedWords.sort(), ['a', 'b'])
  assert.equal(tel.sessions.k1.completed, true)
})

test('serializeSenseForFirestore enforces Firestore security rule field limits', () => {
  const docId = sanitizeSenseDocId('word/with.dots::def')
  assert.ok(!docId.includes('/'))
  assert.ok(docId.length <= 150)

  const payload = serializeSenseForFirestore({
    id: 'resilient::1',
    word: 'x'.repeat(200),
    definition: 'able to recover',
    extraIgnored: undefined,
  })
  assert.equal(payload.word.length, 120)
  assert.ok(Object.keys(payload).length <= 20)
})

test('synced seenIds + completed stories immediately filter out old read articles in buildFeedQueue', () => {
  const mergedProg = mergeReadingProgress(
    { completed: { 'saga-wiki:1': { completedAt: 100 } }, seenIds: ['saga-wiki:2'], streakDates: ['2026-12-01'] },
    { completed: { 'saga-wiki:3': { completedAt: 200 } }, seenIds: ['saga-wiki:4'], streakDates: ['2026-12-02'] },
  )
  assert.deepEqual(mergedProg.seenIds.sort(), ['saga-wiki:1', 'saga-wiki:2', 'saga-wiki:3', 'saga-wiki:4'])
  const readMap = buildCombinedReadMap(mergedProg, mergedProg.seenIds)
  const catalog = [
    { sourceUrl: 'saga-wiki:1', title: 'Read 1', category: 'Economy', publishedAt: '2026-12-02T00:00:00Z' },
    { sourceUrl: 'saga-wiki:2', title: 'Seen 2', category: 'Economy', publishedAt: '2026-12-02T00:00:00Z' },
    { sourceUrl: 'saga-wiki:3', title: 'Cloud Completed 3', category: 'Society', publishedAt: '2026-12-02T00:00:00Z' },
    { sourceUrl: 'saga-wiki:4', title: 'Cloud Seen 4', category: 'Culture', publishedAt: '2026-12-02T00:00:00Z' },
    { sourceUrl: 'saga-wiki:5', title: 'Unread Fresh 5', category: 'Environment', publishedAt: '2026-12-02T00:00:00Z' },
  ]
  const queue = buildFeedQueue(catalog, readMap)
  assert.deepEqual(queue.map(s => s.sourceUrl), ['saga-wiki:5'])
})
