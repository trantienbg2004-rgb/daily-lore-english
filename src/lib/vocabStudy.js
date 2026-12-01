// Pure helpers for SAGA Words & Review (multi-meaning Context Flashcards).

function escapeRegExp(value) {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function normalizeWordKey(value) {
  return String(value || '').replace(/\s+/g, ' ').trim().toLowerCase()
}

export function normalizeSenseDef(value) {
  return String(value || '').replace(/\s+/g, ' ').trim().toLowerCase()
}

function stableHash(value) {
  let h = 2166136261
  for (let i = 0; i < value.length; i += 1) {
    h ^= value.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0).toString(36)
}

export function makeSenseId(word, definition = '') {
  const w = normalizeWordKey(word)
  const d = normalizeSenseDef(definition)
  return d ? `${w}::${stableHash(d)}` : `${w}::default`
}

export function normalizeSavedWord(item, fallbackDefinition = '') {
  if (!item || typeof item !== 'object') return null
  const word = String(item.word || '').trim()
  if (!word) return null
  const rawDef = String(item.definition || item.meaning || '').trim()
  const rawSentence = String(item.sentence || item.contextSentence || '').trim()
  const isLegacyPlaceholder = /^(Definition not available|Look up this word|Definition unavailable)/i.test(rawDef)
  const isSentenceCopy = Boolean(rawDef && rawSentence && rawDef === rawSentence)
  const definition = rawDef && !isLegacyPlaceholder && !isSentenceCopy ? rawDef : String(fallbackDefinition || '').trim()
  const ts = Number.isFinite(Number(item.savedAt ?? item.added)) ? Number(item.savedAt ?? item.added) : Date.now()
  const id = String(item.id || '').trim() || makeSenseId(word, definition)

  return {
    ...item,
    id,
    word,
    displayWord: String(item.displayWord || word).trim(),
    surface: String(item.surface || '').trim(),
    isPhrase: Boolean(item.isPhrase || /\s/.test(word)),
    definition,
    vietnamese: String(item.vietnamese || item.vi || '').trim(),
    cefr: String(item.cefr || '').trim().toUpperCase(),
    phonetic: String(item.phonetic || '').trim(),
    partOfSpeech: String(item.partOfSpeech || item.pos || '').trim(),
    example: String(item.example || '').trim(),
    sentence: rawSentence,
    storyTitle: String(item.storyTitle || item.articleTitle || '').trim(),
    storyId: String(item.storyId || '').trim(),
    topic: String(item.topic || '').trim(),
    photoUrl: String(item.photoUrl || '').trim(),
    level: String(item.level || '').trim(),
    mastered: Boolean(item.mastered),
    added: ts,
    savedAt: ts,
  }
}

export function migrateSavedWords(rawList, getFallback = () => '') {
  if (!Array.isArray(rawList)) return []
  const out = []
  const seen = new Set()
  const pushItem = entry => {
    const fallback = typeof getFallback === 'function' ? getFallback(entry?.word) : ''
    const norm = normalizeSavedWord(entry, fallback)
    if (!norm) return
    const dedupeKey = `${normalizeWordKey(norm.word)}::${normalizeSenseDef(norm.definition)}`
    if (seen.has(dedupeKey)) return
    seen.add(dedupeKey)
    out.push(norm)
  }
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue
    if (Array.isArray(item.meanings) && item.meanings.length) {
      for (const m of item.meanings) {
        pushItem({
          ...m,
          word: m?.word || item.word,
          phonetic: m?.phonetic || item.phonetic,
        })
      }
    } else {
      pushItem(item)
    }
  }
  return out
}

export function toggleSavedSense(words, payload) {
  const list = Array.isArray(words) ? words : []
  const word = String(payload?.word || '').trim()
  const definition = String(payload?.definition || '').trim()
  if (!word || !definition) return { words: list, saved: false, sense: null }
  const wKey = normalizeWordKey(word)
  const dKey = normalizeSenseDef(definition)
  const existing = list.find(
    item => normalizeWordKey(item.word) === wKey && normalizeSenseDef(item.definition) === dKey
  )
  if (existing) {
    return {
      words: list.filter(item => item.id !== existing.id),
      saved: false,
      sense: existing,
    }
  }
  const now = Number.isFinite(Number(payload?.savedAt)) ? Number(payload.savedAt) : Date.now()
  const sense = normalizeSavedWord({
    id: makeSenseId(word, definition),
    word,
    definition,
    vietnamese: payload?.vietnamese || payload?.vi || '',
    cefr: payload?.cefr || '',
    phonetic: payload?.phonetic || '',
    partOfSpeech: payload?.partOfSpeech || payload?.pos || '',
    example: payload?.example || '',
    sentence: payload?.sentence || payload?.contextSentence || '',
    storyTitle: payload?.storyTitle || payload?.articleTitle || '',
    storyId: payload?.storyId || '',
    topic: payload?.topic || '',
    photoUrl: payload?.photoUrl || '',
    level: payload?.level || '',
    mastered: false,
    added: now,
    savedAt: now,
  })
  return { words: [...list, sense], saved: true, sense }
}

export function removeSavedSense(words, senseId) {
  const list = Array.isArray(words) ? words : []
  if (!senseId) return list
  return list.filter(item => item.id !== senseId && item.word !== senseId)
}

export function groupSavedWords(words) {
  const groups = []
  const byKey = new Map()
  for (const item of Array.isArray(words) ? words : []) {
    if (!item?.word) continue
    const key = normalizeWordKey(item.word)
    let group = byKey.get(key)
    if (!group) {
      group = { key, word: item.word, phonetic: item.phonetic || '', senses: [] }
      byKey.set(key, group)
      groups.push(group)
    }
    if (!group.phonetic && item.phonetic) group.phonetic = item.phonetic
    group.senses.push(item)
  }
  return groups
}

export function countWordStates(words) {
  let learning = 0
  let mastered = 0
  for (const item of Array.isArray(words) ? words : []) {
    if (item?.mastered) mastered += 1
    else learning += 1
  }
  return { total: learning + mastered, learning, mastered }
}

export function filterSavedWords(words, { filter = 'all', query = '' } = {}) {
  const list = Array.isArray(words) ? words : []
  const normalizedQuery = String(query || '').trim().toLowerCase()
  return list.filter(item => {
    if (filter === 'learning' && item.mastered) return false
    if (filter === 'mastered' && !item.mastered) return false
    if (!normalizedQuery) return true
    const haystack = [item.word, item.definition, item.sentence, item.storyTitle]
      .filter(Boolean)
      .join(' ')
      .toLowerCase()
    return haystack.includes(normalizedQuery)
  })
}

// Avoid lookbehind regex so iOS 15 Safari parses cleanly.
export function splitHighlightedContext(sentence, targetWord) {
  const text = String(sentence || '')
  const clean = String(targetWord || '').trim()
  if (!text) return []
  if (!clean) return [{ text, match: false }]

  const isAlpha = ch => /[A-Za-z]/.test(ch || '')
  const candidates = []
  if (/\s/.test(clean)) {
    candidates.push(clean.split(/\s+/).map(escapeRegExp).join('\\s+'))
  } else {
    const escaped = escapeRegExp(clean)
    if (clean.length >= 4 && clean.endsWith('e')) {
      candidates.push(`${escapeRegExp(clean.slice(0, -1))}(?:ed|es|er|est|ing)`)
      candidates.push(`${escaped}(?:s|d)`)
    } else if (clean.length >= 4 && clean.endsWith('y')) {
      candidates.push(`${escapeRegExp(clean.slice(0, -1))}(?:ies|ied|ier|iest)`)
      candidates.push(`${escaped}(?:s|ed|ing|er|est)`)
    } else if (clean.length >= 3) {
      candidates.push(`${escaped}(?:s|es|ed|d|ing|er|est)`)
    }
    candidates.push(escaped)
  }

  const regex = new RegExp(candidates.join('|'), 'gi')
  const segments = []
  let lastIndex = 0
  let match

  while ((match = regex.exec(text)) !== null) {
    const start = match.index
    const end = start + match[0].length
    const prevChar = start > 0 ? text[start - 1] : ''
    const nextChar = end < text.length ? text[end] : ''
    if (isAlpha(prevChar) || isAlpha(nextChar)) continue
    if (start > lastIndex) {
      segments.push({ text: text.slice(lastIndex, start), match: false })
    }
    segments.push({ text: match[0], match: true })
    lastIndex = end
  }

  if (lastIndex < text.length) {
    segments.push({ text: text.slice(lastIndex), match: false })
  }
  return segments.length ? segments : [{ text, match: false }]
}

export function buildReviewDeckKeys(words, mode = 'learning') {
  const list = Array.isArray(words) ? words : []
  if (mode === 'mastered') {
    return list.filter(item => Boolean(item?.mastered)).map(item => item.word)
  }
  return list.filter(item => !item?.mastered).map(item => item.word)
}

export function buildReviewSenseKeys(words, mode = 'learning') {
  const list = Array.isArray(words) ? words : []
  if (mode === 'mastered') {
    return list.filter(item => Boolean(item?.mastered)).map(item => item.id)
  }
  return list.filter(item => !item?.mastered).map(item => item.id)
}

export function shuffleDeckKeys(keys, rng = Math.random) {
  const arr = Array.isArray(keys) ? [...keys] : []
  if (arr.length <= 1) return arr
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1))
    ;[arr[i], arr[j]] = [arr[j], arr[i]]
  }
  // Guarantee a visible order change when shuffling >= 2 distinct keys.
  const sameOrder = arr.every((val, idx) => val === keys[idx])
  if (sameOrder) {
    arr.push(arr.shift())
  }
  return arr
}

/** Resolve an existing local article image URL for a saved vocabulary word, or '' for monogram fallback. */
export function resolveFlashcardImage(word, { stories = [], catalogById = null, poolCache = null, getStoryId = null, getHeadline = null } = {}) {
  if (!word) return ''
  const direct = String(word.photoUrl || word.imageUrl || '').trim()
  if (direct) return direct
  const sid = String(word.storyId || word.articleId || '').trim()
  const title = String(word.articleTitle || word.storyTitle || word.sourceTitle || '').trim()
  const idOf = s => (getStoryId ? getStoryId(s) : (s?.id || s?.slug || ''))
  const titleOf = s => (getHeadline ? getHeadline(s) : (s?.title || s?.headline || ''))
  const imageOf = s => s?.pages?.find(p => p?.image)?.image || s?.image || s?.coverImage || ''
  const match = s => Boolean(s) && ((sid && idOf(s) === sid) || (title && titleOf(s) === title))

  const fromCatalog = (sid && catalogById instanceof Map && catalogById.get(sid))
    || (Array.isArray(stories) ? stories.find(match) : null)
    || (catalogById instanceof Map ? [...catalogById.values()].find(match) : null)
  const catalogImg = imageOf(fromCatalog)
  if (catalogImg) return catalogImg

  if (poolCache instanceof Map) {
    for (const items of poolCache.values()) {
      const hit = Array.isArray(items) ? items.find(match) : null
      const hitImg = imageOf(hit)
      if (hitImg) return hitImg
    }
  }
  return ''
}
