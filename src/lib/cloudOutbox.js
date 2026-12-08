// Per-UID Durable Outbox & In-Flight Operation Acknowledgement Protocol (BUG-003).
// Every local mutation receives a monotonic localRev and globally unique opId.
// Acknowledgement removes an entry ONLY if the current opId still matches sentOpId.

let opSeq = 0

export function createOutboxState(raw) {
  const ops = raw?.ops && typeof raw.ops === 'object' ? { ...raw.ops } : {}
  const localRev = Number(raw?.localRev) > 0 ? Math.floor(Number(raw.localRev)) : 0
  return { ops, localRev }
}

export function nextOpId(localRev) {
  opSeq = (opSeq + 1) % 1_000_000
  const rand = Math.random().toString(36).slice(2, 8)
  return `${Date.now()}_${localRev}_${opSeq}_${rand}`
}

export function senseOpKey(senseId) {
  return `sense:${String(senseId || '')}`
}

export function metaOpKey(docId) {
  return `meta:${String(docId || '')}`
}

export function enqueueSenseUpsert(outbox, sense) {
  if (!sense?.id) return outbox
  const base = createOutboxState(outbox)
  const localRev = base.localRev + 1
  const key = senseOpKey(sense.id)
  const now = Date.now()
  const prev = base.ops[key]
  return {
    localRev,
    ops: {
      ...base.ops,
      [key]: {
        opId: nextOpId(localRev),
        localRev,
        kind: 'upsert_sense',
        targetId: sense.id,
        payload: { ...sense, syncRev: localRev },
        createdAt: prev?.createdAt || now,
        updatedAt: now,
        attempts: 0,
        lastError: null,
      },
    },
  }
}

export function enqueueSenseDelete(outbox, senseId) {
  if (!senseId) return outbox
  const base = createOutboxState(outbox)
  const localRev = base.localRev + 1
  const key = senseOpKey(senseId)
  const now = Date.now()
  const prev = base.ops[key]
  return {
    localRev,
    ops: {
      ...base.ops,
      [key]: {
        opId: nextOpId(localRev),
        localRev,
        kind: 'delete_sense',
        targetId: senseId,
        payload: null,
        createdAt: prev?.createdAt || now,
        updatedAt: now,
        attempts: 0,
        lastError: null,
      },
    },
  }
}

export function enqueueMetaUpsert(outbox, docId, payload) {
  if (!['preferences', 'readingProgress', 'readingTelemetry'].includes(docId)) return outbox
  const base = createOutboxState(outbox)
  const localRev = base.localRev + 1
  const key = metaOpKey(docId)
  const now = Date.now()
  const prev = base.ops[key]
  return {
    localRev,
    ops: {
      ...base.ops,
      [key]: {
        opId: nextOpId(localRev),
        localRev,
        kind: 'upsert_meta',
        targetId: docId,
        payload: payload ? { ...payload } : {},
        createdAt: prev?.createdAt || now,
        updatedAt: now,
        attempts: 0,
        lastError: null,
      },
    },
  }
}

export function acknowledgeSentOps(outbox, ackedList = []) {
  const base = createOutboxState(outbox)
  const nextOps = { ...base.ops }
  let removed = 0
  for (const item of ackedList) {
    const key = item?.key
    const sentOpId = item?.sentOpId
    if (!key || !sentOpId) continue
    if (nextOps[key]?.opId === sentOpId) {
      delete nextOps[key]
      removed += 1
    }
  }
  return { localRev: base.localRev, ops: nextOps, removed }
}

export function markOpsFailed(outbox, failedList = [], errorReason = 'sync-failed', now = Date.now()) {
  const base = createOutboxState(outbox)
  const nextOps = { ...base.ops }
  for (const item of failedList) {
    const key = item?.key
    const sentOpId = item?.sentOpId
    if (!key || !sentOpId) continue
    const cur = nextOps[key]
    if (cur && cur.opId === sentOpId) {
      const nextAttempts = (Number(cur.attempts) || 0) + 1
      const backoffMs = Math.min(300_000, 2000 * Math.pow(2, Math.min(nextAttempts - 1, 6)))
      nextOps[key] = {
        ...cur,
        attempts: nextAttempts,
        lastFailedAt: now,
        nextRetryAt: now + backoffMs,
        lastError: String(errorReason || 'sync-failed'),
      }
    }
  }
  return { localRev: base.localRev, ops: nextOps }
}

export function resetOutboxBackoff(outbox) {
  const base = createOutboxState(outbox)
  const nextOps = {}
  for (const [k, op] of Object.entries(base.ops)) {
    nextOps[k] = op ? { ...op, nextRetryAt: 0 } : op
  }
  return { localRev: base.localRev, ops: nextOps }
}

export function countPendingOps(outbox) {
  return Object.keys(outbox?.ops || {}).length
}

export function applyOutboxOverlayToSenses(senses = [], outbox = null) {
  const ops = outbox?.ops || {}
  if (!Object.keys(ops).length) return senses
  const byId = new Map()
  for (const s of Array.isArray(senses) ? senses : []) {
    if (s?.id) byId.set(s.id, s)
  }
  for (const op of Object.values(ops)) {
    if (!op?.targetId) continue
    if (op.kind === 'delete_sense') {
      byId.delete(op.targetId)
    } else if (op.kind === 'upsert_sense' && op.payload) {
      byId.set(op.targetId, op.payload)
    }
  }
  return [...byId.values()].sort((a, b) => (Number(b.savedAt || b.added || 0) - Number(a.savedAt || a.added || 0)))
}
