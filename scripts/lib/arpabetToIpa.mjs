/**
 * Deterministic offline ARPABET (CMUdict) to General American IPA converter.
 * Used only by offline build/audit scripts; never imported into runtime src/.
 *
 * Stress convention:
 * - CMUdict stress digits 1 (primary) and 2 (secondary) are attached to vowels.
 * - Standard IPA places ˈ / ˌ at syllable onset; for deterministic, reversible
 *   token-level conversion from phoneme-only ARPABET (without syllabification),
 *   primary (ˈ) and secondary (ˌ) stress marks are placed directly before the
 *   stressed vowel nucleus (or onset consonant cluster if preceded by a single
 *   consonant). Here we place stress directly before the immediately preceding
 *   onset consonant when present, or before the vowel otherwise.
 */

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
      if (out.length > 0 && out[out.length - 1].isConsonant && !out[out.length - 1].stress) {
        out[out.length - 1].ipa = mark + out[out.length - 1].ipa
        out[out.length - 1].stress = mark
      } else {
        ipa = mark + ipa
      }
    }
    out.push({ ipa, isConsonant: false, stress: mark || null })
  }

  return `/${out.map(x => x.ipa).join('')}/`
}
