// Evidence-based CEFR Reading Profile.
// Never equates saved word count to CEFR level; measures proficiency via
// Paul Nation's 98% reading coverage threshold, CEFR band mastery depth,
// and an optional calibrated baseline checklist.

import cefrWordlist from '../../data/cefr_wordlist.json' with { type: 'json' }

export const INDEPENDENT_COVERAGE_THRESHOLD = 0.98
export const INSTRUCTIONAL_COVERAGE_THRESHOLD = 0.95
export const MIN_COMPLETED_STORIES_FOR_INDEPENDENT = 1
export const MIN_READ_WORDS_FOR_INDEPENDENT = 200

const LEVEL_META = [
  { code: 'A', bandLabel: 'A1–A2' },
  { code: 'B', bandLabel: 'B1–B2' },
  { code: 'C', bandLabel: 'C1–C2' },
]

export const CEFR_DEPTH_BANDS = ['A2', 'B1', 'B2', 'C1', 'C2']

export function levelBandToCode(level) {
  const s = String(level || '').toUpperCase()
  if (s === 'A' || s.startsWith('A1') || s.startsWith('A2')) return 'A'
  if (s === 'C' || s.startsWith('C1') || s.startsWith('C2')) return 'C'
  return 'B'
}

export function countStoryWords(story) {
  const pages = Array.isArray(story?._sourcePages) && story._sourcePages.length
    ? story._sourcePages
    : Array.isArray(story?.pages) ? story.pages : []
  let total = 0
  for (const p of pages) {
    const text = typeof p?.text === 'string' ? p.text.trim() : ''
    if (text) total += text.split(/\s+/).filter(Boolean).length
  }
  return total
}

export function recordTelemetrySession(telemetry, { storyId, level, totalWords, tappedWord = '', completed = false } = {}) {
  const base = telemetry && typeof telemetry === 'object'
    ? telemetry
    : { sessions: {}, baseline: null }
  if (!storyId) return base
  const code = levelBandToCode(level)
  const key = `${storyId}::${code}`
  const prev = base.sessions?.[key] || {
    storyId,
    level: code,
    totalWords: 0,
    tappedWords: [],
    completed: false,
    updatedAt: Date.now(),
  }
  const cleanWord = String(tappedWord || '').trim().toLowerCase()
  const nextTapped = cleanWord && !prev.tappedWords.includes(cleanWord)
    ? [...prev.tappedWords, cleanWord]
    : prev.tappedWords
  const nextCompleted = Boolean(prev.completed || completed)
  // Only count full story totalWords once completed (or keep existing totalWords if already recorded).
  const nextTotal = nextCompleted
    ? Math.max(prev.totalWords || 0, Math.max(0, Number(totalWords) || 0))
    : (prev.totalWords || 0)
  if (nextTotal === prev.totalWords && nextTapped === prev.tappedWords && nextCompleted === prev.completed && base.sessions?.[key]) {
    return base
  }
  return {
    ...base,
    sessions: {
      ...(base.sessions || {}),
      [key]: {
        storyId,
        level: code,
        totalWords: nextTotal,
        tappedWords: nextTapped,
        completed: nextCompleted,
        updatedAt: Date.now(),
      },
    },
  }
}

export function computeLevelCoverage(telemetry) {
  const sessions = Object.values(telemetry?.sessions || {})
  return LEVEL_META.map(({ code, bandLabel }) => {
    const matching = sessions.filter(s => s && s.level === code && (s.completed === true || (s.completed === undefined && Number(s.totalWords) > 0)) && Number(s.totalWords) > 0)
    const totalWords = matching.reduce((sum, s) => sum + Number(s.totalWords || 0), 0)
    const uniqueTapped = matching.reduce(
      (sum, s) => sum + (Array.isArray(s.tappedWords) ? s.tappedWords.length : 0),
      0
    )
    const hasEnoughData = matching.length >= MIN_COMPLETED_STORIES_FOR_INDEPENDENT && totalWords >= MIN_READ_WORDS_FOR_INDEPENDENT
    const coverage = totalWords > 0
      ? Math.max(0, Math.min(1, 1 - uniqueTapped / totalWords))
      : null
    const coveragePct = coverage !== null ? Math.round(coverage * 1000) / 10 : null
    const status = coverage === null
      ? 'No data yet'
      : !hasEnoughData
        ? 'Early reading'
        : coverage >= INDEPENDENT_COVERAGE_THRESHOLD
          ? 'Independent'
          : coverage >= INSTRUCTIONAL_COVERAGE_THRESHOLD
            ? 'Instructional'
            : 'Stretching'
    return {
      code,
      bandLabel,
      sessionsCount: matching.length,
      totalWords,
      uniqueTapped,
      hasEnoughData,
      coverage,
      coveragePct,
      status,
    }
  })
}

export function isSenseCefrMastered(sense) {
  if (!sense) return false
  if (sense.mastered) return true
  const reps = Number(sense?.fsrs?.reps ?? 0)
  const state = Number(sense?.fsrs?.state ?? 0)
  const stability = Number(sense?.fsrs?.stability ?? 0)
  return (reps >= 3 && state === 2) || stability >= 7
}

export function computeCefrBandDepth(senses) {
  const buckets = Object.fromEntries(
    CEFR_DEPTH_BANDS.map(band => [band, { band, learning: 0, mastered: 0, total: 0 }])
  )
  for (const s of Array.isArray(senses) ? senses : []) {
    const raw = String(s?.cefr || '').trim().toUpperCase()
    const band = raw === 'A1' ? 'A2' : CEFR_DEPTH_BANDS.includes(raw) ? raw : null
    if (!band) continue
    const mastered = isSenseCefrMastered(s)
    if (mastered) buckets[band].mastered += 1
    else buckets[band].learning += 1
    buckets[band].total += 1
  }
  return CEFR_DEPTH_BANDS.map(band => buckets[band])
}

export function countMasteredWords(senses) {
  const masteredWords = new Set()
  for (const s of Array.isArray(senses) ? senses : []) {
    if (s?.word && isSenseCefrMastered(s)) masteredWords.add(String(s.word).toLowerCase())
  }
  return masteredWords.size
}

export function estimateReadingStanding({ coverageByLevel, baseline }) {
  const list = Array.isArray(coverageByLevel) ? coverageByLevel : []
  const byCode = Object.fromEntries(list.map(row => [row.code, row]))
  for (const code of ['C', 'B', 'A']) {
    const row = byCode[code]
    if (row && row.status === 'Independent') {
      return {
        label: `Independent at Level ${code} (${row.bandLabel})`,
        source: 'coverage',
        levelCode: code,
      }
    }
  }
  if (baseline?.level) {
    return {
      label: `Baseline estimate: ${baseline.level}`,
      source: 'baseline',
      levelCode: levelBandToCode(baseline.level),
    }
  }
  return {
    label: 'Read a story to calibrate your coverage',
    source: 'none',
    levelCode: null,
  }
}

const CEFR_RANK = { A1: 1, A2: 2, B1: 3, B2: 4, C1: 5, C2: 6 }

function lookupSingleWordCefr(token) {
  const clean = String(token || '').toLowerCase().replace(/^[^a-z]+|[^a-z]+$/g, '')
  if (!clean) return ''
  if (cefrWordlist[clean]) return cefrWordlist[clean]
  const candidates = []
  if (clean.endsWith('ies') && clean.length > 4) candidates.push(`${clean.slice(0, -3)}y`)
  if (clean.endsWith('ied') && clean.length > 4) candidates.push(`${clean.slice(0, -3)}y`)
  if (clean.endsWith('es') && clean.length > 3) candidates.push(clean.slice(0, -2))
  if (clean.endsWith('s') && clean.length > 3) candidates.push(clean.slice(0, -1))
  if (clean.endsWith('ed') && clean.length > 4) {
    candidates.push(clean.slice(0, -2), clean.slice(0, -1))
  }
  if (clean.endsWith('ing') && clean.length > 5) {
    candidates.push(clean.slice(0, -3), `${clean.slice(0, -3)}e`)
  }
  for (const cand of candidates) {
    if (cefrWordlist[cand]) return cefrWordlist[cand]
  }
  return ''
}

/** Resolve a CEFR level (A1–C2) for any saved word or phrase so every word has a level. */
export function resolveWordCefr(word, storedCefr = '') {
  const existing = String(storedCefr || '').trim().toUpperCase()
  if (CEFR_RANK[existing]) return existing
  const raw = String(word || '').trim().toLowerCase()
  if (!raw) return 'B1'
  const direct = lookupSingleWordCefr(raw)
  if (direct) return direct
  const parts = raw.split(/[\s-]+/).filter(Boolean)
  let best = ''
  for (const part of parts) {
    const level = lookupSingleWordCefr(part)
    if (level && (!best || CEFR_RANK[level] > CEFR_RANK[best])) best = level
  }
  if (best) return best
  return raw.length >= 10 ? 'C1' : 'B2'
}
