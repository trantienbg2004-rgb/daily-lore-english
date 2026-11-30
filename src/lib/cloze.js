// Smart 1-Sentence Cloze Generator for SAGA Contextual Flashcards.
import { splitHighlightedContext } from './vocabStudy.js'

function splitSentences(text) {
  const clean = String(text || '').replace(/\s+/gu, ' ').trim()
  if (!clean) return []
  return (clean.match(/[^.!?]+[.!?]*|[^.!?]+$/gu) || [clean])
    .map(s => s.trim())
    .filter(Boolean)
}

export function extractSingleSentence(contextSentence, targetWord) {
  const sentences = splitSentences(contextSentence)
  if (!sentences.length) return ''
  for (const sentence of sentences) {
    const segs = splitHighlightedContext(sentence, targetWord)
    if (segs.some(s => s.match)) return sentence
  }
  return sentences[0]
}

export function buildClozeCard(sense) {
  const target = String(sense?.displayWord || sense?.word || '').trim()
  const firstLetter = target ? target[0].toLowerCase() : ''
  const hint = firstLetter ? `${firstLetter}_____` : '_____'
  const rawContext = String(sense?.contextSentence || sense?.sentence || '').trim()
  const fallbackPrompt = String(sense?.definition || sense?.vietnamese || 'Recall this word').trim()

  if (!rawContext || !target) {
    return {
      hasCloze: false,
      before: '',
      blanked: target,
      after: '',
      sentence: rawContext,
      hint,
      fallbackPrompt,
    }
  }

  const sentence = extractSingleSentence(rawContext, target)
  const segments = splitHighlightedContext(sentence, target)
  const matchIdx = segments.findIndex(seg => seg.match)

  if (matchIdx === -1) {
    return {
      hasCloze: false,
      before: '',
      blanked: target,
      after: '',
      sentence,
      hint,
      fallbackPrompt,
    }
  }

  const before = segments.slice(0, matchIdx).map(s => s.text).join('')
  const blanked = segments[matchIdx].text
  const after = segments.slice(matchIdx + 1).map(s => s.text).join('')

  return {
    hasCloze: true,
    before,
    blanked,
    after,
    sentence,
    hint,
    fallbackPrompt,
  }
}
