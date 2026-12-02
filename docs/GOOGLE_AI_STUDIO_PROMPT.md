# SAGA — Quy trình & Master Prompt 100x cho Google AI Studio (0 API Token)

Thay vì gọi Gemini API tốn phí/quota, bạn dùng giao diện web miễn phí của **Google AI Studio** (khuyến nghị **Gemini 2.5 Pro**, Temperature `0.35–0.4`) kết hợp với bộ đôi lệnh tự động trong repo:

- `npm run studio:prepare`: Tự động chọn **5 bài chưa xuất bản** (chia đều chủ đề từ `data/wiki_queue.json`), lọc trước **5–6 ảnh thật không phải biểu đồ** qua Pixel Diagram Detector, **gắn chặt từng ảnh (`IMG_0`..`IMG_5`) với đúng đoạn văn bản tương ứng trong bài Wikipedia gốc**, lưu cache ảnh vào `content-inbox/.studio-cache.json` và xuất sẵn file dán 1 chạm `content-inbox/prompt-ready.txt`.
- `npm run import:batch`: Kiểm duyệt CEFR (`A1-A2`, `B1-B2`, `C1-C2`), mật độ chữ (`60–140` từ/trang), gắn lại đúng bộ ảnh thật theo thứ tự 1:1 từ `.studio-cache.json`, đánh dấu `published` trong `data/wiki_queue.json` để không bao giờ trùng, build lại shard/manifest và chạy `lore-verify`.

---

## Tại sao bộ đôi `studio:prepare` + Master Prompt này cho chất lượng vượt trội?

1. **Khớp 3 chiều (Bài gốc ↔ Văn viết lại ↔ Ảnh từng trang):**
   - Mỗi trang `P` (`1..N`) trong prompt được cấp **cùng lúc**: (a) `[ARTICLE OVERVIEW]` tóm tắt mạch bài gốc, (b) mô tả đầy đủ của bức ảnh `IMG_{P-1}` (không bị cắt cụt giữa câu), và (c) **`[PAGE P SOURCE FACTS]`** trích đúng từ mục Wikipedia chứa bức ảnh đó.
   - Kết quả: AI không bao giờ phải bịa thông tin cho ảnh ở trang 3–6, và mỗi bức ảnh nhìn như được chụp riêng cho đúng đoạn chữ bên dưới.
2. **Văn phong tạp chí liền mạch (không bị rời rạc):**
   - Khóa cấu trúc kể chuyện từ mở bài (hook) → cao trào/bước ngoặt → di sản hiện đại, cấm tuyệt đối các câu máy móc kiểu `"In this photo we see..."`.
3. **3 cấp độ CEFR viết lại độc lập hoàn toàn + Glossary 0ms:**
   - `A1-A2` (8–12 từ/câu), `B1-B2` (13–17 từ/câu), `C1-C2` (18–24 từ/câu), mật độ **72–90 từ/trang** lấp kín đẹp khung điện thoại không dư khoảng trắng.
   - Kèm `glossary` chuẩn schema Tier-1 của SAGA (`surface`, `lemma`, `pos`, `en_def`, `cefr`) để người đọc chạm từ là hiện nghĩa tức thì 0ms.

---

## Quy trình 3 bước mỗi mẻ (5 bài/lần, ~100 lần = 500 bài hợp lệ, 0 đồng)

### Bước 1: Tạo prompt đã khóa sẵn ảnh thật & từng mục bài gốc
```bash
npm run studio:prepare
# Hoặc tạo mới sạch cache: npm run studio:prepare -- --fresh --count=5
# Hoặc lọc riêng 1 chủ đề: npm run studio:prepare -- --topic="Health" --count=5
```
File hoàn chỉnh nằm tại `content-inbox/prompt-ready.txt`.

### Bước 2: Dán vào Google AI Studio & lưu JSON
1. Mở [Google AI Studio](https://aistudio.google.com/), chọn **Gemini 2.5 Pro** (Temperature `0.4`).
2. Copy toàn bộ `content-inbox/prompt-ready.txt` → dán vào → bấm **Run**.
3. Copy mảng JSON kết quả lưu thành `content-inbox/batch-10.json`.

### Bước 3: Kiểm duyệt & nhập vào SAGA
```bash
npm run import:batch -- --file=content-inbox/batch-10.json --dry-run
npm run import:batch -- --file=content-inbox/batch-10.json
```

---

## Master Prompt cuối cùng (được `studio:prepare` tự động điền bài nguồn + ảnh + từng mục gốc)

```text
You are the Chief Magazine Editor of SAGA — a flagship English reading app admired for The Economist's analytical clarity, National Geographic's visual storytelling, and Cambridge-grade CEFR precision.
Write 5 publication-ready, source-faithful articles in STRICT JSON format using ONLY the Wikipedia Overview and Page-Bound Source Facts provided below.

NON-NEGOTIABLE EDITORIAL & TECHNICAL CONTRACT (AUTOMATED CI GATE — ZERO EXCEPTIONS):

1. STRICT OUTPUT FORMAT:
   - Return ONLY a valid JSON array of 5 objects.
   - NO introductory text, NO commentary, NO markdown notes outside the JSON array.
   - Exact schema for every object:
     {
       "wikipediaTitle": "<EXACT wikipediaTitle provided below>",
       "topic": "<EXACT topic provided below>",
       "variants": {
         "A1-A2": {
           "headline": "<5-10 words, <= 65 chars, engaging editorial title>",
           "pages": [ { "text": "..." } ],
           "glossary": [ { "surface": "<exact word/phrase in this level's text>", "lemma": "<base form>", "pos": "noun|verb|adj|adv|phrase", "en_def": "<simple Cambridge-style English definition, <= 14 words>", "cefr": "A1|A2|B1|B2|C1|C2" } ]
         },
         "B1-B2": { "headline": "...", "pages": [ { "text": "..." } ], "glossary": [ ... ] },
         "C1-C2": { "headline": "...", "pages": [ { "text": "..." } ], "glossary": [ ... ] }
       }
     }

2. 1:1 PHOTO-TO-PAGE & SOURCE-SECTION LOCK (CRITICAL FOR VISUAL-TEXT HARMONY):
   - Each article specifies an exact "pageCount" (5 or 6). ALL THREE levels ("A1-A2", "B1-B2", "C1-C2") MUST contain EXACTLY "pageCount" pages.
   - NEVER output image URLs (verified real photographs are attached automatically in exact 1:1 order).
   - EVERY page P (Page 1 -> IMG_0, Page 2 -> IMG_1, ..., Page N -> IMG_{N-1}) is paired with BOTH its real photograph description AND its exact [PAGE P SOURCE FACTS] from the original Wikipedia article.
   - On Page P, you MUST directly illuminate the specific person, place, event, object, or theme shown in IMG_{P-1} using facts strictly grounded in [ARTICLE OVERVIEW] + [PAGE P SOURCE FACTS].
   - NEVER write robotic meta-phrases like "In this photo we see..." or "The image above shows...". Instead, weave the visual subject naturally into vivid journalism so the photo feels shot specifically for that page.
   - ZERO HALLUCINATION: Use ONLY dates, numbers, names, and claims present in the provided source notes. Never invent statistics, quotes, or modern updates not in the text.

3. COHESIVE MAGAZINE NARRATIVE ARC (FAITHFUL TO THE ORIGINAL ARTICLE):
   - Do NOT write disconnected trivia cards. Craft one seamless, compelling magazine feature that faithfully reflects the true core story of the original Wikipedia article:
     * Page 1: Hook the reader, establish what the subject is and why it matters globally (grounded in Overview + IMG_0).
     * Pages 2 to N-1: Escalate smoothly through origins, key turning points, mechanisms, or real-world tensions — each page anchored to its paired photo and source section with natural transitions from the previous page.
     * Final Page: Bring the story full circle to its enduring legacy or modern impact (anchored to the final photo and source section).

4. TRUE INDEPENDENT CEFR REWRITING (ALL 3 LEVELS MUST SOUND GENUINELY DIFFERENT):
   - Do NOT lightly swap synonyms. Rewrite every page from scratch for each reader tier while preserving the SAME verified facts and SAME photo alignment on Page P:
     * A1-A2 (Beginner — Warm, Concrete, Effortless): High-frequency everyday vocabulary, active voice, concrete actions, short crisp sentences (8-12 words/sentence, FKGL ~3.8-6.0). Explain any unavoidable proper noun or concept simply in context.
     * B1-B2 (Intermediate — Sharp Magazine Journalism): Clear cause-and-effect explanations, natural connectors ("however", "as a result", "meanwhile"), balanced clauses (13-17 words/sentence, FKGL ~7.5-10.5).
     * C1-C2 (Advanced — Prestige Analytical Prose): Rich, incisive Economist-grade writing, precise high-register lexis, nuanced caveats, subordinate & participial structures (18-24 words/sentence, FKGL ~12.0-16.5).
   - Headlines: Craft 3 distinct, compelling editorial headlines (5-10 words, <= 65 chars) calibrated to each level's vocabulary — NEVER copy the raw 1-2 word Wikipedia title verbatim.

5. EXACT MOBILE SCREEN-FILL DENSITY (ZERO EMPTY WHITESPACE, ZERO OVERFLOW):
   - EVERY SINGLE PAGE in A1-A2, B1-B2, and C1-C2 MUST be 72 to 90 words (hard CI gate: 60-140 words/page; 72-90 words fills SAGA's mobile reading frame cleanly from photo to footer).
   - Write 3 to 5 complete sentences per page ending cleanly with ".", "!", or "?". No bullet points, no headings inside page text, no ellipses cutoffs.
   - Include 4 to 6 high-value contextual "glossary" entries per level (exact substrings appearing in that level's pages, using the schema {"surface","lemma","pos","en_def","cefr"} so SAGA's 0ms instant tap-dictionary works immediately).

6. MANDATORY SILENT SELF-AUDIT BEFORE OUTPUT:
   - Before printing the JSON, verify for EVERY article:
     [x] Exact wikipediaTitle & topic copied verbatim.
     [x] Exact pageCount matched across A1-A2, B1-B2, and C1-C2.
     [x] Every single page is 72-90 words (count carefully — no 45-word short pages, no 130-word walls).
     [x] Page P directly matches IMG_{P-1} AND [PAGE P SOURCE FACTS] with zero invented numbers/facts.
     [x] Clear CEFR separation across A1-A2 (8-12w/sent), B1-B2 (13-17w/sent), C1-C2 (18-24w/sent).
     [x] Valid, unescaped, parseable JSON array only.
```
