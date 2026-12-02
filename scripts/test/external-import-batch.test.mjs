import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { importExternalBatch, parseExternalBatchJson } from '../import_external_batch.mjs'
import { readWikiCatalog } from '../wiki/catalog.mjs'
import { verifyWikiRelease } from '../build-reader-index.mjs'

const sha256 = s => createHash('sha256').update(s).digest('hex')

function makeMockStory({ pageId = 90001, title = 'Canal Engineering Triumph', imageUrl = 'https://upload.wikimedia.org/wikipedia/commons/a/a1/Canal_Test.jpg' } = {}) {
  const sourceUrl = `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/\s+/g, '_'))}`
  const sourceRevisionUrl = `https://en.wikipedia.org/w/index.php?oldid=${pageId + 100}`
  const excerpt = 'Engineers built a large canal across the narrow strip of land to connect two oceans for cargo ships and global trade.'
  const evidence = [{ id: 'P1', hash: sha256(excerpt), excerpt, heading: 'Lead' }]
  const makePages = prose => Array.from({ length: 5 }, (_, i) => ({
    text: `${prose} Section ${i + 1} adds clear factual detail for readers.`,
    image: `https://upload.wikimedia.org/wikipedia/commons/a/a${i}/Canal_Test_${i}.jpg`,
    caption: `Historical photograph ${i + 1} of the canal waterway.`,
    imageProvenance: {
      credit: 'Wikimedia Commons Contributor',
      license: 'CC BY-SA 4.0',
      licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
      imagePageUrl: `https://commons.wikimedia.org/wiki/File:Canal_Test_${i}.jpg`,
      sourceImageUrl: sourceUrl,
      sourceRevisionUrl,
      evidence: { sourcePageId: pageId, sourceRevisionId: pageId + 100, pageIndex: i, fileTitle: `File:Canal_Test_${i}.jpg` },
    },
    evidenceIds: ['P1'],
  }))
  const a1 = makePages('Workers built a big water road for ships across the narrow land. Boats move fast between two oceans and carry food and goods to many busy towns. People save time and fuel every single day on long sea trips. Trade grows across many countries around the world because the busy waterway stays open all year in warm and cold weather.')
  const b1 = makePages('Engineers designed an ambitious waterway to link two major oceans across a narrow strip of land. Large cargo vessels pass through concrete locks instead of sailing around distant southern coasts, greatly reducing shipping time and fuel costs for international merchants, factory owners, and coastal port workers across global maritime routes every season.')
  const c1 = makePages('Civil engineers constructed a monumental interoceanic waterway whose hydraulic lock chambers revolutionized global maritime logistics, dramatically compressing transcontinental transit corridors and reshaping twentieth-century geopolitical commerce while clearly demonstrating how large-scale public infrastructure transforms international supply chains, regional economies, and global maritime trade routes across modern industrial history and contemporary international shipping networks.')
  return {
    id: `saga-wiki:${pageId}`,
    title,
    sourceTitle: title,
    sourceUrl,
    sourceName: 'English Wikipedia',
    publisher: 'Wikipedia contributors',
    sourcePageId: pageId,
    sourceRevisionId: pageId + 100,
    sourceRevisionUrl,
    sourceRetrievedAt: '2026-12-01T00:00:00.000Z',
    contentType: 'wiki',
    readingKind: 'full',
    editorialVersion: 2,
    readerLayoutVersion: 4,
    cardFloorVersion: 2,
    editorialProfile: 'lore-cards-v2',
    category: 'History & Geography',
    publishedAt: '2026-12-01T12:00:00.000Z',
    license: 'CC BY-SA 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
    attribution: 'Adapted from English Wikipedia contributors under CC BY-SA 4.0.',
    levelVariants: {
      'A1-A2': { headline: title, pages: a1 },
      'B1-B2': { headline: title, pages: b1 },
      'C1-C2': { headline: title, pages: c1 },
    },
    pages: b1,
    sourceEvidence: evidence,
    editorialState: 'Source-grounded automated checks',
  }
}

test('parseExternalBatchJson strips markdown fences and accepts array or { articles } wrapper', () => {
  const arr = parseExternalBatchJson('```json\n{"articles":[{"wikipediaTitle":"Test"}]}\n```')
  assert.equal(arr.length, 1)
  assert.equal(arr[0].wikipediaTitle, 'Test')
})

test('importExternalBatch validates, deduplicates idempotently, rejects invalid items, and passes verifyWikiRelease', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'saga-import-test-'))
  const inboxDir = path.join(tmpRoot, 'content-inbox')
  await fs.mkdir(inboxDir, { recursive: true })

  const validStory = makeMockStory({ pageId: 90001, title: 'Canal Engineering Triumph' })
  const invalidShort = {
    wikipediaTitle: 'Too Short Article',
    topic: 'History & Geography',
    variants: { 'A1-A2': { headline: 'Short', pages: [{ text: 'Too short.' }] } },
  }
  const batchPath = path.join(inboxDir, 'batch-01.json')
  await fs.writeFile(batchPath, JSON.stringify({ articles: [validStory, invalidShort] }, null, 2))

  // 1. Dry-run validates without writing catalog
  const dry = await importExternalBatch({ root: tmpRoot, inboxDir, dryRun: true, strictCefr: false })
  assert.equal(dry.imported, 1, JSON.stringify(dry.details?.rejected))
  assert.equal(dry.rejected, 1)
  assert.equal((await readWikiCatalog(tmpRoot)).stories.length, 0)

  // 2. Real import merges valid story, rejects invalid story, and passes verifyWikiRelease
  const live = await importExternalBatch({ root: tmpRoot, inboxDir, dryRun: false, strictCefr: false })
  assert.equal(live.imported, 1)
  assert.equal(live.rejected, 1)
  assert.equal(live.catalogTotal, 1)
  const verified = await verifyWikiRelease(tmpRoot)
  assert.equal(verified.total, 1)
  assert.equal(verified.ready, true)

  // 3. Re-running the same batch is 100% idempotent (skips duplicate)
  const second = await importExternalBatch({ root: tmpRoot, inboxDir, dryRun: false, strictCefr: false })
  assert.equal(second.imported, 0)
  assert.equal(second.skippedDuplicates, 1)
  assert.equal(second.catalogTotal, 1)

  await fs.rm(tmpRoot, { recursive: true, force: true })
})
