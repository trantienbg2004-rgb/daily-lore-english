import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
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
  assert.ok(V3_VIEWPORT_TYPOGRAPHY.phoneSmall.bodyMinPx >= 16)
  assert.ok(V3_VIEWPORT_TYPOGRAPHY.phoneSmall.bodyLineHeight >= 1.45)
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
