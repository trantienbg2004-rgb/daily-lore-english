#!/usr/bin/env node
/**
 * Zero-dependency Node.js dictionary upgrader & Kaikki streamer ($0 runtime).
 *
 * 1. Loads existing public/dict/*.json shards, lemmas.json, and data/cefr_wordlist.json.
 * 2. Normalizes 100% of IPA strings across all shards into /.../ format (dropping garbage).
 * 3. Identifies wiki-reader catalog words & their base lemmas that are missing, have
 *    clunky algebraic/first-person Simple-Wiktionary phrasing ("If x...", "If I...",
 *    "If you...", "If someone..."), ultra-stub primary defs (< 22 chars), or missing/
 *    stressless IPA (e.g. /kriːeɪt/ -> /kriˈeɪt/).
 * 4. Streams Kaikki.org English Wiktionary once over HTTPS to replace clunky/stub
 *    primary definitions and bare/stressless IPAs with clean, modern learner-friendly
 *    definitions and stressed /.../ IPAs.
 * 5. Applies the ~250-word Hard Function-Word Whitelist and embeds CEFR ("c") tags.
 * 6. Writes compact updated shards + manifest.json back to public/dict/.
 */

import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import readline from 'node:readline'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { normalizeLookupTerm } from '../src/services/dictionaryService.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DICT_DIR = path.join(ROOT, 'public', 'dict')
const WIKI_DIR = path.join(ROOT, 'public', 'wiki-reader')
const CEFR_PATH = path.join(ROOT, 'data', 'cefr_wordlist.json')
const CEFR_OVERRIDES_PATH = path.join(ROOT, 'data', 'cefr_overrides.json')

const ENGLISH_WIKTIONARY_URL =
  'https://kaikki.org/dictionary/English/kaikki.org-dictionary-English.jsonl.gz'

const FUNCTION_WORD_OVERRIDES = {
  the: ['det', 'Used before a noun to refer to a specific or already known person or thing.', 'A1'],
  a: ['det', 'Used before a singular countable noun when referring to one unspecified example.', 'A1'],
  an: ['det', 'Used before a singular countable noun starting with a vowel sound.', 'A1'],
  this: ['det', 'Used to identify a specific person or thing close in place or time.', 'A1'],
  that: ['det', 'Used to identify a specific person or thing further away or already mentioned; also introduces a clause.', 'A1'],
  these: ['det', 'Referring to two or more people or things close in place or time.', 'A1'],
  those: ['det', 'Referring to two or more people or things further away or already mentioned.', 'A1'],
  some: ['det', 'An unspecified amount or number of.', 'A1'],
  any: ['det', 'One or some, no matter which or how much, especially in questions and negatives.', 'A1'],
  no: ['det', 'Not any; used to express refusal or negation.', 'A1'],
  every: ['det', 'Each one of a group without exception.', 'A1'],
  each: ['det', 'Every one of two or more people or things, considered individually.', 'A1'],
  all: ['det', 'The whole amount, quantity, or every member of a group.', 'A1'],
  both: ['det', 'Two people or things together.', 'A1'],
  many: ['det', 'A large number of people or things.', 'A1'],
  much: ['det', 'A large amount or degree of.', 'A1'],
  more: ['det', 'A greater or additional amount or degree.', 'A1'],
  most: ['det', 'The greatest amount or number; nearly all.', 'A1'],
  few: ['det', 'A small number of; not many.', 'A1'],
  little: ['det', 'Small in size, amount, or degree.', 'A1'],
  less: ['det', 'A smaller amount or degree.', 'A1'],
  least: ['det', 'The smallest amount or degree.', 'A2'],
  several: ['det', 'More than two but not many.', 'A2'],
  such: ['det', 'Of the type already mentioned or about to be described.', 'A2'],
  other: ['det', 'Different from the one or ones already mentioned; additional.', 'A1'],
  another: ['det', 'One more; a different one.', 'A1'],
  enough: ['det', 'As much or as many as needed.', 'A1'],
  own: ['det', 'Belonging to oneself or itself.', 'A1'],
  same: ['adj', 'Identical; not different.', 'A1'],
  of: ['prep', 'Belonging to, relating to, or connected with.', 'A1'],
  in: ['prep', 'Inside a place, period of time, or situation.', 'A1'],
  to: ['prep', 'In the direction of; also used before the base form of a verb.', 'A1'],
  for: ['prep', 'Intended to be given to, used by, or lasting a period of time.', 'A1'],
  with: ['prep', 'Accompanied by; using as a tool or means.', 'A1'],
  on: ['prep', 'Supported by or touching a surface; happening on a day or date.', 'A1'],
  at: ['prep', 'In or near a specific place, time, or level.', 'A1'],
  from: ['prep', 'Indicating the starting point, origin, or source.', 'A1'],
  by: ['prep', 'Near; through the action or means of; not later than.', 'A1'],
  about: ['prep', 'On the subject of; approximately.', 'A1'],
  as: ['prep', 'In the role or capacity of; to the same degree or while.', 'A1'],
  into: ['prep', 'Toward the inside of; changing into a new state.', 'A1'],
  like: ['prep', 'Similar to; in the same way as.', 'A1'],
  through: ['prep', 'From one side or end to the other; by means of.', 'A1'],
  after: ['prep', 'Later in time than; following.', 'A1'],
  over: ['prep', 'Above or higher than; more than; across.', 'A1'],
  between: ['prep', 'In the space or time separating two things.', 'A1'],
  out: ['adv', 'Away from the inside or center; no longer in.', 'A1'],
  against: ['prep', 'In opposition to; touching or supported by.', 'A2'],
  during: ['prep', 'Throughout the course or duration of a period of time.', 'A1'],
  without: ['prep', 'Not having, using, or accompanied by.', 'A1'],
  before: ['prep', 'Earlier in time than; in front of.', 'A1'],
  under: ['prep', 'Below or beneath; controlled or governed by.', 'A1'],
  around: ['prep', 'On every side of; approximately.', 'A1'],
  among: ['prep', 'Surrounded by; included as part of a group.', 'A2'],
  upon: ['prep', 'On or onto; immediately after.', 'B1'],
  within: ['prep', 'Inside the limits of a place, time, or system.', 'A2'],
  across: ['prep', 'From one side to the other.', 'A1'],
  behind: ['prep', 'At the back of; supporting or causing.', 'A1'],
  beyond: ['prep', 'Further away than; outside the limits of.', 'A2'],
  toward: ['prep', 'In the direction of; in relation to.', 'A2'],
  towards: ['prep', 'In the direction of; in relation to.', 'A2'],
  near: ['prep', 'At a short distance from.', 'A1'],
  off: ['prep', 'Away from a place or position; not operating.', 'A1'],
  up: ['adv', 'Toward a higher place, level, or amount.', 'A1'],
  down: ['adv', 'Toward a lower place, level, or amount.', 'A1'],
  above: ['prep', 'At a higher level or position than.', 'A1'],
  below: ['prep', 'At a lower level or position than.', 'A1'],
  along: ['prep', 'Moving in a line next to something; together with.', 'A2'],
  until: ['conj', 'Up to the point in time or event mentioned.', 'A1'],
  till: ['conj', 'Until; up to the time of.', 'A2'],
  since: ['prep', 'From a past time until now; because.', 'A2'],
  while: ['conj', 'During the time that; although.', 'A2'],
  and: ['conj', 'Used to connect words, phrases, or clauses together.', 'A1'],
  or: ['conj', 'Used to link alternatives or choices.', 'A1'],
  but: ['conj', 'Used to introduce a contrast or exception.', 'A1'],
  nor: ['conj', 'And not; used to introduce a further negative.', 'B1'],
  yet: ['adv', 'Up until now; nevertheless.', 'A2'],
  so: ['adv', 'To such a great extent; therefore.', 'A1'],
  if: ['conj', 'Introducing a condition or possibility.', 'A1'],
  than: ['conj', 'Used to introduce the second part of a comparison.', 'A1'],
  because: ['conj', 'For the reason that.', 'A1'],
  although: ['conj', 'In spite of the fact that; even though.', 'A2'],
  though: ['conj', 'Despite the fact that; however.', 'A2'],
  unless: ['conj', 'Except on the condition that.', 'B1'],
  whether: ['conj', 'Expressing a doubt or choice between alternatives.', 'B1'],
  whereas: ['conj', 'In contrast or comparison with the fact that.', 'B2'],
  i: ['pron', 'Used by a speaker to refer to himself or herself.', 'A1'],
  me: ['pron', 'Object form of I; refers to the speaker.', 'A1'],
  my: ['det', 'Belonging to or associated with the speaker.', 'A1'],
  mine: ['pron', 'That which belongs to me.', 'A2'],
  myself: ['pron', 'Refers back to I for emphasis or as a reflexive object.', 'A2'],
  we: ['pron', 'Used by a speaker to refer to himself or herself and others.', 'A1'],
  us: ['pron', 'Object form of we.', 'A1'],
  our: ['det', 'Belonging to or associated with us.', 'A1'],
  ours: ['pron', 'That which belongs to us.', 'A2'],
  ourselves: ['pron', 'Reflexive or emphatic form of we.', 'A2'],
  you: ['pron', 'Used to refer to the person or people being addressed.', 'A1'],
  your: ['det', 'Belonging to or associated with you.', 'A1'],
  yours: ['pron', 'That which belongs to you.', 'A2'],
  yourself: ['pron', 'Reflexive or emphatic form of you.', 'A2'],
  yourselves: ['pron', 'Plural reflexive or emphatic form of you.', 'A2'],
  he: ['pron', 'Used to refer to a male person or animal.', 'A1'],
  him: ['pron', 'Object form of he.', 'A1'],
  his: ['det', 'Belonging to or associated with a male person.', 'A1'],
  himself: ['pron', 'Reflexive or emphatic form of he.', 'A2'],
  she: ['pron', 'Used to refer to a female person or animal.', 'A1'],
  her: ['det', 'Belonging to a female person; also object form of she.', 'A1'],
  hers: ['pron', 'That which belongs to her.', 'A2'],
  herself: ['pron', 'Reflexive or emphatic form of she.', 'A2'],
  it: ['pron', 'Used to refer to a thing, animal, or situation already mentioned.', 'A1'],
  its: ['det', 'Belonging to or associated with a thing or animal.', 'A1'],
  itself: ['pron', 'Reflexive or emphatic form of it.', 'A2'],
  they: ['pron', 'Used to refer to two or more people or things, or a person of unspecified gender.', 'A1'],
  them: ['pron', 'Object form of they.', 'A1'],
  their: ['det', 'Belonging to or associated with them.', 'A1'],
  theirs: ['pron', 'That which belongs to them.', 'A2'],
  themselves: ['pron', 'Reflexive or emphatic form of they.', 'A2'],
  who: ['pron', 'What or which person or people.', 'A1'],
  whom: ['pron', 'Formal object form of who.', 'B2'],
  whose: ['det', 'Belonging to or associated with which person.', 'A2'],
  which: ['pron', 'Asking for information specifying one or more items; also introduces a relative clause.', 'A1'],
  what: ['pron', 'Asking for information specifying something.', 'A1'],
  where: ['adv', 'In or to what place or position.', 'A1'],
  when: ['adv', 'At what time; at the time that.', 'A1'],
  why: ['adv', 'For what reason or purpose.', 'A1'],
  how: ['adv', 'In what way or manner; to what extent.', 'A1'],
  is: ['verb', 'Present tense form of be used with he, she, it, or a singular noun.', 'A1'],
  am: ['verb', 'First-person singular present form of be.', 'A1'],
  are: ['verb', 'Second-person and plural present form of be.', 'A1'],
  was: ['verb', 'First- and third-person singular past form of be.', 'A1'],
  were: ['verb', 'Second-person and plural past form of be.', 'A1'],
  be: ['verb', 'To exist, occur, or have a specified quality or state.', 'A1'],
  been: ['verb', 'Used with have to form perfect tenses of be (existence or state).', 'A1'],
  being: ['verb', 'Existing or taking place; also a living creature.', 'A2'],
  have: ['verb', 'To possess, own, or experience; also used as an auxiliary verb.', 'A1'],
  has: ['verb', 'Present tense form of have (possess or experience) used with he, she, it, or a singular noun.', 'A1'],
  had: ['verb', 'Possessed or experienced; past form of have.', 'A1'],
  do: ['verb', 'To perform an action or task; also used as an auxiliary verb.', 'A1'],
  does: ['verb', 'Present tense form of do (perform an action) used with he, she, it, or a singular noun.', 'A1'],
  did: ['verb', 'Performed or carried out an action; past form of do.', 'A1'],
  will: ['verb', 'Expressing future tense, willingness, or intention.', 'A1'],
  would: ['verb', 'Past of will; used for polite requests, habits, or hypothetical situations.', 'A1'],
  shall: ['verb', 'Expressing a strong intention, offer, or formal obligation.', 'B1'],
  should: ['verb', 'Used to indicate obligation, duty, or what is advisable.', 'A2'],
  can: ['verb', 'To be able to; to have permission or possibility.', 'A1'],
  could: ['verb', 'Past of can; used to express possibility or polite requests.', 'A1'],
  may: ['verb', 'Expressing possibility or permission.', 'A2'],
  might: ['verb', 'Used to express a smaller possibility or polite suggestion.', 'A2'],
  must: ['verb', 'Used to express necessity, obligation, or strong certainty.', 'A2'],
  not: ['adv', 'Used to form a negative statement.', 'A1'],
  yes: ['adv', 'Used to give an affirmative response.', 'A1'],
  only: ['adv', 'And no one or nothing more; solely.', 'A1'],
  too: ['adv', 'To a higher degree than is desirable; in addition.', 'A1'],
  very: ['adv', 'In a high degree; extremely.', 'A1'],
  just: ['adv', 'Simply; a very short time ago; exactly.', 'A1'],
  also: ['adv', 'In addition; as well.', 'A1'],
  then: ['adv', 'At that time; next in order or as a result.', 'A1'],
  now: ['adv', 'At the present time or moment.', 'A1'],
  here: ['adv', 'In, at, or to this place or position.', 'A1'],
  there: ['adv', 'In, at, or to that place or position.', 'A1'],
  still: ['adv', 'Up to and including the present; remaining in place.', 'A2'],
  even: ['adv', 'Used to emphasize something surprising or extreme.', 'A2'],
  ever: ['adv', 'At any time.', 'A2'],
  never: ['adv', 'At no time in the past or future.', 'A1'],
  always: ['adv', 'At all times; on all occasions.', 'A1'],
  often: ['adv', 'Frequently; many times.', 'A1'],
  already: ['adv', 'Before or by now or the time in question.', 'A2'],
  again: ['adv', 'Another time; once more.', 'A1'],
  once: ['adv', 'On one occasion or for one time only; as soon as.', 'A2'],
  twice: ['adv', 'Two times; on two occasions.', 'A2'],
  well: ['adv', 'In a good, satisfactory, or thorough way.', 'A1'],
  one: ['num', 'The number 1; a single person or thing.', 'A1'],
  two: ['num', 'The number 2.', 'A1'],
  three: ['num', 'The number 3.', 'A1'],
  four: ['num', 'The number 4.', 'A1'],
  five: ['num', 'The number 5.', 'A1'],
  six: ['num', 'The number 6.', 'A1'],
  seven: ['num', 'The number 7.', 'A1'],
  eight: ['num', 'The number 8.', 'A1'],
  nine: ['num', 'The number 9.', 'A1'],
  ten: ['num', 'The number 10.', 'A1'],
}

const KEEP_SECONDARY_POS_WORDS = new Set([
  'will', 'can', 'may', 'must', 'like', 'well', 'own', 'back', 'down', 'up', 'out', 'off', 'past', 'near', 'round', 'being',
])

const CURATED_ACRONYM_AND_NUMERAL_ENTRIES = {
  gdp: { ipa: '/ˌdʒiː diː ˈpiː/', c: 'B2', m: [{ p: 'noun', d: 'Gross domestic product: the total value of goods and services produced by a country in a year.' }] },
  mvp: { ipa: '/ˌɛm viː ˈpiː/', c: 'B2', m: [{ p: 'noun', d: 'Most valuable player (in sports) or minimum viable product (in business).' }] },
  bc: { ipa: '/ˌbiː ˈsiː/', c: 'A2', m: [{ p: 'adv', d: 'Before Christ; used to mark years before the start of the Common Era.' }] },
  th: { ipa: '', c: 'A1', m: [{ p: 'suffix', d: 'Used to form ordinal numbers (such as fourth, tenth, or twentieth).' }] },
  ii: { ipa: '/tuː/', c: 'A2', m: [{ p: 'num', d: 'The Roman numeral for two (2).' }] },
  iii: { ipa: '/θriː/', c: 'A2', m: [{ p: 'num', d: 'The Roman numeral for three (3).' }] },
  xlv: { ipa: '', c: 'B1', m: [{ p: 'num', d: 'The Roman numeral for forty-five (45).' }] },
  fr: { ipa: '', c: 'B2', m: [{ p: 'noun', d: 'Abbreviation for Father (a title for a priest) or France.' }] },
}

const CLEAN_DEF_OVERRIDES = {
  prestigious: { p: 'adj', d: 'Inspiring respect and admiration; having high status.' },
  communicate: { p: 'verb', d: 'To share or exchange information, news, or ideas with others.' },
  stabilize: { p: 'verb', d: 'To make or become steady, stable, and unlikely to change suddenly.' },
  limiting: { p: 'adj', d: 'Restricting or setting a limit on something; preventing full freedom or growth.' },
  ibn: { p: 'noun', d: 'Son of (used in Arabic names).' },
  declining: { p: 'noun', d: 'A gradual decrease, weakening, or downward movement.' },
  central: { p: 'noun', d: 'A central office, hub, or main point.' },
  make: { p: 'verb', d: 'To create, build, or produce something; to cause something to happen.' },
  sina: { p: 'proper noun', d: 'SINA Corporation, a major Chinese internet media company.' },
  pestis: { p: 'noun', d: 'The bacterium or infectious plague disease (Yersinia pestis).' },
  unfair: { p: 'adj', d: 'Not fair, equal, or just.' },
  afterward: { p: 'adv', d: 'At a later time; after an event has happened.' },
  neatly: { p: 'adv', d: 'In a clean, tidy, and careful way.' },
  untreated: { p: 'adj', d: 'Not given medical care, processing, or treatment.' },
  unresolved: { p: 'adj', d: 'Not yet solved, settled, or decided.' },
  crystallize: { p: 'verb', d: 'To form crystals; to become clear and definite.' },
  visible: { p: 'adj', d: 'Able to be seen with the eyes; clear and noticeable.' },
  seal: { p: 'verb', d: 'To close or fasten tightly; to stamp an official mark on a document.' },
  affect: { p: 'verb', d: 'To influence, change, or have an effect on someone or something.' },
}

const CATALOG_IPA_OVERRIDES = {
  scientist: '/ˈsaɪəntɪst/',
  ornamentation: '/ˌɔːrnəmɛnˈteɪʃən/',
  selecting: '/səˈlɛktɪŋ/',
  openness: '/ˈoʊpənnəs/',
  culturally: '/ˈkʌltʃərəli/',
  'long-term': '/ˌlɔːŋ ˈtɜːrm/',
  teamwork: '/ˈtiːmwɜːrk/',
  technologically: '/ˌtɛknəˈlɒdʒɪkli/',
  biologically: '/ˌbaɪəˈlɒdʒɪkli/',
  distinguishing: '/dɪˈstɪŋɡwɪʃɪŋ/',
  stunning: '/ˈstʌnɪŋ/',
  reunification: '/riːˌjuːnɪfɪˈkeɪʃən/',
  worldview: '/ˈwɜːrldvjuː/',
  overemphasizing: '/ˌoʊvərˈɛmfəsaɪzɪŋ/',
  opposing: '/əˈpoʊzɪŋ/',
  scrambling: '/ˈskræmblɪŋ/',
  forested: '/ˈfɒrɪstɪd/',
  excluding: '/ɪkˈskluːdɪŋ/',
  famously: '/ˈfeɪməsli/',
  philosophically: '/ˌfɪləˈsɒfɪkli/',
  plotter: '/ˈplɒtər/',
  weakening: '/ˈwiːkənɪŋ/',
  industrialized: '/ɪnˈdʌstriəlaɪzd/',
  mechanized: '/ˈmɛkənaɪzd/',
  coder: '/ˈkoʊdər/',
  financially: '/faɪˈnænʃəli/',
  microcomputer: '/ˌmaɪkroʊkəmˈpjuːtər/',
  earnings: '/ˈɜːrnɪŋz/',
  crossroad: '/ˈkrɒsroʊd/',
  uniting: '/juːˈnaɪtɪŋ/',
  memorably: '/ˈmɛmərəbli/',
  geographically: '/ˌdʒiːəˈɡræfɪkli/',
  transforming: '/trænsˈfɔːrmɪŋ/',
  clinically: '/ˈklɪnɪkli/',
  untreated: '/ʌnˈtriːtɪd/',
  devastating: '/ˈdɛvəsteɪtɪŋ/',
  integrating: '/ˈɪntɪɡreɪtɪŋ/',
  wetland: '/ˈwɛtlænd/',
  uplifting: '/ʌpˈlɪftɪŋ/',
  positional: '/pəˈzɪʃənəl/',
  sustaining: '/səˈsteɪnɪŋ/',
  ecologically: '/ˌiːkəˈlɒdʒɪkli/',
  urgently: '/ˈɜːrdʒəntli/',
  skyward: '/ˈskaɪwərd/',
  internationally: '/ˌɪntərˈnæʃənəli/',
}

const STUB_RE =
  /^(?:see also|plural of|past tense of|past participle of|present participle(?: and gerund)? of|simple past(?: tense)? and past participle of|simple past of|third-person singular|alternative form of|alternative spelling of|archaic form of|obsolete form of|misspelling of|inflection of|comparative of|superlative of|gerund of|diminutive of|female equivalent of|dated form of|eye dialect of|augmentative of|pejorative of|ellipsis of|clipping of|short for)\b/i
const META_NON_GLOSS_RE =
  /^Used other than figuratively or idiomaticall?y|\bsee\s+[a-z]+,\s*[a-z]+/i
const CLUNKY_DEF_RE = /^(?:If (?:x|y|I|you|someone|something|a |an |the )|Someone \w+ something if\b)/i
const OBSCURE_PROPER_NOUN_RE =
  /unincorporated community|census-designated place|\btownship\b|civil parish|^A village in\b|\ba surname\b|\bis a surname\b|\ba male given name\b|\ba female given name\b|\bis a (?:male|female) given name\b|diminutive of the (?:male|female) given name/i
const ADULT_OR_NICHE_RE =
  /cohabit and have sexual relations|the genitals,?\s*short for private parts|\bpornhub\b|^Semen\.?$|target of seduction|as opposed to things or animals|designating a particularly notable war|^A game in which players must only say questions\b|^Australian rules football\b|all available toppings on food|designating the left-hand side, from the player's point of view/i
const JARGON_PENALTY_RE =
  /\b(?:pertaining|constituting|designating|historiography)\b|as opposed to things or animals|advertisement by which an individual attempts to meet/i

const FUNCTION_WORD_IPAS = {
  these: '/ðiːz/',
  those: '/ðoʊz/',
  has: '/hæz/',
  does: '/dʌz/',
  was: '/wʌz/',
  were: '/wɜːr/',
  are: '/ɑːr/',
  been: '/bɪn/',
}

const POS_MAP = {
  noun: 'noun', verb: 'verb', adj: 'adj', adjective: 'adj',
  adv: 'adv', adverb: 'adv', prep: 'prep', preposition: 'prep',
  conj: 'conj', conjunction: 'conj', pron: 'pron', pronoun: 'pron',
  det: 'det', determiner: 'det', article: 'det', num: 'num', name: 'proper noun',
}

function shardKeyFor(word) {
  const letters = String(word || '').toLowerCase().replace(/[^a-z]/g, '')
  if (letters.length >= 2) return letters.slice(0, 2)
  if (letters.length === 1) return `${letters}_`
  return '__'
}

export function normalizeIpa(raw) {
  let s = String(raw || '').trim()
  if (!s) return ''
  // Drop garbage non-IPA language codes or single-word tags
  if (/^[a-zA-Z]{1,4}$/.test(s) || /^[A-Z]+$/.test(s)) return ''
  // Strip outer slashes or brackets, then wrap cleanly in /.../
  s = s.replace(/^[/[\s]+|[/\]\s]+$/g, '').trim()
  if (!s || s.length < 2) return ''
  // Must contain at least one phonetic letter
  if (!/[a-zA-Zəɛɪʊɔæɑʌɒθðʃʒŋɡɹɾˈˌː]/.test(s)) return ''
  return `/${s}/`
}

function fixUnmatchedParens(text) {
  let out = String(text || '')
  let depth = 0
  let lastOpen = -1
  for (let i = 0; i < out.length; i++) {
    if (out[i] === '(') {
      if (depth === 0) lastOpen = i
      depth++
    } else if (out[i] === ')') {
      depth--
      if (depth < 0) {
        out = out.slice(0, i) + out.slice(i + 1)
        i--
        depth = 0
      }
    }
  }
  if (depth > 0 && lastOpen >= 0) {
    const before = out.slice(0, lastOpen).replace(/[\s,;:-]+$/, '').trim()
    if (before.length >= 12) return before + '.'
    out = out.replace(/[()]/g, '')
  }
  return out
}

function polishDefinition(raw) {
  let text = String(raw || '')
    .replace(/\[\[[^\]]*\]\]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!text) return ''

  // Strip "Used other than figuratively or idiomatically: see X, Y: <actual gloss>"
  const metaWithGloss = text.match(/^Used other than figuratively or idiomaticall?y:\s*see\s+[^:]+:\s*(.+)$/i)
  if (metaWithGloss) {
    text = metaWithGloss[1].trim()
  }

  // Strip broken leading "Ordinal billionth) " or "(..."
  text = text.replace(/^Ordinal\s+[a-z-]+\)\s+/i, '')
  for (let i = 0; i < 3; i++) {
    const stripped = text.replace(/^\([^()]{1,70}\)\s*/, '').trim()
    if (!stripped || stripped === text) break
    text = stripped
  }

  // Simplify dense Wiktionary lead-ins into plain English
  text = text
    .replace(/^Relating to or pertaining to\b/i, 'Relating to')
    .replace(/^Of or pertaining to\b/i, 'Relating to')
    .replace(/^Pertaining to\b/i, 'Relating to')
    .replace(/\bof or pertaining to\b/gi, 'relating to')
    .replace(/\bpertaining to\b/gi, 'relating to')
    .replace(/^Characterized by\b/i, 'Having')
    .replace(/;\s*characterized by\b/gi, '; having')
    .replace(/^Denoting\b/i, 'Showing')
    .replace(/^One who\b/i, 'A person who')
    .replace(/^That which\b/i, 'Something that')

  // Clean broken/truncated punctuation & parentheticals
  text = text
    .replace(/;\s*\([^)]*:\)\.?$/g, '.')
    .replace(/:\)\.?$/g, '.')
    .replace(/\s*\(:\s*$/g, '')
    .replace(/;\s*\.$/g, '.')
    .replace(/\s+([,.;:!?])/g, '$1')
    .trim()

  text = fixUnmatchedParens(text).trim()
  text = text.replace(/[;,:]+$/, '.').trim()
  if (text.length < 4) return ''
  text = text.charAt(0).toUpperCase() + text.slice(1)
  if (!/[.!?…]$/.test(text)) text += '.'
  return text
}

function cleanGloss(raw) {
  let text = polishDefinition(raw)
  if (!text) return ''
  if (text.length > 140) {
    const semi = text.indexOf(';')
    if (semi >= 20 && semi <= 139) return fixUnmatchedParens(text.slice(0, semi).trim()) + '.'
    const clipped = text.slice(0, 139)
    const sp = clipped.lastIndexOf(' ')
    const base = (sp > 20 ? clipped.slice(0, sp) : clipped).replace(/[ ,;:-]+$/, '')
    return fixUnmatchedParens(base).replace(/[ ,;:-]+$/, '') + '…'
  }
  return text
}

function scoreLearnerReadability(def, pos, cefrMap) {
  let score = 0
  if (CLUNKY_DEF_RE.test(def)) score -= 60
  if (JARGON_PENALTY_RE.test(def)) score -= 45
  if (ADULT_OR_NICHE_RE.test(def)) score -= 80
  if (def.length < 14) score -= 25
  if (def.length >= 20 && def.length <= 110) score += 10
  if (pos === 'proper noun') score -= 15
  const tokens = def.toLowerCase().match(/[a-z]{3,}/g) || []
  if (tokens.length) {
    let simple = 0
    for (const t of tokens) {
      const lvl = cefrMap[t]
      if (lvl === 'A1' || lvl === 'A2' || lvl === 'B1') simple++
      else if (lvl === 'C1' || lvl === 'C2') score -= 4
    }
    score += Math.round((simple / tokens.length) * 20)
  }
  return score
}

function collectWikiWords() {
  const files = fs.readdirSync(WIKI_DIR).filter(f => /^\d{4}\.json$/.test(f)).sort()
  const words = new Set()
  const extract = pages =>
    Array.isArray(pages)
      ? pages.map(p => [p.heading, p.title, p.text, p.body, ...(p.paragraphs || [])].filter(Boolean).join(' ')).join(' ')
      : ''
  for (const f of files) {
    const parsed = JSON.parse(fs.readFileSync(path.join(WIKI_DIR, f), 'utf8'))
    const arts = Array.isArray(parsed) ? parsed : [parsed]
    for (const art of arts) {
      if (!art || typeof art !== 'object') continue
      const lv = art.levelVariants || {}
      for (const obj of [lv.A, lv.B, lv.C, lv['A1-A2'], lv['B1-B2'], lv['C1-C2'], art]) {
        if (!obj) continue
        const text = [obj.title, extract(obj.pages), obj.text, obj.body].filter(Boolean).join(' ')
        for (const tok of text.match(/[A-Za-z]+(?:['\u2019-][A-Za-z]+)*/g) || []) {
          const norm = normalizeLookupTerm(tok)
          if (norm && /[a-z]/.test(norm)) words.add(norm)
        }
      }
    }
  }
  return words
}

function pickBestKaikkiIpa(sounds) {
  if (!Array.isArray(sounds)) return ''
  const ipas = sounds
    .filter(s => s && typeof s.ipa === 'string' && s.ipa.trim())
    .map(s => ({
      ipa: normalizeIpa(s.ipa),
      hasStress: /[ˈˌ]/.test(s.ipa),
      isUsOrGen: (s.tags || []).some(t => /US|General-American|Received-Pronunciation|UK/i.test(String(t))),
    }))
    .filter(x => x.ipa)
  if (!ipas.length) return ''
  ipas.sort((a, b) => (b.hasStress ? 1 : 0) - (a.hasStress ? 1 : 0) || (b.isUsOrGen ? 1 : 0) - (a.isUsOrGen ? 1 : 0))
  return ipas[0].ipa
}

async function fetchCleanFromKaikki(targetSet) {
  if (!targetSet.size) return new Map()
  console.log(`Streaming Kaikki English Wiktionary for ${targetSet.size} catalog/lemma words...`)
  const res = await fetch(ENGLISH_WIKTIONARY_URL, {
    headers: { 'User-Agent': 'SAGA-StaticDictUpgrader/2.0 (https://saga.id.vn)' },
  })
  if (!res.ok || !res.body) {
    console.warn(`Warning: Kaikki fetch returned ${res.status}; skipping remote fetch.`)
    return new Map()
  }

  const found = new Map()
  const gz = zlib.createGunzip()
  const stream = Readable.fromWeb(res.body).pipe(gz)
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity })

  let lines = 0
  for await (const line of rl) {
    lines++
    let obj
    try {
      obj = JSON.parse(line)
    } catch {
      continue
    }
    if (obj.lang_code !== 'en') continue
    const w = String(obj.word || '').trim().toLowerCase()
    if (!targetSet.has(w)) continue
    const pos = POS_MAP[String(obj.pos || '').toLowerCase()]
    if (!pos) continue

    const ipa = pickBestKaikkiIpa(obj.sounds)
    const meanings = []
    for (const sense of obj.senses || []) {
      if (sense.form_of || sense.alt_of) continue
      const gloss = String((sense.glosses && sense.glosses[0]) || '').trim()
      if (!gloss || STUB_RE.test(gloss) || CLUNKY_DEF_RE.test(gloss)) continue
      const tags = new Set([...(sense.tags || []), ...(sense.raw_tags || [])].map(t => String(t).toLowerCase()))
      if (tags.has('obsolete') || tags.has('archaic') || tags.has('misspelling') || tags.has('rare') || tags.has('dialectal')) continue
      const clean = cleanGloss(gloss)
      if (!clean || clean.length < 18) continue
      meanings.push({ p: pos, d: clean })
      if (meanings.length >= 2) break
    }
    if (!meanings.length && !ipa) continue

    const prev = found.get(w) || { ipa: '', m: [] }
    if (!prev.ipa || (!/[ˈˌ]/.test(prev.ipa) && /[ˈˌ]/.test(ipa))) {
      if (ipa) prev.ipa = ipa
    }
    for (const m of meanings) {
      if (!prev.m.some(x => x.d.toLowerCase() === m.d.toLowerCase())) {
        prev.m.push(m)
      }
    }
    found.set(w, prev)
  }
  console.log(`Streamed ${lines.toLocaleString()} lines; fetched clean Kaikki entries for ${found.size} words.`)
  return found
}

async function main() {
  const cefrOverridesMap = fs.existsSync(CEFR_OVERRIDES_PATH)
    ? Object.fromEntries(
        (JSON.parse(fs.readFileSync(CEFR_OVERRIDES_PATH, 'utf8')) || [])
          .filter(e => e && e.lemma && e.level)
          .map(e => [String(e.lemma).toLowerCase(), String(e.level).toUpperCase()])
      )
    : {}
  const cefrMap = {
    ...(fs.existsSync(CEFR_PATH)
      ? Object.fromEntries(
          Object.entries(JSON.parse(fs.readFileSync(CEFR_PATH, 'utf8'))).map(([k, v]) => [k.toLowerCase(), String(v).toUpperCase()])
        )
      : {}),
    ...cefrOverridesMap,
  }

  const lemmas = JSON.parse(fs.readFileSync(path.join(DICT_DIR, 'lemmas.json'), 'utf8'))
  const shardFiles = fs.readdirSync(DICT_DIR).filter(f => /^[a-z_]{2}\.json$/.test(f)).sort()
  const allEntries = new Map()
  for (const f of shardFiles) {
    const data = JSON.parse(fs.readFileSync(path.join(DICT_DIR, f), 'utf8'))
    for (const [w, rec] of Object.entries(data)) {
      allEntries.set(w, rec)
    }
  }
  console.log(`Loaded ${allEntries.size} words from ${shardFiles.length} shards.`)

  // Step 1: Normalize ALL existing IPAs across all 57k+ words
  let ipaFixed = 0
  let ipaDropped = 0
  for (const rec of allEntries.values()) {
    if (rec.ipa) {
      const norm = normalizeIpa(rec.ipa)
      if (!norm) {
        delete rec.ipa
        ipaDropped++
      } else if (norm !== rec.ipa) {
        rec.ipa = norm
        ipaFixed++
      }
    }
  }
  console.log(`IPA normalization: fixed=${ipaFixed}, dropped_garbage=${ipaDropped}`)

  // Step 2: Collect all wiki-reader words + their base lemmas that need cleaner defs or stressed IPA
  const wikiWords = collectWikiWords()
  const catalogTargetSet = new Set()
  for (const w of wikiWords) {
    if (FUNCTION_WORD_OVERRIDES[w] || CURATED_ACRONYM_AND_NUMERAL_ENTRIES[w]) continue
    const base = lemmas[w] || w
    for (const cand of [w, base]) {
      const rec = allEntries.get(cand)
      if (!rec) {
        catalogTargetSet.add(cand)
        continue
      }
      const hasMissingOrStresslessIpa = !rec.ipa || (cand.length >= 5 && !/[ˈˌ]/.test(rec.ipa))
      const topDef = rec.m?.[0]?.d || ''
      const hasClunkyOrStub = CLUNKY_DEF_RE.test(topDef) || topDef.length < 24 || (rec.m || []).some(m => CLUNKY_DEF_RE.test(m.d || ''))
      if (hasMissingOrStresslessIpa || hasClunkyOrStub) {
        catalogTargetSet.add(cand)
      }
    }
  }
  console.log(`Wiki-reader words: ${wikiWords.size}; Kaikki polish targets (clunky/stub/stressless-IPA): ${catalogTargetSet.size}`)

  const skipFetch = process.argv.includes('--no-fetch')
  const recovered = skipFetch ? new Map() : await fetchCleanFromKaikki(catalogTargetSet)

  let defsUpgraded = 0
  let ipasUpgraded = 0
  for (const [w, kRec] of recovered.entries()) {
    const existing = allEntries.get(w)
    if (!existing) {
      if (kRec.m.length) {
        allEntries.set(w, { ...(kRec.ipa ? { ipa: kRec.ipa } : {}), m: kRec.m })
        defsUpgraded++
      }
      continue
    }
    if (kRec.ipa && (!existing.ipa || (!/[ˈˌ]/.test(existing.ipa) && /[ˈˌ]/.test(kRec.ipa)))) {
      existing.ipa = kRec.ipa
      ipasUpgraded++
    }
    if (kRec.m.length) {
      // Replace clunky "If x..." / "If I..." / ultra-stub (<24 chars) senses while preserving clean non-clunky senses
      const existingClean = (existing.m || []).filter(m => m && m.d && !CLUNKY_DEF_RE.test(m.d) && m.d.length >= 24)
      const merged = []
      const seen = new Set()
      // Prefer Kaikki clean definitions first when existing top sense was clunky or ultra-stub
      const topWasClunky = !existing.m?.[0]?.d || CLUNKY_DEF_RE.test(existing.m[0].d) || existing.m[0].d.length < 24
      const order = topWasClunky ? [...kRec.m, ...existingClean] : [...existingClean, ...kRec.m]
      for (const m of order) {
        const key = m.d.toLowerCase()
        if (seen.has(key)) continue
        seen.add(key)
        merged.push(m)
        if (merged.length >= 6) break
      }
      if (merged.length) {
        existing.m = merged
        if (topWasClunky) defsUpgraded++
      }
    }
  }
  console.log(`Kaikki polish applied: defsUpgraded=${defsUpgraded}, ipasUpgraded=${ipasUpgraded}`)

  // Step 3: Inject curated acronyms/numerals and clean definition overrides
  for (const [w, rec] of Object.entries(CURATED_ACRONYM_AND_NUMERAL_ENTRIES)) {
    if (!allEntries.has(w)) {
      allEntries.set(w, { ipa: rec.ipa, c: rec.c, m: rec.m })
    }
  }
  for (const [w, override] of Object.entries(CLEAN_DEF_OVERRIDES)) {
    const existing = allEntries.get(w)
    if (existing) {
      const rest = (existing.m || []).filter(m => !CLUNKY_DEF_RE.test(m.d || '') && m.d.toLowerCase() !== override.d.toLowerCase())
      existing.m = [override, ...rest].slice(0, 6)
    }
  }
  for (const [w, ipa] of Object.entries(CATALOG_IPA_OVERRIDES)) {
    const existing = allEntries.get(w)
    if (existing) existing.ipa = ipa
  }

  // Step 3.5: Clean lemmas.json (drop backwards lemmas, people->person, rising->rose, rise->rose, art->be, modify->modified, evolving->evolved)
  let lemmasRemoved = 0
  for (const k of ['people', 'rising', 'rise', 'art', 'modify', 'evolving']) {
    if (lemmas[k]) {
      delete lemmas[k]
      lemmasRemoved++
    }
  }
  for (const [k, v] of Object.entries(lemmas)) {
    if (typeof v !== 'string') continue
    const isBackwardsPrefix =
      v.length > k.length &&
      v.startsWith(k) &&
      /^(?:d|ed|s|es|ing|er|est|ly|y)$/i.test(v.slice(k.length))
    const isBackwardsY = k.endsWith('y') && (v === `${k.slice(0, -1)}ied` || v === `${k.slice(0, -1)}ies`)
    const isBackwardsIngToEd = k.endsWith('ing') && v.endsWith('ed')
    const isBackwardsDoubleConsonant =
      v.length > k.length &&
      v.startsWith(k) &&
      /^[bcdfghjklmnpqrstvwxz](?:ed|ing|er|est)$/i.test(v.slice(k.length))
    const isBackwardsCycle =
      lemmas[v] === k &&
      (k.length < v.length || (cefrMap[k] && !cefrMap[v]) || /^(?:understand|break|be|eat|buy|take|give|know|stand|speak|write|drive|choose|fall|grow|draw|fly|rise|swim|sing|ring|drink|begin|swim)$/.test(k))
    if (isBackwardsPrefix || isBackwardsY || isBackwardsIngToEd || isBackwardsDoubleConsonant || isBackwardsCycle) {
      delete lemmas[k]
      lemmasRemoved++
    }
  }
  fs.writeFileSync(path.join(DICT_DIR, 'lemmas.json'), JSON.stringify(lemmas), 'utf8')
  console.log(`Cleaned lemmas.json: removed ${lemmasRemoved} broken/backwards entries.`)

  // Step 4: Stub, meta/non-gloss, obscure proper-noun, punctuation cleanup + Readability Ranker + CEFR embedding
  let stubsRemoved = 0
  let stubsResolved = 0
  const ALT_TARGET_RE = /^(?:alternative\s+(?:form|spelling)\s+of|obsolete\s+form\s+of|dated\s+form\s+of)\s+([a-z][a-z'-]+)\.?$/i
  const PRESERVE_GOLD = new Set(['community', 'government'])

  for (const [w, rec] of allEntries.entries()) {
    const rawList = rec.m || []
    const hasCommonNonProperPos = rawList.some(
      m =>
        m &&
        m.p &&
        m.p !== 'proper noun' &&
        !STUB_RE.test(m.d || '') &&
        !META_NON_GLOSS_RE.test(m.d || '') &&
        !OBSCURE_PROPER_NOUN_RE.test(m.d || '')
    )

    const cleanM = []
    for (const item of rawList) {
      const rawDef = String(item?.d || '').trim()
      if (!rawDef) continue
      const def = polishDefinition(rawDef)
      if (!def) continue

      if (STUB_RE.test(def) || META_NON_GLOSS_RE.test(def)) {
        const m = rawDef.match(ALT_TARGET_RE)
        if (m) {
          const target = m[1].toLowerCase()
          const targetRec = allEntries.get(target)
          if (targetRec && targetRec.m && targetRec.m.length && !STUB_RE.test(targetRec.m[0].d)) {
            cleanM.push({ p: item.p || targetRec.m[0].p, d: polishDefinition(targetRec.m[0].d) })
            stubsResolved++
            continue
          }
        }
        stubsRemoved++
        continue
      }

      if (
        OBSCURE_PROPER_NOUN_RE.test(def) &&
        (hasCommonNonProperPos || /unincorporated community|census-designated place|\btownship\b/i.test(def))
      ) {
        continue
      }

      cleanM.push({
        ...item,
        p: /\bis a (?:male|female) given name\b|\bis a surname\b/i.test(def) ? 'proper noun' : item.p,
        d: def,
      })
    }

    // Filter out adult/niche senses if clean everyday senses exist
    const nonAdult = cleanM.filter(m => !ADULT_OR_NICHE_RE.test(m.d))
    let finalM = nonAdult.length ? nonAdult : cleanM

    // Drop ultra-short (< 10 char) 1-word stub glosses when cleaner fuller glosses exist
    const cleanFull = finalM.filter(m => !CLUNKY_DEF_RE.test(m.d) && m.d.length >= 12)
    if (cleanFull.length) {
      finalM = [
        ...cleanFull,
        ...finalM.filter(m => (CLUNKY_DEF_RE.test(m.d) || m.d.length < 12) && m.d.length >= 10),
      ]
    } else {
      const nonClunky = finalM.filter(m => !CLUNKY_DEF_RE.test(m.d))
      if (nonClunky.length) {
        finalM = [...nonClunky, ...finalM.filter(m => CLUNKY_DEF_RE.test(m.d))]
      }
    }

    if (!finalM.length) {
      allEntries.delete(w)
      continue
    }

    if (cefrOverridesMap[w]) {
      rec.c = cefrOverridesMap[w]
    } else if (!rec.c && cefrMap[w]) {
      rec.c = cefrMap[w]
    }

    // Learner Readability Ranker for A1-B1 headwords (preserving gold-standard entries)
    const lvl = rec.c || cefrMap[w] || ''
    if (!PRESERVE_GOLD.has(w) && (lvl === 'A1' || lvl === 'A2' || lvl === 'B1') && finalM.length > 1) {
      const scored = finalM.map((m, idx) => ({
        m,
        idx,
        score: scoreLearnerReadability(m.d, m.p, cefrMap) + (w === 'personal' && m.p === 'adj' ? 40 : 0),
      }))
      scored.sort((a, b) => b.score - a.score || a.idx - b.idx)
      finalM = scored.map(x => x.m)
    }

    rec.m = finalM.slice(0, 6)
  }

  // Drop obscure given-name traps on inflected verb/noun forms (e.g. drew -> draw)
  if (allEntries.has('drew') && lemmas.drew === 'draw') {
    allEntries.delete('drew')
  }

  // Ensure noun-dominant everyday words rank noun senses ahead of rare verbs
  const NOUN_DOMINANT_WORDS = new Set([
    'king', 'disease', 'queen', 'author', 'doctor', 'country', 'history', 'culture',
    'century', 'science', 'student', 'family', 'music', 'war', 'city', 'world',
    'person', 'child', 'woman', 'man', 'friend', 'school', 'teacher', 'house',
    'food', 'money', 'story', 'nation', 'region', 'island', 'ocean', 'river',
    'mountain', 'forest', 'animal', 'plant', 'human', 'body', 'brain', 'heart',
    'blood', 'virus', 'gene', 'cell', 'atom', 'planet', 'star', 'sun', 'moon', 'earth',
  ])
  for (const w of NOUN_DOMINANT_WORDS) {
    if (!allEntries.has(w)) continue
    const rec = allEntries.get(w)
    const nouns = (rec.m || []).filter(m => m.p === 'noun')
    const rest = (rec.m || []).filter(m => m.p !== 'noun')
    if (nouns.length) rec.m = [...nouns, ...rest].slice(0, 6)
  }

  // Ensure "act" includes a clear general verb sense alongside its noun and theatrical senses
  if (allEntries.has('act')) {
    const aRec = allEntries.get('act')
    const generalVerb = { p: 'verb', d: 'To behave, function, or serve a particular role or action.' }
    const existing = (aRec.m || []).filter(m => m.d !== generalVerb.d)
    const nouns = existing.filter(m => m.p === 'noun')
    const verbs = existing.filter(m => m.p === 'verb')
    const others = existing.filter(m => m.p !== 'noun' && m.p !== 'verb')
    aRec.m = [...nouns.slice(0, 2), generalVerb, ...verbs, ...others].slice(0, 6)
  }

  // Ensure people is its own primary A1 noun lemma with /ˈpiː.pəl/ and clean verb sense
  if (allEntries.has('people')) {
    const pRec = allEntries.get('people')
    const nounSenses = (pRec.m || []).filter(m => m.p === 'noun')
    const otherSenses = (pRec.m || [])
      .filter(m => m.p !== 'noun' && !CLUNKY_DEF_RE.test(m.d))
      .map(m => (m.p === 'verb' && /peopled/i.test(m.d) ? { p: 'verb', d: 'To populate a place with people.' } : m))
    allEntries.set('people', {
      ipa: '/ˈpiː.pəl/',
      c: 'A1',
      m: [
        ...(nounSenses.length
          ? nounSenses
          : [{ p: 'noun', d: 'Human beings in general, or a group of men, women, and children.' }]),
        ...otherSenses,
      ].slice(0, 6),
    })
  }

  // Step 4.5: Purge meta/non-gloss & adult/niche from phrases.json
  const phrasesPath = path.join(DICT_DIR, 'phrases.json')
  const phrases = JSON.parse(fs.readFileSync(phrasesPath, 'utf8'))
  let phrasesCleaned = 0
  for (const [pk, pRec] of Object.entries(phrases)) {
    const nextM = []
    for (const item of pRec.m || []) {
      const rawDef = String(item?.d || '').trim()
      if (!rawDef) continue
      const def = polishDefinition(rawDef)
      if (!def || STUB_RE.test(def) || META_NON_GLOSS_RE.test(def) || ADULT_OR_NICHE_RE.test(def)) {
        phrasesCleaned++
        continue
      }
      nextM.push({ ...item, d: def })
    }
    if (!nextM.length) {
      delete phrases[pk]
    } else {
      pRec.m = nextM
    }
  }
  phrases['live together'] = {
    p: 'phrasal verb',
    c: 'A1',
    m: [{ p: 'phrasal verb', d: 'To share a home, neighborhood, or society with one another.' }],
  }
  phrases['come in'] = {
    p: 'phrasal verb',
    c: 'A1',
    ipa: '/ˌkʌm ˈɪn/',
    m: [{ p: 'phrasal verb', d: 'To enter a place or arrive; to become available.' }],
  }
  phrases['up to'] = {
    p: 'phrase',
    c: 'A1',
    ipa: '/ˈʌp tə/',
    m: [{ p: 'phrase', d: 'As far as a certain point; until; depending on.' }],
  }
  phrases['used to'] = {
    p: 'phrase',
    c: 'A2',
    ipa: '/ˈjuːst tə/',
    m: [{ p: 'phrase', d: 'Accustomed to; or describing a past habit or state that no longer exists.' }],
  }
  phrases['in favor of'] = {
    p: 'phrase',
    c: 'A2',
    ipa: '/ɪn ˈfeɪvər əv/',
    m: [{ p: 'phrase', d: 'Supporting, approving of, or choosing something.' }],
  }
  phrases['at least'] = {
    p: 'phrase',
    c: 'A2',
    ipa: '/æt ˈliːst/',
    m: [{ p: 'phrase', d: 'Not less than a certain amount; at the minimum.' }],
  }
  phrases['no longer'] = {
    p: 'phrase',
    c: 'A1',
    ipa: '/noʊ ˈlɔːŋɡər/',
    m: [{ p: 'phrase', d: 'Not any more; used to say something has stopped.' }],
  }
  phrases['give up'] = {
    p: 'phrasal verb',
    c: 'A1',
    ipa: '/ˈɡɪv ʌp/',
    m: [{ p: 'phrasal verb', d: 'To stop trying to do something; to surrender or hand over.' }],
  }
  phrases['cut out'] = {
    p: 'phrasal verb',
    c: 'A1',
    ipa: '/ˈkʌt aʊt/',
    m: [{ p: 'phrasal verb', d: 'To remove something by cutting; to stop doing something.' }],
  }
  fs.writeFileSync(phrasesPath, JSON.stringify(phrases), 'utf8')
  console.log(`Cleaned phrases.json: purged ${phrasesCleaned} meta/adult senses; ${Object.keys(phrases).length} phrases remain.`)

  // Step 5: Apply Function Word Overrides AFTER stub cleanup
  for (const [w, [fwPos, fwDef, fwCefr]] of Object.entries(FUNCTION_WORD_OVERRIDES)) {
    const existing = allEntries.get(w) || { ipa: '', m: [] }
    const filteredM = (existing.m || []).filter(item => {
      if (!item || !item.d) return false
      if (CLUNKY_DEF_RE.test(item.d)) return false
      if (item.d.toLowerCase() === fwDef.toLowerCase()) return false
      if (
        (item.p === 'noun' || item.p === 'proper noun' || item.p === 'verb') &&
        item.p !== fwPos &&
        !KEEP_SECONDARY_POS_WORDS.has(w)
      ) {
        return false
      }
      return true
    })
    const ipa = existing.ipa || FUNCTION_WORD_IPAS[w] || ''
    allEntries.set(w, {
      ...(ipa ? { ipa } : {}),
      c: fwCefr,
      m: [{ p: fwPos, d: fwDef }, ...filteredM].slice(0, 6),
    })
  }

  // Step 6: Re-shard and write
  const shards = new Map()
  let totalSenses = 0
  for (const [w, rec] of [...allEntries.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const sk = shardKeyFor(w)
    if (!shards.has(sk)) shards.set(sk, {})
    shards.get(sk)[w] = rec
    totalSenses += rec.m.length
  }

  let shardBytes = 0
  for (const [sk, payload] of shards.entries()) {
    const raw = JSON.stringify(payload)
    fs.writeFileSync(path.join(DICT_DIR, `${sk}.json`), raw, 'utf8')
    shardBytes += Buffer.byteLength(raw, 'utf8')
  }

  const lemmasBytes = fs.statSync(path.join(DICT_DIR, 'lemmas.json')).size
  const phrasesBytes = fs.statSync(path.join(DICT_DIR, 'phrases.json')).size
  const manifestPath = path.join(DICT_DIR, 'manifest.json')
  const prevManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  const nextManifest = {
    ...prevManifest,
    words: allEntries.size,
    senses: totalSenses,
    shards: shards.size,
    shardBytes,
    lemmasBytes,
    phrasesBytes,
    totalBytes: shardBytes + lemmasBytes + phrasesBytes,
  }
  fs.writeFileSync(manifestPath, JSON.stringify(nextManifest, null, 2) + '\n', 'utf8')
  console.log(`Done! ${allEntries.size} words, ${totalSenses} senses, ${shards.size} shards (${(shardBytes / 1024 / 1024).toFixed(2)} MB).`)
}

main().catch(err => {
  console.error(err)
  process.exit(1)
})
