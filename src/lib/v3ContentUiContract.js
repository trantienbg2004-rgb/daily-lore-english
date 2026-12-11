/**
 * SAGA V3 Content-UI Contract — Single Source of Truth (v3.1.0)
 *
 * Immutable design law (Section E1 / E1.3):
 * - Typography (font-size, line-height) and media-stage budget scale ONLY with
 *   viewport/container dimensions, zoom, and safe-area insets.
 * - They NEVER vary by CEFR Level (A1-A2 / B1-B2 / C1-C2), page index, or
 *   story character/word count. Within the same viewport, computed font-size
 *   and line-height across A/B/C and across pages MUST have delta = 0px.
 * - Content length balance across A/B/C is governed strictly by the per-level
 *   character/grapheme and companion word budgets below, NOT by CSS font hacks.
 */

export const V3_CONTENT_UI_CONTRACT_VERSION = '3.1.0'

export const V3_LEVELS = Object.freeze(['A1-A2', 'B1-B2', 'C1-C2'])

export const V3_PAGE_COUNT_BOUNDS = Object.freeze({
  min: 4,
  recommendedMin: 5,
  recommendedMax: 6,
  max: 8,
})

export const V3_HEADLINE_BOUNDS = Object.freeze({
  minChars: 8,
  maxChars: 44,
})

export const V3_CAPTION_BOUNDS = Object.freeze({
  minChars: 6,
  maxChars: 64,
})

/**
 * Per-level visible character (grapheme) & companion word budgets.
 * Primary layout driver: visible grapheme length (205..285 legacy ceiling,
 * unified 205..235 target across A/B/C so difficulty comes from vocabulary/style, not length).
 */
export const V3_LEVEL_BUDGETS = Object.freeze({
  'A1-A2': Object.freeze({
    page1: Object.freeze({ minChars: 205, targetMinChars: 205, targetMaxChars: 235, maxChars: 285, minWords: 30, maxWords: 58 }),
    continuation: Object.freeze({ minChars: 205, targetMinChars: 205, targetMaxChars: 235, maxChars: 285, minWords: 30, maxWords: 58 }),
  }),
  'B1-B2': Object.freeze({
    page1: Object.freeze({ minChars: 205, targetMinChars: 205, targetMaxChars: 235, maxChars: 285, minWords: 28, maxWords: 54 }),
    continuation: Object.freeze({ minChars: 205, targetMinChars: 205, targetMaxChars: 235, maxChars: 285, minWords: 28, maxWords: 54 }),
  }),
  'C1-C2': Object.freeze({
    page1: Object.freeze({ minChars: 205, targetMinChars: 205, targetMaxChars: 235, maxChars: 285, minWords: 24, maxWords: 50 }),
    continuation: Object.freeze({ minChars: 205, targetMinChars: 205, targetMaxChars: 235, maxChars: 285, minWords: 24, maxWords: 50 }),
  }),
})

export const V3_NEW_BATCH_PARITY = Object.freeze({
  maxChars: 245,
  maxLevelDiffChars: 20,
})

/**
 * Viewport-only typography & media-stage ceilings/floors.
 * Enforced in src/styles/reader-responsive.css and verified by E2.2 E2E invariance gates.
 */
/**
 * Editorial portrait-grid design tokens. The card height is based on the
 * app-height minus navigation, topbar, pager and safe area. Each page uses
 * identical viewport-driven typography; content length/CEFR never changes it.
 * CSS implementation: src/styles/reader-responsive.css (portrait rule).
 */
export const V3_VIEWPORT_TYPOGRAPHY = Object.freeze({
  portraitGrid: Object.freeze({
    cardHeightCss: 'min(var(--saga-stage-h), 152vw, 760px)',
    mediaSlotHeightCss: 'calc((var(--saga-card-h) - 24px) * 0.34)',
    rows: Object.freeze([14, 34, 5, 47]),
    rowGapCss: 'clamp(4px, 0.9vh, 8px)',
    bodySizeCss: 'clamp(13.5px, min(4.85vw, calc(var(--saga-card-h) * 0.0375)), 21.5px)',
    titleSizeCss: 'clamp(15.5px, min(5.9vw, calc(var(--saga-card-h) * 0.044)), 26px)',
    bodyLineHeights: Object.freeze({ ultraShort: 1.36, short: 1.44, standard: 1.54 }),
  }),
  phoneSmall: Object.freeze({
    query: '(max-width: 359px) and (orientation: portrait)',
    bodyMinPx: 13.5,
    bodyMaxPx: 17.5,
    bodyLineHeight: 1.54,
    titleMinPx: 15.5,
    titleMaxPx: 21.2,
    titleLineHeight: 1.18,
    captionPx: 10,
    captionLineHeight: 1.2,
    mediaHeightCss: 'calc((var(--saga-card-h) - 24px) * 0.34)',
  }),
  phoneStandard: Object.freeze({
    query: '(min-width: 360px) and (max-width: 767px) and (orientation: portrait)',
    bodyMinPx: 13.5,
    bodyMaxPx: 21.5,
    bodyLineHeight: 1.54,
    titleMinPx: 15.5,
    titleMaxPx: 26,
    titleLineHeight: 1.18,
    captionPx: 13,
    captionLineHeight: 1.2,
    mediaHeightCss: 'calc((var(--saga-card-h) - 24px) * 0.34)',
  }),
  tabletPortrait: Object.freeze({
    query: '(min-width: 768px) and (max-width: 959px) and (orientation: portrait)',
    bodyMinPx: 13.5,
    bodyMaxPx: 21.5,
    bodyLineHeight: 1.54,
    titleMinPx: 15.5,
    titleMaxPx: 26,
    titleLineHeight: 1.18,
    captionPx: 13,
    captionLineHeight: 1.2,
    proseMaxCh: 45,
    mediaHeightCss: 'calc((var(--saga-card-h) - 24px) * 0.34)',
  }),
  compactLandscape: Object.freeze({
    query: '(min-width: 600px) and (max-height: 520px)',
    bodyMinPx: 15,
    bodyMaxPx: 16.5,
    bodyLineHeight: 1.48,
    titleMinPx: 17,
    titleMaxPx: 20,
    titleLineHeight: 1.22,
    captionPx: 12.5,
    captionLineHeight: 1.3,
    proseMaxCh: 58,
  }),
  desktop: Object.freeze({
    query: '(min-width: 960px) and (min-height: 521px)',
    bodyMinPx: 17.5,
    bodyMaxPx: 19,
    bodyLineHeight: 1.6,
    titleMinPx: 24,
    titleMaxPx: 28,
    titleLineHeight: 1.22,
    captionPx: 13.5,
    captionLineHeight: 1.36,
    proseMaxCh: 60,
    mediaHeightCss: 'clamp(300px, 50vh, 420px)',
  }),
  invariants: Object.freeze({
    maxLevelStyleDeltaPx: 0.01,
    phoneBodyFloorPx: 13.5,
    phoneLineHeightFloor: 1.36,
    desktopBodyCeilingPx: 19,
    desktopTitleCeilingPx: 28,
    desktopCaptionCeilingPx: 14,
    desktopProseMeasureMinCh: 55,
    desktopProseMeasureMaxCh: 65,
  }),
})

export function countVisibleGraphemes(value) {
  const s = String(value || '').trim()
  if (!s) return 0
  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    const seg = new Intl.Segmenter('en', { granularity: 'grapheme' })
    let count = 0
    for (const _ of seg.segment(s)) count++
    return count
  }
  return Array.from(s).length
}

export function countContractWords(value) {
  return String(value || '').trim().split(/\s+/).filter(Boolean).length
}

/**
 * Evaluates a single V3 story's editorial length & structural compliance against
 * V3_CONTENT_UI_CONTRACT (independent of photo provenance/CEFR gates).
 */
export function evaluateV3ContentUiContract(story) {
  const errors = []
  if (!story || typeof story !== 'object') {
    return { ok: false, version: V3_CONTENT_UI_CONTRACT_VERSION, errors: ['missing-story'] }
  }
  for (const level of V3_LEVELS) {
    const variant = story.levelVariants?.[level]
    const pages = variant?.pages
    if (!variant || !Array.isArray(pages)) {
      errors.push(`${level}:missing-variant`)
      continue
    }
    const hLen = countVisibleGraphemes(variant.headline)
    if (hLen < V3_HEADLINE_BOUNDS.minChars || hLen > V3_HEADLINE_BOUNDS.maxChars) {
      errors.push(`${level}:headline-chars(${hLen} not in ${V3_HEADLINE_BOUNDS.minChars}..${V3_HEADLINE_BOUNDS.maxChars})`)
    }
    if (pages.length < V3_PAGE_COUNT_BOUNDS.min || pages.length > V3_PAGE_COUNT_BOUNDS.max) {
      errors.push(`${level}:page-count(${pages.length} not in ${V3_PAGE_COUNT_BOUNDS.min}..${V3_PAGE_COUNT_BOUNDS.max})`)
    }
    const levelBudget = V3_LEVEL_BUDGETS[level]
    pages.forEach((page, idx) => {
      const slot = idx === 0 ? levelBudget.page1 : levelBudget.continuation
      const cLen = countVisibleGraphemes(page?.text)
      const wLen = countContractWords(page?.text)
      if (cLen < slot.minChars || cLen > slot.maxChars) {
        errors.push(`${level}:page-${idx + 1}:chars(${cLen} not in ${slot.minChars}..${slot.maxChars})`)
      }
      if (wLen < slot.minWords || wLen > slot.maxWords) {
        errors.push(`${level}:page-${idx + 1}:words(${wLen} not in ${slot.minWords}..${slot.maxWords})`)
      }
      if (page?.image) {
        const capLen = countVisibleGraphemes(page?.caption)
        if (capLen < V3_CAPTION_BOUNDS.minChars || capLen > V3_CAPTION_BOUNDS.maxChars) {
          errors.push(`${level}:page-${idx + 1}:caption-chars(${capLen} not in ${V3_CAPTION_BOUNDS.minChars}..${V3_CAPTION_BOUNDS.maxChars})`)
        }
      }
    })
  }
  return {
    ok: errors.length === 0,
    version: V3_CONTENT_UI_CONTRACT_VERSION,
    errors,
  }
}
