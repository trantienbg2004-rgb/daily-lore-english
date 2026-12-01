import test from 'node:test'
import assert from 'node:assert/strict'
import {
  normalizeSavedWord,
  migrateSavedWords,
  toggleSavedSense,
  removeSavedSense,
  groupSavedWords,
  countWordStates,
  filterSavedWords,
  splitHighlightedContext,
  buildReviewDeckKeys,
  buildReviewSenseKeys,
  shuffleDeckKeys,
  resolveFlashcardImage,
} from '../../src/lib/vocabStudy.js'

test('normalizeSavedWord preserves backward compatibility for legacy dailyLoreWords entries', () => {
  const legacy = {
    word: 'ephemeral',
    definition: 'Lasting for a very short time.',
    phonetic: '/ɪˈfɛm.ər.əl/',
    partOfSpeech: 'adjective',
    example: '',
    sentence: 'The bloom was ephemeral and faded by noon.',
    added: 1700000000000,
  }
  const normalized = normalizeSavedWord(legacy)
  assert.equal(normalized.word, 'ephemeral')
  assert.equal(normalized.definition, 'Lasting for a very short time.')
  assert.equal(normalized.mastered, false)
  assert.equal(normalized.storyTitle, '')
  assert.equal(normalized.added, 1700000000000)

  const modern = normalizeSavedWord({ ...legacy, mastered: true, storyTitle: 'Desert Blooms' })
  assert.equal(modern.mastered, true)
  assert.equal(modern.storyTitle, 'Desert Blooms')

  const legacyPlaceholder = normalizeSavedWord({ word: 'orbit', definition: 'Definition unavailable' }, 'A curved path.')
  assert.equal(legacyPlaceholder.definition, 'A curved path.')
})

test('countWordStates and filterSavedWords filter by status and search word, definition, or sentence', () => {
  const words = [
    normalizeSavedWord({ word: 'modulate', definition: 'Regulate or adjust', sentence: 'They modulate neural pathways.', mastered: false }),
    normalizeSavedWord({ word: 'sovereign', definition: 'Supreme independent ruler', sentence: 'The sovereign state signed the charter.', mastered: true }),
    normalizeSavedWord({ word: 'paradoxical', definition: 'Seemingly contradictory', sentence: 'A paradoxical finding emerged.', mastered: false }),
  ]

  assert.deepEqual(countWordStates(words), { total: 3, learning: 2, mastered: 1 })
  assert.deepEqual(filterSavedWords(words, { filter: 'all' }).map(w => w.word), ['modulate', 'sovereign', 'paradoxical'])
  assert.deepEqual(filterSavedWords(words, { filter: 'learning' }).map(w => w.word), ['modulate', 'paradoxical'])
  assert.deepEqual(filterSavedWords(words, { filter: 'mastered' }).map(w => w.word), ['sovereign'])
  assert.deepEqual(filterSavedWords(words, { filter: 'all', query: 'charter' }).map(w => w.word), ['sovereign'])
  assert.deepEqual(filterSavedWords(words, { filter: 'learning', query: 'contradictory' }).map(w => w.word), ['paradoxical'])
})

test('splitHighlightedContext highlights exact, inflected, and phrase matches without partial-word collisions', () => {
  const exact = splitHighlightedContext('The treaty established sovereign authority.', 'sovereign')
  assert.deepEqual(exact, [
    { text: 'The treaty established ', match: false },
    { text: 'sovereign', match: true },
    { text: ' authority.', match: false },
  ])

  const inflected = splitHighlightedContext('Stimulants modulate and modulated pathways.', 'modulate')
  assert.deepEqual(inflected.filter(s => s.match).map(s => s.text), ['modulate', 'modulated'])

  const noPartial = splitHighlightedContext('A category of cats sat on a mat.', 'cat')
  assert.deepEqual(noPartial.filter(s => s.match).map(s => s.text), ['cats'])

  const phrase = splitHighlightedContext('They decided to carry out the plan.', 'carry out')
  assert.deepEqual(phrase.filter(s => s.match).map(s => s.text), ['carry out'])
})

test('buildReviewDeckKeys and shuffleDeckKeys build stable learning/mastered decks and visibly shuffle', () => {
  const words = [
    normalizeSavedWord({ word: 'alpha', definition: 'first', mastered: false }),
    normalizeSavedWord({ word: 'beta', definition: 'second', mastered: true }),
    normalizeSavedWord({ word: 'gamma', definition: 'third', mastered: false }),
    normalizeSavedWord({ word: 'delta', definition: 'fourth', mastered: false }),
  ]
  assert.deepEqual(buildReviewDeckKeys(words, 'learning'), ['alpha', 'gamma', 'delta'])
  assert.deepEqual(buildReviewDeckKeys(words, 'mastered'), ['beta'])

  const deck = ['alpha', 'gamma', 'delta']
  const shuffled = shuffleDeckKeys(deck, () => 0.99)
  assert.deepEqual([...shuffled].sort(), [...deck].sort())
  assert.notDeepEqual(shuffled, deck)
  assert.deepEqual(shuffleDeckKeys(['only']), ['only'])
})

test('migrateSavedWords migrates legacy single-meaning and nested entries without data loss or exact duplicates', () => {
  const legacyRaw = [
    { word: 'charge', definition: 'To ask an amount of money for goods.', sentence: 'They charge a small fee.', added: 1700000001000 },
    { word: 'Charge', definition: '  to ask an amount of money for goods. ', sentence: 'Duplicate entry.' },
    {
      word: 'bank',
      phonetic: '/bæŋk/',
      meanings: [
        { partOfSpeech: 'noun', definition: 'A financial institution.', sentence: 'She visited the bank.' },
        { partOfSpeech: 'noun', definition: 'The land alongside a river.', sentence: 'Reeds lined the river bank.' },
      ],
    },
  ]
  const migrated = migrateSavedWords(legacyRaw)
  assert.equal(migrated.length, 3)
  assert.equal(migrated[0].word, 'charge')
  assert.ok(migrated[0].id.startsWith('charge::'))
  assert.equal(migrated[0].savedAt, 1700000001000)
  assert.equal(migrated[1].word, 'bank')
  assert.equal(migrated[2].word, 'bank')
  assert.notEqual(migrated[1].id, migrated[2].id)
})

test('multi-meaning save, duplicate toggle, single-sense delete, grouping, and per-sense review deck', () => {
  let list = []
  const s1 = toggleSavedSense(list, {
    word: 'charge',
    partOfSpeech: 'verb',
    definition: 'To rush forward in attack.',
    sentence: 'Cavalry prepared to charge up the ridge.',
    storyTitle: 'Battle of Gettysburg',
    level: 'B1-B2',
  })
  assert.equal(s1.saved, true)
  list = s1.words

  const s2 = toggleSavedSense(list, {
    word: 'charge',
    partOfSpeech: 'noun',
    definition: 'An electrical property of matter.',
    sentence: 'Each proton carries a positive charge.',
    storyTitle: 'Atomic Physics',
    level: 'C1-C2',
  })
  assert.equal(s2.saved, true)
  list = s2.words
  assert.equal(list.length, 2)

  // Grouped under one word with 2 senses
  const groups = groupSavedWords(list)
  assert.equal(groups.length, 1)
  assert.equal(groups[0].senses.length, 2)

  // Review deck includes BOTH meanings as distinct keys
  const reviewKeys = buildReviewSenseKeys(list, 'learning')
  assert.equal(reviewKeys.length, 2)
  assert.notEqual(reviewKeys[0], reviewKeys[1])

  // Toggling an exact duplicate meaning removes ONLY that meaning (prevents duplicates)
  const toggledOff = toggleSavedSense(list, {
    word: 'CHARGE',
    definition: 'to rush forward in attack.',
  })
  assert.equal(toggledOff.saved, false)
  assert.equal(toggledOff.words.length, 1)
  assert.equal(toggledOff.words[0].definition, 'An electrical property of matter.')

  // Re-add then remove by senseId independently
  list = toggleSavedSense(toggledOff.words, {
    word: 'charge',
    partOfSpeech: 'verb',
    definition: 'To rush forward in attack.',
  }).words
  assert.equal(list.length, 2)
  const afterDeleteOne = removeSavedSense(list, list[0].id)
  assert.equal(afterDeleteOne.length, 1)
  assert.equal(groupSavedWords(afterDeleteOne).length, 1)

  // Deleting the last remaining meaning removes the word completely
  const afterDeleteLast = removeSavedSense(afterDeleteOne, afterDeleteOne[0].id)
  assert.equal(afterDeleteLast.length, 0)
  assert.equal(groupSavedWords(afterDeleteLast).length, 0)
})

import { resolveWordCefr } from '../../src/lib/cefrProfile.js'

test('resolveFlashcardImage resolves direct photoUrl, catalog storyId/title, poolCache, and falls back to empty string', () => {
  assert.equal(resolveFlashcardImage({ word: 'test', photoUrl: 'https://example.com/direct.jpg' }), 'https://example.com/direct.jpg')
  const catalogById = new Map([
    ['s1', { id: 's1', title: 'Story One', pages: [{ image: 'https://example.com/s1.jpg' }] }],
  ])
  const stories = [
    { id: 's2', title: 'Story Two', pages: [{ image: '' }, { image: 'https://example.com/s2.jpg' }] },
  ]
  const poolCache = new Map([
    ['0001', [{ id: 's3', title: 'Story Three', pages: [{ image: 'https://example.com/s3.jpg' }] }]],
  ])
  assert.equal(resolveFlashcardImage({ word: 'alpha', storyId: 's1' }, { catalogById, stories, poolCache }), 'https://example.com/s1.jpg')
  assert.equal(resolveFlashcardImage({ word: 'beta', articleTitle: 'Story Two' }, { catalogById, stories, poolCache }), 'https://example.com/s2.jpg')
  assert.equal(resolveFlashcardImage({ word: 'gamma', storyId: 's3' }, { catalogById, stories, poolCache }), 'https://example.com/s3.jpg')
  assert.equal(resolveFlashcardImage({ word: 'delta', storyId: 'missing' }, { catalogById, stories, poolCache }), '')
})

test('resolveWordCefr always returns a valid A1-C2 CEFR level for words, inflections, phrases, and rare words', () => {
  assert.equal(resolveWordCefr('the', ''), 'A1')
  assert.equal(resolveWordCefr('british', ''), 'A1')
  assert.equal(resolveWordCefr('year', ''), 'A1')
  assert.equal(resolveWordCefr('at war with', 'B1'), 'B1')
  assert.match(resolveWordCefr('colonies', ''), /^(A1|A2|B1|B2|C1|C2)$/)
  assert.match(resolveWordCefr('unlistedrareterm', ''), /^(B2|C1)$/)
})
