# QA Vision: how it works

This document explains what happens behind each QA Vision feature, which technology does the work, and when (if ever) an AI model is called. It describes the code as of 2026-11-29. Setup and the full list of settings are in the [README](../README.md).

## 1. The short version

QA Vision compares a DEV version of a web application with its PROD version. There are two independent ways to do it:

| | Live Comparison | Two Screen Comparison |
|---|---|---|
| You provide | Two URLs | Two screenshots |
| What happens | You use DEV in the dashboard; every action is repeated on PROD, then both open pages get a Two Screen comparison automatically | Both images are read and compared once |
| What is checked | The same five options, plus Network & Console and Accessibility | Data & Text, Images, CSS, Alignment, Form states |
| Reads the data from | The real pages, so text is exact and needs no OCR | The pixels of the images, using local text recognition (OCR) |
| Best for | Walking through a user journey | A quick check of one screen, or pages you can't automate |
| Contacts a website | Yes: DEV and PROD | No |
| Uses an AI model | **No**, unless you configure one | **No**, unless you configure one **and** tick a box |

## 2. AI and token use

**With the default setup, no AI model is called and no tokens are used.** Differences are found by ordinary code and by Tesseract, a text recognition engine that runs on your own computer.

AI is an optional extra that only *explains* differences already found. It can't add, remove or change a finding.

| Feature | Uses AI by default? | When AI is called if you configure it | Most calls |
|---|---|---|---|
| Two Screen Comparison | No | Only when you tick the AI consent box for that comparison | 1 per comparison, covering up to 8 findings |
| Live Comparison, while running | No | Never | 0 |
| Live Comparison, on **Stop** | No | **Automatically**, in the background | 4 per run (up to 40 findings, 10 per call) |
| **Analyze with AI** button on a finding | No | Each time you click it | 1 per click |
| Reports, History, Profiles, Execution Log | No | Never | 0 |

A provider's library may retry a failed call, which can add to these numbers.

### How to turn AI on or off

AI is off when `QA_VISION_AI_PROVIDER` is not set. To turn it on, set it on the server to one of:

- `anthropic`, with `ANTHROPIC_API_KEY`
- `openai-compatible` (for example Grok), with `QA_VISION_AI_BASE_URL`, `QA_VISION_AI_API_KEY` and `QA_VISION_AI_MODEL`. Two Screen Comparison also needs `QA_VISION_AI_VISION=1`.

An `XAI_API_KEY` on the computer has no effect: QA Vision never reads that name.

> Turning AI on for one feature turns on the automatic analysis at Stop as well. There is no separate switch.

### What is sent if AI is on

- **Live Comparison:** the text of findings. Passwords, tokens, e-mail addresses, long numbers and URL queries are removed first. No screenshots.
- **Two Screen Comparison:** small crops around the findings plus the values read there, never the whole screenshot. Passwords and keys that were recognized are blacked out; personal data is too if **Redact personal data** is ticked.

### How this was checked

On 2026-11-29 two screenshot comparisons were run with all network functions monitored, both in the main program and in the OCR worker: one with Data & Text only, one with all five options. Both made **0 network calls**. For Live Comparison, the two places that can call AI were confirmed by reading the code; both do nothing without a provider.

## 3. Overall architecture

```mermaid
flowchart LR
  U[You, in a browser] -->|http://localhost:3001| D[Dashboard<br/>Next.js + React]
  D <-->|Socket.IO: live frames, logs, findings, your input| S[server.js<br/>Node.js]
  D -->|HTTP API| S
  S --> E[Comparison engine<br/>lib/playwright.ts]
  E --> B1[DEV browser<br/>Playwright]
  E --> B2[PROD browser<br/>Playwright]
  B1 --> W1[(DEV website)]
  B2 --> G{PROD write guard} --> W2[(PROD website)]
  S --> X[Screenshot engine<br/>screenshot-compare.ts]
  X --> T[Tesseract OCR<br/>local]
  E --> DB[(SQLite<br/>data/qa-vision.db)]
  E --> F[(Evidence images<br/>reports/evidence)]
  E -. only if configured .-> AI[AI provider]
  X -. only if configured and you consent .-> AI
```

The server listens on this computer only (`127.0.0.1`), and the live connection refuses other websites. There is no login screen, so don't expose it to a network you don't trust.

## 4. Live Comparison

### 4.1 Session workflow

```mermaid
stateDiagram-v2
  [*] --> Ready: Launch Environments
  Ready --> Running: Start Comparison
  Running --> Paused: Pause, or one-time code entered
  Paused --> Running: Start again
  Running --> Stopped: Stop
  Paused --> Stopped: Stop
  Ready --> Stopped: Stop
  Stopped --> [*]
```

| Phase | DEV pane | PROD pane | Actions copied to PROD | Compared |
|---|---|---|---|---|
| **Ready** | You can use it | You can use it (for example, to log in) | No | No |
| **Running** | You can use it | View only | Yes, in order | Yes |
| **Paused** | You can use it | You can use it | No | No |
| **Stopped** | Closed | Closed | No | Results stay on screen |

What you do directly in the PROD pane is never recorded or compared, but the PROD safety rules still apply to it.

1. **Profile.** Choose the DEV and PROD URLs, safety policy, ignore rules, login and capture settings.
2. **Launch.** Two separate hidden browsers open, with separate cookies and logins. QA Vision uses installed Chrome, or Playwright's Chromium if that fails. If the profile has auto-login, it runs now. Only one session can be open at a time.
3. **Ready.** Log in or go to the page where you want to begin.
4. **Start Comparison.** PROD goes to the page that matches DEV's address, the profile's API and database checks run, and a first comparison is made. Typed values and open dialogs are *not* copied.
5. **Running.** Each DEV action goes through the steps in 4.2.
6. **Stop.** Work in progress is given up to 10 seconds to finish, the run is saved, and the browsers close. If AI is configured, it analyzes the findings now.

If no dashboard is connected for 10 minutes, the session is saved and closed. Reloading the dashboard reconnects to a session that is still open.

### 4.2 What happens for each action

```mermaid
sequenceDiagram
  participant You
  participant DEV
  participant Engine
  participant PROD
  You->>DEV: click / type / scroll in the DEV pane
  DEV->>Engine: recorder describes the action and element
  Engine->>Engine: safety check
  alt not allowed on PROD
    Engine->>Engine: log it and record SKIPPED_BY_SAFETY_POLICY
  else allowed
    Engine->>PROD: find exactly one matching element
    alt none, or more than one
      Engine->>Engine: record the problem, never guess
    else one match
      Engine->>PROD: repeat the action
    end
  end
  Engine->>Engine: wait for a pause in typing and for PROD to reach the same page
  alt PROD is on a different page
    Engine->>You: "Not compared" - use Resync
  else same page
    Engine->>DEV: read visible text until it stops changing, take screenshot
    Engine->>PROD: read visible text until it stops changing, take screenshot
    Engine->>Engine: Two Screen comparison of the selected options
    Engine->>Engine: apply ignore rules, remove repeats
    Engine->>You: both screens with numbered boxes and exact values
  end
```

Elements are matched in this order: test id, id, role and name, label, name, placeholder, aria-label, input type. A match is used only if it finds **exactly one** element.

### 4.3 What is compared: the Two Screen options, live

Choose under **What do you want to compare?** in the Live Comparison tab. You can change it at any time; while comparing, the open page is compared again at once. At least one option stays selected, and your choice is remembered in this browser.

| Option | Default | How the live page is checked |
|---|---|---|
| Data & Text | **On** | Every visible word of both pages, through the Two Screen data engine. Ignores color, font, size, position, order and line wrapping |
| Images & Diagrams | Off | Missing, extra or broken images from the page, plus the Two Screen pixel check on the visible part |
| CSS & Visual Styling | Off | Real computed styles. The same change on 4 or more elements is one finding |
| Alignment & Layout | Off | Real positions and sizes. An element that only moves with its container is not reported |
| Form Elements & States | Off | Checked, disabled, required, missing controls and similar |
| Network & Console | Off | API status and response shape, browser errors (live only) |
| Accessibility | Off | Labels, alt texts, focus (live only) |

API and database checks, and data rules, run when the profile defines them (data rules with Data & Text).

**How text is read.** Directly from the page, so there are no reading mistakes:

- It covers the whole page, including the part you have to scroll to, and frames inside it.
- It leaves out hidden text, text covered by something solid, and text scrolled out of view inside a scrolling panel.
- Password and other secret fields are never read.
- Dialogs are kept apart from the page behind them.
- Table cells know their column, and fields know their label.
- Elements with the same test id on both sides are paired directly.

**How false differences are avoided.** Reading waits for requests in progress (up to 3 seconds) and for the text to stop changing. If differences are found, the pages are read again about a second later, so a value that arrives late is not reported.

**What you see.** The result panel shows the page open *now*: both screens with numbered boxes, the exact DEV and PROD value of each difference, and a count per option. Options that are off show as **not checked**. The list below it keeps everything found during the run.

`QA_VISION_COMPARE_MODE` limits how much work one step may do:

| Mode | Effect |
|---|---|
| `fast` | Skips CSS, layout, form and accessibility checks, even if selected |
| `standard` (default) | Up to 300 elements per page for those checks |
| `full` | Up to 600 elements, full-page screenshots if the profile asks for them |

Reading elements has a time limit (2.5, 5 or 8 seconds by mode). If it runs out, those four checks are skipped for that step, and the log and the result panel say so.

### 4.4 Live Comparison scenarios

| Scenario | What QA Vision does |
|---|---|
| Same text and data on both | "No differences on this page in the selected checks" |
| Same data, different theme, font, layout or order | No Data & Text difference |
| Text or a value differs | Numbered finding with both exact values, marked on both screens |
| Difference further down the page | Reported, without a box (it is outside the screenshot) |
| A value loads late on one side | Waited for; not reported if it arrives in time |
| Text with the same words wrapped differently | No difference |
| Element exists only in DEV | Reported as a missing or unmapped feature; not clicked |
| Several PROD elements could match | Reported as a replay problem; none is clicked |
| Click on Delete, Pay, Checkout and similar | Not repeated on PROD (unless policy is `full` or it is allowlisted) |
| Form submit, `read-only` policy | Not repeated on PROD |
| A harmless click triggers a write on PROD | Blocked inside the PROD browser before it is sent |
| One-time code (2-step verification) | Session pauses; enter PROD's own code in the PROD pane, then Start again |
| DEV and PROD end up on different pages | Marked **OUT OF SYNC** and **Not compared** (two different pages are never compared); use **Resync** |
| You change the options while comparing | The open page is compared again with the new options |
| Pop-up or new tab | Opens in the same live pane |
| `alert()` | Closed automatically; message shown on the dashboard and in the log |
| `confirm()` or `prompt()` | Cancelled automatically, so nothing is approved for you |
| Dates, IDs or counters change every time | Ignore rules normalize or exclude them; the count is logged |
| Same difference seen again | Counted on the existing finding, not repeated |
| A known, intended difference | **Mark expected**; remembered for that profile |
| Server or browser closes unexpectedly | The run so far is saved where possible |

### 4.5 PROD safety

| Policy | What is blocked on PROD |
|---|---|
| `read-only` (default) | Form submits, destructive clicks, and every request that isn't GET, HEAD or OPTIONS |
| `allow-safe` | Destructive clicks and DELETE requests |
| `full` | **Nothing**, including the write guard |

An allowlisted action permits PROD writes for 5 seconds, and each one is logged.

QA Vision's browsers identify themselves as normal desktop Chrome and hide the usual automation signals, because some sites block automated browsers. Use it only on sites you are authorized to test.

## 5. Two Screen Comparison

### 5.1 Workflow

```mermaid
flowchart TD
  A[Paste, drop or upload DEV and PROD images] --> B{Valid images and at least one option?}
  B -- no --> B1[Clear error message]
  B -- yes --> C[Read text locally with Tesseract]
  C --> D[Find scroll or zoom offset from shared words]
  D --> E{Options selected}
  E -- Data & Text --> F[Group words into rows, fields and paragraphs]
  F --> G[Match by content, not position]
  G --> H[Compare values]
  E -- Images / CSS / Layout / Forms --> I[Pixel difference and region checks]
  H --> J[Remove duplicates, hide secrets]
  I --> J
  J --> K[Numbered findings and boxes on both images]
  K --> L[Review, correct a reading, export]
```

Images can be PNG, JPG or WebP, up to 10 MB and 16.7 megapixels. They exist only for the request: the server doesn't save them.

### 5.2 How text is read

Several passes are made on each image, because no single pass reads everything:

1. **Normal:** enlarged, with dark areas inverted and table lines removed.
2. **Inverted:** for light text on grey.
3. **Contrast:** compares each pixel with its surroundings, so any color theme works.
4. **Buttons and badges:** filled boxes with unread text are read one at a time.
5. **Isolated characters:** for example one digit in a spreadsheet cell. Two reading modes must agree.

Every word keeps its position and a confidence score. Low-confidence readings become **Uncertain**, not a mismatch.

### 5.3 How data is compared

- Words are grouped into rows and cells. Each value gets a field name from its label or column header.
- Rows are matched by content, such as an invoice number, so sorting or scrolling doesn't matter.
- Paragraphs are compared whole, so different line wrapping isn't a difference.
- Equivalent formats match: `1,250` = `1250`, `Nov 3, 2026` = `2026-11-03`. Use **strict** matching to turn this off.

### 5.4 What each option checks

| Option | Default | How it works |
|---|---|---|
| Data & Text | **On** | Text recognition and value comparison. Ignores color, font, size and position |
| Images & Diagrams | Off | Pixel regions, plus chart labels read as text |
| CSS & Visual Styling | Off | Sampled colors and text appearance (visual estimates) |
| Alignment & Layout | Off | Moved, resized or extra areas |
| Form Elements & States | Off | Checked, disabled-looking or missing controls (visual estimates) |

Options you don't select aren't reported, and show as **Not checked**.

### 5.5 Two Screen scenarios

| Scenario | Result |
|---|---|
| Same data, different color, font or layout | No Data & Text difference |
| A number, amount, date, status or ID differs | Mismatch with both exact values |
| Single digit in a cell, 1 vs 2 | Mismatch |
| Row or field missing in DEV | **Missing in DEV** |
| Row or field only in DEV | **Extra in DEV** |
| Same rows, different order | No difference |
| Values swapped between two rows | Two mismatches |
| Paragraph wraps differently, same words | No difference |
| Paragraph with a changed word | One finding naming the words |
| Blurry or unreadable text | **Uncertain / needs review** where it can be detected |
| No text could be read in either image | **Uncertain**, never "No differences" |
| Different sizes, Data & Text only | Compared by content |
| Different sizes with a visual option | You choose an alignment first |
| Different scroll positions | Only the shared area is compared |
| Clock, banner or other changing content | Add an ignored field or ignore region; it is logged |
| Password or key visible | Hidden in findings and exports when recognized |
| OCR got a value wrong | **Correct reading** re-checks it and keeps the original reading |

## 6. Other tabs

| Tab | What it does | Where data is kept |
|---|---|---|
| Profiles | URLs, safety, login, ignore rules, capture, checks | SQLite |
| Execution Log | Every action, skip, block and comparison | SQLite, when the run is saved |
| History | Past live runs, read-only; export again | SQLite |
| Reports | Live run as HTML, PDF, Excel, CSV or JSON | Built on request |

Two Screen results aren't added to History. Export them from their own tab as HTML, JSON or annotated PNG, or print to PDF.

Login passwords are encrypted (AES-256-GCM) and never sent back to the dashboard.

## 7. Technology

| Purpose | Technology | Runs where |
|---|---|---|
| Dashboard | Next.js 16, React 19, TypeScript, Tailwind CSS 4 | Browser and server |
| Server | Node.js 22.13+ with a custom `server.js` | Your computer |
| Live updates | Socket.IO | Your computer |
| Browser control | Playwright with Chrome or Chromium | Your computer |
| Live picture | Chrome screencast, 5 frames a second by default; screenshots once a second if masking is used | Your computer |
| Text recognition | Tesseract (`tesseract.js`), English | Your computer |
| Image processing | sharp, pixelmatch, pngjs | Your computer |
| Storage | SQLite (built into Node.js) | Your computer |
| Reports | pdf-lib (PDF), ExcelJS (Excel) | Your computer |
| Optional database checks | PostgreSQL (`pg`), read-only | Your database |
| Optional AI | Anthropic SDK or any OpenAI-compatible API | External provider |

### Main files (in `qa-vision/`)

| File | Responsibility |
|---|---|
| `server.js` | Web server, Socket.IO, access checks |
| `lib/playwright.ts` | Live sessions, recording, replay, safety, comparison |
| `lib/engine/live-text.ts`, `live-compare.ts`, `live-regions.ts` | Two Screen comparison of live pages |
| `app/components/LiveStepCompare.tsx` | Options and result panel in Live Comparison |
| `lib/engine/screenshot-compare.ts` | Two Screen pipeline |
| `lib/engine/screenshot-ocr.ts`, `screenshot-ink.ts` | Reading text |
| `lib/engine/screenshot-data.ts`, `screenshot-reflow.ts` | Comparing text and data |
| `lib/engine/ai.ts`, `screenshot-ai.ts` | Optional AI, the only two files that call a model |
| `lib/engine/store.ts`, `secrets.ts` | Database and encryption |
| `lib/engine/reports/` | Report formats |
| `app/page.tsx`, `app/components/` | Dashboard screens |
| `app/api/` | HTTP endpoints |

After changing `lib/playwright.ts` or `lib/engine/`, run `npm run build:engine`.

## 8. Known limits

- **Live:** text drawn inside canvas (many charts), video or embedded objects, and text added by CSS `::before`/`::after`, is not read. Select Images & Diagrams to compare how it looks.
- **Live:** the first 8,000 words of a page are compared. Longer pages show a note.
- **Live:** Images & Diagrams looks at the visible part of the page. If the whole page has another theme, it reports one large difference.
- **Live:** PROD can only follow an action if it finds the matching element. If a replay fails, the pages can drift apart until you press Resync.
- **Live:** a comparison takes about 2 to 4 seconds after you stop acting, more on slow pages.
- **Two Screen:** OCR is English only and can misread small, blurry or stylized text. On a page with plenty of other text, an unreadable character may not be listed.
- A lone `l`, `I` or `O` is read as the digit 1 or 0.
- At most 150 isolated marks are read per image; capture very large sheets in parts.
- An icon can occasionally be read as a character.
- A screenshot can't show hidden data, real CSS, APIs or databases.
- A Two Screen comparison usually takes 3 to 10 seconds.
- AI analysis and PostgreSQL checks are implemented, but haven't been verified against a real service.
