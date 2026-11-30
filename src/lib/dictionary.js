// SAGA 2-Tier Static Dictionary Engine (Tier 1: 0ms build-time contextual glossary,
// Tier 2: lemmatized fallback with 500-entry localStorage LRU cache).

const DEFAULT_CACHE_KEY = 'sagaDictCacheV1'
const DEFAULT_MAX_ENTRIES = 500

export function normalizeToken(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[’‘]/gu, "'")
    .replace(/[–—]/gu, '-')
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/gu, '')
    .replace(/'s$/u, '')
    .replace(/'$/u, '')
    .replace(/\s+/gu, ' ')
}

function normalizeDefKey(value) {
  return String(value || '').replace(/\s+/gu, ' ').trim().toLowerCase()
}

export function lemmatizeCandidates(rawToken) {
  const token = normalizeToken(rawToken)
  if (!token) return []
  const out = []
  const add = cand => {
    if (cand && cand.length >= 2 && cand !== token && !out.includes(cand)) out.push(cand)
  }

  // -ies -> -y (cities -> city, carries -> carry)
  if (token.length > 4 && token.endsWith('ies')) {
    add(token.slice(0, -3) + 'y')
  }
  // -ied -> -y (carried -> carry, studied -> study)
  if (token.length > 4 && token.endsWith('ied')) {
    add(token.slice(0, -3) + 'y')
  }
  // -ier / -iest -> -y (happier -> happy, heaviest -> heavy)
  if (token.length > 4 && token.endsWith('ier')) {
    add(token.slice(0, -3) + 'y')
  }
  if (token.length > 5 && token.endsWith('iest')) {
    add(token.slice(0, -4) + 'y')
  }
  // -ed (stopped -> stop, deployed -> deploy, moved -> move)
  if (token.length > 3 && token.endsWith('ed')) {
    const stem = token.slice(0, -2)
    if (stem.length >= 3 && stem[stem.length - 1] === stem[stem.length - 2] && /[bcdfghjklmnpqrstvwxz]/.test(stem[stem.length - 1])) {
      add(stem.slice(0, -1))
    }
    add(stem)
    add(stem + 'e')
  }
  // -ing (running -> run, deploying -> deploy, making -> make, dying -> die)
  if (token.length > 4 && token.endsWith('ing')) {
    const stem = token.slice(0, -3)
    if (stem.length >= 3 && stem[stem.length - 1] === stem[stem.length - 2] && /[bcdfghjklmnpqrstvwxz]/.test(stem[stem.length - 1])) {
      add(stem.slice(0, -1))
    }
    if (token.endsWith('ying') && token.length > 4) {
      add(token.slice(0, -4) + 'ie')
    }
    add(stem)
    add(stem + 'e')
  }
  // -es / -s (casings -> casing, boxes -> box, watches -> watch)
  if (token.length > 3 && token.endsWith('es')) {
    add(token.slice(0, -2))
    add(token.slice(0, -1))
  } else if (token.length > 2 && token.endsWith('s') && !token.endsWith('ss')) {
    add(token.slice(0, -1))
  }
  // -ly (rapidly -> rapid, easily -> easy, probably -> probable)
  if (token.length > 4 && token.endsWith('ly')) {
    if (token.endsWith('ily') && token.length > 4) add(token.slice(0, -3) + 'y')
    if (token.endsWith('bly') && token.length > 4) add(token.slice(0, -1) + 'e')
    add(token.slice(0, -2))
  }
  // -er / -est (bigger -> big, faster -> fast, larger -> large)
  if (token.length > 4 && token.endsWith('er')) {
    const stem = token.slice(0, -2)
    if (stem.length >= 3 && stem[stem.length - 1] === stem[stem.length - 2] && /[bcdfghjklmnpqrstvwxz]/.test(stem[stem.length - 1])) {
      add(stem.slice(0, -1))
    }
    add(stem)
    add(stem + 'e')
  }
  if (token.length > 5 && token.endsWith('est')) {
    const stem = token.slice(0, -3)
    if (stem.length >= 3 && stem[stem.length - 1] === stem[stem.length - 2] && /[bcdfghjklmnpqrstvwxz]/.test(stem[stem.length - 1])) {
      add(stem.slice(0, -1))
    }
    add(stem)
    add(stem + 'e')
  }

  return out
}

function buildGlossaryLookupMap(glossary) {
  if (!glossary) return null
  if (Array.isArray(glossary)) {
    if (!glossary.length) return null
    const map = Object.create(null)
    for (const item of glossary) {
      if (!item || typeof item !== 'object') continue
      const lemma = normalizeToken(item.lemma || item.surface)
      const en = String(item.en || item.en_def || item.definition || '').trim()
      if (!lemma || !en) continue
      const entry = {
        lemma,
        ipa: String(item.ipa || '').trim(),
        pos: String(item.pos || item.partOfSpeech || '').trim().toLowerCase(),
        cefr: String(item.cefr || '').trim().toUpperCase(),
        en,
        vi: String(item.vi || item.vi_context || '').trim(),
      }
      map[lemma] = entry
      const surf = normalizeToken(item.surface)
      if (surf && surf !== lemma && !map[surf]) map[surf] = entry
    }
    return Object.keys(map).length ? map : null
  }
  if (typeof glossary === 'object') {
    const keys = Object.keys(glossary)
    if (!keys.length) return null
    const map = Object.create(null)
    for (const rawKey of keys) {
      const item = glossary[rawKey]
      if (!item || typeof item !== 'object') continue
      const lemma = normalizeToken(item.lemma || rawKey)
      const en = String(item.en || item.en_def || item.definition || '').trim()
      if (!lemma || !en) continue
      map[lemma] = {
        lemma,
        ipa: String(item.ipa || '').trim(),
        pos: String(item.pos || item.partOfSpeech || '').trim().toLowerCase(),
        cefr: String(item.cefr || '').trim().toUpperCase(),
        en,
        vi: String(item.vi || item.vi_context || '').trim(),
      }
    }
    return Object.keys(map).length ? map : null
  }
  return null
}

/**
 * Tier 1 (0ms synchronous): Resolve a tapped token against story.glossary + story.inflections
 * with morphological lemmatization fallback.
 */
export function resolveTier1Contextual(rawToken, story) {
  const token = normalizeToken(rawToken)
  if (!token || !story) return null
  const map = buildGlossaryLookupMap(story.glossary)
  if (!map) return null

  const formatHit = hit => ({
    tier: 1,
    contextual: true,
    surface: String(rawToken || token).trim(),
    lemma: hit.lemma,
    ipa: hit.ipa,
    pos: hit.pos,
    cefr: hit.cefr,
    en: hit.en,
    en_def: hit.en,
    vi: hit.vi,
    options: [
      {
        definition: hit.en,
        en_def: hit.en,
        vi: hit.vi,
        partOfSpeech: hit.pos,
        phonetic: hit.ipa,
        cefr: hit.cefr,
        contextual: true,
        example: '',
      },
    ],
  })

  // 1. Direct match
  if (map[token]) return formatHit(map[token])

  // 2. Explicit inflections map
  const inf = story.inflections
  if (inf && typeof inf === 'object') {
    const mapped = normalizeToken(inf[token])
    if (mapped && map[mapped]) return formatHit(map[mapped])
  }

  // 3. Built-in morphological lemmatizer
  for (const candidate of lemmatizeCandidates(token)) {
    if (map[candidate]) return formatHit(map[candidate])
  }

  return null
}

/**
 * Merge a Tier 1 contextual entry (first) with deduplicated Tier 2 fallback definitions.
 */
export function mergeDictionarySenses(tier1Entry, tier2Result) {
  const options = []
  const seen = new Set()

  if (tier1Entry && tier1Entry.en) {
    seen.add(normalizeDefKey(tier1Entry.en))
    options.push({
      definition: tier1Entry.en,
      en_def: tier1Entry.en,
      vi: tier1Entry.vi || '',
      partOfSpeech: tier1Entry.pos || '',
      phonetic: tier1Entry.ipa || '',
      cefr: tier1Entry.cefr || '',
      contextual: true,
      example: '',
    })
  }

  const tier2Opts = Array.isArray(tier2Result?.options) ? tier2Result.options : []
  for (const opt of tier2Opts) {
    const def = String(opt?.en_def || opt?.definition || '').trim()
    const key = normalizeDefKey(def)
    if (!def || seen.has(key)) continue
    seen.add(key)
    options.push({
      definition: def,
      en_def: def,
      vi: String(opt?.vi || '').trim(),
      partOfSpeech: String(opt?.partOfSpeech || opt?.pos || tier2Result?.pos || '').trim().toLowerCase(),
      phonetic: String(opt?.phonetic || tier2Result?.ipa || tier1Entry?.ipa || '').trim(),
      cefr: String(opt?.cefr || '').trim().toUpperCase(),
      contextual: false,
      example: String(opt?.example || '').trim(),
    })
  }

  return {
    tier: tier1Entry ? 1 : (tier2Result?.tier ?? 2),
    surface: tier1Entry?.surface || tier2Result?.surface || '',
    lemma: tier1Entry?.lemma || tier2Result?.lemma || '',
    ipa: tier1Entry?.ipa || tier2Result?.ipa || '',
    pos: tier1Entry?.pos || tier2Result?.pos || '',
    cefr: tier1Entry?.cefr || tier2Result?.cefr || '',
    en_def: tier1Entry?.en || tier2Result?.en_def || options[0]?.definition || '',
    vi: tier1Entry?.vi || '',
    options,
  }
}

/**
 * Persistent LRU cache (default 500 entries) backed by localStorage with safe fallback.
 */
export function createDictionaryCache({
  storage = typeof localStorage === 'undefined' ? null : localStorage,
  maxEntries = DEFAULT_MAX_ENTRIES,
  key = DEFAULT_CACHE_KEY,
} = {}) {
  const mem = new Map()
  let hydrated = false

  const hydrate = () => {
    if (hydrated) return
    hydrated = true
    if (!storage) return
    try {
      const raw = storage.getItem(key)
      if (!raw) return
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) {
        for (const pair of parsed) {
          if (Array.isArray(pair) && typeof pair[0] === 'string' && pair[1] && typeof pair[1] === 'object') {
            mem.set(pair[0], pair[1])
          }
        }
      }
    } catch {
      // Ignore malformed cache or private-mode storage errors
    }
  }

  const persist = () => {
    if (!storage) return
    try {
      storage.setItem(key, JSON.stringify([...mem.entries()]))
    } catch {
      // Ignore quota / private-mode storage errors
    }
  }

  return {
    get(rawTerm) {
      hydrate()
      const k = normalizeToken(rawTerm)
      if (!k || !mem.has(k)) return null
      const val = mem.get(k)
      // Refresh LRU order
      mem.delete(k)
      mem.set(k, val)
      return val
    },
    set(rawTerm, value) {
      hydrate()
      const k = normalizeToken(rawTerm)
      if (!k || !value || typeof value !== 'object') return
      if (mem.has(k)) mem.delete(k)
      mem.set(k, value)
      while (mem.size > maxEntries) {
        const oldest = mem.keys().next().value
        mem.delete(oldest)
      }
      persist()
    },
    size() {
      hydrate()
      return mem.size
    },
    clear() {
      mem.clear()
      hydrated = true
      if (storage) {
        try { storage.removeItem(key) } catch { /* ignore */ }
      }
    },
  }
}
