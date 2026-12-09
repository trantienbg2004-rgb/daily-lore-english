# SAGA Reader Layout Contract (V3 / `lore-cards-v3`)

> **Status:** Audited (Locked UI — no changes made to `src/App.jsx`, `src/App.css`, or `src/styles/page-frame.css`).  
> **Source of Truth:** `scripts/lib/storyContract.mjs`, `scripts/publish_wiki_batch.mjs`, `src/lib/feedQueue.js`, `src/styles/page-frame.css`, `src/App.css`.

---

## 1. Content & Media Bounds (from Source Code)

| Field / Rule | Bound | Source |
| --- | --- | --- |
| CEFR Levels | `A1-A2`, `B1-B2`, `C1-C2` (3 independent variants) | `storyContract.mjs:CONTRACT_LEVELS` |
| Pages per article | `4..8` pages (equal count across all 3 levels) | `storyContract.mjs:CONTRACT_MIN_PAGES/MAX_PAGES`, `feedQueue.js:readableStory` |
| Photo-to-page ratio (`isV4`) | **1:1** (`every` page in `pages` and `levelVariants[*].pages` has `image`) | `feedQueue.js:16-19` |
| Page body length | `215..285` chars (`lastMin: 205`, target `230..258` chars, `20..75` words, `>= 28` words in editorial gate, total `>= 100` words) | `storyContract.mjs:CONTRACT_PAGE_CHAR_BOUNDS`, `publish_wiki_batch.mjs:PAGE_MIN_WORDS` |
| Headline | `5..11` words AND `<= 44` chars, Title Case, no textbook `[Topic]: [A, B, C]` colon list | `storyContract.mjs:HEADLINE_MAX_CHARS`, `publish_wiki_batch.mjs:HEADLINE_WORD_BOUNDS` |
| Caption | `3..10` words (target `5..8`) AND `<= 44` chars, no trailing `...` or dangling preposition | `storyContract.mjs:CAPTION_MAX_CHARS`, `publish_wiki_batch.mjs:CAPTION_LIMITS` |
| Photo dimensions & aspect | `width >= 640px`, `height >= 350px`, `aspectRatio 0.65..2.0` | `storyContract.mjs:CONTRACT_PHOTO_BOUNDS` |
| Photo provenance | `https://`, approved origin (`wikimedia-commons`, `wikipedia-embedded`, `openverse`), license + credit + `sourceImageUrl` | `storyContract.mjs:isApprovedPhotoOrigin` |

---

## 2. CSS & Frame Metrics (`src/styles/page-frame.css`, `src/App.css`)

- **Measure & Grid:** `--pc-measure: 17em`, `--pc-L: 17.5lu`, `--pc-fmin: 16px`, `--pc-fmax: 23px`, `--pc-side: 32px`.
- **Uniform Typography:** Single font size `--pc-f` and `--pc-lu` per frame across all pages and all 3 CEFR levels (no per-page font shrink).
- **Layout:** Centered photo above caption (`figure.photo-figure` + `.lore-photo-caption`), body text below, `.page-control` pager pinned above `.bottom-nav`.

---

## 3. Verified Viewports & PASS/FAIL Criteria

**Automated Playwright Suite:** `tests/e2e/reader-layout-v3-audit.spec.mjs` (6/6 PASS for `>= 360px` + `320×568` audit logging).

| Viewport | Scope Tested | Result | Notes |
| --- | --- | --- | --- |
| `360×640` | Real V3 `Missile` (all 21 pages, A/B/C) + V3 285-char boundary fixture | **PASS** | `docOverflowX <= 1`, `frameScrollY <= 2`, `lastLineBottom <= pagerTop + 2`, `aspectDelta <= 0.08` |
| `390×844` | Real V3 `Missile` (all 21 pages, A/B/C) + V3 boundary fixture + Lookup/Save | **PASS** | All layout invariants + Lookup/Save meaning verified |
| `430×932` | Real V3 `Missile` (all 21 pages, A/B/C) | **PASS** | Zero overflow, zero overlap |
| `1280×800` | Real V3 `Missile` (all 21 pages, A/B/C) | **PASS** | Zero overflow, zero overlap |
| `320×568` | Real V3 `Missile` (all 21 pages, A/B/C) | **PARTIAL / BLOCKER FOUND** | `A1-A2` (all 7 pages) & `B1-B2` (all 7 pages) fit (`delta <= -0.5px`); **`C1-C2` p1, p3, p4 overflow `.reading-card` by `+22.1px`**, clipping 1 line under the bottom gradient fade (`READER_LAYOUT_BUG` + `VALIDATION_GAP` on `320×568` 568px-tall screens when body approaches 250–285 chars with 2-line headline). |

---

## 4. Untested / Open Cases & Recommendations Before Scaling

1. **`320×568` Overflow (`C1-C2` p1, p3, p4):** Requires Product Owner decision: either keep `360×640` as minimum supported viewport for `215–285`-char V3 cards, or tighten `320×568` Page-1/card character ceiling (e.g. `<= 230` chars) / adjust locked `.photo-figure` height on `<= 580px` tall screens with PO approval.
2. **Real Mobile Devices:** Chromium viewport emulation does not replace physical iOS Safari (`iPhone SE`, `iPhone 14/15`) and Android Chrome testing for `dvh` / keyboard / safe-area insets.
3. **Human Quality Lock:** Reader quality is **not** locked until Product Owner inspects 3–5 real V3 sample articles on a real phone.
