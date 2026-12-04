import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { lookupDictionaryTerm, clearDictionaryCache } from '../../src/services/dictionaryService.js';
import { selectGlossaryTargets, buildStoryGlossaryPrompt } from '../publish_wiki_batch.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const localFetch = async (url) => {
  const rel = url.replace(/^\//, '');
  const buf = await fs.readFile(path.join(ROOT, 'public', rel), 'utf8');
  return { ok: true, status: 200, json: async () => JSON.parse(buf) };
};

test('data/dict_benchmark.json has >= 200 cases and passes dictionary lookup baseline', async () => {
  clearDictionaryCache();
  const raw = JSON.parse(await fs.readFile(path.join(ROOT, 'data', 'dict_benchmark.json'), 'utf8'));
  assert.ok(Array.isArray(raw.cases) && raw.cases.length >= 200, `Expected >= 200 cases, got ${raw.cases?.length}`);

  let passed = 0;
  const failures = [];
  for (const item of raw.cases) {
    const res = await lookupDictionaryTerm(item.term, { sentence: item.sentence, fetchImpl: localFetch });
    const ok = res.found
      && res.lemma === item.expectedLemma
      && res.pos === item.expectedPos
      && (!item.expectedIpa || res.ipa === item.expectedIpa)
      && (!item.expectedCefr || res.cefr === item.expectedCefr);
    if (ok) {
      passed++;
    } else {
      failures.push({ term: item.term, got: { found: res.found, lemma: res.lemma, pos: res.pos }, expected: item });
    }
  }
  assert.equal(failures.length, 0, `Benchmark failures: ${JSON.stringify(failures.slice(0, 5))}`);
  assert.equal(passed, raw.cases.length);
});

test('selectGlossaryTargets deterministically prioritizes B1-C2/unlisted lemmas in glossary prompt', () => {
  const variants = {
    'A1-A2': { headline: 'A simple day', pages: [{ text: 'People walk in a big city.' }] },
    'B1-B2': { headline: 'Urban design', pages: [{ text: 'Modern architects design resilient bridges.' }] },
    'C1-C2': { headline: 'Civic infrastructure', pages: [{ text: 'Municipal engineers promulgated resilient seismic standards.' }] },
  };
  const targets = selectGlossaryTargets(variants, { limit: 10 });
  assert.ok(targets.includes('promulgate') || targets.includes('seismic') || targets.includes('resilient'), `Expected higher-band targets, got ${JSON.stringify(targets)}`);
  const prompt = buildStoryGlossaryPrompt('Test City', variants);
  assert.ok(prompt.includes('Priority deterministic target lemmas'), 'Prompt should include deterministic target lemmas');
});

test('lookupDictionaryTerm respects story glossary (tier 1) -> learner-lexicon (tier 1.25) -> shards (tier 2)', async () => {
  clearDictionaryCache();
  const mockFetch = async (url) => {
    if (url.endsWith('dict/lemmas.json')) {
      return { ok: true, status: 200, json: async () => ({ acts: 'act' }) };
    }
    if (url.endsWith('dict/learner-lexicon.json')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          act: {
            lemma: 'act',
            cefr: 'A2',
            senses: [
              { partOfSpeech: 'verb', definition: 'To do something or have a particular effect.' },
              { partOfSpeech: 'noun', definition: 'A single thing that someone does.' },
            ],
          },
        }),
      };
    }
    if (url.endsWith('dict/ac.json')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          act: { ipa: '/ækt/', s: [['n', 'Shard noun sense']] },
        }),
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  // Tier 1 story glossary wins over learner lexicon and shards
  const t1 = await lookupDictionaryTerm('acts', {
    sentence: 'It acts as a shield.',
    glossary: [{ surface: 'acts', lemma: 'act', pos: 'verb', en_def: 'Story-specific sense of act.', cefr: 'B1' }],
    fetchImpl: mockFetch,
  });
  assert.equal(t1.tier, 1);
  assert.equal(t1.en_def, 'Story-specific sense of act.');

  // Tier 1.25 learner lexicon wins over shards when no story glossary matches
  const t125 = await lookupDictionaryTerm('acts', {
    sentence: 'CRISPR acts as a defense.',
    fetchImpl: mockFetch,
  });
  assert.equal(t125.tier, 1.25);
  assert.equal(t125.pos, 'verb');
  assert.equal(t125.en_def, 'To do something or have a particular effect.');
});
