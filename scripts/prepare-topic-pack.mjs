#!/usr/bin/env node
/**
 * Prepare a verified Wikipedia + Wikimedia Commons topic pack for V3 story authoring.
 * Filters out titles/URLs already in public/wiki-reader/ and verifies >= 5 HTTP 200 images per topic.
 *
 * Usage:
 *   node scripts/prepare-topic-pack.mjs --titles="Printing press,Compass,Penicillin" --out=factory-output/topic-pack.json
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { readWikiCatalog } from './wiki/catalog.mjs'
import { fetchWikipediaParsePage } from './wiki/source.mjs'
import { collectTwoTierArticlePhotos } from './wiki/batch-media.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/**
 * Capture immutable, verbatim excerpts from the exact Wikipedia revision.
 * Each excerpt is a contiguous UTF-8 substring of a parsed source paragraph;
 * never fabricate excerpts or set verified=true without an identity check.
 */
export function buildPinnedSourceEvidence(page, { maxExcerpts = 24, maxChars = 420 } = {}) {
  if (!Number.isSafeInteger(page?.pageId) || !Number.isSafeInteger(page?.sourceRevisionId) ||
      page.sourceRevisionUrl !== `https://en.wikipedia.org/w/index.php?oldid=${page.sourceRevisionId}`) {
    throw new Error('Pinned Wikipedia revision identity missing')
  }
  const paragraphs = Array.isArray(page.paragraphDetails) ? page.paragraphDetails : []
  const bySection = new Map()
  for (let index = 0; index < paragraphs.length; index++) {
    const p = paragraphs[index]
    const excerpt = String(p?.text || '').trim().slice(0, maxChars)
    if (excerpt.length < 80) continue
    const sectionIndex = Number.isInteger(p.sectionIndex) ? p.sectionIndex : 0
    if (!bySection.has(sectionIndex)) bySection.set(sectionIndex, [])
    bySection.get(sectionIndex).push({ excerpt, heading: String(p.heading || 'Lead'), sectionIndex, paragraphIndex: index })
  }
  // Round robin across sections: keeps source coverage diverse, not just the introduction.
  const sections = [...bySection.values()]
  const chosen = []
  const seen = new Set()
  while (chosen.length < maxExcerpts && sections.some(items => items.length)) {
    for (const items of sections) {
      const item = items.shift()
      if (!item || seen.has(item.excerpt)) continue
      seen.add(item.excerpt)
      chosen.push(item)
      if (chosen.length >= maxExcerpts) break
    }
  }
  if (!chosen.length) throw new Error('Pinned revision has no usable verbatim evidence')
  return {
    sourceEvidence: chosen.map(({ excerpt, heading }, i) => ({
      id: `P${i + 1}`,
      hash: createHash('sha256').update(excerpt, 'utf8').digest('hex'),
      excerpt,
      heading,
    })),
    sourceEvidenceLocations: chosen.map(({ sectionIndex, paragraphIndex }, i) => ({
      id: `P${i + 1}`, sectionIndex, paragraphIndex,
    })),
  }
}

export async function prepareTopicPack({ titles = [], rootDir = ROOT } = {}) {
  const catalog = await readWikiCatalog(rootDir)
  const existingTitles = new Set((catalog.stories || []).map(s => String(s.sourceTitle || s.title || '').toLowerCase()))
  const existingUrls = new Set((catalog.stories || []).map(s => String(s.sourceUrl || '').toLowerCase()))
  const pack = []

  for (const rawTitle of titles) {
    const title = String(rawTitle || '').trim()
    if (!title) continue
    const page = await fetchWikipediaParsePage(title)
    if (!page || existingUrls.has(String(page.sourceUrl || '').toLowerCase()) || existingTitles.has(title.toLowerCase())) {
      pack.push({ title, skipped: true, reason: page ? 'already-in-catalog' : 'not-found' })
      continue
    }
    // Re-fetch the exact pinned revision, fail closed on page/revision mismatch.
    const pinned = await fetchWikipediaParsePage(page.sourceTitle, {
      revisionId: page.sourceRevisionId,
      expectedPageId: page.pageId,
    })
    if (pinned.pageId !== page.pageId || pinned.sourceRevisionId !== page.sourceRevisionId ||
        pinned.sourceRevisionUrl !== page.sourceRevisionUrl) {
      throw new Error(`Pinned Wikipedia revision mismatch: ${page.sourceTitle}`)
    }
    const evidence = buildPinnedSourceEvidence(pinned)
    const photoRes = await collectTwoTierArticlePhotos(page, { minPhotos: 5, maxPhotos: 8 })
    const photos = Array.isArray(photoRes) ? photoRes : (photoRes?.photos || [])
    const verifiedPhotos = []
    for (const ph of photos) {
      const w = Number(ph.width || 0)
      const h = Number(ph.height || 0)
      const aspect = h > 0 ? w / h : 0
      const credit = ph.provenance?.credit || ph.artist || ''
      const license = ph.provenance?.license || ph.license || ''
      if (w < 640 || h < 350 || aspect < 0.65 || aspect > 2.0 || !credit || !license) continue
      const res = await fetch(ph.url, { method: 'HEAD', headers: { 'User-Agent': 'SAGA-TopicPack/1.0' } }).catch(() => null)
      if (res?.status === 200) {
        verifiedPhotos.push({
          url: ph.url,
          width: w,
          height: h,
          aspect: Number(aspect.toFixed(2)),
          fileTitle: ph.fileTitle || '',
          sectionHeading: ph.sectionHeading || '',
          caption: ph.caption || '',
          artist: credit,
          license,
          licenseUrl: ph.provenance?.licenseUrl || '',
          imageAttribution: ph.provenance?.imageAttribution || `${credit} (${license})`,
          sourcePage: ph.provenance?.imagePageUrl || ph.sourcePage || '',
        })
      }
      await new Promise(r => setTimeout(r, 150))
    }
    pack.push({
      title: page.sourceTitle,
      pageId: page.pageId,
      revisionId: page.sourceRevisionId,
      sourceUrl: pinned.sourceUrl,
      sourceRevisionUrl: pinned.sourceRevisionUrl,
      sourceRetrievedAt: pinned.sourceRetrievedAt,
      sourceEvidence: evidence.sourceEvidence,
      sourceEvidenceLocations: evidence.sourceEvidenceLocations,
      sourceEvidenceVerified: true,
      verifiedPhotosCount: verifiedPhotos.length,
      readyForAuthoring: verifiedPhotos.length >= 5,
      photos: verifiedPhotos,
    })
  }
  return pack
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const titlesArg = args.find(a => a.startsWith('--titles='))?.split('=').slice(1).join('=') || ''
  const outArg = args.find(a => a.startsWith('--out='))?.split('=')[1] || ''
  const titles = titlesArg.split(',').map(s => s.trim()).filter(Boolean)
  if (titles.length === 0) {
    console.error('Usage: node scripts/prepare-topic-pack.mjs --titles="Title 1,Title 2" [--out=path.json]')
    process.exit(2)
  }
  const result = await prepareTopicPack({ titles })
  const json = JSON.stringify({ generatedAt: new Date().toISOString(), count: result.length, topics: result }, null, 2) + '\n'
  if (outArg) {
    await fs.mkdir(path.dirname(path.resolve(ROOT, outArg)), { recursive: true })
    await fs.writeFile(path.resolve(ROOT, outArg), json)
    console.log(`Wrote ${result.length} topics to ${outArg}`)
  } else {
    console.log(json)
  }
}
