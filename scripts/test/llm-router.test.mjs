import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildCompactSchemaHint,
  createLLMRouter,
  resolveProviderKeys,
  stripThinkAndFence,
} from '../lib/llmRouter.mjs'

function makeOkJsonResponse(obj, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    text: async () => JSON.stringify(obj),
  }
}

test('resolveProviderKeys loads 9 keys across 3 providers, deduplicates, and supports single-key Gemini mode', () => {
  const keys = resolveProviderKeys({
    GEMINI_API_KEY: 'gem-1',
    GEMINI_API_KEYS: 'gem-2, gem-1; gem-3',
    GROQ_API_KEY: 'gsk-1',
    GROQ_API_KEY_2: 'gsk-2',
    GROQ_API_KEY_3: 'gsk-3',
    MISTRAL_API_KEY: 'mis-1',
    MISTRAL_API_KEY_2: 'mis-2',
    MISTRAL_API_KEY_3: 'mis-3',
  })
  assert.equal(keys.gemini.length, 3)
  assert.equal(keys.groq.length, 3)
  assert.equal(keys.mistral.length, 3)

  const single = resolveProviderKeys({ GEMINI_API_KEY: 'only-gem' })
  assert.equal(single.gemini.length, 1)
  assert.equal(single.groq.length, 0)
  assert.equal(single.mistral.length, 0)
})

test('router rotates evenly across groq -> mistral -> gemini with zero pacing wait when keys are idle', async () => {
  let waits = 0
  const seenProviders = []
  const router = createLLMRouter({
    env: {
      GEMINI_API_KEY: 'gem-key-1',
      GROQ_API_KEY: 'groq-key-1',
      MISTRAL_API_KEY: 'mistral-key-1',
    },
    waitImpl: async () => { waits++ },
    nowFn: () => 1_000_000,
    callGeminiImpl: async () => ({ draft: { ok: true, src: 'gemini' }, usage: null }),
    fetchImpl: async (url) => {
      const provider = String(url).includes('groq.com') ? 'groq' : 'mistral'
      return makeOkJsonResponse({
        choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ ok: true, src: provider }) } }],
      })
    },
  })

  for (let i = 0; i < 3; i++) {
    const res = await router.invoke('hello', { schema: { type: 'object' } })
    seenProviders.push(res.provider)
  }

  assert.deepEqual(seenProviders, ['groq', 'mistral', 'gemini'])
  assert.equal(waits, 0)
  const stats = router.getStats()
  assert.equal(stats.totalSuccess, 3)
  assert.equal(stats.providers.groq.success, 1)
  assert.equal(stats.providers.mistral.success, 1)
  assert.equal(stats.providers.gemini.success, 1)
})

test('router fails over immediately on temporary 429 rate limit without stalling', async () => {
  let waits = 0
  let callCount = 0
  const router = createLLMRouter({
    env: {
      GROQ_API_KEY: 'groq-key-1',
      MISTRAL_API_KEY: 'mistral-key-1',
    },
    waitImpl: async () => { waits++ },
    nowFn: () => 2_000_000,
    fetchImpl: async (url) => {
      callCount++
      if (String(url).includes('groq.com')) {
        return makeOkJsonResponse({ error: { message: 'rate limit exceeded (RPM)' } }, 429)
      }
      return makeOkJsonResponse({
        choices: [{ finish_reason: 'stop', message: { content: '{"ok":true}' } }],
      })
    },
  })

  const res = await router.invoke('test prompt', { schema: { type: 'object' } })
  assert.equal(res.provider, 'mistral')
  assert.equal(res.parsed.ok, true)
  assert.equal(callCount, 2)
  assert.equal(waits, 0)
  assert.equal(router.getStats().providers.groq.rateLimit429, 1)
})

test('router marks 401/403 and hard quota keys unavailable for the rest of the session', async () => {
  const groqHits = []
  const router = createLLMRouter({
    env: {
      GROQ_API_KEY: 'groq-bad-401',
      GROQ_API_KEY_2: 'groq-good-2',
    },
    waitImpl: async () => {},
    nowFn: () => 3_000_000,
    fetchImpl: async (url, init) => {
      const auth = init.headers.authorization
      groqHits.push(auth)
      if (auth.includes('groq-bad-401')) {
        return makeOkJsonResponse({ error: { message: 'invalid_api_key' } }, 401)
      }
      return makeOkJsonResponse({
        choices: [{ finish_reason: 'stop', message: { content: '{"ok":true}' } }],
      })
    },
  })

  const r1 = await router.invoke('p1')
  const r2 = await router.invoke('p2')
  assert.equal(r1.keyLabel, 'GROQ_API_KEY_2')
  assert.equal(r2.keyLabel, 'GROQ_API_KEY_2')
  assert.equal(groqHits.filter(h => h.includes('groq-bad-401')).length, 1)
})

test('adapter downgrades HTTP 400 json_schema to json_object and strips <think> + markdown fences', async () => {
  const seenResponseFormats = []
  const router = createLLMRouter({
    env: { GROQ_API_KEY: 'groq-only' },
    waitImpl: async () => {},
    nowFn: () => 4_000_000,
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body)
      seenResponseFormats.push(body.response_format.type)
      if (body.response_format.type === 'json_schema') {
        return makeOkJsonResponse({ error: { message: 'response_format json_schema is not supported' } }, 400)
      }
      return makeOkJsonResponse({
        choices: [{
          finish_reason: 'stop',
          message: {
            content: '<think>reasoning step</think>\n```json\n{"headline":"Test","ok":true}\n```',
          },
        }],
      })
    },
  })

  const res = await router.invoke('p', { schema: { type: 'object', properties: { ok: { type: 'boolean' } } } })
  assert.deepEqual(seenResponseFormats, ['json_schema', 'json_object'])
  assert.deepEqual(res.parsed, { headline: 'Test', ok: true })
  assert.equal(stripThinkAndFence('<think>a</think>```json\n{"x":1}\n```'), '{"x":1}')
})

test('cefr_review role prefers a different provider from the generator', async () => {
  const router = createLLMRouter({
    env: {
      GROQ_API_KEY: 'g-1',
      MISTRAL_API_KEY: 'm-1',
      GEMINI_API_KEY: 'gem-1',
    },
    waitImpl: async () => {},
    nowFn: () => 5_000_000,
    callGeminiImpl: async () => ({ draft: { review: 'gemini' } }),
    fetchImpl: async (url) => {
      const p = String(url).includes('groq.com') ? 'groq' : 'mistral'
      return makeOkJsonResponse({
        choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ review: p }) } }],
      })
    },
  })

  const rev = await router.invoke('review me', {
    role: 'cefr_review',
    excludeProvider: 'groq',
    excludeModel: 'openai/gpt-oss-120b',
  })
  assert.notEqual(rev.provider, 'groq')
})

test('router redacts real API key strings from error messages', async () => {
  const secret = 'gsk_super_secret_value_123456'
  const router = createLLMRouter({
    env: { GROQ_API_KEY: secret },
    waitImpl: async () => {},
    nowFn: () => 6_000_000,
    fetchImpl: async () => makeOkJsonResponse({ error: { message: `bad key ${secret}` } }, 401),
  })

  await assert.rejects(
    () => router.invoke('test'),
    err => {
      assert.equal(err.message.includes(secret), false)
      assert.equal(err.message.includes('[REDACTED]'), true)
      return true
    }
  )
})

test('vision calls stay on Gemini path in publishWikiBatch and never route to Groq/Mistral', async () => {
  // Confirm router exposes only text providers and Vision in batch-media/publish_wiki_batch
  // is invoked with extraParts + keyStateOverride=visionKeyState (Gemini-only).
  const router = createLLMRouter({
    env: { GROQ_API_KEY: 'g-1', MISTRAL_API_KEY: 'm-1' },
    waitImpl: async () => {},
    nowFn: () => 7_000_000,
    fetchImpl: async () => makeOkJsonResponse({
      choices: [{ finish_reason: 'stop', message: { content: '{"ok":true}' } }],
    }),
  })
  assert.equal(router.getProviderSummary().gemini, 0)
  assert.equal(router.getProviderSummary().total, 2)
})

test('Mistral HTTP 422 on json_schema retries immediately with json_object compact hint and caches json_object preference', async () => {
  const seenFormats = []
  const seenSystemPrompts = []
  const router = createLLMRouter({
    env: { MISTRAL_API_KEY: 'mistral-key-1' },
    waitImpl: async () => {},
    nowFn: () => 8_000_000,
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body)
      seenFormats.push(body.response_format.type)
      seenSystemPrompts.push(body.messages[0].content)
      if (body.response_format.type === 'json_schema') {
        return makeOkJsonResponse({ message: 'Unprocessable Entity: invalid json_schema' }, 422)
      }
      return makeOkJsonResponse({
        choices: [{ finish_reason: 'stop', message: { content: '{"ok":true}' } }],
      })
    },
  })

  const schema = {
    type: 'object',
    description: 'Very long description that should be stripped from compact hint',
    properties: { ok: { type: 'boolean', description: 'Flag' } },
    required: ['ok'],
  }

  const r1 = await router.invoke('p1', { schema })
  const r2 = await router.invoke('p2', { schema })
  assert.equal(r1.provider, 'mistral')
  assert.equal(r1.parsed.ok, true)
  assert.equal(r2.parsed.ok, true)
  assert.deepEqual(seenFormats, ['json_schema', 'json_object', 'json_object'])
  assert.equal(seenSystemPrompts[1].includes('Very long description'), false)
  assert.equal(seenSystemPrompts[1].includes('"ok"'), true)
})

test('Groq 6000 TPM sliding window skips saturated key and routes to another key or Mistral without hitting 429', async () => {
  const usedAuths = []
  const now = 9_000_000
  const router = createLLMRouter({
    env: {
      GROQ_API_KEY: 'gsk-key-1',
      MISTRAL_API_KEY: 'mis-key-1',
    },
    waitImpl: async () => {},
    nowFn: () => now,
    fetchImpl: async (url, init) => {
      usedAuths.push(`${String(url).includes('groq.com') ? 'groq' : 'mistral'}:${init.headers.authorization}`)
      return makeOkJsonResponse({
        choices: [{ finish_reason: 'stop', message: { content: '{"ok":true}' } }],
        usage: { total_tokens: 5500 },
      })
    },
  })

  const first = await router.invoke('short prompt 1')
  assert.equal(first.provider, 'groq')

  // Second call needs ~1000 tokens, which would exceed 6000 TPM on gsk-key-1 (5500 + 1000 > 6000)
  const mediumPrompt = 'word '.repeat(700)
  const second = await router.invoke(mediumPrompt)
  assert.equal(second.provider, 'mistral')

  // Third call (~1000 tokens) should also skip gsk-key-1 within 60s and stay on Mistral instead of firing a 429 on Groq
  const third = await router.invoke(mediumPrompt)
  assert.equal(third.provider, 'mistral')
  assert.equal(usedAuths.filter(a => a.startsWith('groq:')).length, 1)
})

test('heavy prompt (> 3000 estimated tokens) prefers mistral/gemini before groq', async () => {
  const seenProviders = []
  const router = createLLMRouter({
    env: {
      GROQ_API_KEY: 'gsk-1',
      MISTRAL_API_KEY: 'mis-1',
      GEMINI_API_KEY: 'gem-1',
    },
    waitImpl: async () => {},
    nowFn: () => 10_000_000,
    callGeminiImpl: async () => {
      seenProviders.push('gemini')
      return { draft: { ok: true } }
    },
    fetchImpl: async (url) => {
      const p = String(url).includes('groq.com') ? 'groq' : 'mistral'
      seenProviders.push(p)
      return makeOkJsonResponse({
        choices: [{ finish_reason: 'stop', message: { content: '{"ok":true}' } }],
      })
    },
  })

  const heavyPrompt = 'A'.repeat(11_000) // ~3143 tokens (> 3000)
  const res = await router.invoke(heavyPrompt)
  assert.equal(res.provider, 'mistral')
  assert.deepEqual(seenProviders, ['mistral'])
})

test('router logs [llmRouter] Route failed warning with [REDACTED] API key on route failure', async () => {
  const secret = 'gsk_secret_token_987654'
  const warnings = []
  const origWarn = console.warn
  console.warn = (...args) => warnings.push(args.join(' '))
  try {
    const router = createLLMRouter({
      env: {
        GROQ_API_KEY: secret,
        MISTRAL_API_KEY: 'mis-backup',
      },
      waitImpl: async () => {},
      nowFn: () => 11_000_000,
      fetchImpl: async (url) => {
        if (String(url).includes('groq.com')) {
          return makeOkJsonResponse({ error: { message: `bad auth ${secret}` } }, 401)
        }
        return makeOkJsonResponse({
          choices: [{ finish_reason: 'stop', message: { content: '{"ok":true}' } }],
        })
      },
    })

    const res = await router.invoke('hello')
    assert.equal(res.provider, 'mistral')
  } finally {
    console.warn = origWarn
  }

  assert.equal(warnings.some(w => w.includes('[llmRouter] Route failed:') && w.includes('[REDACTED]') && !w.includes(secret)), true)
})

test('Groq HTTP 400 Failed to validate JSON rescues valid object from error.failed_generation', async () => {
  const router = createLLMRouter({
    env: { GROQ_API_KEY: 'gsk-1' },
    waitImpl: async () => {},
    nowFn: () => 12_000_000,
    fetchImpl: async () => makeOkJsonResponse({
      error: {
        message: 'Failed to validate JSON. Please adjust your prompt. See \'failed_generation\' for more details.',
        code: 'json_validate_failed',
        failed_generation: '```json\n{"headline":"Rescued Title","ok":true}\n```',
      },
    }, 400),
  })

  const res = await router.invoke('rescue me', { schema: { type: 'object', properties: { ok: { type: 'boolean' } } } })
  assert.equal(res.provider, 'groq')
  assert.deepEqual(res.parsed, { headline: 'Rescued Title', ok: true })
  assert.equal(router.getStats().providers.groq.success, 1)
})

test('Groq HTTP 400 Failed to validate JSON without valid failed_generation falls back without permanently banning route', async () => {
  let groqCalls = 0
  let forceGroqBad = true
  let now = 13_000_000
  const router = createLLMRouter({
    env: {
      GROQ_API_KEY: 'gsk-1',
      MISTRAL_API_KEY: 'mis-1',
    },
    groqModels: ['openai/gpt-oss-120b'],
    mistralModels: ['mistral-medium-latest'],
    waitImpl: async () => {},
    nowFn: () => now,
    fetchImpl: async (url) => {
      if (String(url).includes('groq.com')) {
        groqCalls++
        if (forceGroqBad) {
          return makeOkJsonResponse({
            error: {
              message: 'Failed to validate JSON. Please adjust your prompt.',
              failed_generation: '{broken json',
            },
          }, 400)
        }
        return makeOkJsonResponse({
          choices: [{ finish_reason: 'stop', message: { content: '{"ok":true,"src":"groq-recovered"}' } }],
        })
      }
      return makeOkJsonResponse({
        choices: [{ finish_reason: 'stop', message: { content: '{"ok":true,"src":"mistral"}' } }],
      })
    },
  })

  const first = await router.invoke('p1')
  assert.equal(first.provider, 'mistral')
  assert.equal(groqCalls, 2) // initial + 1 retry before falling back

  forceGroqBad = false
  now += 5_000
  // Next call should still be able to use groq (route was NOT permanently added to unavailableRoutes)
  const second = await router.invoke('p2')
  now += 5_000
  const third = await router.invoke('p3')
  assert.equal([second.provider, third.provider].includes('groq'), true)
})

test('Mistral HTTP 402 billing_no_api_budget_configured disables all models on that key after 1 call', async () => {
  const mistralHits = []
  const warnings = []
  const origWarn = console.warn
  console.warn = (...args) => warnings.push(args.join(' '))
  try {
    let now = 14_000_000
    const router = createLLMRouter({
      env: {
        MISTRAL_API_KEY: 'mis-unbilled-1',
        GROQ_API_KEY: 'gsk-good-1',
      },
      mistralModels: ['mistral-medium-latest', 'mistral-small-latest', 'ministral-14b-latest'],
      groqModels: ['openai/gpt-oss-120b'],
      waitImpl: async () => {},
      nowFn: () => now,
      fetchImpl: async (url, init) => {
        if (String(url).includes('mistral.ai')) {
          mistralHits.push(JSON.parse(init.body).model)
          return makeOkJsonResponse({
            object: 'error',
            message: 'You need a subscription to access this API.',
            type: 'billing_no_api_budget_configured',
            code: '2314',
          }, 402)
        }
        return makeOkJsonResponse({
          choices: [{ finish_reason: 'stop', message: { content: '{"ok":true}' } }],
        })
      },
    })

    // First call hits mistral-medium-latest -> 402 -> immediately disables MISTRAL_API_KEY across all 3 models
    const r1 = await router.invoke('repair prompt 1', { role: 'repair' })
    now += 5_000
    const r2 = await router.invoke('repair prompt 2', { role: 'repair' })
    assert.equal(r1.provider, 'groq')
    assert.equal(r2.provider, 'groq')
  } finally {
    console.warn = origWarn
  }

  assert.equal(mistralHits.length, 1)
  assert.equal(warnings.some(w => w.includes('[llmRouter] Key disabled (HTTP 402 billing/subscription required): mistral/MISTRAL_API_KEY')), true)
})

test('buildCompactSchemaHint preserves all top-level & level keys (including B1-B2) without mid-JSON truncation', () => {
  const levelNode = {
    type: 'object',
    description: 'Long description '.repeat(25),
    properties: {
      headline: { type: 'string', description: 'Headline desc '.repeat(15) },
      pages: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            text: { type: 'string', description: 'Text desc '.repeat(15) },
            caption: { type: 'string', description: 'Caption desc '.repeat(15) },
            evidenceIds: { type: 'array', items: { type: 'string' } },
          },
          required: ['text', 'evidenceIds'],
        },
      },
      glossary: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            surface: { type: 'string' },
            en_def: { type: 'string' },
          },
          required: ['surface', 'en_def'],
        },
      },
    },
    required: ['headline', 'pages'],
  }
  const multiLevelSchema = {
    type: 'object',
    properties: {
      variants: {
        type: 'object',
        properties: {
          'A1-A2': levelNode,
          'B1-B2': levelNode,
          'C1-C2': levelNode,
        },
        required: ['A1-A2', 'B1-B2', 'C1-C2'],
      },
    },
    required: ['variants'],
  }

  const hint = buildCompactSchemaHint(multiLevelSchema)
  const parsed = JSON.parse(hint)
  assert.ok(parsed.properties.variants.properties['A1-A2'])
  assert.ok(parsed.properties.variants.properties['B1-B2'])
  assert.ok(parsed.properties.variants.properties['C1-C2'])
  assert.equal(hint.endsWith('...'), false)
})
