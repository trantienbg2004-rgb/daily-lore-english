/**
 * Deterministic offline ARPABET (CMUdict) to General American IPA converter.
 * Used only by offline build/audit scripts; never imported into runtime src/.
 *
 * Stress convention:
 * - CMUdict attaches stress digits 1 (primary) and 2 (secondary) to vowels.
 * - Standard IPA places ˈ / ˌ at the start of the stressed syllable's onset.
 *   We scan backward up to 3 preceding consonants using Maximal Onset Principle
 *   (legal English onset clusters such as stɹ, spɹ, skɹ, st, tɹ, dɹ, etc.)
 *   so stress marks land at the true syllable onset (e.g., ɛkˌstɹɔɹdəˈnɛɹəli).
 */

const LEGAL_ONSET_2 = new Set([
  'pl', 'bl', 'kl', 'ɡl', 'fl', 'sl',
  'pɹ', 'bɹ', 'tɹ', 'dɹ', 'kɹ', 'ɡɹ', 'fɹ', 'θɹ', 'ʃɹ',
  'tw', 'dw', 'kw', 'ɡw', 'sw', 'θw',
  'pj', 'bj', 'tj', 'dj', 'kj', 'ɡj', 'fj', 'vj', 'mj', 'nj', 'hj',
  'sp', 'st', 'sk', 'sm', 'sn', 'sf',
])
const LEGAL_ONSET_3 = new Set(['spl', 'spɹ', 'stɹ', 'skɹ', 'skw', 'spj', 'stj', 'skj'])

const VOWELS = Object.freeze({
  AA: 'ɑ',
  AE: 'æ',
  AH_STRESSED: 'ʌ',
  AH_UNSTRESSED: 'ə',
  AO: 'ɔ',
  AW: 'aʊ',
  AY: 'aɪ',
  EH: 'ɛ',
  ER_STRESSED: 'ɝ',
  ER_UNSTRESSED: 'ɚ',
  EY: 'eɪ',
  IH: 'ɪ',
  IY: 'i',
  OW: 'oʊ',
  OY: 'ɔɪ',
  UH: 'ʊ',
  UW: 'u',
})

const CONSONANTS = Object.freeze({
  B: 'b',
  CH: 'tʃ',
  D: 'd',
  DH: 'ð',
  F: 'f',
  G: 'ɡ',
  HH: 'h',
  JH: 'dʒ',
  K: 'k',
  L: 'l',
  M: 'm',
  N: 'n',
  NG: 'ŋ',
  P: 'p',
  R: 'ɹ',
  S: 's',
  SH: 'ʃ',
  T: 't',
  TH: 'θ',
  V: 'v',
  W: 'w',
  Y: 'j',
  Z: 'z',
  ZH: 'ʒ',
})

export function arpabetToIpa(arpabetString) {
  const tokens = String(arpabetString || '').trim().split(/\s+/).filter(Boolean)
  if (!tokens.length) throw new Error('Empty ARPABET string')

  const out = []
  for (const tok of tokens) {
    const m = /^([A-Z]+)([012])?$/.exec(tok.toUpperCase())
    if (!m) throw new Error(`Unsupported ARPABET token: ${tok}`)
    const [, sym, stress] = m

    if (CONSONANTS[sym]) {
      out.push({ ipa: CONSONANTS[sym], isConsonant: true, stress: null })
      continue
    }

    let ipa
    if (sym === 'AH') ipa = stress === '0' ? VOWELS.AH_UNSTRESSED : VOWELS.AH_STRESSED
    else if (sym === 'ER') ipa = stress === '0' ? VOWELS.ER_UNSTRESSED : VOWELS.ER_STRESSED
    else if (VOWELS[sym]) ipa = VOWELS[sym]
    else throw new Error(`Unknown ARPABET symbol: ${sym}`)

    const mark = stress === '1' ? 'ˈ' : stress === '2' ? 'ˌ' : ''
    if (mark) {
      let onsetIdx = out.length
      const c1 = out.length >= 1 && out[out.length - 1].isConsonant && !out[out.length - 1].stress ? out[out.length - 1].ipa : ''
      const c2 = out.length >= 2 && out[out.length - 2].isConsonant && !out[out.length - 2].stress ? out[out.length - 2].ipa : ''
      const c3 = out.length >= 3 && out[out.length - 3].isConsonant && !out[out.length - 3].stress ? out[out.length - 3].ipa : ''
      if (c1 && c2 && c3 && LEGAL_ONSET_3.has(c3 + c2 + c1)) onsetIdx = out.length - 3
      else if (c1 && c2 && LEGAL_ONSET_2.has(c2 + c1)) onsetIdx = out.length - 2
      else if (c1) onsetIdx = out.length - 1

      if (onsetIdx < out.length) {
        out[onsetIdx].ipa = mark + out[onsetIdx].ipa
        out[onsetIdx].stress = mark
      } else {
        ipa = mark + ipa
      }
    }
    out.push({ ipa, isConsonant: false, stress: mark || null })
  }

  return `/${out.map(x => x.ipa).join('')}/`
}
