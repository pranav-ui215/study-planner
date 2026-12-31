# Study Planner

Study Planner turns a university syllabus PDF and photos or scanned PDFs of past exam papers into a ranked study map — ordered by how many papers each topic appears in and by marks, with every topic linked back to the exact source questions.

No login, database, or file storage is used. Files are rendered in the browser and processed in memory only.

## Live URL

- **Production:** https://study-planner.amplify.app

## What It Does

- **Instant sample mode (`Try sample`):** Loads an original made-up DBMS dataset (2 Mid-term papers and 2 Term-end papers) with zero uploads and zero AI quota needed.
- **Syllabus extraction (Step 1):** Extracts theory units and exam-level topics from a syllabus PDF while ignoring lab experiments, assignments, guest lectures, textbooks, and grading rubrics. Supports rotating, skipping/unskipping pages, and renaming or merging topics.
- **Past-paper upload & classification (Step 2):** Supports multiple PDFs and photo uploads (up to 5 papers / 20 total pages). A single upload dialog lets you group multiple photos as one paper or separate papers and confirm **Mid-term** or **Term-end** for every file (with **Set all** and automatic pre-selection from `FAT`, `TEE`, `TermEnd`, `Final`, `Mid`, or `CAT` filenames).
- **Queue while syllabus extracts:** You can add, rename, label, rotate, and skip past-paper pages while the syllabus is still extracting. Clicking **Extract** on papers queues it as **Waiting for syllabus** and starts automatically once the syllabus finishes cleanly (never silently extracting if the syllabus fails, is cancelled, or hits a quota limit).
- **Grouped & cross-page OR handling:** Links `OR` alternatives across page breaks and supports grouped branches such as `Q3 (a)+(b) OR (c)` so marks are summed within each branch and counted once per OR group.
- **Ranked study map (Step 3):**
  - Displays each topic with `"asked in X of Y papers"`, frequency dots, a coloured unit pill, a relative marks bar, an **Either/or** badge when applicable, and clickable source question chips.
  - **Preparing for:** switch in the header toggles between **Mid-term** and **Term-end** rankings (auto-matching when all uploaded papers share one type unless you choose manually).
  - Keeps **Unassigned** questions separately below the rankings with a one-click **Assign topics** button that retags from extracted text without re-reading images.
  - Flags unclear items, header/label exam-type mismatches, and failed pages with automatic retries and a fallback model on temporary `503` errors.
  - Includes **System**, **Light**, and **Dark** theme support.

## How to Use It

1. Click **Try sample** to explore the full ranked study map immediately with zero AI calls, **or** upload your own files:
2. **Step 1 — Syllabus:** Upload a syllabus PDF (max 4 MB / 15 pages), optionally expand pages to rotate or skip non-syllabus pages, then click **Extract syllabus**.
3. **Step 2 — Papers:** Upload PDFs or photos of past papers (max 5 papers / 20 total pages), confirm **Mid-term** or **Term-end** for each item in the dialog, and click **Extract**. You can prepare papers while the syllabus is extracting.
4. **Step 3 — Study map:** Review **Ranked topics** (sorted **By papers** or **By marks**), inspect or edit extracted entries under **Questions**, adjust covered Mid-term checkboxes or rename/merge items under **Syllabus**, and use **Assign topics** if any questions were extracted before the syllabus was ready.

## Run Locally

### Prerequisites

- Node.js 22+
- npm
- A Google Gemini API key from Google AI Studio (optional — **Try sample** works without any key)

### Commands

```bash
npm install
npm run dev
```

Open `http://localhost:3000` in your browser.

To run a production build locally:

```bash
npm run build
npm run start
```

> **Windows PowerShell note:** If `npm.ps1` is blocked by execution policy, use `npm.cmd` instead (for example, `npm.cmd install` and `npm.cmd run dev`).

## Gemini API Setup

Create a `.env.local` file in the project root (gitignored — never commit it):

```env
AI_PROVIDER=gemini
GEMINI_API_KEY=<your-gemini-api-key>
GEMINI_MODEL_ID=gemini-3.5-flash-lite
GEMINI_FALLBACK_MODEL_ID=gemini-3.1-flash-lite
```

- `AI_PROVIDER`: Defaults to `gemini` (the AI provider is isolated in `src/lib/ai-provider.ts`).
- `GEMINI_API_KEY`: Server-side only secret — never use a `NEXT_PUBLIC_` prefix.
- `GEMINI_MODEL_ID`: Primary multimodal model used for structured extraction.
- `GEMINI_FALLBACK_MODEL_ID`: Fallback model tried automatically when the primary model returns a temporary `503` overload error.
- `UPLOADS_ENABLED`: Optional kill switch (`false` disables uploads while keeping **Try sample** working).

### Hosting on AWS Amplify Gen 3

Store the key as a server-side secret piped over stdin (never commit keys or put them in `amplify.jsonc`), set the non-secret variables, and deploy:

```bash
aws amplifygen3 var set AI_PROVIDER gemini -e production --region ap-south-1
aws amplifygen3 var set GEMINI_MODEL_ID gemini-3.5-flash-lite -e production --region ap-south-1
aws amplifygen3 var set GEMINI_FALLBACK_MODEL_ID gemini-3.1-flash-lite -e production --region ap-south-1
# Pipe GEMINI_API_KEY via stdin with --secret (do not pass the key as a CLI argument):
printf %s "$GEMINI_API_KEY" | aws amplifygen3 var set GEMINI_API_KEY --secret -e production --region ap-south-1
aws amplifygen3 deploy -e production --region ap-south-1
```

## Privacy & Limits

- Uploaded files are sent to Google's Gemini API for processing and are **not stored** by this app. On Gemini's free tier, submitted files and responses may be used to improve Google products and read by human reviewers — avoid sensitive or personal data.
- Built-in safeguards include upload size/page caps, same-origin checks, request pacing (`4.5s` spacing for Flash-Lite), per-IP rate limits (`40` requests / `10 min` and `100` / day), and friendly quota banners that point visitors to **Try sample**.

## License

MIT — see [LICENSE](./LICENSE).
