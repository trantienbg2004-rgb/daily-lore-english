import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runSharedPublishGate } from '../lib/sharedPublishGate.mjs'
import {
  V3_CONTENT_UI_CONTRACT_VERSION,
  V3_LEVELS,
  V3_HEADLINE_BOUNDS,
  V3_CAPTION_BOUNDS,
  V3_LEVEL_BUDGETS,
  V3_VIEWPORT_TYPOGRAPHY,
  countVisibleGraphemes,
  evaluateV3ContentUiContract,
} from '../../src/lib/v3ContentUiContract.js'

function makeLegalPage(text, caption = 'Clear documentary archival photograph view') {
  return {
    text,
    image: 'https://upload.wikimedia.org/wikipedia/commons/test.jpg',
    caption,
  }
}

function makeLegalStory({
  headline = 'How Modern Science Shaped Global History',
  textA = 'People around the world watched carefully as new tools changed daily work and travel. Small towns grew into busy ports, and families shared fresh ideas across long distances. These simple steps slowly built the connected world that millions of readers know today.',
  textB = 'Across several centuries, rapid advances in engineering transformed everyday commerce and public communication. Regional workshops evolved into coordinated networks, allowing communities to exchange reliable knowledge across distant borders and reshape modern civic life.',
  textC = 'Throughout consecutive eras, methodological breakthroughs in empirical inquiry fundamentally reconfigured institutional governance and international trade. Decentralized guilds coalesced into enduring epistemic networks that accelerated technological diffusion across continents.',
  caption = 'Archival photograph documenting early craft.',
} = {}) {
  return {
    id: 'test-v3-boundary',
    editorialProfile: 'lore-cards-v3',
    levelVariants: {
      'A1-A2': { headline, pages: [1, 2, 3, 4, 5].map(() => makeLegalPage(textA, caption)) },
      'B1-B2': { headline, pages: [1, 2, 3, 4, 5].map(() => makeLegalPage(textB, caption)) },
      'C1-C2': { headline, pages: [1, 2, 3, 4, 5].map(() => makeLegalPage(textC, caption)) },
    },
  }
}

test('V3_CONTENT_UI_CONTRACT defines strict viewport-only ceilings/floors', () => {
  assert.equal(V3_CONTENT_UI_CONTRACT_VERSION, '3.1.0')
  assert.equal(V3_VIEWPORT_TYPOGRAPHY.phoneSmall.bodyMinPx, 13.5)
  assert.equal(V3_VIEWPORT_TYPOGRAPHY.phoneStandard.bodyMaxPx, 21.5)
  assert.deepEqual(V3_VIEWPORT_TYPOGRAPHY.portraitGrid.rows, [14, 34, 5, 47])
  assert.equal(V3_VIEWPORT_TYPOGRAPHY.portraitGrid.bodyLineHeights.ultraShort, 1.36)
  assert.equal(V3_VIEWPORT_TYPOGRAPHY.portraitGrid.bodyLineHeights.short, 1.44)
  assert.equal(V3_VIEWPORT_TYPOGRAPHY.portraitGrid.bodyLineHeights.standard, 1.54)
  assert.match(V3_VIEWPORT_TYPOGRAPHY.portraitGrid.cardHeightCss, /152vw.*760px/)
  assert.equal(
    V3_VIEWPORT_TYPOGRAPHY.portraitGrid.bodySizeCss,
    'clamp(13.5px, min(4.85vw, calc(var(--saga-card-h) * 0.0375)), 21.5px)'
  )
  assert.ok(V3_VIEWPORT_TYPOGRAPHY.desktop.bodyMaxPx <= 19)
  assert.ok(V3_VIEWPORT_TYPOGRAPHY.desktop.titleMaxPx <= 28)
  assert.ok(V3_VIEWPORT_TYPOGRAPHY.desktop.proseMaxCh >= 55 && V3_VIEWPORT_TYPOGRAPHY.desktop.proseMaxCh <= 65)
  assert.equal(V3_VIEWPORT_TYPOGRAPHY.invariants.maxLevelStyleDeltaPx, 0.01)
  for (const level of V3_LEVELS) {
    assert.equal(V3_LEVEL_BUDGETS[level].page1.maxChars, 285)
    assert.equal(V3_LEVEL_BUDGETS[level].continuation.maxChars, 285)
  }
})

test('evaluateV3ContentUiContract accepts legal boundary story and rejects over-limit stories', () => {
  const legal = makeLegalStory()
  const resLegal = evaluateV3ContentUiContract(legal)
  assert.equal(resLegal.ok, true, `Expected legal story to pass, got: ${resLegal.errors.join(', ')}`)

  const overHeadline = makeLegalStory({ headline: 'A'.repeat(V3_HEADLINE_BOUNDS.maxChars + 1) })
  const resH = evaluateV3ContentUiContract(overHeadline)
  assert.equal(resH.ok, false)
  assert.ok(resH.errors.some((e) => e.includes('headline-chars')))

  const overCaption = makeLegalStory({ caption: 'C'.repeat(V3_CAPTION_BOUNDS.maxChars + 1) })
  const resCap = evaluateV3ContentUiContract(overCaption)
  assert.equal(resCap.ok, false)
  assert.ok(resCap.errors.some((e) => e.includes('caption-chars')))

  const overText = makeLegalStory({ textC: `${'Renaissance—literally '.repeat(14)}end.` })
  assert.ok(countVisibleGraphemes(overText.levelVariants['C1-C2'].pages[0].text) > 285)
  const resText = evaluateV3ContentUiContract(overText)
  assert.equal(resText.ok, false)
  assert.ok(resText.errors.some((e) => e.includes('C1-C2:page-1:chars')))
})

test('All active production V3 stories pass V3_CONTENT_UI_CONTRACT', () => {
  const dir = path.resolve(process.cwd(), 'public', 'wiki-reader')
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'))
  const idx = JSON.parse(fs.readFileSync(path.join(dir, manifest.catalogIndex), 'utf8'))
  const shardCache = new Map()
  let v3Count = 0
  const failures = []
  for (const entry of idx.entries || []) {
    const file = `${entry.shard}.json`
    if (!shardCache.has(file)) {
      shardCache.set(file, JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')))
    }
    const story = shardCache.get(file).find((s) => s.sourceUrl === entry.id || s.sourcePageId === entry.sourcePageId || s.id === entry.id)
    if (story?.editorialProfile === 'lore-cards-v3') {
      v3Count++
      const res = evaluateV3ContentUiContract(story)
      if (!res.ok) failures.push(`${story.id}: ${res.errors.join('; ')}`)
    }
  }
  assert.ok(v3Count >= 11, `Expected at least 11 V3 stories, found ${v3Count}`)
  assert.deepEqual(failures, [], `V3 stories failed contract: ${failures.join('\n')}`)
})

test('runSharedPublishGate accepts legal V3 candidate and rejects over-limit V3 candidate with zero catalog leakage', async () => {
  const dir = path.resolve(process.cwd(), 'public', 'wiki-reader')
  const manifestBefore = fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')
  const shard0 = JSON.parse(fs.readFileSync(path.join(dir, '0000.json'), 'utf8'))
  const template = structuredClone(shard0[0])

  const makeCandidate = (idNum, textOverride = null) => {
    const c = structuredClone(template)
    c.id = `saga-wiki:${idNum}`
    c.sourcePageId = idNum
    c.sourceUrl = `https://en.wikipedia.org/wiki/Contract_Gate_Test_${idNum}`
    c.title = `How Contract Gate Story ${idNum} Works`
    for (const lv of Object.keys(c.levelVariants)) {
      c.levelVariants[lv].headline = c.title
      if (textOverride) c.levelVariants[lv].pages[0].text = textOverride
    }
    c.pages = structuredClone(c.levelVariants['B1-B2'].pages)
    return c
  }

  const legalCand = makeCandidate(888001)
  const overLimitCand = makeCandidate(888002, `${'Overlong contract stress sentence '.repeat(12)}end.`)
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'saga-v3-gate-'))
  try {
    fs.cpSync(dir, path.join(tmpRoot, 'public', 'wiki-reader'), { recursive: true })
    const res = await runSharedPublishGate(tmpRoot, [legalCand, overLimitCand], {
      skipDict: true,
      cefrGateFn: () => ({ ok: true }),
      renderGateFn: async () => ({ ok: true }),
    })
    assert.equal(res.accepted.length, 1, `Expected legal candidate accepted, got rejected: ${JSON.stringify(res.rejected.map(r => r.reason))}`)
    assert.equal(res.accepted[0].id, legalCand.id)
    assert.equal(res.rejected.length, 1)
    assert.equal(res.rejected[0].story.id, overLimitCand.id)
    assert.ok(String(res.rejected[0].reason).includes('text-too-long') || String(res.rejected[0].reason).includes('v3_ui_contract'))
    // Verify zero leakage into live catalog
    assert.equal(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'), manifestBefore)
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
})
