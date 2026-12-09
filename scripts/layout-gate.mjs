import fs from 'node:fs'
import path from 'node:path'
import { spawn, execSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const WIKI_DIR = path.join(ROOT, 'public', 'wiki-reader')
const PORT = Number(process.env.LAYOUT_GATE_PORT || 4175)
const BASE_URL = `http://127.0.0.1:${PORT}`

export const LAYOUT_GATE_VIEWPORTS = [
  { name: '320x568', width: 320, height: 568 },
  { name: '375x560', width: 375, height: 560 },
  { name: '360x640', width: 360, height: 640 },
  { name: '390x844', width: 390, height: 844 },
  { name: '414x736', width: 414, height: 736 },
  { name: '430x932', width: 430, height: 932 },
  { name: '1280x800', width: 1280, height: 800 },
]

export const LAYOUT_GATE_LEVELS = [
  { key: 'A1-A2', ariaLabel: 'Level A (A1-A2 Beginner)' },
  { key: 'B1-B2', ariaLabel: 'Level B (B1-B2 Intermediate)' },
  { key: 'C1-C2', ariaLabel: 'Level C (C1-C2 Advanced)' },
]

export function getCatalogLayoutTargets(wikiDir = WIKI_DIR, { v2SampleLimit = 8 } = {}) {
  const files = fs.readdirSync(wikiDir).filter(f => /^\d{4}\.json$/.test(f)).sort()
  const v3Stories = []
  const v2Ranked = []

  for (const f of files) {
    const parsed = JSON.parse(fs.readFileSync(path.join(wikiDir, f), 'utf8'))
    const arts = Array.isArray(parsed) ? parsed : [parsed]
    for (const art of arts) {
      const ver = Number(art.editorialVersion || 0)
      const lv = art.levelVariants || {}
      const expectedPagesByLevel = {}
      let maxTextLen = 0
      let maxHeadlineLen = 0
      let maxCaptionLen = 0
      for (const lvKey of ['A1-A2', 'B1-B2', 'C1-C2']) {
        const obj = lv[lvKey] || lv[lvKey[0]]
        if (!obj) continue
        expectedPagesByLevel[lvKey] = Array.isArray(obj.pages) ? obj.pages.length : 0
        maxHeadlineLen = Math.max(maxHeadlineLen, String(obj.headline || obj.title || art.title || '').length)
        for (const p of obj.pages || []) {
          maxTextLen = Math.max(maxTextLen, String(p.text || p.body || '').length)
          maxCaptionLen = Math.max(maxCaptionLen, String(p.caption || '').length)
        }
      }
      const entry = {
        id: art.id,
        title: art.title,
        sourceTitle: art.sourceTitle,
        shard: f,
        isV3: ver >= 3 || art.editorialVersion === 'v3' || art.editorialProfile === 'lore-cards-v3',
        expectedPagesByLevel,
        riskScore: maxTextLen + maxHeadlineLen * 2 + maxCaptionLen,
        maxTextLen,
        maxHeadlineLen,
      }
      if (entry.isV3) v3Stories.push(entry)
      else v2Ranked.push(entry)
    }
  }

  v2Ranked.sort((a, b) => b.riskScore - a.riskScore)
  return {
    v3Stories,
    v2HighRiskSample: v2Ranked.slice(0, v2SampleLimit),
  }
}

async function waitForServer(url, timeoutMs = 20000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url)
      if (res.ok) return true
    } catch {}
    await new Promise(r => setTimeout(r, 250))
  }
  throw new Error(`Preview server not ready at ${url}`)
}

async function waitPageReady(page) {
  const layer = page.locator('.story-layer:not(.outgoing)')
  await layer.locator('.word-token').first().waitFor({ state: 'visible', timeout: 20000 })
  await page.waitForFunction(() => {
    const img = document.querySelector('.story-layer:not(.outgoing) img.hero-photo')
    return !img || (img.complete && img.naturalWidth > 0)
  }, { timeout: 12000 })
  await page.waitForTimeout(80)
}

async function measureCurrentPage(page) {
  return page.evaluate(() => {
    const layer = document.querySelector('.story-layer:not(.outgoing)')
    const frame = layer?.querySelector('.saga-frame')
    const h1 = layer?.querySelector('.post-head h1')
    const img = layer?.querySelector('img.hero-photo')
    const caption = layer?.querySelector('.lore-photo-caption')
    const textEl = layer?.querySelector('.article-text, .saga-frame__body')
    const pager = layer?.querySelector('.page-control')
    const bottomNav = document.querySelector('.bottom-nav')

    const rect = el => {
      if (!el) return null
      const b = el.getBoundingClientRect()
      return { top: b.top, bottom: b.bottom, left: b.left, right: b.right, width: b.width, height: b.height }
    }

    const textRect = rect(textEl)
    const pagerRect = rect(pager)
    const imgRect = rect(img)
    const capRect = rect(caption)
    const navRect = rect(bottomNav)

    let lastLineBottom = 0
    if (textEl) {
      const walker = document.createTreeWalker(textEl, NodeFilter.SHOW_TEXT)
      let node
      const range = document.createRange()
      while ((node = walker.nextNode())) {
        if (!node.nodeValue || !node.nodeValue.trim()) continue
        range.selectNodeContents(node)
        for (const r of range.getClientRects()) {
          if (r.height > 0) lastLineBottom = Math.max(lastLineBottom, r.bottom)
        }
      }
    }

    const naturalRatio = img && img.naturalHeight > 0 ? img.naturalWidth / img.naturalHeight : 0
    const renderedRatio = imgRect && imgRect.height > 0 ? imgRect.width / imgRect.height : 0

    return {
      pageNum: Number(pager?.getAttribute('data-page-num') || 1),
      pageTotal: Number(pager?.getAttribute('data-page-total') || 1),
      docOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      frameScrollOverflowY: frame ? frame.scrollHeight - frame.clientHeight : 0,
      textWords: (textEl?.innerText || '').trim().split(/\s+/).filter(Boolean).length,
      lastLineBottom,
      pagerTop: pagerRect?.top ?? 0,
      pagerBottom: pagerRect?.bottom ?? 0,
      navTop: navRect?.top ?? 99999,
      imgBottom: imgRect?.bottom ?? 0,
      capTop: capRect?.top ?? 0,
      capBottom: capRect?.bottom ?? 0,
      textTop: textRect?.top ?? 0,
      hasImage: Boolean(imgRect && imgRect.width > 0 && imgRect.height > 0),
      imgLoaded: Boolean(!img || (img.complete && img.naturalWidth > 0)),
      aspectDelta: naturalRatio && renderedRatio ? Math.abs(naturalRatio - renderedRatio) : 0,
      headlineText: (h1?.innerText || '').trim(),
    }
  })
}

export async function runLayoutGate({
  root = ROOT,
  viewports = LAYOUT_GATE_VIEWPORTS,
  includeV2Sample = true,
  includeBoundary = true,
  screenshotsDir = null,
} = {}) {
  const { v3Stories, v2HighRiskSample } = getCatalogLayoutTargets(path.join(root, 'public', 'wiki-reader'))
  const targetTitles = new Map()
  for (const s of v3Stories) {
    targetTitles.set(String(s.title).trim().toLowerCase(), s)
    const b1 = null
    void b1
  }
  // Map all level headlines from shard files so we match regardless of active level
  const allTargetHeadlines = new Map()
  for (const group of [v3Stories, includeV2Sample ? v2HighRiskSample : []]) {
    for (const s of group) {
      const parsed = JSON.parse(fs.readFileSync(path.join(root, 'public', 'wiki-reader', s.shard), 'utf8'))
      const arts = Array.isArray(parsed) ? parsed : [parsed]
      const art = arts.find(a => a.id === s.id)
      if (!art) continue
      const lv = art.levelVariants || {}
      for (const obj of [lv.A, lv.B, lv.C, lv['A1-A2'], lv['B1-B2'], lv['C1-C2'], art]) {
        if (obj?.headline) allTargetHeadlines.set(obj.headline.replace(/\s+/g, ' ').trim().toLowerCase(), s)
        if (obj?.title) allTargetHeadlines.set(obj.title.replace(/\s+/g, ' ').trim().toLowerCase(), s)
      }
    }
  }

  const server = spawn('npx.cmd', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(PORT)], {
    cwd: root,
    stdio: 'ignore',
    shell: true,
  })
  const browser = await chromium.launch({ headless: true })
  const results = []
  const boundaryResults = []

  try {
    await waitForServer(BASE_URL, 25000)
    const v3Ids = new Set(v3Stories.map(s => s.id))
    const v2CheckViewports = new Set(['320x568', '375x560', '390x844'])

    for (const vp of viewports) {
      const wantedIds = new Set([
        ...v3Ids,
        ...(includeV2Sample && v2CheckViewports.has(vp.name) ? v2HighRiskSample.map(s => s.id) : []),
      ])
      const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height } })
      await ctx.route('**/*', route => {
        const u = route.request().url()
        if (u.includes('firebase') || u.includes('identitytoolkit') || u.includes('securetoken') || u.includes('accounts.google.com')) {
          return route.abort()
        }
        return route.continue()
      })
      const page = await ctx.newPage()
      await page.goto(BASE_URL, { waitUntil: 'networkidle' })
      await waitPageReady(page)

      const auditedIds = new Set()
      for (let step = 0; step < 70 && auditedIds.size < wantedIds.size; step++) {
        const hText = (await page.locator('.story-layer:not(.outgoing) .post-head h1').innerText()).replace(/\s+/g, ' ').trim().toLowerCase()
        const target = allTargetHeadlines.get(hText)
        if (target && !auditedIds.has(target.id)) {
          auditedIds.add(target.id)
          await waitPageReady(page)
          for (const lv of LAYOUT_GATE_LEVELS) {
            await page.getByRole('radio', { name: lv.ariaLabel }).click()
            await waitPageReady(page)
            let cur = await measureCurrentPage(page)
            while (cur.pageNum > 1) {
              await page.locator('.story-layer:not(.outgoing) .page-control button').first().click()
              await waitPageReady(page)
              cur = await measureCurrentPage(page)
            }
            for (let p = 1; p <= cur.pageTotal; p++) {
              const m = p === 1 ? cur : await measureCurrentPage(page)
              const overflowPx = Number((m.lastLineBottom - m.pagerTop).toFixed(1))
              const issues = []
              if (m.docOverflowX > 1) issues.push(`docOverflowX=${m.docOverflowX}`)
              if (m.frameScrollOverflowY > 2) issues.push(`frameScrollY=${m.frameScrollOverflowY}`)
              if (m.textWords === 0) issues.push('emptyText')
              if (overflowPx > 2) issues.push(`textOverlapPager=+${overflowPx}px`)
              if (m.pagerBottom > m.navTop + 2) issues.push('pagerOverlapNav')
              if (m.hasImage && !m.imgLoaded) issues.push('imgNotLoaded')
              if (m.hasImage && m.aspectDelta > 0.08) issues.push(`aspectDelta=${m.aspectDelta.toFixed(3)}`)
              if (m.hasImage && m.capTop > 0 && m.imgBottom > m.capTop + 2) issues.push('imgOverlapCaption')
              if (m.hasImage && m.capBottom > 0 && m.capBottom > m.textTop + 2) issues.push('captionOverlapText')
              results.push({
                id: target.id,
                title: target.sourceTitle || target.title,
                isV3: target.isV3,
                viewport: vp.name,
                level: lv.key,
                page: p,
                pageTotal: cur.pageTotal,
                overflowPx,
                status: issues.length ? 'FAIL' : 'PASS',
                issues,
              })
              if (screenshotsDir && issues.length > 0) {
                fs.mkdirSync(screenshotsDir, { recursive: true })
                const slug = (target.sourceTitle || target.title).toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 20)
                await page.screenshot({ path: path.join(screenshotsDir, `gate_fail_${slug}_${lv.key}_p${p}_${vp.name}.png`) })
              }
              if (p < cur.pageTotal) {
                await page.locator('.story-layer:not(.outgoing) .page-control button').last().click()
                await waitPageReady(page)
              }
            }
          }
        }
        if (auditedIds.size < wantedIds.size) {
          await page.keyboard.press('ArrowDown')
          await page.waitForTimeout(150)
          await page.locator('.story-layer:not(.outgoing) .post-head h1').waitFor({ state: 'visible', timeout: 10000 })
        }
      }
      console.error(`[layout-gate] ${vp.name}: audited ${auditedIds.size}/${wantedIds.size} stories`)
      await ctx.close()
    }

    if (includeBoundary) {
      for (const vp of [{ name: '320x568', width: 320, height: 568 }, { name: '375x560', width: 375, height: 560 }]) {
        const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height } })
        await ctx.route('**/*', route => {
          const u = route.request().url()
          if (u.includes('firebase') || u.includes('identitytoolkit') || u.includes('securetoken') || u.includes('accounts.google.com')) return route.abort()
          return route.continue()
        })
        const page = await ctx.newPage()
        await page.goto(BASE_URL, { waitUntil: 'networkidle' })
        await waitPageReady(page)
        const wideText = 'Widespread manufacturing transformations fundamentally restructured global communication infrastructure throughout twentieth-century industrial economies, compelling municipal authorities to modernize transportation corridors and regulatory frameworks across densely populated metropolitan regions.'
        const m = await page.evaluate(({ hText, bodyText }) => {
          const layer = document.querySelector('.story-layer:not(.outgoing)')
          const h1 = layer.querySelector('.post-head h1')
          const body = layer.querySelector('.article-text, .saga-frame__body')
          const pager = layer.querySelector('.page-control')
          h1.innerText = hText
          body.innerText = bodyText
          let lastLineBottom = 0
          const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
          let node
          const range = document.createRange()
          while ((node = walker.nextNode())) {
            if (!node.nodeValue || !node.nodeValue.trim()) continue
            range.selectNodeContents(node)
            for (const r of range.getClientRects()) {
              if (r.height > 0) lastLineBottom = Math.max(lastLineBottom, r.bottom)
            }
          }
          return {
            overflowPx: Number((lastLineBottom - pager.getBoundingClientRect().top).toFixed(1)),
          }
        }, { hText: 'How Industrial Change Transformed Modern Cities', bodyText: wideText.slice(0, 285) })
        boundaryResults.push({ viewport: vp.name, charLen: 285, overflowPx: m.overflowPx, status: m.overflowPx <= 2 ? 'PASS' : 'FAIL' })
        console.error(`[layout-gate] ${vp.name}: audited ${auditedIds.size}/${wantedIds.size} stories`)
      await ctx.close()
      }
    }

    const failed = results.filter(r => r.status === 'FAIL')
    const boundaryFailed = boundaryResults.filter(r => r.status === 'FAIL')
    return {
      ok: results.length > 0 && failed.length === 0 && boundaryFailed.length === 0,
      v3Count: v3Stories.length,
      v2SampleCount: includeV2Sample ? v2HighRiskSample.length : 0,
      totalChecks: results.length,
      passedChecks: results.length - failed.length,
      failedCount: failed.length,
      failed,
      boundaryResults,
    }
  } finally {
    await browser.close()
    try { server.kill() } catch {}
    try {
      execSync(`powershell -NoProfile -Command "Get-NetTCPConnection -LocalPort ${PORT} -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }"`, { stdio: 'ignore' })
    } catch {}
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const res = await runLayoutGate({
    screenshotsDir: process.env.LAYOUT_GATE_SCREENSHOTS || null,
  })
  console.log(JSON.stringify(res, null, 2))
  if (!res.ok) process.exitCode = 1
}
