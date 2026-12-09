import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { computeStagingHashes, prepareIsolatedStaging, verifyStagedCandidateLayout } from '../lib/stagedLayoutGate.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

function loadSampleV3Candidate() {
  const shardPath = path.join(ROOT, 'public', 'wiki-reader', '0036.json')
  const parsed = JSON.parse(fs.readFileSync(shardPath, 'utf8'))
  const art = Array.isArray(parsed) ? parsed[0] : parsed
  return structuredClone(art)
}

test('stagedLayoutGate: isolated staging preserves root catalog and binds manifest/candidate hashes', async () => {
  const candidate = loadSampleV3Candidate()
  const rootManifestBefore = fs.readFileSync(path.join(ROOT, 'public', 'wiki-reader', 'manifest.json'), 'utf8')
  const staging = await prepareIsolatedStaging({ root: ROOT, candidates: [candidate] })
  try {
    assert.ok(fs.existsSync(path.join(staging.distDir, 'index.html')))
    assert.ok(fs.existsSync(path.join(staging.wikiDir, 'manifest.json')))
    assert.ok(staging.manifestHash && staging.manifestHash.length === 64)
    assert.ok(staging.candidateHash && staging.candidateHash.length === 64)
    const after = computeStagingHashes(staging.wikiDir, [candidate])
    assert.equal(after.manifestHash, staging.manifestHash)
    assert.equal(after.candidateHash, staging.candidateHash)

    // Mutate candidate -> hash mismatch detected
    const mutated = structuredClone(candidate)
    mutated.title = 'Tampered Title'
    const tampered = computeStagingHashes(staging.wikiDir, [mutated])
    assert.notEqual(tampered.candidateHash, staging.candidateHash)
  } finally {
    staging.cleanup()
  }
  const rootManifestAfter = fs.readFileSync(path.join(ROOT, 'public', 'wiki-reader', 'manifest.json'), 'utf8')
  assert.equal(rootManifestAfter, rootManifestBefore)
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
