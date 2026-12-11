import { test, expect } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'

const ALL_VIEWPORTS = [
  { name: '320x460', width: 320, height: 460, twoCol: false },
  { name: '375x553', width: 375, height: 553, twoCol: false },
  { name: '414x620', width: 414, height: 620, twoCol: false },
  { name: '390x664', width: 390, height: 664, twoCol: false },
  { name: '430x740', width: 430, height: 740, twoCol: false },
  { name: '320x568', width: 320, height: 568, twoCol: false },
  { name: '360x800', width: 360, height: 800, twoCol: false },
  { name: '390x844', width: 390, height: 844, twoCol: false },
  { name: '414x736', width: 414, height: 736, twoCol: false },
  { name: '430x932', width: 430, height: 932, twoCol: false },
  { name: '844x390', width: 844, height: 390, twoCol: true },
  { name: '768x1024', width: 768, height: 1024, twoCol: false },
  { name: '1440x900', width: 1440, height: 900, twoCol: true },
]

const WEBKIT_PORTRAIT_NAMES = new Set([
  '320x460', '375x553', '414x620', '390x664', '430x740',
  '320x568', '390x844', '414x736', '430x932',
])

const LEVELS = [
  { key: 'A1-A2', aria: 'Level A (A1-A2 Beginner)' },
  { key: 'B1-B2', aria: 'Level B (B1-B2 Intermediate)' },
  { key: 'C1-C2', aria: 'Level C (C1-C2 Advanced)' },
]

function loadCatalogCount() {
  const manifest = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'public', 'wiki-reader', 'manifest.json'), 'utf8'))
  return Number(manifest.total || 14)
}

async function blockAuthRequests(ctx) {
  await ctx.route('**/*', (route) => {
    const u = route.request().url()
    if (u.includes('firebase') || u.includes('identitytoolkit') || u.includes('securetoken') || u.includes('accounts.google.com')) {
      return route.abort()
    }
    return route.continue()
  })
}

async function waitForStoryAndImage(page) {
  await page.waitForSelector('.story-layer:not(.outgoing) .article-text .word-token', { timeout: 20_000 })
  await page.waitForFunction(() => {
    const img = document.querySelector('.story-layer:not(.outgoing) img.hero-photo')
    return !img || (img.complete && img.naturalWidth > 0)
  }, { timeout: 15_000 }).catch(() => {})
  await page.waitForTimeout(120)
}

// Measure the actual settled editorial grid, not the transient 4px level
// transitions or the sliding story-layer. Animations remain enabled for users.
async function waitForSettledReaderGeometry(page) {
  await page.waitForFunction(() => {
    const layer = document.querySelector('.story-layer:not(.outgoing)')
    const surf = layer?.querySelector('.page-surface')
    if (!layer || !surf || surf.getAttribute('data-level-phase') === 'out') return false
    const nodes = [layer, surf, surf.querySelector('.post-head'), surf.querySelector('.article-media'), surf.querySelector('.reading-card'), surf.querySelector('.article-text')]
    return nodes.every(node => !node || Array.from(node.getAnimations?.() || []).every(animation => animation.playState !== 'running' && animation.playState !== 'pending'))
  }, null, { timeout: 10_000 })
}

async function measureActivePage(page, twoCol) {
  await waitForSettledReaderGeometry(page)
  return page.evaluate((isTwoCol) => {
    const vw = window.innerWidth
    const layer = document.querySelector('.story-layer:not(.outgoing)')
    const surf = layer?.querySelector('.page-surface')
    const h1 = layer?.querySelector('.post-head h1')
    const media = layer?.querySelector('.article-media:not(.article-media-empty)')
    const img = layer?.querySelector('img.hero-photo')
    const cap = layer?.querySelector('.article-media .lore-photo-caption')
    const card = layer?.querySelector('.reading-card')
    const text = layer?.querySelector('.reading-card .article-text')
    const pager = layer?.querySelector('.page-control')
    const nav = document.querySelector('.bottom-nav')
    const words = layer?.querySelectorAll('.reading-card .word-token')
    const lastWord = words && words.length ? words[words.length - 1] : null

    const sr = surf?.getBoundingClientRect()
    const parent = surf?.parentElement
    const parentRect = parent?.getBoundingClientRect()
    const topbarRect = layer?.querySelector('.lore-reader-topbar')?.getBoundingClientRect()
    const surfStyle = surf ? getComputedStyle(surf) : null
    const parentStyle = parent ? getComputedStyle(parent) : null
    const mr = media?.getBoundingClientRect()
    const ir = img?.getBoundingClientRect()
    const pr = pager?.getBoundingClientRect()
    const nr = nav?.getBoundingClientRect()

    const stageSymDelta = sr ? Math.abs(sr.left - (vw - sr.right)) : 0
    const imgReady = Boolean(img && img.complete && img.naturalWidth > 0 && ir && ir.width > 0)
    const imgTargetCenter = isTwoCol && mr ? (mr.left + mr.width / 2) : vw / 2
    const imgCenterDelta = imgReady ? Math.abs((ir.left + ir.width / 2) - imgTargetCenter) : null

    const activeDots = layer?.querySelectorAll('.page-control .dots span.active') || []
    const lastWordBottom = lastWord ? lastWord.getBoundingClientRect().bottom : 0
    const pagerTop = pr?.top || 0

    return {
      vw,
      horizOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      surfaceScrollOverflow: surf ? surf.scrollHeight - surf.clientHeight : 0,
      bottomClearance: lastWordBottom && pagerTop ? pagerTop - lastWordBottom : 99,
      stageSymDelta,
      surfaceDisplay: surfStyle?.display || '',
      surfaceHeight: sr?.height ?? 0,
      gridRowCount: (surfStyle?.gridTemplateRows || '').split(/\s+/).filter(Boolean).length,
      parentDisplay: parentStyle?.display || '',
      parentHeight: parentRect?.height ?? 0,
      centeredVerticallyDelta: sr && topbarRect && pr
        ? Math.abs((sr.top - topbarRect.bottom) - (pr.top - sr.bottom))
        : 999,
      imgReady,
      imgIsPortrait: imgReady ? img.naturalHeight > img.naturalWidth : false,
      imgCenterDelta,
      h1FontPx: h1 ? parseFloat(getComputedStyle(h1).fontSize) : 0,
      h1LinePx: h1 ? parseFloat(getComputedStyle(h1).lineHeight) : 0,
      bodyFontPx: text ? parseFloat(getComputedStyle(text).fontSize) : 0,
      bodyLinePx: text ? parseFloat(getComputedStyle(text).lineHeight) : 0,
      capFontPx: cap ? parseFloat(getComputedStyle(cap).fontSize) : 0,
      capLinePx: cap ? parseFloat(getComputedStyle(cap).lineHeight) : 0,
      surfBottom: sr?.bottom || 0,
      pagerTop,
      pagerBottom: pr?.bottom || 0,
      navTop: nr?.top || window.innerHeight,
      isTwoColLayout: isTwoCol,
      activeDotCount: activeDots.length,
      cardOverflowX: card ? card.scrollWidth - card.clientWidth : 0,
    }
  }, twoCol)
}

test.describe('Reader Responsive Geometry & Cross-Browser Invariants', () => {
  test('13-viewport (Chromium) / 9-portrait (WebKit) symmetry, photo centering, end-card dot & A/B/C invariance', async ({ browser }, testInfo) => {
    test.setTimeout(240_000)
    const isWebKit = testInfo.project.name === 'webkit-geometry'
    const viewports = isWebKit
      ? ALL_VIEWPORTS.filter((v) => WEBKIT_PORTRAIT_NAMES.has(v.name))
      : ALL_VIEWPORTS

    const bodyFontsByViewport = {}

    for (const vp of viewports) {
      const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height } })
      await blockAuthRequests(ctx)
      const page = await ctx.newPage()
      await page.goto('/', { waitUntil: 'domcontentloaded' })
      await waitForStoryAndImage(page)

      const levelMetrics = []
      for (const lv of LEVELS) {
        await page.locator(`.story-layer:not(.outgoing) button[role="radio"][aria-label="${lv.aria}"]`).click()
        await page.waitForTimeout(80)
        const m = await measureActivePage(page, vp.twoCol)
        levelMetrics.push(m)
        expect(m.horizOverflow, `${vp.name} ${lv.key}: horizontal overflow`).toBeLessThanOrEqual(1)
        expect(m.stageSymDelta, `${vp.name} ${lv.key}: stage horizontal symmetry`).toBeLessThanOrEqual(2)
        expect(m.activeDotCount, `${vp.name} ${lv.key}: exactly 1 active dot`).toBe(1)
        expect(m.surfBottom, `${vp.name} ${lv.key}: surface does not overlap pager`).toBeLessThanOrEqual(m.pagerTop + 2)
        if (!vp.twoCol) {
          expect(m.parentDisplay, `${vp.name}: page-surface parent must be flex`).toBe('flex')
          expect(m.parentHeight, `${vp.name}: parent has definite height`).toBeGreaterThan(100)
          expect(m.surfaceDisplay, `${vp.name}: 4-track portrait stage must compute to grid, not legacy flex`).toBe('grid')
          expect(m.gridRowCount, `${vp.name}: exactly 4 resolved grid rows`).toBe(4)
          expect(m.centeredVerticallyDelta, `${vp.name}: equal breathing room above and below stage`).toBeLessThanOrEqual(2)
          expect(m.surfaceScrollOverflow, `${vp.name} ${lv.key}: zero-scroll fit`).toBeLessThanOrEqual(2)
          expect(m.bottomClearance, `${vp.name} ${lv.key}: bottom clearance >= 8px`).toBeGreaterThanOrEqual(8)
          expect(m.pagerBottom, `${vp.name} ${lv.key}: pager does not overlap bottom nav`).toBeLessThanOrEqual(m.navTop + 2)
        }
        if (m.imgReady) {
          expect(m.imgCenterDelta, `${vp.name} ${lv.key}: image centered`).toBeLessThanOrEqual(1)
        }
      }

      const [mA, mB, mC] = levelMetrics
      expect(Math.abs(mA.bodyFontPx - mB.bodyFontPx), `${vp.name} A/B body font delta`).toBeLessThanOrEqual(0.01)
      expect(Math.abs(mB.bodyFontPx - mC.bodyFontPx), `${vp.name} B/C body font delta`).toBeLessThanOrEqual(0.01)
      expect(Math.abs(mA.bodyLinePx - mB.bodyLinePx), `${vp.name} A/B body lh delta`).toBeLessThanOrEqual(0.01)
      expect(Math.abs(mA.h1FontPx - mB.h1FontPx), `${vp.name} A/B h1 font delta`).toBeLessThanOrEqual(0.01)
      bodyFontsByViewport[vp.name] = mA.bodyFontPx

      // Check decoded portrait & landscape photo centering
      let checkedAny = mA.imgReady
      for (let s = 0; s < 14 && !checkedAny; s++) {
        await page.evaluate(() => document.activeElement?.blur?.())
        await page.keyboard.press('ArrowDown')
        await page.waitForTimeout(200)
        await waitForStoryAndImage(page)
        const ms = await measureActivePage(page, vp.twoCol)
        if (ms.imgReady) {
          expect(ms.imgCenterDelta, `${vp.name} story#${s}: image centered`).toBeLessThanOrEqual(1)
          checkedAny = true
        }
      }
      expect(checkedAny, `${vp.name}: at least one decoded image checked`).toBe(true)

      // End-card centering + last active dot
      for (let i = 0; i < 15; i++) {
        if ((await page.locator('.story-layer:not(.outgoing) .story-end').count()) > 0) break
        await page.locator('.story-layer:not(.outgoing) .page-arrow-next').click()
        await page.waitForTimeout(70)
      }
      await page.waitForTimeout(100)

      const endMetrics = await page.evaluate(() => {
        const vw = window.innerWidth
        const end = document.querySelector('.story-layer:not(.outgoing) .story-end')
        const pager = document.querySelector('.story-layer:not(.outgoing) .page-control')
        const er = end?.getBoundingClientRect()
        const pr = pager?.getBoundingClientRect()
        const activeDots = document.querySelectorAll('.story-layer:not(.outgoing) .page-control .dots span.active')
        const allDots = document.querySelectorAll('.story-layer:not(.outgoing) .page-control .dots span')
        return {
          present: Boolean(end),
          endCenterDelta: er ? Math.abs((er.left + er.width / 2) - vw / 2) : 999,
          overlapsPager: er && pr ? er.bottom > pr.top + 2 : false,
          activeDotCount: activeDots.length,
          isLastDotActive: allDots.length > 0 && allDots[allDots.length - 1].classList.contains('active'),
        }
      })

      expect(endMetrics.present, `${vp.name}: end-card reached`).toBe(true)
      expect(endMetrics.endCenterDelta, `${vp.name}: end-card centered`).toBeLessThanOrEqual(1)
      expect(endMetrics.overlapsPager, `${vp.name}: end-card does not overlap pager`).toBe(false)
      expect(endMetrics.activeDotCount, `${vp.name}: end-card has 1 active dot`).toBe(1)
      expect(endMetrics.isLastDotActive, `${vp.name}: end-card highlights last dot`).toBe(true)

      await ctx.close()
    }

    if (bodyFontsByViewport['320x568'] && bodyFontsByViewport['414x736']) {
      expect(bodyFontsByViewport['414x736']).toBeGreaterThan(bodyFontsByViewport['320x568'] + 2)
    }
    if (bodyFontsByViewport['320x568'] && bodyFontsByViewport['430x932']) {
      expect(bodyFontsByViewport['430x932']).toBeGreaterThan(bodyFontsByViewport['320x568'] + 2)
    }
  })

  const PORTRAIT_ZERO_SCROLL_VIEWPORTS = ALL_VIEWPORTS.filter((v) => !v.twoCol)
  const WEBKIT_ZERO_SCROLL_NAMES = new Set(['320x460', '375x553', '414x620', '390x844'])

  for (const vp of PORTRAIT_ZERO_SCROLL_VIEWPORTS) {
    test(`Zero-Scroll Fit [${vp.name}]: 231/231 pages fit with >=8px bottom clearance`, async ({ browser }, testInfo) => {
      test.skip(testInfo.project.name === 'webkit-geometry' && !WEBKIT_ZERO_SCROLL_NAMES.has(vp.name), 'WebKit runs critical Safari heights')
      test.setTimeout(120_000)
      const totalStories = loadCatalogCount()
      const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height } })
      await blockAuthRequests(ctx)
      const page = await ctx.newPage()
      await page.goto('/', { waitUntil: 'domcontentloaded' })
      await waitForStoryAndImage(page)

      const seenTitles = new Set()
      const photoAnchors = { portrait: null, landscape: null }
      let checkedPages = 0
      const failures = []

      for (let s = 0; s < totalStories + 2 && seenTitles.size < totalStories; s++) {
        const title = (await page.locator('.story-layer:not(.outgoing) .post-head h1').first().textContent() || '').replace(/\s+/g, ' ').trim()
        if (title && !seenTitles.has(title)) {
          seenTitles.add(title)
          for (const lv of LEVELS) {
            await page.locator(`.story-layer:not(.outgoing) button[role="radio"][aria-label="${lv.aria}"]`).click()
            await page.waitForTimeout(80)
            for (let b = 0; b < 8; b++) {
              const pNum = Number(await page.locator('.story-layer:not(.outgoing) .page-control').getAttribute('data-page-num') || '1')
              if (pNum <= 1) break
              await page.locator('.story-layer:not(.outgoing) .page-arrow-prev').click()
              await page.waitForTimeout(60)
            }
            const pTotal = Number(await page.locator('.story-layer:not(.outgoing) .page-control').getAttribute('data-page-total') || '0')
            for (let p = 1; p <= pTotal; p++) {
              if (p > 1) {
                await page.locator('.story-layer:not(.outgoing) .page-arrow-next').click()
                await page.waitForFunction(
                  (targetP) => Number(document.querySelector('.story-layer:not(.outgoing) .page-control')?.getAttribute('data-page-num') || '0') === targetP,
                  p,
                  { timeout: 10_000 }
                )
                await page.waitForTimeout(50)
              }
              await waitForSettledReaderGeometry(page)
              const m = await page.evaluate(() => {
                const layer = document.querySelector('.story-layer:not(.outgoing)')
                const surf = layer?.querySelector('.page-surface')
                const pager = layer?.querySelector('.page-control')
                const words = layer?.querySelectorAll('.reading-card .word-token')
                const lastWord = words && words.length ? words[words.length - 1] : null
                const pr = pager?.getBoundingClientRect()
                const lastWordBottom = lastWord ? lastWord.getBoundingClientRect().bottom : 0
                const card = layer?.querySelector('.reading-card')
                const firstWord = words?.[0] || null
                const img = layer?.querySelector('.article-media img.hero-photo')
                const imgRect = img?.getBoundingClientRect()
                const decoded = Boolean(img && img.complete && img.naturalWidth && img.naturalHeight && imgRect?.height)
                const renderedRatio = decoded ? imgRect.width / imgRect.height : 0
                const naturalRatio = decoded ? img.naturalWidth / img.naturalHeight : 0
                return {
                  scrollOverflow: surf ? surf.scrollHeight - surf.clientHeight : 999,
                  clearance: lastWordBottom && pr ? pr.top - lastWordBottom : -99,
                  cardTop: card?.getBoundingClientRect().top ?? null,
                  firstWordTop: firstWord?.getBoundingClientRect().top ?? null,
                  imgDecoded: decoded,
                  portraitPhoto: decoded ? img.naturalHeight > img.naturalWidth : false,
                  ratioDiff: decoded ? Math.abs(renderedRatio - naturalRatio) : null,
                }
              })
              checkedPages++
              if (m.imgDecoded) {
                expect(m.ratioDiff, `${vp.name}|${title}|${lv.key}|p${p}: image natural aspect ratio preserved`).toBeLessThanOrEqual(0.03)
                const key = m.portraitPhoto ? 'portrait' : 'landscape'
                if (photoAnchors[key] === null && m.cardTop !== null && m.firstWordTop !== null) {
                  photoAnchors[key] = { cardTop: m.cardTop, firstWordTop: m.firstWordTop, label: `${title}|${lv.key}|p${p}` }
                }
                const anchor = photoAnchors[key]
                if (anchor && m.cardTop !== null && m.firstWordTop !== null) {
                  expect(Math.abs(m.cardTop - anchor.cardTop), `${vp.name} ${key} image: fixed 4th-row Y across pages`).toBeLessThanOrEqual(1.5)
                  expect(Math.abs(m.firstWordTop - anchor.firstWordTop), `${vp.name} ${key} image: first text-line Y invariant`).toBeLessThanOrEqual(1.5)
                }
                if (photoAnchors.portrait && photoAnchors.landscape) {
                  expect(Math.abs(photoAnchors.portrait.cardTop - photoAnchors.landscape.cardTop), `${vp.name}: portrait vs landscape photo must not move 4th row`).toBeLessThanOrEqual(1.5)
                  expect(Math.abs(photoAnchors.portrait.firstWordTop - photoAnchors.landscape.firstWordTop), `${vp.name}: portrait vs landscape photo must not move first line`).toBeLessThanOrEqual(1.5)
                }
              }
              if (m.scrollOverflow > 2) {
                failures.push(`${vp.name}|${title}|${lv.key}|p${p}: scrollOverflow=${m.scrollOverflow}`)
              }
              if (m.clearance < 8) {
                failures.push(`${vp.name}|${title}|${lv.key}|p${p}: clearance=${m.clearance.toFixed(1)}<8`)
              }
            }
          }
        }
        await page.evaluate(() => document.activeElement?.blur?.())
        await page.keyboard.press('ArrowDown')
        await page.waitForFunction(
          (prev) => {
            const el = document.querySelector('.story-layer:not(.outgoing) .post-head h1')
            return el && el.textContent.replace(/\s+/g, ' ').trim() !== prev
          },
          title,
          { timeout: 5000 }
        ).catch(() => {})
      }

      await ctx.close()
      expect(seenTitles.size, `${vp.name}: audited all ${totalStories} stories`).toBe(totalStories)
      expect(checkedPages, `${vp.name}: checked all 231 pages`).toBeGreaterThanOrEqual(231)
      expect(photoAnchors.portrait, `${vp.name}: audited at least one decoded portrait photo`).not.toBeNull()
      expect(photoAnchors.landscape, `${vp.name}: audited at least one decoded landscape photo`).not.toBeNull()
      expect(failures, `${vp.name} zero-scroll/clearance failures`).toEqual([])
    })
  }

  test('Phone width sweep (320, 360, 375, 390, 414, 430, 480px) maintains symmetry and zero overflow', async ({ page }) => {
    const widths = [320, 360, 375, 390, 414, 430, 480]
    await page.setViewportSize({ width: 320, height: 736 })
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await waitForStoryAndImage(page)

    for (const w of widths) {
      await page.setViewportSize({ width: w, height: 736 })
      await page.waitForTimeout(150)
      const m = await measureActivePage(page, false)
      expect(m.horizOverflow, `sweep ${w}px: zero horizontal overflow`).toBeLessThanOrEqual(1)
      expect(m.stageSymDelta, `sweep ${w}px: stage symmetry <= 2px`).toBeLessThanOrEqual(2)
      if (m.imgReady) {
        expect(m.imgCenterDelta, `sweep ${w}px: image centered <= 1px`).toBeLessThanOrEqual(1)
      }
    }
  })
})
