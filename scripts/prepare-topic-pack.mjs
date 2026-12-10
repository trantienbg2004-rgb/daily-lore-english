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
import { fileURLToPath } from 'node:url'
import { readWikiCatalog } from './wiki/catalog.mjs'
import { fetchWikipediaParsePage } from './wiki/source.mjs'
import { collectTwoTierArticlePhotos } from './wiki/batch-media.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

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
    const photoRes = await collectTwoTierArticlePhotos(page, { minPhotos: 5, maxPhotos: 6 })
    const photos = Array.isArray(photoRes) ? photoRes : (photoRes?.photos || [])
    const verifiedPhotos = []
    for (const ph of photos) {
      const res = await fetch(ph.url, { method: 'HEAD', headers: { 'User-Agent': 'SAGA-TopicPack/1.0' } }).catch(() => null)
      if (res?.status === 200) {
        verifiedPhotos.push({
          url: ph.url,
          width: ph.width,
          height: ph.height,
          caption: ph.caption || '',
          artist: ph.artist || '',
          license: ph.license || '',
          sourcePage: ph.sourcePage || '',
        })
      }
    }
    pack.push({
      title: page.sourceTitle,
      pageId: page.pageId,
      revisionId: page.sourceRevisionId,
      sourceUrl: page.sourceUrl,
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
