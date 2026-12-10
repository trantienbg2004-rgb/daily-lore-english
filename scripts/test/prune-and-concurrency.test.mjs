import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { pruneLegacyArticles } from '../prune-legacy-articles.mjs'
import { runPublishWikiBatch } from '../publish_wiki_batch.mjs'
import {
  EDITORIAL_PROFILE_LORE_CARDS_V2,
  EDITORIAL_PROFILE_LORE_CARDS_V3,
  readWikiCatalog,
  rewriteWikiCatalog,
} from '../wiki/catalog.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

function cloneStoryWithProfile(template, profile, uniqueIdx = 0) {
  const s = structuredClone(template)
  s.editorialProfile = profile
  s.readerLayoutVersion = profile === EDITORIAL_PROFILE_LORE_CARDS_V3 ? 4 : 3
  if (uniqueIdx > 0) {
    const pid = 900000 + uniqueIdx
    s.sourcePageId = pid
    s.id = `saga-wiki:${pid}`
    s.sourceUrl = `https://en.wikipedia.org/wiki/Prune_Fixture_${pid}`
    s.title = `${s.title} #${uniqueIdx}`
    const retagImg = (p, pIdx) => ({
      ...p,
      image: p.image ? p.image.replace(/(\.[a-z0-9]+)(?=$|\?)/i, `_f${pid}_${pIdx}$1`) : p.image,
      ...(p.imageProvenance ? {
        imageProvenance: {
          ...p.imageProvenance,
          sourceImageUrl: s.sourceUrl,
          ...(p.imageProvenance.evidence ? { evidence: { ...p.imageProvenance.evidence, sourcePageId: pid } } : {}),
        },
      } : {}),
    })
    s.pages = (s.pages || []).map(retagImg)
    for (const lv of Object.values(s.levelVariants || {})) {
      lv.pages = (lv.pages || []).map(retagImg)
    }
  }
  return s
}

test('pruneLegacyArticles disables auto-prune by default even when v3 >= 25, and only prunes when confirm:true', async () => {
  const { stories: realStories } = await readWikiCatalog(ROOT)
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'saga-prune-test-'))
  try {
    const makeBatch = (count, profile, offset) =>
      Array.from({ length: count }, (_, i) => cloneStoryWithProfile(realStories[i % realStories.length], profile, offset + i + 1))
    const legacy = makeBatch(4, EDITORIAL_PROFILE_LORE_CARDS_V2, 0)
    const v3Under = makeBatch(24, EDITORIAL_PROFILE_LORE_CARDS_V3, 100)
    await rewriteWikiCatalog(tmpDir, [...legacy, ...v3Under])

    const keepRes = await pruneLegacyArticles({ root: tmpDir, minV3: 25 })
    assert.equal(keepRes.pruned, false)
    assert.equal(keepRes.v3Count, 24)
    assert.equal(keepRes.legacyCount, 4)
    assert.equal((await readWikiCatalog(tmpDir)).stories.length, 28)

    // Crossing 25 V3 articles must NOT auto-delete legacy V2 articles by default
    const extraV3 = makeBatch(2, EDITORIAL_PROFILE_LORE_CARDS_V3, 200)
    await rewriteWikiCatalog(tmpDir, [...legacy, ...v3Under, ...extraV3])

    const defaultOverThreshold = await pruneLegacyArticles({ root: tmpDir, minV3: 25 })
    assert.equal(defaultOverThreshold.pruned, false)
    assert.equal(defaultOverThreshold.reason, 'manual-confirmation-required')
    assert.equal(defaultOverThreshold.v3Count, 26)
    assert.equal(defaultOverThreshold.legacyCount, 4)
    assert.equal((await readWikiCatalog(tmpDir)).stories.length, 30)

    const dryRes = await pruneLegacyArticles({ root: tmpDir, minV3: 25, dryRun: true })
    assert.equal(dryRes.pruned, false)
    assert.equal(dryRes.dryRun, true)
    assert.equal(dryRes.removedIds.length, 4)
    assert.equal((await readWikiCatalog(tmpDir)).stories.length, 30)

    // Controlled manual prune with confirm: true still works
    const pruneRes = await pruneLegacyArticles({ root: tmpDir, minV3: 25, confirm: true })
    assert.equal(pruneRes.pruned, true)
    assert.equal(pruneRes.v3Count, 26)
    assert.equal(pruneRes.legacyCount, 4)
    const afterStories = (await readWikiCatalog(tmpDir)).stories
    assert.equal(afterStories.length, 26)
    assert.equal(afterStories.every(s => s.editorialProfile === EDITORIAL_PROFILE_LORE_CARDS_V3), true)
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})

test('runPublishWikiBatch with concurrency=2 processes candidates without duplicate IDs or overshooting target', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'saga-conc-test-'))
  try {
    const queuePath = path.join(tmpDir, 'wiki_queue.json')
    const items = ['Alpha', 'Beta', 'Gamma', 'Delta'].map((title, i) => ({
      title,
      topic: 'History & Geography',
      status: 'pending',
      pageId: 50_000 + i,
    }))
    await fs.writeFile(queuePath, JSON.stringify({ items, counts: { pending: 4 } }, null, 2))

    const seenFetches = []
    const result = await runPublishWikiBatch({
      root: tmpDir,
      outputRoot: tmpDir,
      queueFile: queuePath,
      maxArticles: 2,
      maxCandidates: 4,
      concurrency: 2,
      dryRun: true,
      fetchPageImpl: async (title) => {
        seenFetches.push(title)
        await new Promise(r => setTimeout(r, title === 'Alpha' ? 25 : 5))
        const idx = ['Alpha', 'Beta', 'Gamma', 'Delta'].indexOf(title)
        const text = 'Verified historical engineering record describes how stone bridges sustained regional trade routes and seasonal river traffic over many decades.'
        return {
          pageId: 50_000 + idx,
          sourceTitle: title,
          sourceUrl: `https://en.wikipedia.org/wiki/${title}`,
          sourceRevisionId: 800_000 + idx,
          leadText: text,
          sections: [{ index: 0, heading: 'Lead', text }],
          images: Array.from({ length: 4 }, (_, p) => ({
            title: `File:${title}_${p}.jpg`,
            url: `https://upload.wikimedia.org/wikipedia/commons/b/b${idx}/${title}_${p}.jpg`,
            width: 1000,
            height: 700,
            sectionIndex: p === 0 ? 0 : 1,
            sectionHeading: p === 0 ? 'Lead' : 'History',
            caption: `${title} archival photo ${p + 1}`,
          })),
        }
      },
      collectTwoTierArticlePhotosImpl: async (source) => ({
        ok: true,
        photos: source.images.map((img, i) => ({
          imageId: `IMG_${i}`,
          fileTitle: img.title,
          url: img.url,
          width: img.width,
          height: img.height,
          sectionIndex: img.sectionIndex,
          sectionHeading: img.sectionHeading,
          isLeadImage: i === 0,
          wikiCaption: img.caption,
          provenance: {
            source: 'wikimedia-commons',
            imagePageUrl: `https://commons.wikimedia.org/wiki/${img.title}`,
            license: 'CC BY 4.0',
            licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
            author: 'Test Author',
          },
        })),
        leadPhotos: [{ imageId: 'IMG_0' }],
        bodyPhotos: [{ imageId: 'IMG_1' }, { imageId: 'IMG_2' }, { imageId: 'IMG_3' }],
        hasCoverPhoto: true,
        rejected: [],
      }),
    })

    const count = Number(result?.publishedCount ?? result?.validatedCount ?? 0)
    assert.equal(count <= 2, true)
    assert.equal(new Set(seenFetches).size, seenFetches.length)
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})
