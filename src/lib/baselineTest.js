// Optional 60-second stratified vocabulary baseline self-check:
// 36 calibrated real English words (6 per CEFR band A1–C2) + 3 subtle
// English-like pseudo-words to calibrate against overestimation.

const REAL_BY_BAND = {
  A1: ['window', 'garden', 'market', 'travel', 'kitchen', 'weather'],
  A2: ['borrow', 'crowded', 'journey', 'predict', 'ancient', 'improve'],
  B1: ['reliable', 'persuade', 'consequence', 'essential', 'hesitate', 'decade'],
  B2: ['inevitable', 'reluctant', 'substantial', 'controversial', 'undermine', 'coherent'],
  C1: ['pragmatic', 'ubiquitous', 'ambivalent', 'unprecedented', 'corroborate', 'ephemeral'],
  C2: ['perspicacious', 'obfuscate', 'recalcitrant', 'magnanimous', 'verisimilitude', 'quixotic'],
}

const PSEUDO_WORDS = ['plendour', 'vorticate', 'sombrent']

// Deterministic interleaved deck so bands and pseudo-words are evenly spread.
export const BASELINE_ITEMS = (() => {
  const bands = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2']
  const items = []
  let pseudoIdx = 0
  for (let round = 0; round < 6; round++) {
    for (const band of bands) {
      const word = REAL_BY_BAND[band][round]
      items.push({ id: `${band}-${word}`, word, band, pseudo: false })
    }
    if (round === 1 || round === 3 || round === 5) {
      const pw = PSEUDO_WORDS[pseudoIdx++]
      items.push({ id: `pseudo-${pw}`, word: pw, band: 'PSEUDO', pseudo: true })
    }
  }
  return items
})()

export function scoreBaselineChecklist(selectedIds) {
  const picked = selectedIds instanceof Set ? selectedIds : new Set(Array.isArray(selectedIds) ? selectedIds : [])
  const knownByBand = { A1: 0, A2: 0, B1: 0, B2: 0, C1: 0, C2: 0 }
  let knownCount = 0
  let falseAlarms = 0
  const totalReal = 36

  for (const item of BASELINE_ITEMS) {
    if (!picked.has(item.id)) continue
    if (item.pseudo) {
      falseAlarms += 1
    } else {
      knownCount += 1
      knownByBand[item.band] += 1
    }
  }

  // LexTALE-inspired false-alarm calibration: penalize unchecked guessing.
  const rawRate = knownCount / totalReal
  const penalty = (falseAlarms / PSEUDO_WORDS.length) * 0.35
  const adjustedRate = Math.max(0, Math.min(1, rawRate - penalty))
  const score = Math.round(adjustedRate * 100)

  let level = 'A1'
  if (adjustedRate >= 0.88 && knownByBand.C2 >= 4) level = 'C2'
  else if (adjustedRate >= 0.74 && knownByBand.C1 >= 4) level = 'C1'
  else if (adjustedRate >= 0.58 && knownByBand.B2 >= 4) level = 'B2'
  else if (adjustedRate >= 0.42 && knownByBand.B1 >= 4) level = 'B1'
  else if (adjustedRate >= 0.25 && knownByBand.A2 >= 3) level = 'A2'

  return {
    level,
    score,
    knownCount,
    totalReal,
    falseAlarms,
    calibrated: falseAlarms === 0,
    knownByBand,
    completedAt: Date.now(),
  }
}
