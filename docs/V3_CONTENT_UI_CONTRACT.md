# SAGA V3 Content–UI Contract (`v3.1.0`)

Machine-readable source of truth: [`src/lib/v3ContentUiContract.js`](../src/lib/v3ContentUiContract.js).

## 1. Strict Viewport-Only Scaling Law (E1.3)

- **Typography (`font-size`, `line-height`)** for body prose, headline (`h1`), and photo caption, plus **media-stage height budgets**, scale **exclusively** with viewport/container dimensions, zoom level, and safe-area insets.
- They **NEVER** vary by CEFR Level (`A1-A2`, `B1-B2`, `C1-C2`), page number (`p1` vs `p2..N`), headline length, or story word/character count.
- Within any single viewport, `getComputedStyle()` for body, headline (when rendered), and caption (when rendered) across `A -> B -> C -> A` and across pages MUST satisfy **`delta <= 0.01px` (`0px`)**.
- No per-story CSS overrides, no `articleScale` shrinking, no `microFit` font overrides, no `.lore-headline-long` or `.article-heading-continued` font shrinking or `line-clamp` truncation, and no `.is-scrollable` fade masks obscuring glyphs.
- Whenever a page exceeds the available vertical height (e.g. `320x568` Level C, 200% zoom, long caption), the entire flow (**Title → Image → Caption → Body**) scrolls smoothly as **one unified vertical scroll container** (`.page-surface`) above the fixed Pager and Bottom Nav.

## 2. Viewport Typography & Media Ceilings / Floors

| Viewport Class | Media Query | Body `font-size` / `line-height` | Title (`h1`) `font-size` / `line-height` | Caption `font-size` / `line-height` | Media Stage Height | Prose Measure |
| --- | --- | --- | --- | --- | --- | --- |
| Small Portrait Phone | `max-width: 359px` (e.g. `320×568`) | `16px` / `1.48` (`23.68px`) | `20px` / `1.24` | `12.5px` / `1.32` | `clamp(164px, 31vh, 192px)` | `100%` |
| Standard / Large Phone | `360px–767px` (e.g. `360×800`, `390×844`, `430×932`) | `clamp(16px, 4.2vw, 17.5px)` / `1.50` | `clamp(20px, 5.1vw, 24px)` / `1.24` | `13px` / `1.34` | `clamp(184px, calc(56vh - 160px), 260px)` | `100%` |
| Portrait Tablet | `768px–959px` & `min-height: 521px` (e.g. `768×1024`) | `18px` / `1.58` | `25px` / `1.22` | `13.5px` / `1.35` | `clamp(260px, 34vh, 340px)` | `max-width: 60ch` |
| Compact Landscape | `min-width: 600px` & `max-height: 520px` (e.g. `844×390`) | `clamp(15px, 1.9vw, 16.5px)` / `1.48` | `clamp(17px, 2.2vw, 20px)` / `1.22` | `12.5px` / `1.30` | Left col `42%`, `height: 100%` | `max-width: 58ch` |
| Desktop / Laptop | `min-width: 960px` & `min-height: 521px` (e.g. `1280×800`, `1440×900`, `1920×1080`) | `clamp(17.5px, 1.35vw, 19px)` / `1.60` (ceiling `19px`) | `clamp(24px, 2.1vw, 28px)` / `1.22` (ceiling `28px`) | `13.5px` / `1.36` (ceiling `14px`) | `clamp(300px, 50vh, 420px)` | `max-width: 60ch` (`55–65ch`) |

## 3. Per-Level V3 Content Budgets (A / B / C)

| Level | Page Slot | Hard Min Chars | Recommended Target | Hard Max Chars | Companion Words | Headline Max | Caption Max | Pages |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `A1-A2` | Page 1 (title + photo) | `205` | `240–265` | `285` | `30–58` | `44` | `64` | `4–8` (rec `5–6`) |
| `A1-A2` | Pages `2..N` | `205` | `240–265` | `285` | `30–58` | `44` | `64` | `4–8` |
| `B1-B2` | Page 1 (title + photo) | `205` | `240–265` | `285` | `28–54` | `44` | `64` | `4–8` |
| `B1-B2` | Pages `2..N` | `205` | `240–265` | `285` | `28–54` | `44` | `64` | `4–8` |
| `C1-C2` | Page 1 (title + photo) | `205` | `240–265` | `285` | `24–50` | `44` | `64` | `4–8` |
| `C1-C2` | Pages `2..N` | `205` | `240–265` | `285` | `24–50` | `44` | `64` | `4–8` |

## 4. Layout State & Edge-Case Rules (E1.1)

1. **Title Integrity:** Headlines wrap freely without `-webkit-line-clamp`, `white-space: nowrap`, `overflow: hidden`, or `text-overflow: ellipsis`.
2. **Text-Only Pages:** `data-page-kind="article-text-only"` spans full width (`grid-column: 1 / -1`) centered at `55–65ch` on 2-column landscape/desktop modes.
3. **Scroll Continuity:** Portrait modes scroll `.page-surface` as a single unified column (`Title → Image → Caption → Body`); `.reading-card` never nests a second vertical scroll bar or fade mask in portrait mode. Scroll resets to `top = 0` on every page, level, or story switch.
4. **Unbreakable Tokens:** `.reading-card .article-text` and `.word-token` allow safe wrapping (`overflow-wrap: break-word`) for long compounds like `Renaissance—literally` without horizontal overflow or breaking dictionary lookup.
5. **Interactive Last Word:** Every word, including the final word after scrolling, remains physically tappable above the anchored pager/bottom-nav and opens/closes the dictionary cleanly without scroll-lock or pager drift.
