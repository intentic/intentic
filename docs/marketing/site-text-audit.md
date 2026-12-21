# intentic.dev: text load, audited

Audit of the 21 December 2026 checkout at 1440px, dark scheme, 63 marketing routes. Visitors read a headline and at most one tight sentence. They skip a second sentence and anything set small. Every finding below is measured with `node _site/site/scripts/audit-words.mjs` (words a page shows, the share of them set under 15px, and blocks of more than one sentence). The rules that came out of it are in [DESIGN.md](../../_site/site/DESIGN.md) under "Words".

## Across the site

| Finding | Measured | Change |
| --- | --- | --- |
| A lede is two sentences. The second restates the first. | 19 multi-sentence blocks on the home page, 11–13 on /download/, /os/, /where-it-runs/, /compare/ | `held` counts sentences: a lede, a line and a caption hold one. A lede holds 16 words, down from 20. The build fails otherwise. |
| Sentences set at 11–12px: card footnotes, disclaimers, "last checked" notes, engine notes. | /facts/ 863 of 885 words under 15px, /compare/ 864 of 950, /download/ 402 of 489, /os/ 445 of 498 | No sentence under 14px. A footnote either goes, becomes a Tip, or is a label of four words or fewer. |
| The same fact shown twice on one page, or on three pages. | Hosted sizes 3× on /pricing/. The Intentic OS pitch on /download/, /where-it-runs/ and /os/. The "platform holds" figure on /features/connect/ and /where-it-runs/. A "subscription" chip on all 9 plan rows. | Each fact has one home, and other pages link to it. A chip that repeats on every row goes. |
| Instructions as paragraphs. | Home steps of 54, 28 and 28 words. /phone/ steps of 18–29 words. /watch/ steps of 22–45 words. | A step is a title plus a line of 8 words or fewer. The rest goes in the docs, behind a link. |
| A comparison drawn as columns that repeat their labels. | /where-it-runs/ repeats 4 labels in each of 4 columns. | One table: labels once, short values, ✓ and — for yes and no. |
| Long-form indexes print the article's answer twice. | /guides/ cards show a 20-word summary and a 50–66-word answer. /compare/ category notes run 37–46 words. | An index card is the question and one line. The answer lives on the article. |

## Page by page

Measured with the same counter before (intentic.dev as built on 20 December) and after. Columns: words shown at rest, words set under 15px, blocks of more than one sentence. A folded `<details>` counts its summary, not its body.

| Page | Before | After | What went |
| --- | --- | --- | --- |
| `/` | 1134 / 330 / 19 | 750 / 213 / 0 | The demo note's second sentence, two-sentence ledes, the "What you get to look at." captions, the branch footnote, the access-map paragraph and sample note, nine "subscription" chips and the "Flat, not metered" card (now provider tiles and one row of checks), the 54-word install step, the FAQ group subtitles |
| `/pricing/` | 455 / 257 / 7 | 223 / 62 / 0 | The 34-word hosted bullet and every 11px footnote; the free conditions are rows in the size cards |
| `/download/` | 493 / 406 / 11 | 205 / 152 / 0 | The 12px engine notes (now labels with a Tip), the Intentic OS band (a link card to /os/), two merged bands |
| `/where-it-runs/` | 411 / 340 / 12 | 243 / 122 / 0 | Four columns of repeated labels, now one table; the "platform holds" band (lives on /features/connect/#platform) |
| `/os/` | 494 / 441 / 13 | 258 / 102 / 0 | Two-sentence spec values, the rollback paragraph, the "Not yet" paragraph (now chips) |
| `/features/*` | 219–344 / 88–194 / 4–6 | 120–249 / 59–141 / 0 | Two-sentence section ledes, 15-word bullets, the 11px encryption note (now a label) |
| `/phone/`, `/watch/` | 229 and 379 / 187 and 332 / 5 and 7 | 82 and 95 / 34 and 39 / 0 | Paragraph steps (now a title and one line), the capability paragraph (now glyph chips), the Google Play and Wear OS notes (now Tips), the watch's install procedure (folded) |
| `/extensions/` | 371 / 353 / 3 | 170 / 152 / 0 | 15–30-word gallery descriptions (now one line each), the 12px review disclaimer (now a label and Tip) |
| `/about/` | 382 / 253 / 5 | 295 / 186 / 0 | Two-sentence ledes and quotes, the two paragraphs under "Don't trust us. Check." |
| `/benchmarks/` | 808 / 566 / 11 | 723 / 504 / 0 | Method paragraphs (now label/value rows), two-sentence captions. What stays small is chart rows and signatures |
| `/compare/` | 950 / 864 / 13 | 488 / 7 / 0 | The 38-word lede, two essays (now two decision tables), 37–46-word family notes (one line, the rest folded) |
| `/compare/<tool>/` | 532 / 301 / 10 (Cursor) | 238 / 27 / 0 | The verdict is one sentence; the summary, differences and "when to choose" fold |
| `/guides/` | 815 / 215 / 18 | 161 / 1 / 0 | The 50–66-word answer under every card |
| `/guides/<slug>/` | 1203 / 728 / 26 (parallel agents) | 991 / 15 / 19 | The head is one line, the full answer folds; related questions are disclosures. The article body is untouched |
| `/facts/` | 885 / 863 / 17 | 260 / 21 / 1 | Answers of up to 111 words: each row shows a short answer, the full one folds |
| `/blog/` | 80 / 4 / 2 | 63 / 7 / 0 | Two-sentence lede and post summaries |
| `/docs/` | 663 / 173 / 12 | 503 / 170 / 1 | The overview's intro paragraphs |

Across these 21 pages a visitor is shown 6,535 words instead of 11,460.

Docs, the API reference, the changelog and legal pages stay long-form. A reader there chose to read. Only their landing ledes were cut.
