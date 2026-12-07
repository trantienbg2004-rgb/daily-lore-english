/**
 * Multi-provider LLM Router for SAGA Wiki pipeline.
 * Supports Gemini, Groq, and Mistral (up to 9+ API keys) with:
 * - Per-key pacing (no global 8s stall when multiple keys are available)
 * - Round-robin load balancing across healthy providers & keys
 * - Cross-provider CEFR review routing
 * - Safe OpenAI-compatible JSON schema fallback + <think>/fence stripping
 * - Zero API key leakage in errors or stats
 */

export const GROQ_ENDPOINT = 'https://api.groq.com/openai/v1/chat/completions'
export const MISTRAL_ENDPOINT = 'https://api.mistral.ai/v1/chat/completions'

export const DEFAULT_GROQ_MODELS = Object.freeze([
  'openai/gpt-oss-120b',
  'qwen/qwen3.8-27b',
  'openai/gpt-oss-20b',
])

export const DEFAULT_MISTRAL_MODELS = Object.freeze([
  'mistral-medium-latest',
  'mistral-small-latest',
  'ministral-14b-latest',
])

export const DEFAULT_GEMINI_MODELS = Object.freeze([
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-3.6-flash',
  'gemini-3.8-flash',
])

export const PROVIDER_PACING_MS = Object.freeze({
  groq: 2000,
  mistral: 1500,
  gemini: 2000,
})

const MAX_WAIT_WHEN_ALL_COOLING_MS = 15_000
const TEMP_429_COOLDOWN_MS = 60_000
const UNAVAILABLE_503_COOLDOWN_MS = 120_000
const DEFAULT_TIMEOUT_MS = 60_000
const DEFAULT_MAX_TOKENS = 16_384

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

export function sanitizeSecretText(text, keys = []) {
  let out = String(text || '')
  for (const k of keys) {
    const val = typeof k === 'string' ? k : k?.key
    if (val && val.length >= 6) {
      out = out.split(val).join('[REDACTED]')
    }
  }
  return out
}

function collectProviderKeyList(env, singleNames, bulkName, explicitSingle = '', explicitList = null) {
  const raw = []
  if (Array.isArray(explicitList) && explicitList.length) {
    explicitList.forEach((entry, idx) => {
      if (typeof entry === 'string' && entry.trim()) {
        raw.push({ label: `KEY_${idx + 1}`, key: entry.trim() })
      } else if (entry && typeof entry.key === 'string' && entry.key.trim()) {
        raw.push({ label: String(entry.label || `KEY_${idx + 1}`), key: entry.key.trim() })
      }
    })
  } else {
    if (explicitSingle && String(explicitSingle).trim()) {
      raw.push({ label: singleNames[0], key: String(explicitSingle).trim() })
    }
    for (const envName of singleNames) {
      const val = String(env?.[envName] || '').trim()
      if (val) raw.push({ label: envName, key: val })
    }
    if (bulkName) {
      const bulk = String(env?.[bulkName] || '').split(/[\s,;]+/).map(s => s.trim()).filter(Boolean)
      bulk.forEach((key, idx) => raw.push({ label: `${bulkName}_${idx + 1}`, key }))
    }
  }
  const seen = new Set()
  const unique = []
  for (const item of raw) {
    if (seen.has(item.key)) continue
    seen.add(item.key)
    unique.push(item)
  }
  return unique
}

export function resolveProviderKeys(env = process.env, { geminiApiKey = '', geminiApiKeys = null } = {}) {
  const gemini = collectProviderKeyList(
    env,
    ['GEMINI_API_KEY', 'GEMINI_API_KEY_2', 'GEMINI_API_KEY_3', 'SAGA_IMAGE_TEST_API_KEY'],
    'GEMINI_API_KEYS',
    geminiApiKey,
    geminiApiKeys
  )
  const groq = collectProviderKeyList(
    env,
    ['GROQ_API_KEY', 'GROQ_API_KEY_2', 'GROQ_API_KEY_3'],
    'GROQ_API_KEYS'
  )
  const mistral = collectProviderKeyList(
    env,
    ['MISTRAL_API_KEY', 'MISTRAL_API_KEY_2', 'MISTRAL_API_KEY_3'],
    'MISTRAL_API_KEYS'
  )
  return { gemini, groq, mistral }
}

function resolveModelList(primaryEnv, fallbackEnv, defaults) {
  const primary = String(primaryEnv || '').trim()
  const fallbackRaw = String(fallbackEnv || '').trim()
  const extras = fallbackRaw
    ? (/^(?:none|off|false)$/i.test(fallbackRaw) ? [] : fallbackRaw.split(',').map(s => s.trim()).filter(Boolean))
    : [...defaults]
  const out = []
  for (const m of [primary, ...extras]) {
    if (m && !out.includes(m)) out.push(m)
  }
  return out
}

export function stripThinkAndFence(rawText) {
  let text = String(rawText || '').trim()
  // Strip reasoning blocks emitted by Qwen / reasoning models before JSON
  text = text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim()
  if (text.startsWith('```')) {
    text = text.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim()
  }
  return text
}

function parseJsonSafe(rawText) {
  const cleaned = stripThinkAndFence(rawText)
  if (!cleaned) {
    const err = new Error('Model returned empty text')
    err.kind = 'invalid_response'
    throw err
  }
  try {
    return { parsed: JSON.parse(cleaned), cleaned }
  } catch {
    const firstBrace = cleaned.indexOf('{')
    const lastBrace = cleaned.lastIndexOf('}')
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      try {
        const sliced = cleaned.slice(firstBrace, lastBrace + 1)
        return { parsed: JSON.parse(sliced), cleaned: sliced }
      } catch {}
    }
    const err = new Error('Model returned malformed JSON')
    err.kind = 'invalid_response'
    throw err
  }
}

function parseRetryAfterHeader(headerValue, nowMs = Date.now()) {
  const raw = String(headerValue || '').trim()
  if (!raw) return null
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    return Math.max(0, Math.round(Number(raw) * 1000))
  }
  const ts = Date.parse(raw)
  if (Number.isFinite(ts)) {
    return Math.max(0, ts - nowMs)
  }
  return null
}

function classifyHttpError({ status, message, retryAfterMs }) {
  const msg = String(message || '')
  if (status === 401 || status === 403 || /invalid_api_key|authentication|unauthorized|permission_denied/i.test(msg)) {
    const err = new Error(`HTTP ${status}: ${msg.slice(0, 220)}`)
    err.kind = 'auth'
    err.status = status
    return err
  }
  if (status === 429 || /rate.?limit|quota|too many requests|resource_exhausted/i.test(msg)) {
    const looksHardQuota = /quota exceeded|per.?day|daily|limit:\s*0|free.?tier.*limit|billing|insufficient_quota/i.test(msg)
    const err = new Error(`HTTP ${status || 429}: ${msg.slice(0, 220)}`)
    err.kind = looksHardQuota ? 'quota_exhausted' : 'rate_limit'
    err.status = status || 429
    err.retryAfterMs = retryAfterMs
    return err
  }
  if (status === 502 || status === 503 || status === 504 || /overloaded|unavailable|high demand|bad gateway|gateway timeout/i.test(msg)) {
    const err = new Error(`HTTP ${status || 503}: ${msg.slice(0, 220)}`)
    err.kind = 'unavailable'
    err.status = status || 503
    err.retryAfterMs = retryAfterMs
    return err
  }
  if (status === 404 || /model_not_found|not found|does not exist/i.test(msg)) {
    const err = new Error(`HTTP ${status || 404}: ${msg.slice(0, 220)}`)
    err.kind = 'not_found'
    err.status = status || 404
    return err
  }
  if (status === 400 || /invalid_request_error|invalid_argument/i.test(msg)) {
    const err = new Error(`HTTP ${status || 400}: ${msg.slice(0, 220)}`)
    err.kind = 'invalid_request'
    err.status = status || 400
    return err
  }
  const err = new Error(`HTTP ${status || 0}: ${msg.slice(0, 220)}`)
  err.kind = 'other'
  err.status = status || 0
  return err
}

export async function callOpenAICompatibleJson({
  provider,
  endpoint,
  apiKey,
  keyLabel = '',
  model,
  prompt,
  systemInstruction = '',
  schema = null,
  schemaName = 'saga_response',
  maxOutputTokens = DEFAULT_MAX_TOKENS,
  temperature = 0.3,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchImpl = fetch,
}) {
  const baseSys = systemInstruction || 'You are a precise JSON assistant. Return valid JSON only.'
  const schemaHint = schema
    ? `\nReturn ONLY a valid JSON object matching this schema:\n${JSON.stringify(schema)}`
    : ''

  const attempts = schema
    ? [
        {
          response_format: {
            type: 'json_schema',
            json_schema: { name: schemaName, strict: false, schema },
          },
          sys: baseSys,
        },
        {
          response_format: { type: 'json_object' },
          sys: `${baseSys}${schemaHint}`,
        },
      ]
    : [
        {
          response_format: { type: 'json_object' },
          sys: baseSys,
        },
      ]

  for (let i = 0; i < attempts.length; i++) {
    const attempt = attempts[i]
    let res
    try {
      res = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${apiKey}`,
        },
        signal: AbortSignal.timeout(Math.max(5_000, timeoutMs)),
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: attempt.sys },
            { role: 'user', content: prompt },
          ],
          temperature,
          max_tokens: maxOutputTokens,
          response_format: attempt.response_format,
        }),
      })
    } catch (err) {
      if (err?.name === 'TimeoutError' || err?.name === 'AbortError' || /timed out|aborted/i.test(String(err?.message || ''))) {
        const te = new Error(`${provider} request timed out on ${model}`)
        te.kind = 'timeout'
        throw te
      }
      throw err
    }

    const bodyText = await res.text()
    const retryAfterMs = parseRetryAfterHeader(res.headers?.get?.('retry-after'))
    let json = null
    try { json = JSON.parse(bodyText) } catch { json = null }

    if (!res.ok || json?.error) {
      const status = Number(res.status || json?.error?.code || 0)
      const msg = String(json?.error?.message || bodyText || '')
      const isSchemaDowngrade = status === 400
        && i < attempts.length - 1
        && /response_format|json_schema|schema|reasoning_effort|unsupported/i.test(msg)
      if (isSchemaDowngrade) continue
      throw classifyHttpError({ status, message: msg, retryAfterMs })
    }

    const choice = json?.choices?.[0]
    const finishReason = String(choice?.finish_reason || 'stop')
    const rawContent = choice?.message?.content || ''
    if (!rawContent || finishReason === 'length') {
      try {
        const { parsed, cleaned } = parseJsonSafe(rawContent)
        return { parsed, rawText: cleaned, provider, model, keyLabel, usage: json?.usage || null }
      } catch (parseErr) {
        parseErr.finishReason = finishReason
        throw parseErr
      }
    }

    const { parsed, cleaned } = parseJsonSafe(rawContent)
    return { parsed, rawText: cleaned, provider, model, keyLabel, usage: json?.usage || null }
  }
}

export function createLLMRouter({
  env = process.env,
  geminiApiKey = '',
  geminiApiKeys = null,
  geminiModels = null,
  groqModels = null,
  mistralModels = null,
  callGeminiImpl = null,
  fetchImpl = fetch,
  nowFn = () => Date.now(),
  waitImpl = sleep,
  fallbackDelayMs = 2000,
  requestTimeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const keysByProvider = resolveProviderKeys(env, { geminiApiKey, geminiApiKeys })
  const allKeyObjects = [
    ...keysByProvider.gemini,
    ...keysByProvider.groq,
    ...keysByProvider.mistral,
  ]
  const modelsByProvider = {
    groq: Array.isArray(groqModels) && groqModels.length
      ? groqModels
      : resolveModelList(env?.GROQ_MODEL, env?.GROQ_FALLBACK_MODELS, DEFAULT_GROQ_MODELS),
    mistral: Array.isArray(mistralModels) && mistralModels.length
      ? mistralModels
      : resolveModelList(env?.MISTRAL_MODEL, env?.MISTRAL_FALLBACK_MODELS, DEFAULT_MISTRAL_MODELS),
    gemini: Array.isArray(geminiModels) && geminiModels.length
      ? geminiModels
      : resolveModelList(env?.GEMINI_MODEL, env?.GEMINI_FALLBACK_MODELS, DEFAULT_GEMINI_MODELS),
  }

  const activeProviders = ['groq', 'mistral', 'gemini'].filter(p => keysByProvider[p].length > 0 && modelsByProvider[p].length > 0)
  const totalKeys = activeProviders.reduce((sum, p) => sum + keysByProvider[p].length, 0)

  const keyLastUsedAt = new Map()
  const unavailableRoutes = new Set() // `${provider}::${model}::${keyLabel}`
  const permanentlyDeadKeys = new Set() // `${provider}::${keyLabel}`
  const permanentlyDeadModels = new Set() // `${provider}::${model}`
  const routeCooldownUntil = new Map() // `${provider}::${model}::${keyLabel}` -> ts
  const keyCursorByProvider = { groq: 0, mistral: 0, gemini: 0 }
  let providerCursor = 0

  const stats = {
    gemini: { calls: 0, success: 0, errors: 0, rateLimit429: 0 },
    groq: { calls: 0, success: 0, errors: 0, rateLimit429: 0 },
    mistral: { calls: 0, success: 0, errors: 0, rateLimit429: 0 },
  }

  const routeId = (p, m, k) => `${p}::${m}::${k}`
  const keyId = (p, k) => `${p}::${k}`
  const modelId = (p, m) => `${p}::${m}`

  function getKeyWaitMs(provider, keyLabel, nowMs) {
    const last = keyLastUsedAt.get(keyId(provider, keyLabel))
    if (!last) return 0
    const minSpacing = totalKeys <= 1
      ? Math.max(PROVIDER_PACING_MS[provider] || 2000, Number(fallbackDelayMs) || 0)
      : (PROVIDER_PACING_MS[provider] || 1500)
    return Math.max(0, last + minSpacing - nowMs)
  }

  function buildCandidateRoutes({ role = 'generate', excludeProvider = null, excludeModel = null, modelChainOverride = null } = {}) {
    const nowMs = nowFn()
    let providerOrder = [...activeProviders]
    if (!providerOrder.length) return []

    if (role === 'cefr_review' && excludeProvider) {
      const others = providerOrder.filter(p => p !== excludeProvider)
      const same = providerOrder.filter(p => p === excludeProvider)
      providerOrder = [...others, ...same]
    } else {
      const start = providerCursor % providerOrder.length
      providerOrder = [...providerOrder.slice(start), ...providerOrder.slice(0, start)]
      providerCursor = (providerCursor + 1) % activeProviders.length
    }

    const readyZeroWait = []
    const readyNeedPacing = []
    const coolingDown = []

    for (const provider of providerOrder) {
      const keys = keysByProvider[provider]
      const models = (provider === 'gemini' && Array.isArray(modelChainOverride) && modelChainOverride.length)
        ? modelChainOverride
        : modelsByProvider[provider]

      const kStart = keyCursorByProvider[provider] % keys.length
      const rotatedKeys = [...keys.slice(kStart), ...keys.slice(0, kStart)]

      for (const model of models) {
        if (permanentlyDeadModels.has(modelId(provider, model))) continue
        if (role === 'cefr_review' && excludeProvider === provider && excludeModel && model === excludeModel) continue

        for (const kObj of rotatedKeys) {
          if (permanentlyDeadKeys.has(keyId(provider, kObj.label))) continue
          const rId = routeId(provider, model, kObj.label)
          if (unavailableRoutes.has(rId)) continue

          const cooldownUntil = routeCooldownUntil.get(rId) || 0
          if (cooldownUntil > nowMs) {
            coolingDown.push({ provider, model, keyObj: kObj, waitMs: cooldownUntil - nowMs, isCooldown: true })
            continue
          }

          const pacingWait = getKeyWaitMs(provider, kObj.label, nowMs)
          const entry = { provider, model, keyObj: kObj, waitMs: pacingWait, isCooldown: false }
          if (pacingWait === 0) readyZeroWait.push(entry)
          else readyNeedPacing.push(entry)
        }
      }
    }

    readyNeedPacing.sort((a, b) => a.waitMs - b.waitMs)
    coolingDown.sort((a, b) => a.waitMs - b.waitMs)
    return [...readyZeroWait, ...readyNeedPacing, ...coolingDown]
  }

  async function invokeSingleRoute(route, prompt, { schema, schemaName, systemInstruction, maxOutputTokens, timeoutMs, extraParts }) {
    const { provider, model, keyObj } = route
    keyLastUsedAt.set(keyId(provider, keyObj.label), nowFn())
    const keyIdx = keysByProvider[provider].findIndex(k => k.label === keyObj.label)
    if (keyIdx !== -1) keyCursorByProvider[provider] = (keyIdx + 1) % keysByProvider[provider].length

    stats[provider].calls++

    if (provider === 'gemini') {
      if (typeof callGeminiImpl !== 'function') {
        throw new Error('Gemini route selected but callGeminiImpl was not provided')
      }
      const res = await callGeminiImpl(prompt, {
        apiKey: keyObj.key,
        model,
        fetchImpl,
        timeoutMs,
        schema,
        maxOutputTokens,
        extraParts,
      })
      return {
        parsed: res.draft,
        rawText: JSON.stringify(res.draft || {}),
        provider: 'gemini',
        model,
        keyLabel: keyObj.label,
        usage: res.usage || null,
      }
    }

    const endpoint = provider === 'groq' ? GROQ_ENDPOINT : MISTRAL_ENDPOINT
    return callOpenAICompatibleJson({
      provider,
      endpoint,
      apiKey: keyObj.key,
      keyLabel: keyObj.label,
      model,
      prompt,
      systemInstruction,
      schema,
      schemaName,
      maxOutputTokens,
      timeoutMs,
      fetchImpl,
    })
  }

  async function invoke(prompt, {
    role = 'generate',
    schema = null,
    schemaName = 'saga_response',
    systemInstruction = '',
    maxOutputTokens = DEFAULT_MAX_TOKENS,
    timeoutMs = requestTimeoutMs,
    deadlineMs = Infinity,
    excludeProvider = null,
    excludeModel = null,
    modelChainOverride = null,
    extraParts = [],
  } = {}) {
    if (!activeProviders.length) {
      throw new Error('No LLM API keys configured for any provider (Gemini, Groq, or Mistral).')
    }

    const routes = buildCandidateRoutes({ role, excludeProvider, excludeModel, modelChainOverride })
    if (!routes.length) {
      const err = new Error('All configured LLM provider routes are exhausted or unavailable.')
      err.noUsableRoute = true
      throw err
    }

    let lastErr = null
    const tempCooldownKeysInCall = new Set()
    for (const route of routes) {
      if (tempCooldownKeysInCall.has(keyId(route.provider, route.keyObj.label))) {
        continue
      }
      const remBudget = deadlineMs - nowFn()
      if (Number.isFinite(deadlineMs) && remBudget < 10_000) {
        const bErr = new Error(`Runtime budget exhausted (${Math.max(0, Math.round(remBudget / 1000))}s remaining)`)
        bErr.kind = 'budget_exhausted'
        bErr.isBudget = true
        throw bErr
      }

      if (route.waitMs > 0) {
        if (route.isCooldown && route.waitMs > MAX_WAIT_WHEN_ALL_COOLING_MS) {
          continue
        }
        const boundedWait = Math.min(route.waitMs, MAX_WAIT_WHEN_ALL_COOLING_MS)
        if (Number.isFinite(deadlineMs) && remBudget - boundedWait < 10_000) {
          continue
        }
        await waitImpl(boundedWait)
      }

      const clampedTimeout = Number.isFinite(deadlineMs)
        ? Math.max(5_000, Math.min(timeoutMs, Math.floor((deadlineMs - nowFn()) - 2_000)))
        : timeoutMs

      let attemptTokens = maxOutputTokens
      let malformedRetried = false

      while (true) {
        try {
          const out = await invokeSingleRoute(route, prompt, {
            schema,
            schemaName,
            systemInstruction,
            maxOutputTokens: attemptTokens,
            timeoutMs: clampedTimeout,
            extraParts,
          })
          stats[route.provider].success++
          return out
        } catch (rawErr) {
          const safeMsg = sanitizeSecretText(rawErr?.message || String(rawErr), allKeyObjects)
          const err = new Error(safeMsg)
          err.kind = rawErr?.kind || (rawErr?.isQuota ? 'quota_exhausted' : rawErr?.isTemporaryRateLimit ? 'rate_limit' : rawErr?.isAuthError ? 'auth' : rawErr?.isUnavailable ? 'unavailable' : rawErr?.isTimeout ? 'timeout' : rawErr?.isModelNotFound ? 'not_found' : rawErr?.isMalformedResponse ? 'invalid_response' : 'other')
          err.status = rawErr?.status
          err.retryAfterMs = rawErr?.retryAfterMs
          err.finishReason = rawErr?.finishReason
          lastErr = err

          stats[route.provider].errors++
          const rId = routeId(route.provider, route.model, route.keyObj.label)

          if (err.kind === 'rate_limit') {
            stats[route.provider].rateLimit429++
            const cd = Math.min(MAX_WAIT_WHEN_ALL_COOLING_MS * 4, Math.max(TEMP_429_COOLDOWN_MS, Number(err.retryAfterMs) || 0))
            routeCooldownUntil.set(rId, nowFn() + cd)
            tempCooldownKeysInCall.add(keyId(route.provider, route.keyObj.label))
            break
          }
          if (err.kind === 'quota_exhausted') {
            stats[route.provider].rateLimit429++
            unavailableRoutes.add(rId)
            break
          }
          if (err.kind === 'auth') {
            if (err.status === 401) permanentlyDeadKeys.add(keyId(route.provider, route.keyObj.label))
            else unavailableRoutes.add(rId)
            break
          }
          if (err.kind === 'not_found') {
            permanentlyDeadModels.add(modelId(route.provider, route.model))
            break
          }
          if (err.kind === 'unavailable') {
            routeCooldownUntil.set(rId, nowFn() + UNAVAILABLE_503_COOLDOWN_MS)
            break
          }
          if (err.kind === 'timeout') {
            routeCooldownUntil.set(rId, nowFn() + TEMP_429_COOLDOWN_MS)
            break
          }
          if (err.kind === 'invalid_response' && !malformedRetried) {
            malformedRetried = true
            const fr = String(err.finishReason || '').toUpperCase()
            if (fr === 'LENGTH' || fr === 'MAX_TOKENS') {
              attemptTokens = Math.max(attemptTokens * 2, 24_576)
            }
            continue
          }
          unavailableRoutes.add(rId)
          break
        }
      }
    }

    throw lastErr || new Error('All LLM routes failed')
  }

  function hasUsableRoute() {
    return buildCandidateRoutes().length > 0
  }

  function getProviderSummary() {
    return {
      gemini: keysByProvider.gemini.length,
      groq: keysByProvider.groq.length,
      mistral: keysByProvider.mistral.length,
      total: totalKeys,
    }
  }

  function getStats() {
    const providerStats = {
      gemini: { ...stats.gemini },
      groq: { ...stats.groq },
      mistral: { ...stats.mistral },
    }
    const totalCalls = providerStats.gemini.calls + providerStats.groq.calls + providerStats.mistral.calls
    const totalSuccess = providerStats.gemini.success + providerStats.groq.success + providerStats.mistral.success
    return {
      providers: providerStats,
      totalCalls,
      totalSuccess,
      keyCounts: getProviderSummary(),
    }
  }

  return {
    invoke,
    hasUsableRoute,
    getProviderSummary,
    getStats,
    keysByProvider: {
      gemini: keysByProvider.gemini.map(k => ({ label: k.label })),
      groq: keysByProvider.groq.map(k => ({ label: k.label })),
      mistral: keysByProvider.mistral.map(k => ({ label: k.label })),
    },
    modelsByProvider,
  }
}
