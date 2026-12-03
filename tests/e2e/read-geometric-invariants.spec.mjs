import { test, expect } from '@playwright/test'

const VIEWPORTS = [
  { name: 'mobile-375x667', width: 375, height: 667 },
  { name: 'mobile-414x736', width: 414, height: 736 },
  { name: 'desktop-1280x800', width: 1280, height: 800 },
]

const LEVELS = [
  { key: 'A', ariaLabel: 'Level A (A1-A2 Beginner)' },
  { key: 'B', ariaLabel: 'Level B (B1-B2 Intermediate)' },
  { key: 'C', ariaLabel: 'Level C (C1-C2 Advanced)' },
]

const THEMES = ['paper', 'pink', 'sepia', 'night']

async function waitForSpreadReady(page) {
  const active = page.locator('.story-layer:not(.outgoing)')
  await expect(active.locator('.article-text .word-token').first()).toBeVisible({ timeout: 20_000 })
  await page.waitForFunction(() => {
    const img = document.querySelector('.story-layer:not(.outgoing) .article-media img.hero-photo')
    return Boolean(img && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0)
  }, { timeout: 20_000 })
  await page.waitForTimeout(180)
}

async function measureSpread(page) {
  return page.evaluate(() => {
    const layer = document.querySelector('.story-layer:not(.outgoing)')
    const surface = layer?.querySelector('.page-surface')
    const h1 = layer?.querySelector('.post-head h1')
    const media = layer?.querySelector('.article-media')
    const figure = layer?.querySelector('figure.photo-figure')
    const img = layer?.querySelector('img.hero-photo')
    const caption = layer?.querySelector('.lore-photo-caption')
    const card = layer?.querySelector('section.reading-card')
    const pager = layer?.querySelector('.page-control')
    const countText = layer?.querySelector('.lore-page-count')?.textContent?.trim() || ''
    const [pageNum, pageTotal] = countText.split('/').map(Number)
    const r = el => {
      if (!el) return null
      const b = el.getBoundingClientRect()
      return { top: b.top, bottom: b.bottom, left: b.left, right: b.right, width: b.width, height: b.height }
    }
    const imgRect = r(img)
    const figRect = r(figure)
    const mediaRect = r(media)
    const surfRect = r(surface)
    const stageH = mediaRect ? Math.max(1, mediaRect.height - 24) : 0
    const stageW = mediaRect ? mediaRect.width : 0
    const naturalRatio = img && img.naturalHeight ? img.naturalWidth / img.naturalHeight : 0
    const renderedRatio = imgRect && imgRect.height ? imgRect.width / imgRect.height : 0
    return {
      title: h1?.textContent?.trim() || '',
      hasH1: Boolean(h1 && h1.getBoundingClientRect().height > 0),
      pageNum: pageNum || 1,
      pageTotal: pageTotal || 1,
      surface: surfRect,
      media: mediaRect,
      figure: figRect,
      stageH,
      stageW,
      img: imgRect,
      caption: r(caption),
      card: r(card),
      pager: r(pager),
      naturalWidth: img?.naturalWidth || 0,
      naturalHeight: img?.naturalHeight || 0,
      naturalRatio,
      renderedRatio,
      ratioDiff: Math.abs(renderedRatio - naturalRatio),
      fillRatio: stageW && stageH && imgRect
        ? Math.max(imgRect.width / stageW, imgRect.height / stageH)
        : 0,
      stageShare: surfRect && stageH ? stageH / surfRect.height : 0,
      horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
    }
  })
}

async function selectLevel(page, ariaLabel) {
  const radio = page.locator(`.story-layer:not(.outgoing) button[role="radio"][aria-label="${ariaLabel}"]`)
  await expect(radio).toBeVisible({ timeout: 10_000 })
  await radio.click()
  await expect(radio).toHaveAttribute('aria-checked', 'true')
  await waitForSpreadReady(page)
}

async function advancePage(page) {
  await page.evaluate(() => document.activeElement?.blur?.())
  await page.keyboard.press('ArrowRight')
  await waitForSpreadReady(page)
}

async function rewindToPageOne(page) {
  await page.evaluate(() => document.activeElement?.blur?.())
  for (let i = 0; i < 10; i++) {
    const count = await page.locator('.story-layer:not(.outgoing) .lore-page-count').textContent().catch(() => '1/1')
    if (String(count).trim().startsWith('1/')) break
    await page.keyboard.press('ArrowLeft')
    await page.waitForTimeout(160)
  }
  await waitForSpreadReady(page)
}

async function nextStory(page) {
  await page.evaluate(() => document.activeElement?.blur?.())
  await page.keyboard.press('ArrowDown')
  await page.waitForTimeout(550)
  await waitForSpreadReady(page)
}

function assertSpreadInvariants(m, label) {
  expect(m.horizontalOverflow, `${label}: horizontal overflow`).toBe(false)
  expect(m.surface, `${label}: surface missing`).not.toBeNull()
  expect(m.figure, `${label}: figure missing`).not.toBeNull()
  expect(m.img, `${label}: img missing`).not.toBeNull()
  expect(m.card, `${label}: reading-card missing`).not.toBeNull()
  expect(m.pager, `${label}: pager missing`).not.toBeNull()

  // 1. Immutable Media Stage (~38-42% tolerance band: 35%-44% across viewport heights)
  expect(m.stageShare, `${label}: stage share ${(m.stageShare * 100).toFixed(1)}%`).toBeGreaterThanOrEqual(0.35)
  expect(m.stageShare, `${label}: stage share ${(m.stageShare * 100).toFixed(1)}%`).toBeLessThanOrEqual(0.44)

  // 2. Zero thumbnail crushing: image fills >= 92% of stage height OR stage width
  expect(m.fillRatio, `${label}: image crushed (fillRatio=${m.fillRatio.toFixed(3)})`).toBeGreaterThanOrEqual(0.92)

  // 3. Zero cropping / aspect-ratio distortion
  expect(m.ratioDiff, `${label}: aspect ratio distorted (diff=${m.ratioDiff.toFixed(4)})`).toBeLessThanOrEqual(0.04)

  // 4. Page 1 Cover H1 vs Page 2+ Pure Reading Spread
  if (m.pageNum === 1) {
    expect(m.hasH1, `${label}: H1 must appear on Page 1`).toBe(true)
  } else {
    expect(m.hasH1, `${label}: Big H1 must NOT appear on Page ${m.pageNum}`).toBe(false)
  }

  // 5. Zero overlap between media, caption, prose card, and pagination bar
  if (m.caption) {
    expect(m.caption.top, `${label}: caption overlaps photo`).toBeGreaterThanOrEqual(m.figure.bottom - 1)
    expect(m.card.top, `${label}: prose overlaps caption`).toBeGreaterThanOrEqual(m.caption.bottom - 1)
  }
  expect(m.card.bottom, `${label}: prose card overlaps pager`).toBeLessThanOrEqual(m.pager.top + 1.5)
}

test.describe('Read Geometric Invariants (Immutable Media Stage & Zero-Jitter Spreads)', () => {
  for (const vp of VIEWPORTS) {
    test(`[${vp.name}] locks Media Stage (<=2px drift), prevents thumbnail crushing, hides H1 on p2+, and stabilizes pager across 3+ diverse articles`, async ({ page }) => {
      test.setTimeout(120_000)
      await page.setViewportSize({ width: vp.width, height: vp.height })
      const errors = []
      page.on('pageerror', err => errors.push(String(err)))

      await page.goto('/', { waitUntil: 'domcontentloaded' })
      await waitForSpreadReady(page)

      const stageHeights = []
      const pagerTops = []
      const auditedTitles = new Set()
      let sawChina = false
      let sawPortraitOrSquare = false

      for (let storyStep = 0; storyStep < 17; storyStep++) {
        await rewindToPageOne(page)
        const peek = await measureSpread(page)
        const isChina = /china/i.test(peek.title)
        const isPortraitOrSquare = peek.naturalRatio > 0 && peek.naturalRatio <= 1.08
        const needMoreGeneral = auditedTitles.size < 3
        const shouldAudit = !auditedTitles.has(peek.title) && (
          isChina || (!sawPortraitOrSquare && isPortraitOrSquare) || needMoreGeneral
        )

        if (shouldAudit) {
          auditedTitles.add(peek.title)
          if (isChina) sawChina = true
          if (isPortraitOrSquare) sawPortraitOrSquare = true

          for (const lvl of LEVELS) {
            await selectLevel(page, lvl.ariaLabel)
            await rewindToPageOne(page)
            const p1 = await measureSpread(page)
            assertSpreadInvariants(p1, `${vp.name} | ${peek.title} | ${lvl.key} p1/${p1.pageTotal}`)
            stageHeights.push(p1.stageH)
            pagerTops.push(p1.pager.top)
            if (p1.naturalRatio > 0 && p1.naturalRatio <= 1.08) sawPortraitOrSquare = true

            // Walk pages 2..N on Level C (and p2 on A/B) to verify cross-page invariance
            const maxPageToCheck = lvl.key === 'C' ? p1.pageTotal : Math.min(2, p1.pageTotal)
            for (let p = 2; p <= maxPageToCheck; p++) {
              await advancePage(page)
              const pm = await measureSpread(page)
              assertSpreadInvariants(pm, `${vp.name} | ${peek.title} | ${lvl.key} p${pm.pageNum}/${pm.pageTotal}`)
              stageHeights.push(pm.stageH)
              pagerTops.push(pm.pager.top)
              if (pm.naturalRatio > 0 && pm.naturalRatio <= 1.08) sawPortraitOrSquare = true
            }
          }
        }

        if (auditedTitles.size >= 3 && sawChina && sawPortraitOrSquare) break
        await nextStory(page)
      }

      expect(auditedTitles.size, `${vp.name}: must audit at least 3 diverse articles`).toBeGreaterThanOrEqual(3)
      expect(sawPortraitOrSquare, `${vp.name}: must audit at least 1 portrait/square photo`).toBe(true)

      const stageDrift = Math.max(...stageHeights) - Math.min(...stageHeights)
      const pagerDrift = Math.max(...pagerTops) - Math.min(...pagerTops)
      expect(stageDrift, `${vp.name}: Media Stage height drifted by ${stageDrift.toFixed(2)}px`).toBeLessThanOrEqual(2.0)
      expect(pagerDrift, `${vp.name}: Pagination bar drifted vertically by ${pagerDrift.toFixed(2)}px`).toBeLessThanOrEqual(2.0)
      expect(errors, `${vp.name}: uncaught page errors`).toEqual([])
    })
  }

  test('All 4 paper themes (Paper, FT Pink, Sepia, Night) maintain zero horizontal overflow and <=2px stage stability', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 })
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await waitForSpreadReady(page)

    const stageHeights = []
    for (const theme of THEMES) {
      await page.evaluate(t => {
        document.documentElement.dataset.theme = t
      }, theme)
      await page.waitForTimeout(100)
      const m = await measureSpread(page)
      assertSpreadInvariants(m, `theme=${theme}`)
      stageHeights.push(m.stageH)
    }
    const drift = Math.max(...stageHeights) - Math.min(...stageHeights)
    expect(drift, `Theme switch drifted Media Stage by ${drift.toFixed(2)}px`).toBeLessThanOrEqual(2.0)
  })
})
