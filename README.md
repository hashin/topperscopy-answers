# topperscopy-answers

Transcribes the **handwritten answers** in the topper copies listed on [topperscopy.hashin.me](https://topperscopy.hashin.me),
links each answer to its question, and keeps them as a structured dataset, for a later study of how toppers write and structure answers.

This repo is separate from `topperscopy` on purpose. It reads that site's public files only (`/data/copies.json` and
`/data/cu/<cid>.json`), never writes to it, and has its own R2 bucket. The main site's code, data and speed don't depend on anything here.

## Pilot (now)

50 copies, drawn at random (seed `20261214`), stratified 8 each from GS1–4 and Essay plus 10 optionals (≤ 2 per subject),
from copies whose questions are already read and whose PDF still downloads. Every page is read by **two models**
(`gemini-3.5-flash-lite` and `gemma-4-31b-it` with thinking off since Dec 16; with thinking on, Gemma timed out or, as 26B, thought without answering, and Gemini 3.1 Flash-Lite stood in on Dec 15), and a person grades them blind on the review page.

| Step | Command | Writes |
|---|---|---|
| sample | `node scripts/sample.mjs --write` | `pilot/sample.json` (done, committed) |
| read | `node scripts/read.mjs` | `raw/<model>/<cid>.json` (every reply, resumable), `out/f/` figures, `out/p/` review images |
| assemble | `node scripts/assemble.mjs` | `answers/<model>/<cid>.json` (**the dataset**), `out/r/` review bundles, `pilot/summary.json` |
| publish | `node scripts/publish.mjs [--dry] [--purge-review]` | uploads `out/` + the review page to R2 |
| test | `node scripts/selftest.mjs` | the whole chain against a mock Gemini API, no key, no R2 |

`.github/workflows/pilot.yml` runs read → assemble → publish → commit twice a day until both models have read every page.

### One answer record (`answers/<model>/<cid>.json` → `answers[]`)

```
{ i, q, qno, marks, limit, startPage, pages:[…], words, illegible, unsure, underlined:[…], intro?, conclusion?,
  link: ok | uncertain | gap | empty,
  blocks: [ {k:heading|para|bullets|table|figure, text|items|rows|fig, p} ],
  figs:   [ {page, kind, caption, labels, mermaid, file: "f/<hash>.png", box} ] }
```

`link` is `uncertain` when the model's count of answers starting on a page doesn't match the questions the question OCR put on
that page. Nothing is guessed. `[illegible]` and `[?word]` are the model's own markers for text it couldn't read or wasn't sure of.

## R2: kept small on purpose

- **Its own bucket** (`R2_BUCKET`), never the PDF mirror's.
- **Hard stop at `R2_CAP_GB` (15 GB, of the 20 GB allowed)**: `publish` lists the bucket first and uploads nothing if it would go over.
- **Figures** are cropped from the page, scaled to 110 DPI, greyscale, **4 tones**, palette PNG, and **named by content hash**,
  so identical figures are stored once and never re-uploaded. A box smaller than 1.5 % of the page isn't stored.
- **Text** is gzipped in R2.
- **Review page images** (`p/`) are temporary. Delete them after the review: run the workflow with `purge_review`.
- The dataset itself (`raw/`, `answers/`) lives in git, not in R2.

## Setup (once)

1. Cloudflare: create the bucket `topperscopy-answers`, turn on its public `r2.dev` URL, and make an API token with
   Object Read & Write limited to that bucket.
2. `gh secret set` on this repo: `GEMINI_API_KEY` (from a Google Cloud project **other than** topperscopy's OCR key,
   because free quotas are per project), `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`.
3. Repo variables: `R2_BUCKET=topperscopy-answers`, `PILOT_ENABLED=true`.
4. Actions → pilot → Run workflow. The review page is at **https://pub-023511352d924775b5b597e9f579da20.r2.dev/index.html**.

## Review

Open the review page. For every page it shows the page image and the two transcripts as **A** and **B**. Which model is A
is decided per page, so you can't tell the models apart. Rate which is better (keys `1`–`4`), how many errors each has,
whether the answer is linked to the right question, and whether the figures came through. Write any corrections in the box.
Ratings are saved in your browser as you go. **Export ratings** downloads a JSON file: commit it to `review/ratings/` or hand it back,
and it decides the model and settings for the full run.
