// SAGA Spaced Repetition Scheduler powered by ts-fsrs.
import { createEmptyCard, fsrs, Rating } from 'ts-fsrs'
import { isSenseMastered } from './vocabDb.js'

const scheduler = fsrs()

export const SRS_GRADES = Object.freeze({
  again: Rating.Again,
  hard: Rating.Hard,
  good: Rating.Good,
})

export function toFsrsCard(sense, now = Date.now()) {
  const f = sense?.fsrs
  if (!f || typeof f !== 'object' || (f.reps === 0 && f.state === 0 && !f.last_review)) {
    return createEmptyCard(new Date(Number.isFinite(Number(f?.due)) ? Number(f.due) : now))
  }
  const base = createEmptyCard(new Date(now))
  return {
    ...base,
    due: new Date(Number.isFinite(Number(f.due)) ? Number(f.due) : now),
    stability: Number(f.stability) || 0,
    difficulty: Number(f.difficulty) || 0,
    elapsed_days: Number(f.elapsed_days) || 0,
    scheduled_days: Number(f.scheduled_days) || 0,
    reps: Number(f.reps) || 0,
    lapses: Number(f.lapses) || 0,
    state: Number(f.state) || 0,
    last_review: f.last_review ? new Date(Number(f.last_review)) : undefined,
  }
}

export function fromFsrsCard(card) {
  return {
    state: Number(card.state) || 0,
    due: card.due instanceof Date ? card.due.getTime() : Number(card.due) || Date.now(),
    stability: Number(card.stability) || 0,
    difficulty: Number(card.difficulty) || 0,
    elapsed_days: Number(card.elapsed_days) || 0,
    scheduled_days: Number(card.scheduled_days) || 0,
    reps: Number(card.reps) || 0,
    lapses: Number(card.lapses) || 0,
    last_review: card.last_review instanceof Date ? card.last_review.getTime() : null,
  }
}

export function formatIntervalLabel(dueMs, nowMs = Date.now()) {
  const diffMs = Math.max(0, Number(dueMs) - Number(nowMs))
  const mins = Math.round(diffMs / 60000)
  if (mins < 1) return '<1m'
  if (mins < 60) return `${mins}m`
  const hours = Math.round(diffMs / 3600000)
  if (hours < 24) return `${hours}h`
  const days = Math.round(diffMs / 86400000)
  if (days < 14) return `${days}d`
  if (days < 60) return `${Math.round(days / 7)}w`
  if (days < 365) return `${Math.round(days / 30)}mo`
  return `${(days / 365).toFixed(1).replace(/\.0$/, '')}y`
}

export function previewReviewIntervals(sense, now = Date.now()) {
  const card = toFsrsCard(sense, now)
  const record = scheduler.repeat(card, new Date(now))
  return {
    again: formatIntervalLabel(record[Rating.Again].card.due.getTime(), now),
    hard: formatIntervalLabel(record[Rating.Hard].card.due.getTime(), now),
    good: formatIntervalLabel(record[Rating.Good].card.due.getTime(), now),
  }
}

export function rateSense(sense, gradeKey, now = Date.now()) {
  const rating = SRS_GRADES[gradeKey] ?? Rating.Good
  const card = toFsrsCard(sense, now)
  const record = scheduler.repeat(card, new Date(now))
  const nextFsrs = fromFsrsCard(record[rating].card)
  return {
    ...sense,
    fsrs: nextFsrs,
    mastered: Boolean(nextFsrs.reps >= 3 && nextFsrs.state === 2),
  }
}

export function buildDueReviewQueue(senses, { now = Date.now(), practiceAhead = false } = {}) {
  const list = Array.isArray(senses) ? senses.filter(s => s?.id) : []
  if (practiceAhead) {
    return [...list]
      .sort((a, b) => (Number(a.fsrs?.due) || 0) - (Number(b.fsrs?.due) || 0))
      .map(s => s.id)
  }
  return list
    .filter(s => {
      const due = Number(s.fsrs?.due)
      if (!Number.isFinite(due)) return !isSenseMastered(s)
      return due <= now
    })
    .sort((a, b) => (Number(a.fsrs?.due) || 0) - (Number(b.fsrs?.due) || 0))
    .map(s => s.id)
}
