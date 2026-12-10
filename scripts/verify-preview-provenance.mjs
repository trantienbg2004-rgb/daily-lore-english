#!/usr/bin/env node
/**
 * Authoritative Post-Deploy Preview Provenance Verifier.
 * Compares deployed Preview HTTP responses AND live rendered Chromium UI
 * against the local commit's dist/wiki-reader/ manifest, index, and shards.
 * Exits non-zero on ANY mismatch (total, contentHash, index, canonical IDs, or V2 leakage).
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DIST_WIKI = path.join(ROOT, 'dist', 'wiki-reader')
const previewUrl = (process.argv[2] || process.env.SAGA_PREVIEW_URL || '').replace(/\/+$/, '')

if (!previewUrl || !/^https?:\/\//i.test(previewUrl)) {
  console.error('Usage: node scripts/verify-preview-provenance.mjs <preview-url>')
  process.exit(2)
}

const localManifest = JSON.parse(fs.readFileSync(path.join(DIST_WIKI, 'manifest.json'), 'utf8'))
const localIndex = JSON.parse(fs.readFileSync(path.join(DIST_WIKI, localManifest.catalogIndex), 'utf8'))
const hash12 = String(localManifest.contentHash || '').slice(0, 12)
const versionedBase = `/wiki-reader/v-${hash12}`
const expectedIds = localIndex.entries.map((e) => e.id).sort()
const expectedShards = [...new Set(localIndex.entries.map((e) => `${e.shard}.json`))].sort()

async function fetchJson(url) {
  const res = await fetch(url, { cache: 'no-store' })
  const headers = {
    status: res.status,
    contentType: res.headers.get('content-type'),
    cacheControl: res.headers.get('cache-control'),
    cfCacheStatus: res.headers.get('cf-cache-status'),
    etag: res.headers.get('etag'),
  }
  const text = await res.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { url, headers, json, bytes: Buffer.byteLength(text) }
}

const failures = []
const report = {
  previewUrl,
  expected: {
    total: localManifest.total,
    contentHash: localManifest.contentHash,
    catalogIndex: localManifest.catalogIndex,
    versionedBase,
    shards: expectedShards,
    ids: expectedIds,
  },
  http: {},
  browser: {},
}

// 1. Check root HTML assets
const htmlRes = await fetch(`${previewUrl}/`, { cache: 'no-store' })
const htmlText = await htmlRes.text()
const localHtml = fs.readFileSync(path.join(ROOT, 'dist', 'index.html'), 'utf8')
const remoteAssets = (htmlText.match(/assets\/index-[^"']+/g) || []).sort()
const localAssets = (localHtml.match(/assets\/index-[^"']+/g) || []).sort()
report.http.root = { status: htmlRes.status, remoteAssets, localAssets }
if (htmlRes.status !== 200 || JSON.stringify(remoteAssets) !== JSON.stringify(localAssets)) {
  failures.push(`HTML asset mismatch: remote=${JSON.stringify(remoteAssets)} local=${JSON.stringify(localAssets)}`)
}

// 2. Diagnostic probe of unhashed /wiki-reader/manifest.json
const rawManifest = await fetchJson(`${previewUrl}/wiki-reader/manifest.json?t=${Date.now()}`)
report.http.unhashedManifest = {
  ...rawManifest.headers,
  total: rawManifest.json?.total,
  contentHash: rawManifest.json?.contentHash,
  updatedAt: rawManifest.json?.updatedAt,
}

// 3. Authoritative check of content-addressed immutable catalog /wiki-reader/v-<hash12>/
const verManifest = await fetchJson(`${previewUrl}${versionedBase}/manifest.json?t=${Date.now()}`)
report.http.versionedManifest = {
  ...verManifest.headers,
  total: verManifest.json?.total,
  contentHash: verManifest.json?.contentHash,
  catalogIndex: verManifest.json?.catalogIndex,
}
if (verManifest.headers.status !== 200) {
  failures.push(`Versioned manifest HTTP ${verManifest.headers.status}`)
} else {
  if (verManifest.json?.total !== localManifest.total) {
    failures.push(`Versioned manifest total mismatch: remote=${verManifest.json?.total} expected=${localManifest.total}`)
  }
  if (verManifest.json?.contentHash !== localManifest.contentHash) {
    failures.push(`Versioned manifest contentHash mismatch`)
  }
  if (verManifest.json?.catalogIndex !== localManifest.catalogIndex) {
    failures.push(`Versioned manifest catalogIndex mismatch`)
  }
}

const verIndex = await fetchJson(`${previewUrl}${versionedBase}/${localManifest.catalogIndex}?t=${Date.now()}`)
const remoteIds = (verIndex.json?.entries || []).map((e) => e.id).sort()
report.http.versionedIndex = {
  ...verIndex.headers,
  total: verIndex.json?.total,
  contentHash: verIndex.json?.contentHash,
  idCount: remoteIds.length,
}
if (verIndex.headers.status !== 200 || JSON.stringify(remoteIds) !== JSON.stringify(expectedIds)) {
  failures.push(`Versioned catalog-index ID set mismatch (remote=${remoteIds.length} expected=${expectedIds.length})`)
}

// 4. Verify every expected shard under versionedBase contains ONLY V3 stories
report.http.shards = {}
let sampleV3ImageUrl = null
for (const shard of expectedShards) {
  const sRes = await fetchJson(`${previewUrl}${versionedBase}/${shard}?t=${Date.now()}`)
  const arr = Array.isArray(sRes.json) ? sRes.json : []
  const nonV3 = arr.filter((s) => s?.editorialProfile !== 'lore-cards-v3').map((s) => s?.id)
  if (!sampleV3ImageUrl) {
    sampleV3ImageUrl = arr[0]?.pages?.[0]?.image || null
  }
  report.http.shards[shard] = { ...sRes.headers, count: arr.length, nonV3 }
  if (sRes.headers.status !== 200 || nonV3.length > 0) {
    failures.push(`Shard ${shard} invalid: status=${sRes.headers.status} nonV3=${JSON.stringify(nonV3)}`)
  }
}

// 4b. Verify /dict/learner-lexicon.json is real (>= 12,471 bytes, not 3-byte "{}\n")
const lexRes = await fetch(`${previewUrl}/dict/learner-lexicon.json?t=${Date.now()}`, { cache: 'no-store' })
const lexText = await lexRes.text()
const lexBytes = Buffer.byteLength(lexText)
report.http.learnerLexicon = { status: lexRes.status, bytes: lexBytes, cfCacheStatus: lexRes.headers.get('cf-cache-status') }
if (lexRes.status !== 200 || lexBytes < 12000) {
  failures.push(`learner-lexicon.json stale/corrupt: status=${lexRes.status} bytes=${lexBytes}`)
}

// 4c. Verify at least 1 V3 story image returns HTTP 200
if (sampleV3ImageUrl) {
  const imgRes = await fetch(sampleV3ImageUrl, { method: 'HEAD' }).catch(() => null)
  const imgStatus = imgRes?.status || 0
  report.http.sampleV3Image = { url: sampleV3ImageUrl, status: imgStatus }
  if (imgStatus < 200 || imgStatus >= 400) {
    failures.push(`Sample V3 image failed HTTP check: status=${imgStatus} url=${sampleV3ImageUrl}`)
  }
}

// 5. Real Virgin Browser Verification against Preview URL
const browser = await chromium.launch({ headless: true })
try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } })
  const page = await ctx.newPage()
  const catalogRequests = []
  page.on('response', (res) => {
    const u = res.url()
    if (u.includes('/wiki-reader/')) {
      catalogRequests.push({ url: u, status: res.status(), cf: res.headers()['cf-cache-status'] || null })
    }
  })
  await page.goto(previewUrl, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.story-layer:not(.outgoing) .article-text .word-token', { timeout: 20_000 })
  await page.waitForTimeout(300)

  const seenHeadlines = new Set()
  for (let i = 0; i < localManifest.total + 2 && seenHeadlines.size < localManifest.total; i++) {
    const h = (await page.locator('.story-layer:not(.outgoing) .post-head h1').first().textContent() || '').trim()
    if (h) seenHeadlines.add(h)
    if (seenHeadlines.size >= localManifest.total) break
    await page.evaluate(() => document.activeElement?.blur?.())
    await page.keyboard.press('ArrowDown')
    await page.waitForFunction(
      (prev) => {
        const el = document.querySelector('.story-layer:not(.outgoing) .post-head h1')
        return el && el.textContent.trim() && el.textContent.trim() !== prev
      },
      h,
      { timeout: 5000 }
    ).catch(() => {})
    await page.waitForTimeout(160)
  }

  const forbiddenLegacy = [...seenHeadlines].filter((h) => /Korean War|Malaria|CRISPR|Microsoft/i.test(h))
  const usedVersioned = catalogRequests.some((r) => r.url.includes(versionedBase) && r.status === 200)
  const usedFreshUnhashed = rawManifest.json?.contentHash === localManifest.contentHash

  report.browser = {
    catalogRequests,
    seenHeadlineCount: seenHeadlines.size,
    seenHeadlines: [...seenHeadlines],
    forbiddenLegacy,
    usedVersioned,
    usedFreshUnhashed,
  }
  if (seenHeadlines.size !== localManifest.total) {
    failures.push(`Browser saw ${seenHeadlines.size} stories, expected ${localManifest.total}`)
  }
  if (forbiddenLegacy.length > 0) {
    failures.push(`Browser rendered forbidden legacy V2 titles: ${forbiddenLegacy.join(', ')}`)
  }
  if (!usedVersioned && !usedFreshUnhashed) {
    failures.push('Browser did not load verified catalog provenance')
  }
  await ctx.close()
} finally {
  await browser.close()
}

report.ok = failures.length === 0
report.failures = failures
console.log(JSON.stringify(report, null, 2))
if (!report.ok) {
  console.error('PREVIEW PROVENANCE VERIFICATION FAILED:', failures)
  process.exit(1)
}
