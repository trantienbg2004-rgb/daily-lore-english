import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { lookupDictionaryTerm, clearDictionaryCache } from '../../src/services/dictionaryService.js';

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
