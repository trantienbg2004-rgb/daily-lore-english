import test from 'node:test'
import assert from 'node:assert/strict'
import { arpabetToIpa } from '../lib/arpabetToIpa.mjs'

test('arpabetToIpa deterministically converts pinned CMUdict entries', () => {
  assert.equal(arpabetToIpa('M AE2 CH ER0 EY1 SH AH0 N'), '/ˌmætʃɚˈeɪʃən/')
  assert.equal(arpabetToIpa('EH0 K S T R AO2 R D AH0 N EH1 R AH0 L IY0'), '/ɛkstˌɹɔɹdəˈnɛɹəli/')
  assert.equal(arpabetToIpa('L AO2 NG D IY1 S T AH0 N S'), '/ˌlɔŋˈdistəns/')
  assert.equal(arpabetToIpa('D IH1 S T AH0 N S'), '/ˈdɪstəns/')
})

test('arpabetToIpa rejects malformed tokens', () => {
  assert.throws(() => arpabetToIpa(''), /Empty/)
  assert.throws(() => arpabetToIpa('XX1'), /Unknown ARPABET/)
})
