import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { computeStagingHashes, prepareIsolatedStaging, verifyCandidateBindingBeforeWrite, verifyStagedCandidateLayout } from '../lib/stagedLayoutGate.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

function loadSampleV3Candidate() {
  const shardPath = path.join(ROOT, 'public', 'wiki-reader', '0036.json')
  const parsed = JSON.parse(fs.readFileSync(shardPath, 'utf8'))
  const art = Array.isArray(parsed) ? parsed[0] : parsed
  return structuredClone(art)
}

test('stagedLayoutGate: isolated staging preserves root catalog and binds manifest, staged shards, dist assets, and pre-write candidates', async () => {
  const candidate = loadSampleV3Candidate()
  const rootManifestBefore = fs.readFileSync(path.join(ROOT, 'public', 'wiki-reader', 'manifest.json'), 'utf8')
  const staging = await prepareIsolatedStaging({ root: ROOT, candidates: [candidate] })
  try {
    assert.ok(fs.existsSync(path.join(staging.distDir, 'index.html')))
    assert.ok(fs.existsSync(path.join(staging.wikiDir, 'manifest.json')))
    assert.ok(staging.manifestHash && staging.manifestHash.length === 64)
    assert.ok(staging.stagedShardsHash && staging.stagedShardsHash.length === 64)
    assert.ok(staging.distAssetsHash && staging.distAssetsHash.length === 64)
    assert.ok(staging.candidateHash && staging.candidateHash.length === 64)
    const after = computeStagingHashes(staging.wikiDir, [candidate], staging.distDir)
    assert.equal(after.manifestHash, staging.manifestHash)
    assert.equal(after.stagedShardsHash, staging.stagedShardsHash)
    assert.equal(after.stagedStoriesHash, staging.candidateHash)
    assert.equal(after.distAssetsHash, staging.distAssetsHash)
    assert.equal(after.candidateHash, staging.candidateHash)

    // Pre-write binding passes for unmodified candidate and throws on post-gate mutation
    assert.equal(verifyCandidateBindingBeforeWrite([candidate], { storyHashes: staging.storyHashes }), true)
    const mutatedCandidate = structuredClone(candidate)
    mutatedCandidate.title = 'Tampered After Render'
    assert.throws(() => verifyCandidateBindingBeforeWrite([mutatedCandidate], { storyHashes: staging.storyHashes }), /mutated after staged layout verification/i)

    // Tamper staged shard JSON with manifest.json UNCHANGED -> stagedShardsHash & stagedStoriesHash MUST detect it
    const shard0Path = path.join(staging.wikiDir, '0000.json')
    const shard0 = JSON.parse(fs.readFileSync(shard0Path, 'utf8'))
    shard0[0].title = 'Tampered Shard Title'
    fs.writeFileSync(shard0Path, JSON.stringify(shard0))
    const tamperedShard = computeStagingHashes(staging.wikiDir, [candidate], staging.distDir)
    assert.equal(tamperedShard.manifestHash, staging.manifestHash, 'manifest.json was unchanged')
    assert.notEqual(tamperedShard.stagedShardsHash, staging.stagedShardsHash)
    assert.notEqual(tamperedShard.stagedStoriesHash, staging.candidateHash)

    // Tamper dist/index.html -> distAssetsHash MUST detect it
    fs.appendFileSync(path.join(staging.distDir, 'index.html'), '<!-- tampered -->')
    const tamperedDist = computeStagingHashes(staging.wikiDir, [candidate], staging.distDir)
    assert.notEqual(tamperedDist.distAssetsHash, staging.distAssetsHash)
  } finally {
    staging.cleanup()
  }
  const rootManifestAfter = fs.readFileSync(path.join(ROOT, 'public', 'wiki-reader', 'manifest.json'), 'utf8')
  assert.equal(rootManifestAfter, rootManifestBefore)
})

test('stagedLayoutGate: verifyStagedCandidateLayout rejects if staged shard is tampered mid-render', async () => {
  const candidate = loadSampleV3Candidate()
  await assert.rejects(() => verifyStagedCandidateLayout({
    root: ROOT,
    candidates: [candidate],
    runLayoutGateImpl: async ({ wikiDir }) => {
      const shard0Path = path.join(wikiDir, '0000.json')
      const shard0 = JSON.parse(fs.readFileSync(shard0Path, 'utf8'))
      shard0[0].title = 'Mid-Render Tamper'
      fs.writeFileSync(shard0Path, JSON.stringify(shard0))
      return { ok: true, totalChecks: 1, passedChecks: 1, failedCount: 0, missingCoverage: [], failed: [] }
    },
  }), /hash mismatch/i)
})

test('stagedLayoutGate: real Chromium settled-state verifies valid V3 candidate and rejects overflowing candidate', async () => {
  const valid = loadSampleV3Candidate()

  const passRes = await verifyStagedCandidateLayout({
    root: ROOT,
    candidates: [valid],
    viewports: [
      { name: '390x844', width: 390, height: 844 },
    ],
  })
  assert.equal(passRes.ok, true, `Expected valid V3 candidate to pass staged layout gate at 390x844: ${JSON.stringify(passRes.failed)}`)
  assert.equal(passRes.missingCoverage.length, 0)
  assert.ok(passRes.totalChecks > 0)
  assert.ok(Number.isFinite(passRes.durationMs))

  // Now inject severe text overflow on C1-C2 page 1 -> real Chromium MUST reject
  const overflowing = structuredClone(valid)
  overflowing.levelVariants['C1-C2'].pages[0].text = 'Overflowing sentence one. '.repeat(28)
  const failRes = await verifyStagedCandidateLayout({
    root: ROOT,
    candidates: [overflowing],
    viewports: [{ name: '390x844', width: 390, height: 844 }],
  })
  assert.equal(failRes.ok, false)
  assert.ok(failRes.failedCount > 0)
})
