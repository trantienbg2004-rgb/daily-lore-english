import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { appendWikiStories } from '../wiki/catalog.mjs'
import { LAYOUT_GATE_VIEWPORTS, runLayoutGate } from '../layout-gate.mjs'

function sha256Json(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

export function computeStagingHashes(wikiDir, candidates = []) {
  const manifestPath = path.join(wikiDir, 'manifest.json')
  const manifest = fs.existsSync(manifestPath)
    ? JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    : null
  return {
    manifestHash: manifest ? sha256Json(manifest) : null,
    candidateHash: sha256Json(candidates),
  }
}

export async function prepareIsolatedStaging({ root, candidates }) {
  const srcDist = path.join(root, 'dist')
  if (!fs.existsSync(path.join(srcDist, 'index.html'))) {
    throw new Error(`Staged layout gate requires built dist/index.html at ${srcDist}`)
  }

  const stagingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'saga-layout-stage-'))
  const stagedDist = path.join(stagingDir, 'dist')
  fs.cpSync(srcDist, stagedDist, { recursive: true })

  // Replace wiki-reader inside isolated staging dist with ONLY the candidate stories
  const stagedWiki = path.join(stagingDir, 'public', 'wiki-reader')
  const distWiki = path.join(stagedDist, 'wiki-reader')
  fs.rmSync(distWiki, { recursive: true, force: true })
  await appendWikiStories(stagingDir, candidates)
  fs.cpSync(stagedWiki, distWiki, { recursive: true })

  const hashes = computeStagingHashes(distWiki, candidates)
  return {
    stagingDir,
    distDir: stagedDist,
    wikiDir: distWiki,
    ...hashes,
    cleanup: () => fs.rmSync(stagingDir, { recursive: true, force: true }),
  }
}

export async function verifyStagedCandidateLayout({
  root,
  candidates,
  viewports = LAYOUT_GATE_VIEWPORTS,
  runLayoutGateImpl = runLayoutGate,
  screenshotsDir = null,
} = {}) {
  if (!Array.isArray(candidates) || candidates.length === 0) {
    return { ok: true, skipped: false, totalChecks: 0, passedChecks: 0, failedCount: 0, missingCoverage: [] }
  }

  const staging = await prepareIsolatedStaging({ root, candidates })
  try {
    const preHashes = computeStagingHashes(staging.wikiDir, candidates)
    const targetStoryIds = candidates.map(c => c.id).filter(Boolean)
    const gate = await runLayoutGateImpl({
      root,
      distDir: staging.distDir,
      wikiDir: staging.wikiDir,
      targetStoryIds,
      viewports,
      includeV2Sample: false,
      includeBoundary: false,
      screenshotsDir,
    })
    const postHashes = computeStagingHashes(staging.wikiDir, candidates)
    if (preHashes.manifestHash !== postHashes.manifestHash || preHashes.candidateHash !== postHashes.candidateHash) {
      throw new Error('Staged catalog hash mismatch after layout gate execution (stale or mutated staging)')
    }
    return {
      ...gate,
      manifestHash: postHashes.manifestHash,
      candidateHash: postHashes.candidateHash,
    }
  } finally {
    staging.cleanup()
  }
}
