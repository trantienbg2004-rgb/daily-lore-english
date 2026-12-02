# SAGA — Quy trình viết 500 bài hàng loạt bằng Google AI Studio (0 API Token)

Thay vì gọi Gemini API tốn phí/quota, bạn dùng giao diện web miễn phí của **Google AI Studio** (khuyến nghị **Gemini 2.5 Pro** hoặc **Gemini 2.5 Flash**, nhiệt độ `0.4`, bật `JSON` hoặc dán thẳng) kết hợp với bộ đôi lệnh có sẵn trong repo:

- `npm run studio:prepare`: Tự động lọc bài chưa xuất bản trong `data/wiki_queue.json`, kiểm tra & lọc trước **5–6 ảnh thật không phải biểu đồ** (qua Pixel Diagram Detector), lưu cache ảnh vào `content-inbox/.studio-cache.json`, và xuất sẵn prompt dán 1 chạm ra `content-inbox/prompt-ready.txt`.
- `npm run import:batch`: Tự động kiểm duyệt CEFR (`A1-A2`, `B1-B2`, `C1-C2`), mật độ chữ (`60–140` từ/trang), gắn lại đúng bộ ảnh thật đã kiểm duyệt từ `.studio-cache.json`, cập nhật `data/wiki_queue.json` (đánh dấu đã xuất bản để không bao giờ trùng), build lại shard/manifest và chạy `lore-verify`.

---

## Số lượng bài tối ưu cho mỗi lần chạy prompt

- **Khuyến nghị: `5 bài / lần chạy`** (tương đương ~9.000–11.000 output tokens cho cả 3 cấp độ `A1-A2`, `B1-B2`, `C1-C2`).
- **Tại sao là 5 bài (không nên 15–20 bài)?**
  1. Không bị cắt cụt JSON giữa chừng ở giới hạn output của một lượt trả lời.
  2. Giữ tỷ lệ đậu bộ lọc CEFR + độ dài từng trang (`65–90 từ/trang`) trên **90%** (prompt dài quá 10 bài khiến mô hình hay viết ngắn dần ở các bài cuối hoặc trộn lẫn độ khó giữa A và B).
  3. **Lộ trình đạt 500 bài hợp lệ:** ~100 lần chạy (mỗi ngày 10–15 lần, mỗi lần mất ~1–2 phút → hoàn thành trong ~7–10 ngày với chi phí **0 đồng**).

---

## Quy trình 3 bước mỗi mẻ (mất ~2 phút / 5 bài)

### Bước 1: Tạo prompt sẵn sàng (đã lọc sẵn ảnh thật & số trang)

```bash
npm run studio:prepare
```

Tùy chọn thêm nếu muốn:
```bash
npm run studio:prepare -- --count=5 --max-pages=6
npm run studio:prepare -- --topic="Health" --count=5
```

Lệnh sẽ tạo ra file `content-inbox/prompt-ready.txt` chứa sẵn Master Prompt + 5 bài nguồn kèm danh sách ảnh (`IMG_0`..`IMG_5`) đã qua Pixel Diagram Detector.

### Bước 2: Dán vào Google AI Studio & lưu kết quả JSON

1. Mở [Google AI Studio](https://aistudio.google.com/), chọn **Gemini 2.5 Pro** (ưu tiên độ chuẩn CEFR) hoặc **Gemini 2.5 Flash**.
2. Copy toàn bộ nội dung file `content-inbox/prompt-ready.txt` và dán vào khung chat → bấm **Run**.
3. Copy toàn bộ mảng JSON kết quả và lưu vào thư mục `content-inbox/`, ví dụ: `content-inbox/batch-10.json`.

### Bước 3: Kiểm duyệt & nhập vào SAGA

Kiểm tra thử trước (không ghi đè dữ liệu):
```bash
npm run import:batch -- --file=content-inbox/batch-10.json --dry-run
```

Nếu kết quả đạt, nhập chính thức vào kho đọc:
```bash
npm run import:batch -- --file=content-inbox/batch-10.json
```

Sau khi nhập thành công, xóa file `content-inbox/batch-10.json` (hoặc chuyển sang thư mục lưu trữ ngoài repo), commit `public/wiki-reader/` + `data/wiki_queue.json` và `git push` để Cloudflare tự deploy lên `https://saga.id.vn`.

---

## Master Prompt mẫu (được `studio:prepare` tự động điền bài nguồn)

Nếu bạn muốn tự viết prompt thủ công không qua `studio:prepare`, hãy giữ nguyên 6 luật cứng sau:

```text
You are a senior English magazine editor for SAGA (an archival English reading app).
Write 5 complete, publication-ready articles in STRICT JSON format based ONLY on the Wikipedia source notes below.

HARD REQUIREMENTS (EVERY ARTICLE IS AUTOMATICALLY VALIDATED — ZERO EXCEPTIONS):
1. OUTPUT FORMAT: Return ONLY a valid JSON array of 5 objects. No intro text, no explanations, no markdown notes outside the JSON.
2. EXACT SCHEMA PER ARTICLE:
   {
     "wikipediaTitle": "<EXACT wikipediaTitle provided below>",
     "topic": "<EXACT topic provided below>",
     "variants": {
       "A1-A2": { "headline": "<5-10 words, <= 65 chars>", "pages": [ { "text": "..." } ] },
       "B1-B2": { "headline": "<5-10 words, <= 65 chars>", "pages": [ { "text": "..." } ] },
       "C1-C2": { "headline": "<5-10 words, <= 65 chars>", "pages": [ { "text": "..." } ] }
     }
   }
3. PAGE COUNT LOCK: Each article specifies an exact "pageCount" (5 or 6). ALL THREE levels ("A1-A2", "B1-B2", "C1-C2") MUST have EXACTLY that number of pages. Never output image URLs (verified photos are attached automatically).
4. PER-PAGE WORD DENSITY (CRITICAL):
   - EVERY SINGLE PAGE in A1-A2, B1-B2, and C1-C2 MUST be 65 to 90 words (strict contract floor: 60 words, ceiling: 140 words).
   - Write 3 to 5 complete sentences ending cleanly with ".", "!", or "?" per page so the reading screen fills cleanly without empty whitespace.
5. STRICT CEFR SEPARATION (EACH LEVEL MUST SOUND GENUINELY DIFFERENT):
   - A1-A2 (Beginner): Very simple everyday words, concrete facts, active voice, short clear sentences (8-12 words/sentence, FKGL ~3.8-6.0). Avoid abstract/academic vocabulary.
   - B1-B2 (Intermediate): Clear journalistic explanations, causes & effects, natural connectors (13-17 words/sentence, FKGL ~7.5-10.5).
   - C1-C2 (Advanced): Rich, analytical magazine prose, precise vocabulary, nuanced caveats and complex syntax (18-24 words/sentence, FKGL ~12.0-16.5).
6. PHOTO ALIGNMENT & FACTUAL ACCURACY:
   - Each page corresponds 1:1 to its assigned photograph (Page 1 -> IMG_0, Page 2 -> IMG_1, etc.). Align each page's angle naturally with its photo description.
   - Use ONLY facts, dates, and numbers present in the source notes below. Never invent statistics or quotes.
   - Headlines must be engaging editorial titles (5-10 words, <= 65 chars) — never copy the raw 1-2 word Wikipedia title verbatim.
```
