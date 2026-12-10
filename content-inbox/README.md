# SAGA `content-inbox/` — Automated V3 Batch Ingestion

Drop batch JSON files (`*.json`) into `content-inbox/` and run the GitHub Actions workflow **`Ingest Content Inbox`** (or `node scripts/ingest-content-inbox.mjs` locally).

## Accepted JSON Shapes
- `{ "articles": [ ... ] }` (or an array `[ ... ]`)
- Each story must satisfy the **V3 Content–UI Contract**:
  - `editorialProfile: "lore-cards-v3"`, `readerLayoutVersion: 4` (or hydrated via Wikipedia draft `{ wikipediaTitle, topic, variants }`)
  - `levelVariants`: `"A1-A2"`, `"B1-B2"`, `"C1-C2"`
  - `4–8` pages per level (recommended `5–6`)
  - `headline`: `<= 44` graphemes (no `[Topic]: ...` colon pattern)
  - `caption`: complete phrase, `<= 64` graphemes
  - `text`: hard bounds `205–285` chars/page (**recommended target: `240–265` chars/page** across all 3 levels)
  - `glossary`: 100% C1+/OOV coverage with A1–B1 English definitions
  - `image`: verified Wikimedia Commons `200 OK` URL with `imageWidth` / `imageHeight` + attribution

## Outcomes
- **All stories PASS 8/8 gates:** ingested into `public/wiki-reader/`, stale `catalog-index-*.json` cleaned, `lore-verify.mjs` verified, batch moved to `content-inbox/processed/`, and CI opens a **Draft PR** for review.
- **Any story FAILs:** `public/wiki-reader/` is NOT polluted by failed stories; structured failure details are written to `content-inbox/reports/<batch>.report.json` and `.md`.
