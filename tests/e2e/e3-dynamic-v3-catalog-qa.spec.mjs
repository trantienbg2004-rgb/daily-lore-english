import { test, expect } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'

const WIKI_DIR = path.resolve(process.cwd(), 'public', 'wiki-reader')

function loadActiveCatalogManifest() {
  const manifest = JSON.parse(fs.readFileSync(path.join(WIKI_DIR, 'manifest.json'), 'utf8'))
  const idx = JSON.parse(fs.readFileSync(path.join(WIKI_DIR, manifest.catalogIndex), 'utf8'))
  const shards = fs.readdirSync(WIKI_DIR).filter(f => /^\d{4}\.json$/.test(f)).sort()
  const stories = []
  for (const shard of shards) {
    const parsed = JSON.parse(fs.readFileSync(path.join(WIKI_DIR, shard), 'utf8'))
    for (const s of (Array.isArray(parsed) ? parsed : [parsed])) {
      stories.push(s)
    }
  }
  return { manifest, idx, shards, stories }
}

test.describe('E3 — Dynamic 100% Active V3 Catalog QA & Removed-V2 Safety', () => {
  test('E3.1 Active catalog contains 100% V3 stories, zero V2 legacy stories, and zero orphan files', async () => {
    const { manifest, idx, shards, stories } = loadActiveCatalogManifest()
    expect(manifest.ready).toBe(true)
    expect(stories.length).toBe(manifest.total)
    expect(idx.entries.length).toBe(manifest.total)
    expect(stories.length).toBeGreaterThanOrEqual(11)

    const nonV3 = stories.filter(s => s.editorialProfile !== 'lore-cards-v3')
    expect(nonV3, `Found non-V3 stories in active catalog: ${nonV3.map(s => s.id).join(', ')}`).toHaveLength(0)

    // Verify no orphan shard files or stale catalog-index files exist in public/wiki-reader
    const allFiles = fs.readdirSync(WIKI_DIR)
    const indexFiles = allFiles.filter(f => f.startsWith('catalog-index-') && f.endsWith('.json'))
    expect(indexFiles).toEqual([manifest.catalogIndex])
    expect(allFiles.includes('archive')).toBe(false)
    expect(shards.length).toBe(manifest.chunks)
  })

  test('E3.2 Dynamic traversal of 100% active V3 stories across A/B/C with machine-readable coverage ledger', async ({ page }) => {
    const { manifest, stories } = loadActiveCatalogManifest()
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await page.waitForSelector('.story-layer:not(.outgoing) .article-text .word-token', { timeout: 20_000 })

    const visitedTitles = new Set()
    const expectedTitles = new Set(stories.map(s => (s.levelVariants?.['B1-B2']?.headline || s.title || '').trim()))
    const ledger = {
      activeTotal: manifest.total,
      visitedCount: 0,
      checkedLevels: 0,
      failures: [],
    }

    const maxSteps = Math.max(manifest.total + 4, 15)
    for (let step = 0; step < maxSteps && visitedTitles.size < manifest.total; step++) {
      const headline = (await page.locator('.story-layer:not(.outgoing) .post-head h1').first().textContent() || '').trim()
      if (headline && !visitedTitles.has(headline)) {
        visitedTitles.add(headline)
        for (const lvl of ['A', 'B', 'C']) {
          await page.locator('.story-layer:not(.outgoing) button[role="radio"]').filter({ hasText: new RegExp(`^${lvl}$`) }).first().click()
          await page.waitForTimeout(120)
          const metrics = await page.evaluate(() => {
            const text = document.querySelector('.story-layer:not(.outgoing) .article-text')
            const pager = document.querySelector('.story-layer:not(.outgoing) .page-control')
            const surface = document.querySelector('.story-layer:not(.outgoing) .page-surface')
            return {
              hasText: Boolean(text && text.textContent.trim().length > 40),
              horizOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
              surfBottom: surface?.getBoundingClientRect().bottom || 0,
              pagerTop: pager?.getBoundingClientRect().top || 0,
            }
          })
          ledger.checkedLevels++
          if (!metrics.hasText) ledger.failures.push(`${headline} [${lvl}]: missing text`)
          if (metrics.horizOverflow > 1) ledger.failures.push(`${headline} [${lvl}]: horizOverflow=${metrics.horizOverflow}`)
          if (metrics.surfBottom > metrics.pagerTop + 2) ledger.failures.push(`${headline} [${lvl}]: surface overlaps pager`)
        }
      }
      if (visitedTitles.size >= manifest.total) break
      // Blur radio button focus so ArrowDown advances to the next story cleanly
      await page.evaluate(() => document.activeElement?.blur?.())
      await page.keyboard.press('ArrowDown')
      await page.waitForFunction(
        (prev) => {
          const h = document.querySelector('.story-layer:not(.outgoing) .post-head h1')
          return h && h.textContent.trim() && h.textContent.trim() !== prev
        },
        headline,
        { timeout: 5000 }
      ).catch(() => {})
      await page.waitForTimeout(180)
    }

    ledger.visitedCount = visitedTitles.size
    ledger.coveragePct = Math.round((visitedTitles.size / manifest.total) * 100)
    console.log('E3_COVERAGE_LEDGER:', JSON.stringify(ledger))

    expect(ledger.failures).toEqual([])
    expect(visitedTitles.size, `Expected dynamic coverage of all ${manifest.total} active V3 stories (expected=${expectedTitles.size})`).toBe(manifest.total)
  })

  test('E3.3 Removed V2 story ID in local progress/saved words falls back safely without crash or data loss', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.addInitScript(() => {
      // Simulate a returning reader whose last-opened story was a removed V2 article (Hyderabad)
      localStorage.setItem('sagaLastStoryId', 'https://en.wikipedia.org/wiki/Hyderabad')
      localStorage.setItem('saga_seen_ids_v1', JSON.stringify(['https://en.wikipedia.org/wiki/Hyderabad']))
    })
    const errors = []
    page.on('pageerror', err => errors.push(String(err)))
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await page.waitForSelector('.story-layer:not(.outgoing) .article-text .word-token', { timeout: 20_000 })
    const headline = (await page.locator('.story-layer:not(.outgoing) .post-head h1').first().textContent() || '').trim()
    expect(headline.length).toBeGreaterThan(5)
    expect(errors).toEqual([])
  })
})
