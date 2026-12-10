import { test, expect } from '@playwright/test'

const ALL_VIEWPORTS = [
  { name: '320x568', width: 320, height: 568, twoCol: false },
  { name: '360x800', width: 360, height: 800, twoCol: false },
  { name: '390x844', width: 390, height: 844, twoCol: false },
  { name: '414x736', width: 414, height: 736, twoCol: false },
  { name: '430x932', width: 430, height: 932, twoCol: false },
  { name: '844x390', width: 844, height: 390, twoCol: true },
  { name: '768x1024', width: 768, height: 1024, twoCol: false },
  { name: '1440x900', width: 1440, height: 900, twoCol: true },
]

const WEBKIT_PORTRAIT_NAMES = new Set(['320x568', '390x844', '414x736', '430x932'])

const LEVELS = [
  'Level A (A1-A2 Beginner)',
  'Level B (B1-B2 Intermediate)',
  'Level C (C1-C2 Advanced)',
]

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
  await page.waitForTimeout(150)
}

async function measureActivePage(page, twoCol) {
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

    const sr = surf?.getBoundingClientRect()
    const mr = media?.getBoundingClientRect()
    const ir = img?.getBoundingClientRect()
    const pr = pager?.getBoundingClientRect()
    const nr = nav?.getBoundingClientRect()

    const stageSymDelta = sr ? Math.abs(sr.left - (vw - sr.right)) : 0
    const imgReady = Boolean(img && img.complete && img.naturalWidth > 0 && ir && ir.width > 0)
    const imgTargetCenter = isTwoCol && mr ? (mr.left + mr.width / 2) : vw / 2
    const imgCenterDelta = imgReady ? Math.abs((ir.left + ir.width / 2) - imgTargetCenter) : null

    const activeDots = layer?.querySelectorAll('.page-control .dots span.active') || []

    return {
      vw,
      horizOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      stageSymDelta,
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
      pagerTop: pr?.top || 0,
      pagerBottom: pr?.bottom || 0,
      navTop: nr?.top || window.innerHeight,
      isTwoColLayout: isTwoCol,
      activeDotCount: activeDots.length,
      cardOverflowX: card ? card.scrollWidth - card.clientWidth : 0,
    }
  }, twoCol)
}

test.describe('Reader Responsive Geometry & Cross-Browser Invariants', () => {
  test('8-viewport (Chromium) / 4-portrait (WebKit) symmetry, photo centering, end-card dot & A/B/C invariance', async ({ browser }, testInfo) => {
    test.setTimeout(180_000)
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

      // 1. Check current story page 1 symmetry, overflow, A/B/C invariance, and active dot
      const levelMetrics = []
      for (const aria of LEVELS) {
        await page.locator(`.story-layer:not(.outgoing) button[role="radio"][aria-label="${aria}"]`).click()
        await page.waitForTimeout(100)
        const m = await measureActivePage(page, vp.twoCol)
        levelMetrics.push(m)
        expect(m.horizOverflow, `${vp.name} ${aria}: horizontal overflow`).toBeLessThanOrEqual(1)
        expect(m.stageSymDelta, `${vp.name} ${aria}: stage horizontal symmetry`).toBeLessThanOrEqual(2)
        expect(m.activeDotCount, `${vp.name} ${aria}: exactly 1 active dot`).toBe(1)
        expect(m.surfBottom, `${vp.name} ${aria}: surface does not overlap pager`).toBeLessThanOrEqual(m.pagerTop + 2)
        if (!vp.twoCol) {
          expect(m.pagerBottom, `${vp.name} ${aria}: pager does not overlap bottom nav`).toBeLessThanOrEqual(m.navTop + 2)
        }
        if (m.imgReady) {
          expect(m.imgCenterDelta, `${vp.name} ${aria}: image centered`).toBeLessThanOrEqual(1)
        }
      }

      // Verify A/B/C typography invariance (delta <= 0.01px)
      const [mA, mB, mC] = levelMetrics
      expect(Math.abs(mA.bodyFontPx - mB.bodyFontPx), `${vp.name} A/B body font delta`).toBeLessThanOrEqual(0.01)
      expect(Math.abs(mB.bodyFontPx - mC.bodyFontPx), `${vp.name} B/C body font delta`).toBeLessThanOrEqual(0.01)
      expect(Math.abs(mA.bodyLinePx - mB.bodyLinePx), `${vp.name} A/B body lh delta`).toBeLessThanOrEqual(0.01)
      expect(Math.abs(mA.h1FontPx - mB.h1FontPx), `${vp.name} A/B h1 font delta`).toBeLessThanOrEqual(0.01)
      bodyFontsByViewport[vp.name] = mA.bodyFontPx

      // 2. Find a story with a portrait image (e.g. Sheep) and a landscape image to verify real image centering
      let checkedPortrait = mA.imgReady && mA.imgIsPortrait
      let checkedLandscape = mA.imgReady && !mA.imgIsPortrait
      for (let s = 0; s < 14 && (!checkedPortrait || !checkedLandscape); s++) {
        await page.evaluate(() => document.activeElement?.blur?.())
        await page.keyboard.press('ArrowDown')
        await page.waitForTimeout(220)
        await waitForStoryAndImage(page)
        const ms = await measureActivePage(page, vp.twoCol)
        if (ms.imgReady) {
          expect(ms.imgCenterDelta, `${vp.name} story#${s}: image centered`).toBeLessThanOrEqual(1)
          if (ms.imgIsPortrait) checkedPortrait = true
          else checkedLandscape = true
        }
      }
      expect(checkedPortrait || checkedLandscape, `${vp.name}: at least one decoded image checked`).toBe(true)

      // 3. Navigate to end-card and verify centering + last active dot
      for (let i = 0; i < 15; i++) {
        if ((await page.locator('.story-layer:not(.outgoing) .story-end').count()) > 0) break
        await page.locator('.story-layer:not(.outgoing) .page-arrow-next').click()
        await page.waitForTimeout(80)
      }
      await page.waitForTimeout(120)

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

    // Verify phone font scale progression: 414x736 and 430x932 are clearly larger than 320x568
    if (bodyFontsByViewport['320x568'] && bodyFontsByViewport['414x736']) {
      expect(bodyFontsByViewport['414x736']).toBeGreaterThan(bodyFontsByViewport['320x568'] + 2)
    }
    if (bodyFontsByViewport['320x568'] && bodyFontsByViewport['430x932']) {
      expect(bodyFontsByViewport['430x932']).toBeGreaterThan(bodyFontsByViewport['320x568'] + 2)
    }
  })

  test('Phone width sweep (320, 360, 375, 390, 414, 430, 480px) maintains symmetry and zero overflow', async ({ page }) => {
    const widths = [320, 360, 375, 390, 414, 430, 480]
    await page.setViewportSize({ width: 320, height: 736 })
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await waitForStoryAndImage(page)

    for (const w of widths) {
      await page.setViewportSize({ width: w, height: 736 })
      await page.waitForTimeout(180)
      const m = await measureActivePage(page, false)
      expect(m.horizOverflow, `sweep ${w}px: zero horizontal overflow`).toBeLessThanOrEqual(1)
      expect(m.stageSymDelta, `sweep ${w}px: stage symmetry <= 2px`).toBeLessThanOrEqual(2)
      if (m.imgReady) {
        expect(m.imgCenterDelta, `sweep ${w}px: image centered <= 1px`).toBeLessThanOrEqual(1)
      }
    }
  })
})
