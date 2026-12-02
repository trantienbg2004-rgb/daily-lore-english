#!/usr/bin/env node
/**
 * SAGA Google AI Studio Batch Preparer (0-API-Token Track 2).
 *
 * Pre-selects unread, topic-balanced Wikipedia candidates from data/wiki_queue.json,
 * verifies 5-6 real non-diagram photographs via 3-tier media search + Mathematical
 * Pixel Diagram Detector, caches the verified photo metadata in
 * content-inbox/.studio-cache.json, and writes a copy-paste-ready prompt to
 * content-inbox/prompt-ready.txt.
 *
 * Usage:
 *   npm run studio:prepare
 *   npm run studio:prepare -- --count=5 --max-pages=6
 *   npm run studio:prepare -- --topic="Health" --count=5
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { WIKI_TOPICS } from './wiki/discovery.mjs'
import { fetchWikipediaParsePage } from './wiki/source.mjs'
import { collectTwoTierArticlePhotos, formatCompleteCaption } from './wiki/batch-media.mjs'
import { readWikiCatalog } from './wiki/catalog.mjs'
import { CONTRACT_MAX_PAGES, CONTRACT_MIN_PAGES, CONTRACT_PAGE_WORD_BOUNDS } from './lib/storyContract.mjs'
import { createBrowserPixelDecoder, inspectImageUrlPixels } from './lib/pixelDiagramDetector.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_QUEUE_FILE = path.join(ROOT, 'data', 'wiki_queue.json')
const DEFAULT_INBOX_DIR = path.join(ROOT, 'content-inbox')
export const STUDIO_CACHE_FILENAME = '.studio-cache.json'
export const STUDIO_PROMPT_FILENAME = 'prompt-ready.txt'

const normTitle = s => String(s || '').trim().toLowerCase()

function trimEvidenceWords(parsed, maxWords = 520) {
  const chunks = []
  let words = 0
  for (const sec of parsed?.sections || []) {
    const heading = String(sec?.heading || 'Lead').trim()
    const text = String(sec?.text || '').replace(/\s+/g, ' ').trim()
    if (!text) continue
    const tokens = text.split(' ')
    const remaining = maxWords - words
    if (remaining <= 20) break
    const slice = tokens.slice(0, remaining).join(' ')
    chunks.push(`[${heading}] ${slice}`)
    words += Math.min(tokens.length, remaining)
  }
  return chunks.join('\n')
}

export function buildStudioMasterPrompt(preparedArticles) {
  const header = `You are a senior English magazine editor for SAGA (an archival English reading app).
Write ${preparedArticles.length} complete, publication-ready articles in STRICT JSON format based ONLY on the Wikipedia source notes below.

HARD REQUIREMENTS (EVERY ARTICLE IS AUTOMATICALLY VALIDATED — ZERO EXCEPTIONS):
1. OUTPUT FORMAT: Return ONLY a valid JSON array of ${preparedArticles.length} objects. No intro text, no explanations, no markdown notes outside the JSON.
2. EXACT SCHEMA PER ARTICLE:
   {
     "wikipediaTitle": "<EXACT wikipediaTitle provided below>",
     "topic": "<EXACT topic provided below>",
     "variants": {
       "A1-A2": { "headline": "<5-10 words, <= 65 chars>", "pages": [ { "text": "..." } ] },
       "B1-B2": { "headline": "<5-10 words, <= 65 chars>", "pages": [ { "text": "..." } ] },
       "C1-C2": { "headline": "<5-10 words, <= 65 chars>", "pages": [ { "text": "..." } ] }
     }
   }
3. PAGE COUNT LOCK: Each article specifies an exact "pageCount" (5 or 6). ALL THREE levels ("A1-A2", "B1-B2", "C1-C2") MUST have EXACTLY that number of pages. Never output image URLs (verified photos are attached automatically).
4. PER-PAGE WORD DENSITY (CRITICAL):
   - EVERY SINGLE PAGE in A1-A2, B1-B2, and C1-C2 MUST be **65 to 90 words** (strict contract floor: ${CONTRACT_PAGE_WORD_BOUNDS.min} words, ceiling: ${CONTRACT_PAGE_WORD_BOUNDS.max} words).
   - Write 3 to 5 complete sentences ending cleanly with ".", "!", or "?" per page so the reading screen fills cleanly without empty whitespace.
5. STRICT CEFR SEPARATION (EACH LEVEL MUST SOUND GENUINELY DIFFERENT):
   - A1-A2 (Beginner): Very simple everyday words, concrete facts, active voice, short clear sentences (8-12 words/sentence, FKGL ~3.8-6.0). Avoid abstract/academic vocabulary.
   - B1-B2 (Intermediate): Clear journalistic explanations, causes & effects, natural connectors (13-17 words/sentence, FKGL ~7.5-10.5).
   - C1-C2 (Advanced): Rich, analytical magazine prose, precise vocabulary, nuanced caveats and complex syntax (18-24 words/sentence, FKGL ~12.0-16.5).
6. PHOTO ALIGNMENT & FACTUAL ACCURACY:
   - Each page corresponds 1:1 to its assigned photograph (Page 1 -> IMG_0, Page 2 -> IMG_1, etc.). Align each page's angle naturally with its photo description.
   - Use ONLY facts, dates, and numbers present in the source notes below. Never invent statistics or quotes.
   - Headlines must be engaging editorial titles (5-10 words, <= 65 chars) — never copy the raw 1-2 word Wikipedia title verbatim.

=== SOURCE BATCH (${preparedArticles.length} ARTICLES) ===`

  const body = preparedArticles.map((art, idx) => {
    const photoLines = art.photos.map((p, i) => `  - Page ${i + 1} (IMG_${i}): ${p.caption}`).join('\n')
    return `\n--- ARTICLE ${idx + 1} ---
wikipediaTitle: "${art.wikipediaTitle}"
topic: "${art.topic}"
pageCount: ${art.pageCount}
Assigned real photographs (1 per page):
${photoLines}
Source notes:
${art.evidenceText}`
  }).join('\n')

  return `${header}\n${body}\n\nReturn ONLY the valid JSON array of ${preparedArticles.length} articles now.`
}

function selectBalancedCandidates(queueItems, publishedPageIds, publishedTitles, cachedTitles, { topicFilter = '' } = {}) {
  const byTopic = new Map(WIKI_TOPICS.map(t => [t, []]))
  for (const item of queueItems) {
    if ((item?.status || 'pending') !== 'pending') continue
    if (topicFilter && item.topic !== topicFilter) continue
    if (item.pageId && publishedPageIds.has(item.pageId)) continue
    const key = normTitle(item.title)
    if (!key || publishedTitles.has(key) || cachedTitles.has(key)) continue
    if (!byTopic.has(item.topic)) byTopic.set(item.topic, [])
    byTopic.get(item.topic).push(item)
  }
  const ordered = []
  let progressed = true
  while (progressed) {
    progressed = false
    for (const list of byTopic.values()) {
      if (list.length) {
        ordered.push(list.shift())
        progressed = true
      }
    }
  }
  return ordered
}

export async function prepareStudioBatch({
  root = ROOT,
  queueFile = DEFAULT_QUEUE_FILE,
  inboxDir = DEFAULT_INBOX_DIR,
  count = 5,
  maxPages = 6,
  topicFilter = '',
  pixelCheck = true,
  maxScan = 40,
  fetchPageImpl = fetchWikipediaParsePage,
  collectPhotosImpl = collectTwoTierArticlePhotos,
  fetchImpl = fetch,
} = {}) {
  const targetCount = Math.max(1, Math.min(10, Number(count) || 5))
  const cappedPages = Math.max(CONTRACT_MIN_PAGES, Math.min(CONTRACT_MAX_PAGES, Number(maxPages) || 6))

  const [catalog, queueRaw] = await Promise.all([
    readWikiCatalog(root),
    fs.readFile(queueFile, 'utf8'),
  ])
  const queue = JSON.parse(queueRaw)
  const publishedPageIds = new Set(catalog.stories.map(s => s.sourcePageId))
  const publishedTitles = new Set(catalog.stories.map(s => normTitle(s.sourceTitle || s.title)))
  const usedImages = new Set()
  for (const s of catalog.stories) {
    for (const p of s.pages || []) if (p?.image) usedImages.add(p.image)
  }

  await fs.mkdir(inboxDir, { recursive: true })
  const cachePath = path.join(inboxDir, STUDIO_CACHE_FILENAME)
  let cache = {}
  try {
    cache = JSON.parse(await fs.readFile(cachePath, 'utf8')) || {}
  } catch {
    cache = {}
  }
  for (const entry of Object.values(cache)) {
    for (const p of entry?.photos || []) if (p?.url || p?.image) usedImages.add(p.url || p.image)
  }

  const candidates = selectBalancedCandidates(
    Array.isArray(queue?.items) ? queue.items : [],
    publishedPageIds,
    publishedTitles,
    new Set(Object.keys(cache).map(normTitle)),
    { topicFilter },
  )

  let decoder = null
  const prepared = []
  let scanned = 0
  try {
    if (pixelCheck && fetchImpl === fetch) {
      decoder = await createBrowserPixelDecoder()
    }
    for (const item of candidates) {
      if (prepared.length >= targetCount || scanned >= maxScan) break
      scanned += 1
      let parsed
      try {
        parsed = await fetchPageImpl(item.title)
      } catch {
        continue
      }
      const revisionId = parsed?.revisionId || parsed?.sourceRevisionId
      if (!parsed?.pageId || !revisionId) continue
      const media = await collectPhotosImpl(parsed, {
        usedImages,
        fetchImpl,
        minPhotos: CONTRACT_MIN_PAGES,
        targetPhotos: Math.max(cappedPages, 8),
      }).catch(() => ({ photos: [] }))

      const validPhotos = []
      for (const ph of media?.photos || []) {
        const url = ph?.url || ph?.image
        if (!url || usedImages.has(url)) continue
        if (pixelCheck && decoder) {
          const px = await inspectImageUrlPixels(url, { fetchImpl, browserDecoder: decoder })
          if (!px.ok) continue
        }
        validPhotos.push({
          ...ph,
          url,
          image: url,
          caption: formatCompleteCaption(ph.caption || ph.description || parsed.sourceTitle),
        })
        if (validPhotos.length >= cappedPages) break
      }

      if (validPhotos.length < CONTRACT_MIN_PAGES) continue

      const pageCount = Math.min(cappedPages, validPhotos.length)
      const chosenPhotos = validPhotos.slice(0, pageCount)
      for (const ph of chosenPhotos) usedImages.add(ph.url)

      const entry = {
        wikipediaTitle: parsed.sourceTitle || item.title,
        topic: item.topic,
        pageId: parsed.pageId,
        revisionId,
        sourceUrl: parsed.sourceUrl,
        sourceRevisionUrl: parsed.sourceRevisionUrl,
        pageCount,
        photos: chosenPhotos,
        preparedAt: new Date().toISOString(),
      }
      cache[normTitle(entry.wikipediaTitle)] = entry
      prepared.push({
        ...entry,
        evidenceText: trimEvidenceWords(parsed, 520),
      })
    }
  } finally {
    if (decoder) await decoder.close().catch(() => {})
  }

  const promptText = buildStudioMasterPrompt(prepared)
  const promptPath = path.join(inboxDir, STUDIO_PROMPT_FILENAME)
  await Promise.all([
    fs.writeFile(cachePath, `${JSON.stringify(cache, null, 2)}\n`),
    fs.writeFile(promptPath, `${promptText}\n`),
  ])

  return {
    preparedCount: prepared.length,
    scanned,
    promptPath,
    cachePath,
    articles: prepared.map(a => ({ wikipediaTitle: a.wikipediaTitle, topic: a.topic, pageCount: a.pageCount })),
  }
}

async function main() {
  const args = process.argv.slice(2)
  const readNum = (flag, fallback) => {
    const raw = args.find(a => a.startsWith(`${flag}=`))?.slice(flag.length + 1)
    const n = Number(raw)
    return Number.isFinite(n) && n > 0 ? n : fallback
  }
  const topicFilter = args.find(a => a.startsWith('--topic='))?.slice('--topic='.length) || ''
  const noPixel = args.includes('--no-pixel-check')
  const count = readNum('--count', 5)
  const maxPages = readNum('--max-pages', 6)
  const res = await prepareStudioBatch({ count, maxPages, topicFilter, pixelCheck: !noPixel })
  console.log(JSON.stringify(res, null, 2))
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(err => {
    console.error('[studio:prepare] Fatal:', err.message)
    process.exit(1)
  })
}
