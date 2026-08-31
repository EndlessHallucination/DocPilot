# PDF Copilot — Project State & Session Handoff

**Phase 1 (editor): COMPLETE and stable.**
**Phase 2 (AI copilot): COMPLETE and verified in both scripts, on three
documents, in two builds.**
**Phase 2.5 (whole-document classification): LANDED, four clean runs.**
**Deployed: https://pdf-copilot.netlify.app/** — ⚠ the deployed build PREDATES
chunking (§16).

**The demo (19 August) has happened.** This document is now about what the
project becomes next, not about surviving a date.

**START HERE NEXT SESSION: §14.**

Read §1–3 for what this is, §7 for verification status, §8 for findings that
cost real time, §13 for generalisation limits, §17 for the two open goals.

⚠ New this session — the three most consequential:

- **§8.42 — CHARACTER-BUDGET CHUNKING LANDED.** The whole document classifies
  in 5 parallel requests. 40–42 verdicts across three pages against 20 for a
  single page. §8.30's per-page workaround is gone.
- **§8.43 — a chunk burned the FULL 8,000-token budget and emitted 54
  characters.** Once in four runs. Chunking does not eliminate §8.40's failure
  mode; per-chunk retry recovers it.
- **§8.44 — rule 1's proportional floor was INCONCLUSIVE.** Chunk 0 returned
  exactly 10 verdicts before and after the change. Recorded, not reverted.

Also: **§8.30 is CORRECTED** — page 1 does not land comfortably inside the
ceiling; it truncated once in three unchunked runs. And §8.45 records the one
thing nobody has looked at since chunking: the markers on the page.

---

## 0. Status

**What works end to end:** the editor, extraction on four documents, and
whole-document classification with parallel chunks, partial results, and
per-chunk retry.

**Known-unfixed, all deliberate:** two-column reading order (§8.21),
`literalBlanks` granularity (§8.24), `hasWideGap` run-keying (§8.22), and the
boundary search's blind spot for page breaks outside its window (§8.42). Each
has a reason written down and each is safe to say out loud.

**Untested:** an AcroForm PDF (skipped — §9.8), a document that fires the
`hasEOL` guard (§8.15), a clean Chrome profile, **Groq with chunking** (§17.2),
**the tax-authority form through the chunked path**, and — most importantly —
**the markers on screen since chunking landed** (§8.45).

---

## 1. What this is

A tool that lets you edit and sign any PDF in the browser, then uses AI to tell
you — field by field — what to fill in, what to skip, and why, based on your
own stated situation. It also answers free-text questions about the form. No
server, no database, no accounts.

**Two builds from one source** (§3.3): a Chrome extension, and a static site.

## 2. The problem it solves

Filling a bureaucratic form today means uploading the PDF to an AI chat, asking
what to fill, getting prose back, then going to a _separate_ tool to type into
the PDF — working out yourself where each described field sits.

This collapses that into one flow: the AI's answer and the place you act on it
are the same interface, and the answer is tied to real coordinates instead of
prose you have to translate.

**Note the boundary, and state it (§9.4):** the copilot tells you what belongs
in each field and marks where it goes. It does not type for you. Those are
different claims, and the second is not needed for the first to be useful.

## 3. Core architecture decisions

**No backend, no database.** Nothing persists across sessions except the API
key. No document leaves the browser except as text sent directly to the AI
provider, and only when the copilot is used.

**BYOK.** User pastes their own key. Stored via `copilot/storage.ts`, which
picks `chrome.storage.local` or `localStorage` depending on the build (§4).

**No auth system** — there's nothing to authenticate _to_.

**pdf.js for viewing/reading, pdf-lib for editing/export.**

**Don't re-upload the PDF to the AI.** Something has to map "fill in your name"
to an x/y position, and that has to be our client-side code. Local extraction
is needed regardless, so the cheap payload is free.

**Native AcroForm rendering left untouched.** True AcroForms already render as
interactive fields via pdf.js's AnnotationLayer. No test document has one.

### 3.1 Discovery is text-driven, geometry only enriches ✅ VALIDATED ON THREE DOCUMENTS, AND SURVIVES CHUNKING

The original plan made blank detection a **gate**: find the blank
geometrically, then ask the model about it. That is wrong, and three
independent documents disprove it.

**The Hebrew fixture.** Section ב has NINE eligibility clauses and only EIGHT
checkboxes — the clause beginning `התחלתי לעבוד במקום חדש` (line **p1l25**) has
no box drawn. **With the "started a new job in June 2026" context the model
returns a verdict on that clause itself**, quoting its text and rejecting it on
the arithmetic: new job ~3 months after leaving, not the 13 months required. It
is also the ONLY verdict in the run with no `ref`, because it is the only line
with no detected field. Reproduced on **five consecutive runs** pre-chunking.

✅ **SURVIVES CHUNKING: 7 of 8 chunked runs**, plus 2 of 2 unchunked runs this
session. The single miss was the run that stopped at 9 verdicts (§8.44). See
§8.42 for why the boundary search matters here.

**W-9 (§8.17).** The form draws no rectangles at all. Line 1, "Name of
entity/individual", has no detectable affordance of any kind. **The model
returned "fill in" for it anyway.** On page 1 the reading order is scrambled by
column interleaving (§8.21), five checkboxes collapse into one line (§8.22),
and the masthead is mistagged — and the copilot still returned correct,
specific advice for every real field.

**The tax-authority form (§8.39).** Checkboxes are `❑` characters in the text
layer; geometry finds **zero boxes**. Every checkbox option still got a
verdict, including the two-column income table.

**So: the model sees the whole document text and decides what the fields are.**
Geometry answers only "where exactly does a mark go, and how much room is
there." If every geometry detector returns nothing, the copilot still works —
every field is still found, explained, and listed. Only placement degrades.

Preserve that property. It is the reason the risky parts are deletable.

### 3.2 What goes to the model, and what never does

- **Coordinates never go.** `classify.ts`'s `projectLines` re-projects each
  line field by field rather than spreading it, so a coordinate added to
  `PayloadLine` later cannot silently start being uploaded.
  ⚠ **`projectLines` is shared with `ask.ts` AND `chunk.ts`** and is the ONLY
  serialisation of document data in the codebase. One function, one audit. Do
  not write a second one. `chunk.ts` measures line sizes THROUGH it rather than
  off `PayloadLine` directly, so a property that is held but never uploaded
  cannot inflate the estimate.
- **Cell counts DO go**, because they change the answer. ✅ Confirmed live on
  every run: a six-cell date returns `120385` (DDMMYY, not DDMMYYYY), a
  nine-cell ID returns `039274865` (§8.32).
- **Field refs DO go** (§8.27). A ref is `"p1l17f0"` — a line index and a field
  index. No coordinate and nothing derived from one.
- **Absence is NEVER asserted.** A line carries a tag or carries nothing, and
  nothing means _unknown_. System prompt rule 2.
- ⚠ **Chunk boundaries are chosen USING geometry, and geometry still does not
  go.** `chunkPayload` reads `FieldGeometry.lineRect.y` to prefer section
  breaks, but what it produces is an INDEX into the payload. Nothing derived
  from a coordinate reaches the model.

**Client-side only, never serialised** — all on `FieldGeometry`: `markRect`,
`cells`, `fromDrawnShape`, `source` (§8.20), `dir` (§8.37), `lineRect` (§9.4).

### 3.3 Two builds, one source

```
npm run dev -- --mode web   → localhost; entry is /src/viewer/index.html
npm run build               → dist/      Chrome extension (crx plugin + manifest)
npm run build:web           → dist-web/  static site, then scripts/flatten-html.mjs
npm run typecheck           → tsc --noEmit
```

⚠ **`build:web` does NOT run `tsc`** — only `build` does. Run `typecheck`
explicitly before deploying.

⚠ **In dev there is no flatten step.** Vite writes the entry HTML mirroring its
source path, so `/` is a 404 and the page lives at `/src/viewer/index.html`.
Plain `npm run dev` also keeps the crx plugin loaded — use `--mode web` for a
clean page with the `localStorage` branch.

The **only** environment-specific file is `copilot/storage.ts`: it branches at
runtime on `chrome.runtime?.id` and provides `readStored` / `writeStored` /
`removeStored` / `assetUrl` / `STORAGE_DESCRIPTION` / `IS_EXTENSION`.

⚠ **`assetUrl` is load-bearing for Hebrew.** pdf.js cmaps decode CID fonts; a
wrong path there doesn't throw, it makes Hebrew extract as garbage or not at
all — indistinguishable from an extraction bug. `editor/export.ts` uses it too,
for the Hebrew export font (§6.1). **If §7.2's counts go to zero after a build
change, check the network tab before the code.**

`vite.config.ts` branches on `--mode web` and drops only the crx plugin.

### 3.4 Chunks own a disjoint set of line ids ⚠ NEW, AND IT REMOVES A WHOLE CLASS OF BUG

Each chunk is responsible for a slice of the payload. It is also SENT two lines
either side as context, in a separately labelled section of the message, and
told not to answer for them.

`parseResponse` builds its id set from the chunk's **owned** lines only, so a
verdict for a context line is dropped by the same mechanism that drops an
invented id. **Two chunks can therefore never return a verdict for the same
line** — which means merging results into the store is a spread with no
conflict rule, no dedup, and no last-write-wins ambiguity to get wrong.

Preserve that. Widening `parseResponse`'s input to everything that was sent
puts the merge problem straight back.

⚠ **Context lines go in their OWN labelled section, never mixed in.** Mixed in,
the model answers for them too, and every such verdict is output tokens spent on
a row that gets discarded — the exact cost chunking exists to control.

⚠ **Chunks carry no preamble of their own.** `buildUserMessage` already puts the
user's two context answers in every request, and "Severance withdrawal form —
my employer's pension provider sent it" does that job better than the first few
lines of page one, which on a two-column form is a scrambled masthead (§8.21).

---

## 4. Storage & security (know this cold)

Everything except the API key is in-memory and gone on tab close or refresh.
That includes the two context answers, **the whole question thread**, and now
**the chunk list** — which holds document text.

- **No database anywhere.**
- ⚠ **THE STORAGE CLAIM IS BUILD-DEPENDENT AND THEY ARE NOT THE SAME.**
  Extension: `chrome.storage.local`, sandboxed by Chrome from other extensions
  and sites, not synced. Web: `localStorage`, scoped to the origin and readable
  by any script on it. **Neither is encrypted.** `STORAGE_DESCRIPTION` picks
  the right sentence per build so the UI can't overclaim — rehearse the WEB
  version, since that's the link people click.
- ⚠ **`persist()` takes `StoredCredentials`, not a partial state.** That
  signature is the only thing keeping the context answers, the ask thread and
  the chunk list off disk. Widening it breaks the privacy claim and nothing
  would flag it.
- **Never log the API key**, including while debugging. No file in `copilot/`
  logs it, including error paths and the §8.38 diagnostics. Keep it that way.
- **Minimal `host_permissions`** in the extension: the three provider APIs.
  On the web, CORS is handled by `anthropic-dangerous-direct-browser-access`
  (§8.19) — ✅ verified working from the deployed origin.
- ✅ **Git history checked for leaked keys** — clean.
- UI copy present: don't use on a shared computer.

---

## 5. Phase 1 — what is built

```
src/
  background/     MV3 service worker (extension build only)
  state/          shared; must stay free of DOM and React
  viewer/
    App.tsx               session state, file intake, beforeunload guard,
                          extraction wiring, focusedLineId, panel layout
    pdf-setup.ts          worker + cmap wiring via assetUrl(), loadPdf()
    PdfPage.tsx           canvas render, owns the page wrapper, mounts overlays
    PdfTextLayer.tsx      selectable transparent text overlay
    coordinates.ts        the ONLY place points and pixels convert
    AnnotationLayer.tsx   overlay: placement, keyboard, deselect
    GeometryOverlay.tsx   dev-only rect visualiser, `g` toggles
    VerdictMarkers.tsx    §9.4 — green markers on "fill" + the amber focus band
    TextAnnotation.tsx / SymbolAnnotation.tsx / SignatureAnnotation.tsx
    SignaturePad.tsx / Toolbar.tsx / useAnnotationStore.ts
  copilot/        see §7.1
  editor/
    export.ts             pdf-lib flatten + download
public/fonts/     NotoSansHebrew-Regular.ttf + OFL.txt
scripts/          flatten-html.mjs (web build postprocess)
```

Working end to end: viewer (any PDF, page-at-a-time, zoom 50–300%, text
selection), text tool, symbol tool, signature tool, export (Hebrew and English
both correct), unsaved-changes warning.

**Known drift, deliberately deferred:** annotation components live in
`viewer/`, not `editor/`. Also `editor/export.ts` now imports `assetUrl` from
`copilot/storage.ts`, crossing a layer boundary — `assetUrl` arguably belongs
in `state/`. Cosmetic; move it during a cleanup pass if convenient.

### 5.1 Invariants that must not be broken

**Geometry is PDF points**, y = bottom edge, origin bottom-left. Screen pixels
never enter the store. `coordinates.ts` is the only place the two systems meet.
Every overlay goes through `pdfRectToCss` and does no arithmetic of its own.

**Text is stored in logical order**, exactly as typed. Visual reordering
happens once, in the export path.

**Annotations are a flat array**; array order is z-order. The export path must
iterate in the same order — don't sort.

**Selection is two fields.** `selectedId` = has handles, Delete removes it.
`editingId` = caret inside, Delete types a character. Collapsing them makes
Backspace delete the box you're typing in.

**`state/` stays free of DOM and React imports** so the background worker can
import it. `copilot/` is NOT bound by this.

**Layer order in `PdfPage`, bottom to top:** canvas → `PdfTextLayer` →
`GeometryOverlay` → `VerdictMarkers` → `AnnotationLayer`. AnnotationLayer must
stay LAST. Both overlays are `pointerEvents: "none"` throughout, which is what
lets AnnotationLayer keep the transparency behaviour §6.10 depends on.

---

## 6. Phase 1 findings — compressed, still load-bearing

### 6.1 fontkit silently reverses digits inside Hebrew ⚠ LOAD-BEARING

`fontkit` reverses Hebrew glyph order naively — whole string, not the bidi
algorithm. Pure Hebrew comes out right by accident. But `רחוב הרצל 45` exports
as `54`, and an account number exports backwards.

Fix needs both halves: `bidi-js` `getReorderedString()` for correct
logical→visual ordering, then force fontkit to `"ltr"` so it doesn't reverse
the already-correct output again. Lives in `editor/export.ts`.

**Keep the DO NOT REMOVE comment on `ltrFontkit`.** The published
`@pdf-lib/fontkit` types declare `layout(str, features?)` while the real
function takes five arguments, so the patch needs two casts and looks like
cruft. The comment is what saves it.

✅ **VERIFIED IN ADOBE READER** on the web build: Hebrew plus digits export in
correct order. This matters because the copilot hands the user `039274865` to
type.

### 6.2 RTL export alignment

`drawText` runs left-to-right from `x`. The editor right-aligns RTL text via
`dir="auto"`. Export mirrors it: measure with `font.widthOfTextAtSize`, start
from `rect.x + rect.width - width` when the line's first strongly directional
character is Hebrew or Arabic. **The direction test must run on the logical
string, not the reordered one.**

Consequence: box width affects where text lands. If placement looks off, check
box width before suspecting the alignment code.

### 6.3 The text box grows, it never wraps

A browser soft-wrap inserts no `\n`, so export (which splits on `\n`) draws a
wrapped box as one long line off the page. Fixed by making the box grow:
`white-space: pre` + `wrap="off"`, both dimensions measured from content.

This is why there is **no resize handle on the text box** — a manual width
would be overwritten on the next edit and reintroduce the bug. Signatures have
a proportional resize handle; symbols have none.

### 6.4 Three React/DOM traps in auto-grow measurement

All three produce the same symptom — a committed box showing only its first
line — and each masks the next. Read before touching `TextAnnotation.tsx`.

- **Measure both axes before writing either.** Write both to `auto`, read both,
  then write both back.
- **`handleBlur` must read from a ref**, not state or the DOM. Blur fires after
  the layout effect ran with `isEditing` false.
- **Do not clear inline styles when leaving edit mode.** React writes height and
  width from the style prop in the same commit; clearing `el.style.height`
  afterwards wipes it while React still believes it applied it.

Also: the wrapper `<div>` needs an explicit height, and `rows={1}` on the
textarea (the default of 2 fights the measurement).

Not a live hazard — the "box mounts with content already in it" path has never
executed, and click-to-prefill was cut (§9.4).

### 6.5 pdf-lib anchoring differs per primitive

- `drawText` — `y` is the **baseline**. First line's baseline sits near the
  top: `rect.y + rect.height - ascent`, then subtract `fontSize * LINE_HEIGHT`
  per line. Ascent is `font.heightAtSize(size, { descender: false })`.
- `drawSvgPath` — anchors **top-left**, SVG y grows downward, so pass
  `rect.y + rect.height`.
- `drawImage` — anchors **bottom-left**, same as our stored rect.

Symbol paths are authored in a 0–100 viewBox in both the viewer component and
the export, duplicated because the viewer imports React and `editor/` must not.

### 6.6 Editor font doesn't match export font — OPEN, cosmetic

Editor renders `sans-serif`, export renders Noto Sans Hebrew. The on-screen
width is a slight lie. Fix is an `@font-face` at the TTF, using `assetUrl()`.
TODO is in `TextAnnotation.tsx`.

### 6.7 Scale-factor discipline

Two viewports from the same page, one line apart in `PdfPage.tsx`:

- **Canvas backing store** at `scale * devicePixelRatio` — sharp on retina.
- **Everything in the DOM** at plain `scale`. Mixing them = double offset.

pdf.js emits text-layer spans with percentage positions plus `--font-height`
and `--scale-x` custom properties and relies on `pdfjs-dist/web/pdf_viewer.css`.
Hand-writing that CSS produces spans right at exactly one zoom level. Import
the real stylesheet.

### 6.8 Cancellation pattern for pdf.js (reuse this)

1. `cancel()` — a request, not an instant stop.
2. `await …promise.catch(() => {})` — wait for real teardown.
3. Null the refs.

Plus a `cancelled` boolean flipped in effect cleanup and checked after **every**
`await`. Skipping step 2 gives "Cannot use the same canvas during multiple
render() operations" and duplicate stacked text spans.

### 6.9 Ownership rules

- `page.cleanup()` lives in `PdfPage` **only**. Phase 2 does NOT call it (§8.6).
  ⚠ Note: in `PdfPage` it currently runs BEFORE the post-await `cancelled`
  check, while `PdfTextLayer` may still be streaming from the same cached
  proxy. Never observed failing; if rapid page-flipping ever produces duplicate
  text spans or a font error, look here.
- Canvas render lifecycle stays local component state.

### 6.10 Pointer-events and click discipline

`AnnotationLayer` is transparent to the mouse in select mode so `PdfTextLayer`
keeps its selection; opaque when a placement tool is active or a box is
editing. Individual annotations always set `pointerEvents: auto`.

Because the layer is transparent in select mode, deselect-on-background-click
is a **document-level** listener identifying background by exclusion: anything
not inside `[data-annotation-id]` or `[data-editor-chrome]`.

⚠ **`CopilotPanel`, `ContextForm`, the `AskBox` question field and the new
per-chunk Retry buttons all sit inside `Shell`, which carries
`data-editor-chrome`.** Both branches of `ContextForm` (expanded and collapsed)
carry it too. Without it, every click in the panel — and every keystroke in the
API key field or the question box — deselects whatever annotation the user is
holding.

**Everything is `click`, never `pointerdown`, at the layer level.** Pointerdown
fires before an open textarea's blur, so the new box's `editingId` gets cleared
by the old box's blur. Individual annotations still use pointerdown for drag.

⚠ **`GeometryOverlay` and `VerdictMarkers` are `pointerEvents: "none"`** and
nothing inside re-enables it — including the focus band. That is why they need
no `data-editor-chrome`. **If anything in them ever becomes clickable, it needs
the attribute.**

⚠ **STILL OPEN, one look to settle:** if `AnnotationLayer` binds
Delete/Backspace at DOCUMENT level rather than on the layer element, typing in
the question box or the API key field will delete the selected annotation.
`ContextForm` has had this exposure all along, so it may already be fine. The
fix if it bites is a target check in the layer's handler, NOT
`stopPropagation` on each input.

### 6.11 Text runs are fragmented — but much less so on pdf.js v6

A PDF has no concept of a line, only positioned glyph runs. **v6 merges
adjacent runs**: page 1 of the fixture yields 138 items where v4 yielded 204.

⚠ **Merging is NOT uniform.** W-9 line 3b extracts as 19 runs because each dot
of a leader is its own item (§8.24). Do not assume a line is one run, and do
not assume a visually contiguous string is one run. This is also why
items-per-line is a bad proxy for anything (§8.15).

### 6.12 Page-at-a-time, no continuous scroll

Scroll doesn't affect copilot correctness — markers anchor to page plus
coordinates either way. It affects _discoverability_.

**Consequence:** the copilot panel is a navigable list; clicking a row sets
`pageNumber` and also highlights the line on the page (§9.4). ✅ Built.

✅ **Scanned / image-only PDFs are editor-only, no copilot — TESTED.**
`run-extraction.ts` returns `readable: false`, `smoke.ts` handles a zero-line
document without a special case, and the panel says so. `chunkPayload` returns
`[]` on an empty payload, also without a special case. The editor half was
verified too: text, signature and export all work on a photo-of-a-form PDF.

---

## 7. Phase 2 — what exists NOW

### 7.1 Files in `copilot/` and the viewer overlays

| File                         | Role                                                                                |
| ---------------------------- | ----------------------------------------------------------------------------------- |
| `extract-text.ts`            | page → ordered lines, logical order, PDF points, readability flags                  |
| `extract-geometry.ts`        | operator list → checkboxes, combs, dashed leaders. Document-level. Never throws.    |
| `detect-field.ts`            | joins the two; emits model payload (no coordinates) + client map (coordinates only) |
| `run-extraction.ts`          | orchestrates the three, owns the failure policy, calls `smokeReport`                |
| **`chunk.ts`**               | **§8.42 — partitions the payload by character budget. Pure, synchronous.**          |
| `verify.ts`                  | dev-only; asserts the §7.2 table. Filename-gated to the fixture.                    |
| `smoke.ts`                   | generic extraction report for ANY document. No assertions. §13.3                    |
| `provider.ts`                | the ONE place that talks to a provider. Config, request shapes, timeout, errors     |
| `classify.ts`                | §9.3 — prompt, `projectLines`, `classifyChunk`, JSON parsing, id/ref validation     |
| `ask.ts`                     | §9.7 — follow-up questions: prompt, history flattening, prose out                   |
| `copilotStore.ts`            | provider, key, context answers, **the chunk runner**, classifications, ask thread   |
| `storage.ts`                 | §3.3 — the only environment-specific file. Storage backend + `assetUrl`.            |
| `dev.ts`                     | `COPILOT_DEV` — §8.38                                                               |
| `ContextForm.tsx`            | provider dropdown, masked key field, two free-text questions; collapses after a run |
| `CopilotPanel.tsx`           | field list, verdicts, counts strip, **chunk progress and retry**, `AskBox`          |
| `viewer/GeometryOverlay.tsx` | dev-only. Every rect in the geometry map, coloured by `source`. `g` cycles.         |
| `viewer/VerdictMarkers.tsx`  | §9.4. Green markers on `fill` verdicts + the amber focus band. Read-only.           |

⚠ **The file is `detect-field.ts`, singular.** Don't grep for the plural.

⚠ **`chunk.ts` imports `projectLines` from `classify.ts` as a VALUE;
`classify.ts` imports `Chunk` back as a TYPE ONLY.** Type imports are erased at
build, so the dependency only runs one way. Making that a value import closes a
real runtime cycle.

### 7.2 VERIFICATION STATUS ✅ UNCHANGED BY CHUNKING

All numbers reproduce in-browser on pdfjs-dist 6.2.108 in the extension build
**and on the deployed web build**, matching the Node baseline exactly.
`verify.ts` passes every row after the chunking work — extraction was not
touched.

| Check                      | Expected                                    | Status |
| -------------------------- | ------------------------------------------- | ------ |
| Lines per page             | 52 / 48 / 24                                | ✅     |
| `hasEOL` with `str === ""` | 50 / 47 / 23                                | ✅     |
| Derived checkbox size      | 8.0pt, from 20 occurrences                  | ✅     |
| Checkboxes per page        | 12 / 1 / 7                                  | ✅     |
| Dashed leaders per page    | 4 / 8 / 0                                   | ✅     |
| Comb fields                | p1: 6 + 9 cells · p2: three × 9 · p3: none  | ✅     |
| Comb labels resolved       | `תאריך לידה` / `מס' הזהות` / `מספר זהות` ×3 | ✅     |
| Flagged Latin words        | 5 distinct (9 occurrences), all page 2      | ✅     |
| `HSBC` flagged?            | **NO**                                      | ✅     |
| Tagged lines               | 35 of 124                                   | ✅     |
| `markOffset`               | 2.75pt calibrated                           | ✅     |

**Chunk partition baseline — Hebrew fixture, budget 4000:**

```
124 lines · 16336 chars · budget 4000 → 5 chunks
  chunk 0: 30 lines (p1l0–p1l29)  · page 1   · 3525 owned / 4105 sent · cut gap  4.2pt
  chunk 1: 27 lines (p1l30–p2l4)  · page 1,2 · 3745 owned / 4441 sent · cut gap  1.2pt
  chunk 2: 28 lines (p2l5–p2l32)  · page 2   · 3626 owned / 4281 sent · cut gap 43.0pt
  chunk 3: 24 lines (p2l33–p3l8)  · page 2,3 · 3331 owned / 4140 sent · cut gap  8.0pt
  chunk 4: 15 lines (p3l9–p3l23)  · page 3   · 2109 owned / 2578 sent
```

⚠ **p1l25 — the untagged clause — sits inside chunk 0 with four lines of
margin.** That margin is the thing to re-check after ANY change to
`DEFAULT_BUDGET_CHARS`, `BOUNDARY_WINDOW`, or line splitting. Line ids shift on
re-extraction (§8.14), so re-measure rather than trusting the number: a
temporary `payload.find((l) => l.text.includes("התחלתי לעבוד"))` logged next to
the chunk report answers it in one reload.

**W-9 baseline (2-page trimmed copy), via `smoke.ts`:**

```
2 pages · 228 lines · 13 tagged
mark sources (tagged): checkbox: 8, gap: 11
checkbox size: 8.0pt × 8 matched · mark offset: 5.60pt
corruption check: suppressed · latin 100.0% (gate 15.0%)
geometryOk: true · readable: true
```

**Tax-authority form baseline (1 page), via `smoke.ts` — see §8.39:**

```
1 page · 61 lines · 19 tagged · 22 fields
mark sources (tagged): comb: 3, gap: 17, literal: 2      <- literal FIRED
checkbox size: null (no size repeated 3+ times)
mark offset: 3.00pt = FALLBACK_MARK_OFFSET, nothing calibrated
boxes: 0 · combs: 3 · rules: 1
lineSource: eol · reading order correct · geometryOk: true · readable: true
```

⚠ **This document has never been run through the chunked path.** It is the one
that failed completely before (§8.40) and is the strongest evidence chunking
was the right fix. Highest-value untested claim; costs one run.

**Scan/photo baseline:** `1 page · 0 lines · 0 tagged`, `readable: false`,
`geometryOk: true` (geometry ran fine and found nothing — distinguishable from
§8.5's failure mode, which sets `ok: false`).

### 7.3 ✅ BOTH SCRIPTS VALIDATED AGAINST A RENDERED POSITION

`GeometryOverlay` (§8.25) closed this in both directions:

- **LTR — W-9.** All five checkbox rects on line 3a land exactly on the five
  printed boxes. `gap` rects land in the blank areas.
- **RTL — Hebrew fixture.** Marks sit on the correct side (right of the label),
  and coverage is visibly denser, as expected from 20 checkboxes, 12 leaders
  and 5 combs against 8 boxes and no rectangles.

⚠ **NOT RE-CHECKED SINCE CHUNKING. See §8.45.**

---

## 8. Phase 2 findings — recorded so they aren't rediscovered

### 8.1 Lines come from `hasEOL`, not from y-coordinates ⚠

pdf.js emits a zero-width item with `str === ""` carrying `hasEOL` at the end
of every line: 50 / 47 / 23 across the pages. **These items ARE the line
breaks.** Filtering them before grouping throws away the line structure.

Splitting on `hasEOL` beats y-clustering, measurably: superscripts sit ~3pt off
baseline, and on page 2 a rotated margin word shares a baseline with an
unrelated heading. Geometry can't separate either; the stream can.

**Two different empty-ish strings.** `str === ""` is a line break, drop it.
`str === " "` is real whitespace on the page and MUST survive — every blank on
the Hebrew fixture is a whitespace run followed by a large gap. Widening the
filter to `!str.trim()` deletes Phase 2's signal.

Guard: §8.15.

### 8.2 Rotated text is separable from the transform matrix

Every page opens with a vertical margin strip — the printer's ID stamp, 4 items
per page. Normal text has transform `[9,0,0,9,x,y]`; rotated has
`[0,8.29,-8.29,0,x,y]`. So `transform[1]` or `transform[2]` being non-zero is
the whole test. Currently dropped — a decision about _this_ document, since a
rotated _field_ would matter.

### 8.3 Reading order within a line is x-ascending, i.e. backwards for Hebrew

The עמית table header arrives reversed and must be re-sorted per line.

**Line direction is decided by "any strong RTL character present," NOT by
"first strong character."** The textbook rule needs the string already in
logical order — which is what the function is producing. Circular.
`editor/export.ts` uses the first-character rule legitimately, because by then
the string exists in logical order. **The two rules differ on purpose; don't
"unify" them.** Digits and punctuation count as neither direction.

### 8.4 Corruption is per-GLYPH, not per-font

Only Latin is ever corrupted on the Hebrew fixture — 5 distinct words, 9
occurrences, all page 2. **Not per-font:** the same font gives `HSBC` correctly
and `Qo` (truly `QR`) wrongly. A partially-populated `ToUnicode` table. **The
offset isn't consistent in sign**, so no repair is possible — only disclosure.

**Detection rule, verified:** an uppercase letter immediately after a lowercase
one, inside a single alphabetic word. Flags `httSs`, `harHl`, `grouS`,
`uQsubscribH`, `iQs`. Passes `HSBC`, `mfax`, `ins`, `www`, `co`, `il`.

⚠ **THE TOKENIZER MUST BE `/[A-Za-z]+/g`, NOT `\b`-ANCHORED.** The corrupted
text is `il.co.iQs-harHl@1uQsubscribH`, and a `\b` boundary can't start at `u`
because the digit `1` precedes it. A `\b`-anchored regex silently returns 4/8
instead of 5/9.

**Ranges, not booleans**, because v6 merges runs and corrupted Latin sits inside
otherwise-perfect Hebrew items. **No page-level verdict** — extraction reports
evidence, `detect-field.ts` concludes. Gated by §8.16.

### 8.5 Geometry: the v6 operator-list format ⚠ PRIVATE API

`getOperatorList()` is public; the shape of what it returns is not, and it
changed substantially v4 → v6:

- v4 emitted separate `stroke` / `fill` ops. **v6 emits NONE** — the paint
  operation moved into `constructPath`'s first argument.
- v4 had a `rectangle` opcode carrying `[x,y,w,h]`. v6 emits rectangles as
  moveTo + 3×lineTo + close in a flat coordinate array.

**Both changes yield ZERO results rather than an error.** That's why
`extractDocumentGeometry` never throws. If an upgrade turns the §7.2 counts to
zero, this file is the cause and it's safe to delete while fixing.

v6 `constructPath` args: `[0]` paint op (OPS constant), `[1][0]` Float32Array
of interleaved `[cmd, x, y, …]` (curves carry six coords, close none), `[2]`
precomputed bbox in path space. Path opcodes inside the array are LOCAL
(`0`=moveTo, `1`=lineTo, `2`=curveTo, `4`=close), **not** `OPS` constants. An
unknown opcode must bail rather than step by a default stride, or the walk
desynchronises and returns plausible-but-wrong numbers silently.

### 8.6 `page.cleanup()` three-way race ✅ RESOLVED

`doc.getPage(n)` returns a **cached** proxy. **Resolution:
`runExtraction(loaded.doc)` runs inside `App.openFile`, after `loadPdf()`
resolves and BEFORE `setPdf()`.** In that window `PdfPage` has not mounted and
nothing else holds a page proxy. Costs no new state anywhere.

`run-extraction.ts` does NOT call `page.cleanup()` — ownership stays with
`PdfPage` (§6.9). Extraction runs once per document over every page. ✅ Verified
harmless on a 50+ page PDF: opens in seconds.

### 8.7 Sizes are derived by repetition, never hardcoded

A form repeats its furniture; nothing else does. Checkbox width 8.0pt occurs 20
times on the Hebrew fixture, 8 on the W-9, and **nothing qualifies on the
tax-authority form** — which correctly yields `checkboxSize: null`.

**Checkboxes:** histogram square-ish, low-complexity single-subpath shapes;
take the mode; require ≥3 occurrences. Squareness is _proportional_. Document-
level pooling matters: fixture page 2 has one checkbox and no mode in isolation.

⚠ Fixture page 2 also contains ~20 tiny vector shapes (0.57–2.37pt) that pass a
naive squareness test. Doc-level mode plus the ≥3 rule excludes them; without it
page 2 reports 21 checkboxes. An absolute size floor (~3pt) would be a cheap
second guard.

**Combs:** runs of ≥3 consecutive **equal** gaps between thin vertical ticks
sharing a y-band. Gap tolerance must be **proportional** — the ID field's first
cell is genuinely 0.49pt narrower, and a flat 0.4pt tolerance reports 8 cells
for a 9-digit ID. **On a rejected run, advance by ONE tick**, since two combs
side by side share a divider.

**Leaders** are dashed strokes — parameter-free. Known limit: solid underlines
get nothing, and on the W-9 those same solid rules ARE the field boundaries
(§8.17). Identical geometry, opposite meaning.

### 8.8 Blank detection: three signals, not one

The Hebrew fixture contains zero underscore-runs, dot-leaders or dash-runs in
its text. Its blanks are whitespace runs followed by a 48–105pt positional jump
(against sub-1pt between words); its dotted leaders are vector strokes.

`literalBlanks` patterns: `_(?:\s?_){2,}`, `\.(?:\s?\.){4,}`, `-(?:\s?-){3,}`.
Thresholds are set by what they must NOT match — `...`, `1.1.2008`, `co-op`.
✅ **Fired for the first time on the tax-authority form** (§8.39); still subject
to §8.24's granularity limit.

Gap threshold is one em of the adjacent text, not a constant.

⚠ **Known false positive, accepted:** the fixture's unsubscribe line has a
51.7pt gap and gets a `writeIn` tag. Real blanks measure 74–261pt, so separating
them needs a hardcoded number. Tags enrich and never gate, so the model reads
the line and correctly calls it prose. **Do not "fix" this with a constant.**
The W-9's masthead does the same and the model ignored it there too.

### 8.9 Matching shapes to lines

**Checkboxes need a horizontal tiebreak.** Nearest-baseline alone fails: a box
2.4pt from its real line is 2.3pt from a sidebar advert, and the advert wins.
Among lines in the vertical band, pick the one whose **text edge** is nearest.
On an RTL line the relevant edge is the **right** one.

**A comb's label is NOT the nearest line above it.** Section ד lays each row out
as three lines: labels, signature text, tick marks. Rule that works on both
layouts: **walk upward and take the first line containing a run that
horizontally OVERLAPS the comb.** Nearest-above gets page 2 wrong 3 times of 3.

`matchCheckboxes` is run-keyed (§8.22): returns `Map<Line, CheckboxMatch[]>`,
appends, each box carrying its own label run.

### 8.10 Calibrated mark offset

Checkboxes sit a stable distance from their line's text edge: median 2.75 /
2.44 / 2.75 across the fixture's pages, 5.60 on the W-9. Learn it from the
boxes that exist, then apply it to lines where **no box was drawn**.

⚠ **It measures to each box's OWN LABEL RUN**, not the line edge, with the line
edge as fallback for unlabelled boxes. This had to change with §8.22:
`line.minX` is the leftmost point of the WHOLE line, so on a five-option row
boxes 2–5 would each report a large negative offset and drag the median.

⚠ **`markOffset: 3.00pt` means nothing was calibrated** — that is
`FALLBACK_MARK_OFFSET`. Seen on the tax-authority form (no drawn boxes) and on
the scan. `smoke.ts` labels it "(calibrated)" either way; mildly misleading.

### 8.11 RTL cell order — seen, and defused

`cellRects` indexes cells **left to right, geometrically**. On a Hebrew form the
first character of an ID belongs in the **rightmost** cell, so a 9-digit ID
fills index 8 down to 0. ✅ Confirmed visually via `GeometryOverlay`.

✅ **No longer a risk** — click-to-prefill was cut (§9.4), so nothing writes
into cells programmatically. **If prefill is ever revived, this is the first
thing to get right.**

### 8.12 ⚠ A line can carry SEVERAL fields — THE BUG WITH FOUR HEADS

Page 1's עמית table puts four column labels on ONE line with a 6-cell comb and
a 9-cell comb beneath it. Keying affordances by line kept the first and
**silently dropped the ID number field**.

Affordances belong to **runs**, not lines. `PayloadLine.fields` is an array,
each entry carrying its own `ref`. The `geometry` map is keyed by BOTH field
ref and line id: refs give a detected shape's exact rect, line ids give the
calibrated fallback.

⚠⚠ **THE SAME BUG HAS APPEARED FOUR TIMES:**

1. **Combs** — fixed §8.12.
2. **Checkboxes** — `matchCheckboxes` kept one box per line. Fixed §8.22.
3. **The store** — `classifications` keyed by line id. Fixed §8.36.
4. **The marker keys** — `key={verdict.id}` gave duplicate React keys for three
   verdicts on one line. Fixed to `ref ?? id` (§8.37).

**RULE: when a line can carry several of something, check every map keyed by
line id.** `hasWideGap` is the remaining one and is deliberately unfixed.

### 8.13 Duplication to clean up

`extract-geometry.ts` exports `combCellRect` (single rect) and
`detect-field.ts` has a private `cellRects` (array) doing the same job. An
exported function is never "unused", so nothing will flag it. **Low priority.**

### 8.14 ⚠⚠ THE CONTENT STREAM IS NOT IN READING ORDER

pdf.js emits items in the order the producer wrote them; InDesign writes one
text frame at a time. Measured: page 1 — section א, then ג, then ב.

**Fix: sort each page's lines by y descending.** Stable sort, so lines sharing a
baseline keep stream order for free. Correct on both fixture pages, and ✅ on the
tax-authority form.

⚠ **FRAME GROUPING WAS TRIED AND FAILS — do not re-attempt.**

⚠ **LINE IDS SHIFT.** Ids are array positions (`p1l15`), so they change on every
re-extraction. Payload and geometry are built from the same array in one pass,
so nothing breaks — but ids noted in an old session are stale, classifications
must never be cached across a re-extraction, and `App` clears `focusedLineId`
in `openFile` for the same reason. **The chunk runner's run token (§8.42)
exists for this reason too.**

### 8.15 ⚠ The `hasEOL` guard — three revisions, and why

A PDF from Word, LaTeX, or a scanner may emit no `hasEOL` at all. Then
`splitIntoLines` returns **one line per page** with no error, the payload
becomes a few enormous strings, and nothing looks broken.

**Revision 1 — items-per-line ratio. WRONG, do not restore.** It false-positived
on ordinary documents: items-per-line measures how aggressively the producer
merged runs, not correctness.

**Revision 2** used the right measurement with `some()`, which failed a whole
page on one odd group.

**Revision 3 — CURRENT.** A line is text sharing a baseline, so measure that: a
group's vertical spread against its own tallest glyph. Fall back only when more
than **25%** of a page's groups exceed 3×.

**The clustering fallback, measured.** Forcing it on the fixture yields
50 / 48 / 24 against the correct 52 / 48 / 24 — both merges are the sidebar
advert gluing onto body lines. ⚠ `משיכה חלקית` is a real field, and the merge
extends its `line.maxX` across the advert, so **on the fallback path a checkbox
mark for that line can land hundreds of points off.** If marks look wildly
misplaced on a non-InDesign PDF, look here first.

⚠ **STILL NEVER FIRED ON A GENUINELY BROKEN DOCUMENT.** `smoke.ts` prints
`lineSource` and warns loudly if it ever says `"clustered"` — that remains the
single most valuable unclaimed result.

✅ **`chunk.ts` now carries a SECOND detector for the same failure.** A single
line whose serialised size exceeds the whole character budget is what a failed
line split looks like from there, and it warns by name and tells you to check
`lineSource`. Two independent signals for the highest-risk unknown.

### 8.16 The corruption rule must be gated by document script

§8.4's rule flagged `SaaS`, `JavaScript`, `PayPal`, `macOS`, `iPhone` — 8
distinct, 22 occurrences, all false, on an English document.

**Gate: suppress the rule when Latin exceeds 15% of the document's letters.**
Fixture 1.6%, W-9 100.0%, tax-authority form 0.0%. ✅ Zero false badges on the
W-9. Nothing has ever landed near the boundary; a genuinely bilingual form is
untested.

`extract-text.ts` computes `suspectRanges` unconditionally and reports
`letters: { latin, rtl }` per page; `detect-field.ts` decides whether to surface
`unreliableText`. Document-level, not per page.

### 8.17 US FORMS BUILD BOXES FROM UNCONNECTED STROKES

IRS W-9 page 1: **every shape is `cmds=2`** — one moveTo, one lineTo — with
either zero width or zero height. The form contains **no rectangles at all**.
The box around "1 Name of entity/individual" exists only visually, as four
unrelated line segments meeting at corners.

**And the copilot works anyway** (§3.1). A rule-bounded-box detector is
optional, affecting placement only. Distinguishing table furniture from a field
boundary probably needs the model, not more geometry.

See §8.39 for the three-idiom table.

### 8.18 Groq free tier cannot fit a Hebrew document — ⚠ SUPERSEDED BY §8.42

The unchunked fixture payload is 12,266 JSON characters, 6,159 of them Hebrew —
roughly one token per character on Llama's tokenizer, so ~8,200 input tokens
with the system prompt. Groq's free tier caps `llama-3.3-70b-versatile` at
12,000 TPM and **counts `max_completion_tokens` toward the estimate before the
request runs**: `Limit 12000, Requested 13541`.

`maxTokens` was per-provider in `PROVIDER_CONFIG` — 8000 Anthropic/OpenAI, 3000
Groq — and is now also derived per chunk (§8.42).

⚠ **Chunking changes this from "impossible" to "slow".** Groq's 3,000-token
ceiling gives a 1,500-char budget, so the fixture becomes ~11 chunks at
concurrency 1 — roughly two requests a minute against the TPM cap.
**UNTESTED.** See §17.2.

### 8.19 Provider notes

- **Anthropic requires `anthropic-dangerous-direct-browser-access: true`** for
  browser calls. ✅ Verified working from the deployed web origin, not just from
  an extension page. Without it, CORS rejection looks like a network failure.
- **Groq is OpenAI-compatible** — same request body, same response shape.
- **`fetch` rejects with `TypeError` for both network failure and CORS.** In the
  extension that usually means a missing `host_permissions` entry; Chrome does
  not apply manifest permission changes on hot reload.
- Model names live in ONE place, `PROVIDER_CONFIG` in `provider.ts`. Currently
  `claude-sonnet-5`, ✅ verified current this session.
- ⚠ **`stop_reason` is logged** when it isn't `"end_turn"`, and now prints
  **`max_tokens sent` and `output_tokens used` alongside it**. Keep all three.
  `stop_reason` alone says the ceiling was hit; it does not say where the
  ceiling was, and that addition identified §8.43 in one run instead of three
  competing theories. It has now distinguished "ran out of room" from "chose to
  stop" on four separate occasions (§8.34, §8.40, §8.43).

### 8.20 ❌ CORRECTED — `literalBlanks` had NEVER fired

The previous version of this section was WRONG and marked ✅: it claimed the
W-9's line 3b dot run matched. It did not. `smoke.ts`'s mark-source histogram
showed `checkbox: 4, gap: 11` and **no `literal` entry at all**.

**How the false ✅ survived a session:** both available observations — dots in
the extracted text, and a `writeIn` badge on the row — were consistent with the
claim, and neither could test it. The badge was unattributable because
`hasWideGap` emits the same tag.

**Two lessons worth more than the finding:**

1. **A tag with no provenance cannot confirm the detector that produced it.**
   Fixed by adding `MarkSource` to `FieldGeometry`.
2. **The tool that prints numbers caught what a session of inspection missed.**

Cause: §8.24. It finally fired on a different document: §8.39.

### 8.21 TWO-COLUMN PAGES DO INTERLEAVE — and it starts at line 0

W-9 page 1's masthead arrives shuffled across three layout blocks, and the form
number is itself three runs joined in the wrong order.

**Blast radius, measured not assumed:**

- **Placement: UNAFFECTED.** Marker coordinates come from the geometry map,
  never from list position.
- **Panel readability: degraded** in those regions.
- **Model context: degraded, and survivable.** The model classified 3a and 3b
  correctly on this exact page.

**Not fixable by §8.14's route.** A real fix means clustering lines by x-extent
into column bands, which needs a rule for when a page IS two-column — and
getting that wrong scrambles a single-column form, the common case.
`page.getStructTree()` remains the correct answer for tagged PDFs. Deferred.

⚠ **New consequence under chunking:** `boundaryScore` assumes consecutive
payload lines are vertically adjacent. On an interleaved page they are not, so
the vertical gaps it measures are meaningless and cut points there are
effectively arbitrary. Not a regression — placement is still unaffected — but
worth knowing before reading a W-9 boundary report and concluding the search is
broken.

### 8.22 ✅ FIXED — several checkboxes on one line

W-9 line 3a extracts as a SINGLE line carrying five options with five drawn
checkboxes. `matchCheckboxes` kept **one box per line**, so four got no rect.
Measured before the fix: `checkbox: 4` against 8 boxes detected document-wide.

**Fix (run-keyed, mirroring `matchCombs`):** returns `Map<Line, CheckboxMatch[]>`
and APPENDS; each match carries its own `labelRun` — nearest run on the side the
text runs toward (LTR: right, RTL: left). **Getting this backwards labels every
box with its NEIGHBOUR's text**, which reads plausibly on a row of similar
options. Matches sorted into reading order. `calibrateMarkOffset` changed in the
same edit (§8.10).

**Result:** page 1 fields 14 → 18, geometry map 243 → 247, `checkbox: 8`.
✅ Confirmed on screen, and `f0`–`f4` resolve to the five option labels in order.

✅ **`labelRun` now also verified on a Hebrew multi-option row** — the
tax-authority form's income table has `אין הכנסות ☐ / יש הכנסות ☐` twice on one
row, and the model separated applicant from spouse correctly (§8.39).

⚠ **`hasWideGap` was NOT made run-keyed.** It still emits one `writeIn` per line
however many gaps it finds, so line 3a carries a sixth field overlapping the
five checkboxes. Deliberate: the checkbox fields already carry placement, so the
extra tag is redundant rather than wrong. Visible on the עמית row as a stray
`write-in` badge next to two comb badges — cosmetic.

### 8.23 §9.7's design decisions, tested rather than assumed

Verified live on Groq / llama-3.3-70b against the W-9 — the WEAK model, so these
are a floor.

- **History flattening works.** "And the one right after it — does that apply to
  me?" resolved correctly with no restatement. Do not add a `messages` array
  until something actually fails.
- **The hardcoded English rule works.** A Hebrew question against an English
  document returned English.
- **Both refusal rules held.** "What's the deadline?" returned "not specified in
  the provided form". "How do I fill in Schedule K-2?" declined and pointed at
  Form 1065.
- ✅ **It recovered a classification failure live (§8.28).**

### 8.24 `literalBlanks` matches per RUN, and a dot leader is one run per dot

W-9 line 3b extracts as 19 runs: `["…See instructions", " ", ".", " ", ".", …]`.
`literalBlanks` iterates `line.runs`, so the longest string it ever tests is
`"."`. The pattern needs five. **It cannot match on that document.**

**The regex is correct** — joined, the line matches cleanly; the LLC line's four
dots correctly do not.

**Fix, KNOWN AND DEFERRED:** match against `line.text`, map character offsets
back to runs, union the rects of the runs a match spans. Union is
direction-agnostic, so the RTL branch is only needed for the single-run case.

**Why still deferred:** it fired on the tax-authority form (§8.39), where blanks
ARE single underscore runs — so the granularity limit only costs the exact rect
of blanks that `gap` already finds. Do it if a document appears where a
multi-run literal is the ONLY signal on a line.

### 8.25 ✅ Geometry overlay — placement validated in both scripts

`viewer/GeometryOverlay.tsx`, dev-only. `g` cycles off → fields → all. Draws
every rect coloured by `source`, dashed when `fromDrawnShape` is false, comb
cells drawn individually and NUMBERED. `pointerEvents: "none"` throughout.

**Built instead of verdict markers as the first §9.4 step**, and that was the
right call: no API key needed, covers all 247 rects, works on any document.
Verdict markers became the same rects in different colours. Results: §7.3.

### 8.26 Overlapping detectors on one line

W-9 line 3a shows five checkbox rects AND a `gap` writeIn rect over the same
span. `VerdictMarkers.resolveRect` decides by source priority, preferring
measured ink over calculated position (§9.4).

### 8.27 Optional `ref` — the model names WHICH field

- `projectLines` sends each field's `ref`.
- Prompt rule 6 asks the model to name the specific field on a multi-field line,
  and says an omitted ref is handled correctly while a wrong one puts a mark on
  the wrong box.
- `parseResponse` validates the ref **against that line's own refs** — a global
  check would accept `p1l7f0` returned against `p1l3`. An invalid ref **strips
  the ref, it does not drop the row**.

⚠ **REF EMISSION IS HIGH-VARIANCE, AND CHUNKING MADE IT WORSE.** Previously
measured across runs on the same build and document: 19/20, 16/20, 5/21, 9/9.
Under chunking, per chunk across four runs: chunk 0 gave 5/10, 8/10, 5/10,
9/10; chunk 1 gave 10/14, 4/16, 16/16, 10/14; chunk 2 gave 5/5, 2/5, 0/4, 2/5.

Consequence: `resolveRect`'s ambiguity path (rule 3 — draw nothing) fires or
doesn't depending on the run, so **the same document can show a different number
of green marks run to run.** Both paths have been exercised clean, but this has
not been looked at on screen since chunking. See §8.45.

Absent ref degrades to pre-§8.22 behaviour, so §9.3's tested passes remain the
floor.

### 8.28 Classification UNDER-returned; the question box recovered it

W-9 through Groq: 9 verdicts on a form with ~12 real fields, with line 6 (City,
state, ZIP) getting no verdict though line 5 (Address) did. Asked directly in
the question box, the model answered correctly.

⚠ **Silent omission is worse than over-eagerness:** an over-eager verdict is
visible and dismissible, a missing one looks like "nothing to do here." **This
is why a failed chunk must render an error and a Retry button rather than
quietly leaving a hole (§9.1).**

✅ Root cause was prompt weakness, not model capacity — fixed by §8.35.

### 8.29 RTL geometry validated visually

Marks land right of the label on RTL lines; coverage visibly denser than the
W-9's. The 9-cell `מס' הזהות` comb numbers left to right, so cell 0 holds the
LAST digit (§8.11).

### 8.30 ⚠ The OUTPUT ceiling — ❌ PARTIALLY CORRECTED, and the workaround is GONE

Full fixture, 124 lines, Anthropic: 8,000 tokens / 90s → timed out. 4,000 →
truncated mid-JSON. 8,000 / 180s → generated in ~100s, still truncated.

§8.18 measured only the INPUT side. Hebrew output tokenizes at roughly one token
per character, and 124 verdicts with prose reasons do not fit in 8,000 tokens
regardless of how long you wait.

❌ **THE CLAIM THAT PAGE 1 "LANDS COMFORTABLY" WAS WRONG.** Measured this
session: three unchunked runs of page 1 alone gave **2,553 chars truncated**,
then 3,636 and 3,390 complete. It lands NEAR the ceiling and occasionally over.
"Comfortable" is exactly the word that would stop someone chunking a page later,
which is why the correction matters more than the number.

✅ **The per-page workaround is REMOVED.** `CopilotPanel` no longer filters by
page; `runClassification` takes the whole payload and `chunkPayload` partitions
it. See §8.42.

⚠ **`CLASSIFY_TIMEOUT_MS` is still 180_000** and is now too generous — a chunk
generates in a fraction of that, and under concurrency a hung request holds a
slot for its whole timeout. Lower it against a measured chunk duration.

### 8.31 §3.1's headline claim — CONFIRMED, and it survives chunking

First run (no new job): the untagged clause got no verdict — defensible, since
an irrelevant clause is fair to omit, but it meant the claim was unproven for
two sessions.

With "started a new job in June 2026" the model returns **a verdict on the
clause itself**, quoting its text and rejecting it on the 13-month condition.
Stronger than the original evidence, which was the model reasoning about it
while classifying a _neighbouring_ clause.

**Counts: 5 consecutive runs pre-chunking, 2 of 2 unchunked runs this session,
and 7 of 8 chunked runs.** The single miss was the run that stopped at 9
verdicts before the rule 1 change (§8.44).

⚠ **Check the claim on the run you are about to demonstrate.** One badly chosen
context makes the best line unsupportable.

### 8.32 ✅ The language rule, verified — and it holds under chunking

Fixture page 1, Anthropic, context carrying real personal data:

| Field      | Value       | Why it matters                                               |
| ---------- | ----------- | ------------------------------------------------------------ |
| Name       | `כהן משה`   | Hebrew script, family name FIRST — matching the column order |
| ID         | `039274865` | 9 digits into a 9-cell comb                                  |
| Birth date | `120385`    | DDMMYY into a 6-cell comb, not DDMMYYYY                      |

All three correct in every chunked run. Every reason in English. Hebrew terms
preserved inline where the term IS the concept (`פיצויים`, `קצבה מוכרת`) rather
than translated. ✅ §3.2's cell-count argument confirmed at the same time.

### 8.33 The language rule leaked intermittently — fixed by §8.35, and it leaks again under chunking

Two of five reasons came back in Hebrew on exactly the rows whose reasoning
quoted the form's Hebrew text; a later run had all five in Hebrew on the same
build. English and Hebrew alternated across identical builds.

**Lesson that outlived the bug: one pass proves nothing about a prompt rule.**

⚠ **A NEW LEAK, IN THE OPPOSITE DIRECTION.** One chunked run returned ENGLISH
`value_or_instruction` values on a Hebrew form — "Consent to receive additional
marketing from Harel group and partners", "License holder's name/number and
identification confirmation", "Signature of license holder". A different run
returned `"n/a"` as the value on five rows. Once each in eight runs.

Reasons stayed English correctly throughout, so the CRITICAL block is
half-working: it holds the `reason` side and not the `value_or_instruction`
side. **Not yet addressed** — deliberately, so the rule 1 change (§8.44) could
be measured alone. When it is addressed, try MOVING before rewriting (§8.35).

### 8.34 The capacity theory was WRONG — a recorded wrong turn

When Hebrew reasons appeared alongside a drop from 19 verdicts to 5, the obvious
theory was that Hebrew's ~4× token cost exhausted the output budget. **Wrong.** A
later run produced 6 verdicts with short English reasons and a ~2,700-character
response against an 8,000-token ceiling, and `stop_reason` was never
`max_tokens`. The model was choosing to stop.

Drift and omission were two separate problems that appeared together.

### 8.35 ✅✅ THE PROMPT REWRITE — position mattered more than wording

Five changes to `SYSTEM_PROMPT` in `classify.ts`, all needed:

1. **The language rule moved OUT of the numbered list** to AFTER the JSON
   schema, under its own `CRITICAL` heading.
2. **`reason` hardcoded to ENGLISH** rather than "the language the person used".
3. **Rule 1 given a numeric floor:** "a page typically has 15–25 lines worth
   answering… if fewer than 10, go back through the lines you passed over",
   plus "never stop early because the answer is getting long."
4. **Reasons capped at 25 words**, one sentence.
5. **New rule 9:** never leave `value_or_instruction` empty on a `fill`.

Results across six runs since: 19–21 verdicts, English reasons every time,
Hebrew values every time. Raw response matches parsed output exactly.

⚠ **The strongest lesson available here:** the same requirement stated as rule 4
of 8 drifted on 2 of 5 rows; stated after the schema under its own heading it
has held on every run since. **When a prompt rule is being ignored, try MOVING
it before rewriting it.** Do not tidy the prompt's structure.

⚠ Rule 1's floor was later changed for chunking, with an inconclusive result —
§8.44. Everything else here is untouched.

### 8.36 ✅ FIXED — the store collapsed multi-field verdicts

`runClassification` built `new Map(...map((c) => [c.id, c]))`, keyed by LINE id.
Line `p1l14` carries three verdicts. **Last write won, and two of three were
silently lost** — at most one marker could ever appear on the עמית row. True for
as long as classifications had existed.

**Fix:** key on `c.ref ?? c.id`. ✅ Three markers now render on that row.

✅ **The panel side is fixed too:** `CopilotPanel` builds its own line-keyed
index of ARRAYS (`byLine`) and renders one `VerdictBlock` per verdict.

✅ **That keying is also what makes the chunk runner's merge free** — the store
key is already unique per field, and chunks own disjoint ids (§3.4), so merging
is a spread.

**Third occurrence of §8.12's line-vs-run bug** — see the rule there.

### 8.37 ✅ FIXED — Rule 9 is unreliable, and captions overflowed

**Rule 9 does not hold consistently.** One run returned Hebrew labels on every
checkbox skip; the next returned empty strings throughout, same prompt and
context. **Do not depend on the model for captions.** Confirmed again this
session by the `"n/a"` values (§8.33).

**Caption overflow, fixed with three changes** in `VerdictMarkers.Marker`:

1. **Anchor on the side the text comes from.** RTL captions pin their right edge
   to the rect's right edge and grow leftward into the page.
   ⚠ Direction comes from `entry.dir`, copied off `Line.dir` in
   `detect-field.ts` — **not** derived from the coordinate.
   `markRect.x > width/2` was the obvious proxy and is wrong on the 9-cell comb,
   whose left cells sit the other side of the midpoint from the rest.
2. **`maxWidth` clamped to the room remaining**, with nowrap + ellipsis.
3. **Flip below the rect** when there's no room above.

Plus the parent clips, so nothing can escape the page.

**`markerLabel` branches on field kind:** checkbox → the field's `label` wins
(the action is a tick, the content is worthless); cells/writeIn → the model's
value wins (`039274865` is the point). Each falls back to the other.

**And a duplicate React key was fixed** — `key={verdict.id}` collided for three
verdicts on one line. Now `ref ?? id`. Fourth head of §8.12.

### 8.38 Diagnostics that must survive, and the DEV-guard trap

⚠⚠ **EVERY `import.meta.env.DEV` GUARD IS DEAD IN THE PRODUCTION BUILD.** Vite
strips those blocks at compile time — they are not false, they are gone. An
unpacked extension loaded from `dist/` is a production build. This cost real
time on four separate occasions.

✅ **FIXED:** `copilot/dev.ts` exports `COPILOT_DEV`, a real runtime constant,
used in `run-extraction.ts`, `classify.ts`, `chunk.ts` and `copilotStore.ts`.
⚠ **Set it to `false` before deploying** — `smokeReport` walks every line of
every page and the chunk report adds two lines per chunk.

**Logs worth keeping:** `smokeReport(result)`; the chunk partition report;
`[copilot] chunk N: X verdicts, Y with a ref`; `[copilot] raw response: N chars`
and `raw: …`; and `stop_reason` with `max_tokens sent` and `output_tokens used`
in `callAnthropic` when it isn't `end_turn`. None touches the API key. Keep it
that way (§4).

⚠ **`chunkPayload` is currently called inside `runExtraction`'s try/catch.** If
it ever throws, `runExtraction` returns `null` and the panel says it couldn't
read the document — a dev-only diagnostic presenting as an unreadable PDF.
`smokeReport` has the same exposure and has been fine. Wrap separately if it
ever bites.

**A separate trap: a stale bundle looks exactly like broken code.** Check the
bundle hash in the console before believing a result.

### 8.39 ✅ A THIRD FORM IDIOM — checkboxes as text glyphs

A one-page Hebrew government tax form. `smoke.ts`: 61 lines, 19 tagged, 22
fields, **`boxes: 0`**, `checkboxSize: null`, `markOffset: 3.00pt` (= fallback,
nothing calibrated), `lineSource: eol`, reading order correct.

**Its checkboxes are `❑` characters in the text layer.** There is nothing for
`extract-geometry` to find. Three idioms now, all incompatible:

|             | Hebrew fixture            | W-9                      | Tax form            |
| ----------- | ------------------------- | ------------------------ | ------------------- |
| Checkboxes  | drawn rects (20)          | drawn rects (8)          | `❑` in the text     |
| Field boxes | none                      | four unconnected strokes | table rules         |
| Blanks      | whitespace run + 48–105pt | region bounded by rules  | literal underscores |
| Detected by | `hasWideGap`, leaders     | `gap`                    | `literal`, `gap`    |

✅ **`literalBlanks` fired for the first time in the project's history** —
`literal: 2` — because this form types its blanks as underscore runs in a single
run. §8.8's thresholds were right all along.

✅ **The copilot works on it.** Every checkbox option got a verdict with zero
geometry behind them, including the two-column income table, and `labelRun`
correctly separated the applicant's column from the spouse's.

⚠ **But classification hit the ceiling — see §8.40 — and it has NOT been retried
since chunking landed.** That retry is the single highest-value test
outstanding.

### 8.40 ⚠ TWO truncation modes, and pages are the wrong chunking unit

The tax form is ONE page of 61 dense Hebrew lines. Both attempts failed
differently:

- **Sparse context** → response truncated mid-string at 3,315 chars,
  `stop_reason: max_tokens`, unparseable JSON. Nearly every line came back
  `unclear` **with a long Hebrew field description** in
  `value_or_instruction` — so a sparse context costs MORE output, not less.
  Output cost scales with how little the user tells you (§9.2).
- **Full context** → **zero characters** returned, `stop_reason: max_tokens`.
  A different failure: the budget went before any text was emitted.

⚠ **Recorded as a wrong turn:** the prediction that a fuller context would
shorten the values and fit was wrong. Same mistake as §8.34 — reasoning about
token budgets instead of measuring them.

**The structural point: §8.30's per-page workaround has no smaller unit for a
one-page form.** The fix is chunking by CHARACTER BUDGET, not by page.

✅ **THE FIX LANDED — see §8.42.** And ⚠ **the failure did not disappear** —
see §8.43.

⚠ **Embeddings/RAG do NOT apply here.** The input already fits (~7,700 tokens
against a 200k window); retrieval would re-create the gated design §3.1
disproves. The ceiling is on the OUTPUT, whose length scales with the number of
fields, and no retrieval scheme shrinks that.

### 8.41 ⚠ A log that printed a SUBSET while reporting a TOTAL

`runClassification` logged `${result.classifications.length} verdicts,
${withRef.length} with a ref` — and then logged **`withRef`**, not
`result.classifications`.

So a run with 20 verdicts, 19 of them carrying a ref, printed a header saying 20
and an array of 19. The one missing entry was always the ref-less one — which,
on this document, is the `התחלתי לעבוד` clause, the single most important
verdict. **It read as a targeted silent drop for three debugging rounds.** Two
wrong theories were built on it (a hallucinated line id, then a store filter)
before the log itself was suspected.

**Fixed:** log `result.classifications`. The ref count is already in the string.

**Same shape as §8.20** — an observation consistent with a bug, that could not
test it. **A diagnostic that prints a filtered view must not report an unfiltered
count.**

✅ **Applied again this session.** `chunk.ts`'s report prints
`ownedChars / sentChars` labelled, because printing only the larger figure next
to the budget made every chunk read as over its limit when none of them was.
And `reportChunks`'s doc comment says explicitly that it does NOT print the best
gap available in the window — because it cannot, and a comment wider than its
output is how a false conclusion survives a session.

### 8.42 ✅✅ CHARACTER-BUDGET CHUNKING — the whole document, in parallel

**The shape.** `chunkPayload(payload, geometry, { budgetChars })` partitions the
payload into chunks whose OWNED lines are disjoint. Each is also sent two lines
either side as labelled context it must not answer for (§3.4). The store runs
them with a concurrency cap, merges verdicts as each lands, and tracks per-chunk
state so one failure costs one chunk.

**Results, Hebrew fixture, four runs:** 5 chunks, **40–42 verdicts across three
pages** against 20 for a single page unchunked. Chunks land out of order.
Partial results render as each arrives. No rate limiting on Anthropic at
concurrency 4.

**Where to cut.** Not at exactly the budget: within the last fifth of it, take
the boundary with the largest vertical gap between consecutive lines, because a
wide gap is a section break and a section break is where the model loses least
by not seeing what follows. Page changes score `Infinity`. Scale-free by
construction — it compares gaps within one page against each other and never
against a threshold, so it is not a tuning knob (§13.1).

⚠ **THE BUDGET IS 4000 AND 2500 WAS TRIED FIRST AND FAILED STRUCTURALLY.** The
fixture's eligibility clauses run ~240 serialised characters each, so nine of
them is ~2,200 — at 2,500 the section could survive intact only if a chunk began
exactly on its first clause. A cut through it was close to forced, and that
section is the one whose internal contrast produces §3.1's headline verdict. At
2,500 the boundary landed after `פרשתי מעבודתי בתאריך…`, mid-section. At 4,000
the whole section sits in chunk 0 with four lines of margin.

⚠ **4000 IS DERIVED FROM A MEASUREMENT, NOT PICKED.** Page 1 serialises to
~8,000 characters and classified (usually, §8.30) inside the 8,000-token
ceiling, so 8,000 chars is a size known to fit; this is half of it. Raise it
only against another measurement — the failure above it is a truncated reply,
which arrives as unparseable JSON rather than as a warning.

⚠ **`>=`, NOT `>`, IN THE BOUNDARY TIE-BREAK.** Gaps clamp at zero, so on
evenly-spaced body text every candidate ties, and strict `>` keeps the FIRST —
which is the start of the window. That silently caps every chunk at 80% of the
budget on exactly the documents with no section breaks to find. Preferring the
latest on a tie packs chunks full and never costs a real gap, because a real gap
still wins outright.

⚠ **THE BOUNDARY SEARCH CANNOT SEE A GAP OUTSIDE ITS WINDOW.** Chunk 1 crossed
a page break — the best boundary available, scoring `Infinity` — and then cut
mid-page at 1.2pt, because the break fell earlier than the 80% window and was
never a candidate. Fixes are widening `BOUNDARY_WINDOW` or taking any page break
on sight. **Neither has been tried**, and they should not be tried in the same
edit as a budget change.

⚠ **A RUN TOKEN GUARDS STALE RESULTS.** Line ids are array positions (§8.14),
so a chunk landing after another document was opened would write verdicts keyed
to ids that now mean other lines — silently, and looking plausible on screen.
Module scope rather than store state, so it can be read synchronously inside an
await chain; checked after every await; bumped by `resetResults`.

⚠ **A SHARED CURSOR, NOT BATCHED `Promise.all`.** Batching idles the whole pool
waiting for the slowest member of each batch, and chunk durations vary by more
than a factor of two.

**Per-provider derivation.** Budget is `maxTokens × 0.5`; concurrency is 4 on
Anthropic/OpenAI and **1 on Groq**, which counts `max_completion_tokens` toward
its per-minute cap before the request runs. `maxTokensFor(chunk)` asks for
`max(1500, ownedChars × 2)` rather than a flat ceiling, for the same reason — on
Anthropic an unused ceiling costs nothing, on Groq it costs the next request.

**Cost:** roughly 2–2.5× the old run for 3× the coverage. Input roughly doubles
because each chunk carries the full system prompt (~1,100 tokens) and the
context answers; output per verdict is unchanged. ⚠ **The real cost is
iteration** — an experiment is now 5 requests per run and §8.33 says five runs,
so 25 requests. A dev flag that runs only chunk 0 would cut most experiments to
5, because most questions asked this session lived entirely in chunk 0.

**One verdict changed under chunking, consistently.** p1l28 was `skip` in both
unchunked runs and `fill` in all four chunked ones. Chunk 0 ends at p1l29, so it
never sees p1l34's full-severance option and reasons differently. Plausible from
less context, consistent, and a genuine consequence of the boundary rather than
noise. Recorded, not treated as a bug.

### 8.43 ⚠ A chunk burned the ENTIRE budget and emitted 54 characters

```
stop_reason: max_tokens · max_tokens sent: 8000 · output tokens used: 8000
raw response: 54 chars
{"fields":[
  {"id":"p1l12","fill":"unclear","
```

Chunk 0, 3,525 owned characters — a chunk that returns ~1,800 characters of
verdicts every other time. Once in four runs.

**This is §8.40's zero-character failure, in a smaller unit.** Chunking does not
eliminate it. What chunking gives you is that it costs one chunk and a Retry
click instead of the run — and the retry recovered it with 10 normal verdicts.
**That is per-chunk retry earning its keep on its first real outing**, and it is
a better story than "chunking works".

⚠ **DO NOT THEORISE ABOUT THIS.** §8.34 and §8.40 are both recorded wrong turns
from reasoning about token budgets instead of measuring them. Shrinking the
budget is NOT obviously the fix: the chunk is small and its output is small
every other time, so whatever consumed 8,000 tokens was not the verdict list.

**The diagnostic that identified it in one run** was adding `max_tokens sent`
and `output_tokens used` to the existing `stop_reason` warning (§8.19).
`stop_reason` alone says the ceiling was hit; it does not say where the ceiling
was, and without the other two numbers this would have been three rounds of
competing theories about whether something was clamping.

### 8.44 ⚠ Rule 1's proportional floor — an INCONCLUSIVE result, recorded not reverted

Rule 1 said *"a page of a bureaucratic form typically has 15–25 lines worth
answering. If you have written fewer than 10 verdicts for a page, go back…"* A
chunk is not a page, and one chunked run stopped at **exactly 9** verdicts on a
30-line chunk and dropped p1l25 — the only miss in eight runs. Changed to
*"you are given a section of a bureaucratic form, and roughly a third to a half
of the lines in it are usually worth answering. If you have written verdicts for
fewer than a third of the lines you were given, go back…"*

**Result: chunk 0 returned exactly 10 verdicts in all four runs after the
change, and 9 / 10 / 10 / 10 before it.** The floor moved; the behaviour did
not. The model lands on whatever floor it is given rather than treating it as a
minimum to exceed.

Where it DID fire: chunk 4 (15 lines) returned 7 verdicts in one run instead of
its usual 3, picking up p3l9, p3l12, p3l14 and p3l15 — lines no other run
touched. A third of 15 is 5, and 3 was below it. One run in four, on the
smallest chunk.

**p1l25 went 3/4 → 4/4, but n=4 cannot distinguish that from variance.**

⚠ **The honest read: rule 1 is not the mechanism it was assumed to be.**
Recorded as an inconclusive experiment rather than a fix, because a comment
claiming it worked is worse than no comment at all. The change is kept because
"page" was straightforwardly wrong once the unit stopped being a page.

### 8.45 ⚠ UNCHECKED: the markers on screen since chunking

Ref emission swung from 0/4 to 16/16 across chunks and runs (§8.27), and
`resolveRect` draws NOTHING when the winning source is ambiguous and no ref came
back (§9.4 rule 3). So the number of green marks on the page can differ run to
run on the same document with the same context.

**Nobody has looked at the page since chunking landed.** This is the first thing
to do next session, it needs no code, and the row to look at is p1l14 — three
fields on one line, and the case §8.36 and §8.37 were both about.

---

## 9. Phase 2 — what's built and what's left

### 9.0 Nothing is blocked

### 9.1 ✅ DONE — pipeline + panel

Extraction wired into `App.openFile`, §7.2 numbers confirmed in both builds,
`CopilotPanel` lists every line with page grouping and click-to-navigate.

**Restyled for density:** unanswered rows clamp to one line, answered rows to
two, each verdict is two lines (badge + field label + value, then the reason).
A left rail coloured by the strongest verdict on the line is the only structural
device. A counts strip (`5 to fill in · 1 unclear · 14 to skip`) replaces the
tagged/lines count once results exist, and counts FIELDS not lines — and now
covers the whole document for free, because it reads the whole map.

**Chunk progress and retry, new this session:** the loading line names how many
parts there are and how many are done; each failed chunk renders its own error
message and a Retry button. **A failed chunk MUST stay visible** — per §8.28,
silent omission reads as "nothing to do here", which is worse than an over-eager
verdict because it isn't dismissible.

⚠ **The loading copy should not quote a line count.** "124 lines" is correct —
`verify.ts` asserts 52/48/24 — but a "line" here is a shared baseline, not a
visual row: `p1l14` is one line carrying three fields, and rotated margin items
and EOL markers are dropped before counting. The number is precise in a way the
interface cannot explain. Name pages, or name parts.

⚠ **The filter default is derived, not stored:** `taggedOnlyOverride ?? taggedCount > 0`.
⚠ **The filter matches `l.fields || byLine.has(l.id)`** — tagged OR answered.
Filtering on `fields` alone hides the `התחלתי לעבוד` row, which has no field at
all. Don't simplify this predicate.

⚠ **`ContextForm` collapses** to a one-line summary when a classification
starts, and re-arms on the next run. Both branches carry `data-editor-chrome`.

⚠ **`App.tsx` layout:** the panel is a SIBLING of the scrolling `<section>`,
inside a `flex flex-1 overflow-hidden` wrapper. It used to be a flex child of
the scroll area, where the line stretched to the tallest item (the canvas) — so
the panel's height was driven by the document's, squeezing the list at 120% zoom
and pushing the ask box off-screen past ~150%. Don't move it back.

### 9.2 ✅ DONE — context intake

Provider dropdown, masked key field disabled until storage has been read,
"Forget this key", two free-text questions.

Switching provider clears the key — only one `{ provider, apiKey }` pair is
stored, and an Anthropic key sent to OpenAI produces an auth error that reads
like a broken integration.

⚠ **The context answers do real work — and a vague answer costs MORE, not
less.** With a vague situation the model returns `unclear` for name/ID/date and
writes a long Hebrew _field description_ into `value_or_instruction` for each
one. With real data it returns the value itself: `039274865`, `120385`,
`כהן משה` (§8.32). Short strings, and a better answer.

So richer context is both cheaper in output tokens and more useful — the
opposite of the usual intuition about context length. It is also why §8.40's
dense form failed hardest on a sparse context.

⚠ **Not fully proven.** The one direct test of "fuller context → fits" failed
for a different reason (§8.40, zero-character response). Observed reliably on
the fixture; treat the mechanism as measured and the conclusion as likely.

**Test context is in §15.2.**

### 9.3 ✅ DONE AND VERIFIED — the AI call, now per chunk

`classifyChunk(chunk, context, provider, apiKey)` in `classify.ts`.
Returns `{ id, ref?, fill, value_or_instruction, reason }`.

- **Ids validated against the CHUNK'S OWN lines** (§3.4), which does two jobs at
  once: rejects invented ids, and rejects real ids belonging to another chunk.
- Refs validated per line (§8.27).
- **180s timeout** via `AbortController`. ⚠ Now too generous — see §8.30.
- `maxTokensFor(chunk)` = `max(1500, ownedChars × 2)`, clamped DOWN by
  `provider.ts` to the provider's own ceiling, never up.
- Every failure path returns a readable message — never a thrown error, never a
  silent hang. **Under concurrency that matters more, not less:** one chunk
  rejecting must cost one chunk, not the run.
- ⚠ **The JSON parse has its OWN try/catch**, because `callProvider` has already
  returned successfully by then. Removing it turns a malformed reply into an
  unhandled rejection and the panel spins forever.
- Markdown fences stripped before parsing.
- ⚠ **The prompt's structure is load-bearing (§8.35).**
- ⚠ **`dropped N of M classifications` is now EXPECTED to fire at a low rate** —
  a verdict for a context line lands there. A jump is the signal that the
  "context only" instruction has stopped working; a count near the number of
  context lines means it is being ignored entirely.

### 9.4 ✅ DONE (read-only) — markers and the focus band

`viewer/VerdictMarkers.tsx` draws a green marker on every line the copilot said
to FILL IN, at the coordinates `detect-field.ts` computed.

**Only `fill` is drawn.** On a bureaucratic form most lines are skips, and
drawing them buries the two or three things the user must actually do. Nothing
is lost — the panel lists every verdict with its reason.

**Which rect, when a line has six** (`resolveRect`):

1. **Ref wins.** Validated against that line's own refs.
2. Otherwise **highest-priority source**: checkbox → comb → literal → leader →
   gap → calibrated. Measured ink before calculated position.
3. **Unless that is ambiguous** — several rects of the winning source and no
   ref. Then draw NOTHING. A mark on the wrong one of five identical checkboxes
   is invisible to the user and wrong on their form.

Lines with no fields fall back to the per-line calibrated entry — the
`התחלתי לעבוד` case.

**THE FOCUS BAND.** Markers only draw on `fill`, so every skip, unclear and
ambiguous fill had an answer the user couldn't locate. Clicking a panel row sets
`App`'s `focusedLineId` and paints an amber wash over that line, read from
`FieldGeometry.lineRect` — which exists for every line because `detect-field`
guarantees the per-line fallback entry.

- Amber, not green: green means "act here", and reusing it would make a skip
  look like an action.
- The focused panel row tints amber to match.
- Rendered BEFORE the markers so a marker on the same line draws over it.
- `PdfPage` change is a pure pass-through. No new layer, §6.10 untouched.
- ⚠ `focusedLineId` is cleared in `openFile` — line ids don't survive a
  re-extraction (§8.14).

⚠⚠ **NO CLICK-TO-PREFILL, DELIBERATELY.** The user places the value with the
existing text / symbol / signature tools. The AI's answer and the place you act
on it are still the same interface (§2) — that does not require the tool to type
for you. It also keeps §6.4's never-executed path unexecuted and §8.11's
mirrored-ID risk dead. **Say that rather than apologising for it.**

⚠ **See §8.45 — not looked at since chunking.**

### 9.5 ✅ DONE — multi-provider

Anthropic, OpenAI, Groq. One internal function branching on
`PROVIDER_CONFIG.openAiCompatible`. No `if (provider === …)` in UI code.

### 9.6 Web search grounding — CUT

`provider.ts` already takes `timeoutMs` per call, so the plumbing exists.

### 9.7 ✅ DONE — follow-up question box

A free-text box pinned at the bottom of the panel, with the document text
already in context. Markers answer "what goes in this field"; this answers "what
does מס שבירה mean" and "I have a loan against the account, does that change
which box I tick."

- `ask.ts` — prompt, history flattening, prose out. No parsing.
- 45s timeout (not 180 — a user watching a box will reload, and a reload loses
  the extraction AND every annotation).
- 1,200 output tokens. History: last 3 exchanges, answers truncated to 500 chars.
- **English answers, hardcoded**, except a literal value to type.
- ⚠ **`askThread` never holds a half-turn** — the in-flight question lives in
  `pendingQuestion`.
- ⚠ **`ask()` returns a boolean** so the panel clears its textarea only on
  success.
- ⚠ **Independent of classification by design.** Reads no `status`, no
  `classifications`. That independence IS the network-failure fallback and it
  earned its keep live (§8.23, §8.28). **It also still works on a document
  classification can't finish** (§8.40). Don't gate the box.
- ⚠ **Not a `<form>`** — a real form on an extension page submits and navigates.

⚠ **`ask.ts` still receives the WHOLE payload, unchunked.** It always has, and
has never failed, because its output is 1,200 tokens of prose rather than a
verdict per line — the input was never the constraint (§8.40). Worth knowing;
not worth changing.

**TODO left:** auto-scroll to the newest turn (LAYOUT effect, not `useEffect`),
and the §6.10 Delete-key check.

### 9.8 Phase 3 — CUT

AcroForm explanation layer. No test document has an AcroForm. **Cut, not
deferred.** Confirming one degrades rather than crashes remains untested and is
the only thing worth doing — `PdfPage` has never rendered pdf.js's own
AnnotationLayer underneath our overlays.

### 9.9 Deferred, with reasons — say these out loud if asked

- **Boundary window / page-break preference (§8.42)** — the search can't see a
  gap outside its window. Cheapest remaining improvement.
- **429 backoff in `provider.ts`** — deliberately absent (no retries, so one 429
  doesn't become two). Becomes necessary the moment Groq is tried (§17.2).
- **Two-phase classification (§17.3)** — the real cost reduction.
- **Two-column reading order (§8.21)** — panel readability and model context
  only; placement unaffected.
- **Rule-bounded box detection (§8.17)** — placement only; the same geometry
  means opposite things on different documents.
- **`literalBlanks` granularity (§8.24)** — `gap` already finds the same blanks.
- **Absolute size floor for checkbox candidates (§8.7)** — cheap second guard.
- **Sending classifications to `ask.ts`** — token cost.
- **Click-to-prefill (§9.4)** — cut on product grounds, not time.
- **`hasWideGap` run-keying (§8.22)** — redundant where it matters.
- **Splitting `CopilotPanel.tsx`** — readability only, no second caller.
- **Moving `assetUrl` out of `copilot/` into `state/`** — layer hygiene.
- **Deleting `asSingleChunk`** — transitional shim, no longer used by the store.
  ⚠ **A second path into `classifyChunk` is how the two drift.** Delete it.

---

## 10. Checklist

**Editor**

- [x] Viewer renders the fixture correctly, all 3 pages, both builds
- [x] Text placement and text-layer selection accurate across zoom (50–300%)
- [x] Signature draws smoothly, resizes without distortion
- [x] Unsaved-changes warning fires
- [x] Exported PDF correct in macOS Preview and Chrome
- [x] **Hebrew + digits export correct in ADOBE READER (§6.1)**
- [x] Large (50+ page) file opens and edits without dying
- [x] Scanned/image-only PDF degrades cleanly

**Extraction**

- [x] TypeScript compiles (strict, noUnusedLocals)
- [x] §7.2 numbers reproduce in-browser, extension AND web build
- [x] §7.2 numbers still reproduce AFTER chunking landed
- [x] Reading order correct on all three documents
- [x] Corruption gate suppressed on an English document
- [x] An English form — W-9, checkbox detection validated LTR
- [x] Generic smoke report works on any document (§13.3)
- [x] Multi-checkbox rows detected (§8.22)
- [x] Placement validated on screen, both scripts (§7.3)
- [x] A second Hebrew form from a different issuer (§8.39)
- [x] `labelRun` verified on a Hebrew multi-option row (§8.39)
- [ ] A non-InDesign PDF where the `hasEOL` guard actually FIRES (§8.15)
- [ ] An AcroForm PDF — confirm it degrades rather than crashes

**Copilot**

- [x] API key flow: first-run prompt, persists, doesn't re-ask
- [x] Visible error if key missing or invalid — never a silent hang
- [x] Verdicts render per line with reason and value; skips carry reasons
- [x] Question box: grounding, history, language, both refusal rules (§8.23)
- [x] Hebrew demo: explanations English, values Hebrew (§8.32)
- [x] Cell counts respected — DDMMYY into 6 cells, 9 digits into 9
- [x] Markers render at verified coordinates (§9.4)
- [x] Multi-field lines produce multiple markers (§8.36)
- [x] §3.1's untagged-clause claim — 7 of 8 chunked runs (§8.31)
- [x] Caption never overflows the page (§8.37)
- [x] Click-to-highlight works, including on a line with no field
- [x] **Whole document classifies in one action (§8.42)**
- [x] **Partial results render as chunks land**
- [x] **A failed chunk shows an error and a Retry button, and retry works**
- [ ] **Markers checked on screen since chunking (§8.45)** ← FIRST
- [ ] **The tax-authority form (§8.39) through the chunked path**
- [ ] **A 3–5 page ENGLISH form (§13.4)**
- [ ] Provider switch relabels/clears the key field (implemented, untested)
- [ ] Groq end to end (§17.2)

**Deployment**

- [x] Static web build works and is deployed
- [x] CORS verified from the deployed origin (§8.19)
- [x] Extension build still works after the storage-adapter change
- [x] Git history checked for leaked keys — clean
- [x] `git tag chunking-working`
- [ ] **Redeploy — the live site predates chunking**
- [ ] `dist-web/` added to `.gitignore`
- [ ] README pushed
- [ ] Logo: favicon, extension icons at 16/32/48/128 with a matching `icons`
      block in `manifest.config.ts` (there is none now, so Chrome shows a puzzle
      piece), and a README header
- [ ] 2-minute video
- [ ] Tested on a clean Chrome profile

---

## 11. Ideas and open questions (not committed)

- **OCR — explicitly cut.** Would be the fallback for §8.4 and scanned pages.
- **`page.getStructTree()`** for reading order on tagged PDFs (§8.14, §8.21).
- **Column detection** for two-column pages (§8.21).
- **`messages` array on `ProviderRequest`** — only if history flattening starts
  losing the thread. It hasn't (§8.23).
- **A token-cost estimate under the classify button** — now much more valuable,
  because it can sum per chunk and make the BYOK story concrete. Cheap:
  `JSON.stringify(projectLines(payload)).length / 4`.
- **A dev flag that runs ONE chunk** — most questions asked this session lived
  entirely in chunk 0, and an experiment currently costs 5 requests × 5 runs.
  This is the highest-value piece of tooling not yet built.
- **Automatic single retry on a truncation** — would make §8.43 invisible to a
  user, but would also hide the signal and you'd stop seeing how often it
  happens. Leave manual until the sample is bigger.
- **`TextLayer.update({ viewport })`** repositions spans instead of rebuilding
  on zoom. Not worth doing until something feels slow.
- **Signature is a raster.** `embedPng` means slightly soft at high zoom.
- **Filled checkboxes** — the size histogram pools stroked and filled
  deliberately. Fix if it trips: prefer the stroked cluster.
- **Chrome Web Store listing** — review takes days.

---

## 12. Working conventions

- Explain the file and its non-obvious parts before writing code.
- **One file at a time.** A full-file rewrite when a three-line patch would do
  costs a retest and hides what changed.
- The cancellation pattern in §6.8 is reused for every long-running pdf.js op.
- Comments earn their place by recording _why_, especially where the code looks
  wrong and isn't.
- **Verify claims against the fixture rather than reasoning about them.** Nearly
  every finding in §8 contradicted a confident prior assumption. §8.20 was
  marked ✅ and was false. §8.34, §8.40, and §8.43's first theory were confident
  and wrong.
- **Build the tool that prints numbers before the feature that needs them.**
  `smoke.ts` deleted a false ✅ on its first run; `GeometryOverlay` validated
  both coordinate branches without an API key; **`chunkPayload` validated every
  boundary on a real document before a single token was spent.**
- **A diagnostic that prints a filtered view must not report an unfiltered
  count (§8.41).**
- **One pass proves nothing about a prompt rule (§8.33).** Five runs.
- **When a prompt rule is ignored, try MOVING it before rewriting it (§8.35).**
- **A prompt change that produces no measurable difference is an inconclusive
  result, and gets written down as one (§8.44).**
- **Check the bundle hash before believing a result (§8.38).**
- **Test on whatever PDF is lying around.** Six sessions running, the
  non-fixture document produced the session's most important finding.
- **Tag the build before a mechanical refactor.** The worst case becomes one
  checkout.
- **Land a shape change behind a shim first.** `asSingleChunk` let the store
  compile and behave identically while `chunkPayload` was validated separately,
  so when something broke there was only one candidate.

---

## 13. Generalising beyond the test documents

### 13.1 What is already generic — do not "improve" these into constants

| Value           | Where it comes from                                        |
| --------------- | ---------------------------------------------------------- |
| Checkbox size   | mode of THIS document's own size histogram, ≥3 occurrences |
| Comb cell width | repetition — ≥3 consecutive equal gaps                     |
| Gap threshold   | one em of the adjacent text                                |
| Mark offset     | calibrated from the boxes THIS document drew               |
| Line direction  | strong-RTL presence in the line itself                     |
| Corruption gate | Latin share of THIS document's letters                     |
| Chunk boundary  | largest gap available in the window, relative to its peers |

⚠ **`DEFAULT_BUDGET_CHARS` is the exception, and legitimately so.** It is a
property of the PROVIDER'S output ceiling, not of the document. That is why it
is allowed to be a number, and why callers scale it from
`PROVIDER_CONFIG[provider].maxTokens` rather than hardcoding it.

The only genuinely fixture-bound file is `verify.ts`, which is dev-only and
filename-gated.

And §3.1 is the larger protection: discovery is text-driven, so a document where
every detector fails still gets every field found, explained and listed. ✅ The
tax-authority form proved this with `boxes: 0`.

### 13.2 What is rule-based but thinly exercised

- **Line splitting (§8.15).** The `hasEOL` guard has NEVER fired on a real
  document. On the fallback path text degrades slightly and **placement degrades
  badly**. Highest-risk unknown. Now has a second detector in `chunk.ts`.
- **Reading order (§8.14, §8.21).** y-descending. Interleaves on two-column, and
  chunk boundaries inherit that (§8.21).
- **Checkbox mode needs ≥3 occurrences (§8.7).** A form with two checkboxes
  total gets none — which is the right answer, as the tax form showed.
- **The 15% Latin gate (§8.16).** 1.6% / 100% / 0%. Nothing has landed near the
  boundary; a genuinely bilingual form is untested.
- **Form idiom (§8.17, §8.39).** Three incompatible idioms. Assume a fourth.
- **Chunk boundaries (§8.42).** Validated on ONE document. The W-9's
  interleaving and the tax form's density are both untested against them.

### 13.3 ✅ BUILT — the generic smoke report

`copilot/smoke.ts`, called from `run-extraction.ts` behind `COPILOT_DEV`. No
assertions, no expected values, no per-document baseline. Prints a per-page
table (lines, tagged, fields, unreliable, `lineSource`, `quality`, Latin %, raw
shape counts), a mark-source histogram split into real detections and per-line
fallbacks, document facts (checkbox mode, `markOffset`, gate side, `geometryOk`,
`readable`), first and last three lines per page, and a warnings block that only
appears when something is off.

**How to read it:** `lines: 1` = line splitting failed. `tagged: 0` on a real
form = a fourth form idiom. `lineSource: "clustered"` = §8.15 fired for the
first time ever. `checkbox: N` well under the box count = matching is dropping
them. `markOffset: 3.00pt` = nothing was calibrated.

✅ Handles a zero-line document without a special case.

**The chunk partition report** prints alongside it: total lines and characters,
chunk count, per-chunk owned vs sent characters, and the line and gap each cut
landed on. **How to read it:** every gap `0.0pt` = the tie-break is losing and
chunks are capped at 80% of budget. A "line over budget on its own" warning =
line splitting failed upstream. A cut inside a list of similar clauses = the
budget is too tight for that section (§8.42).

### 13.4 What to collect next

Bring documents from **different producers**, not different languages.

1. **The tax-authority form through the chunked path.** Already in hand, already
   failed unchunked (§8.40). Costs one run and is the strongest evidence
   chunking was the right fix.
2. **A multi-page ENGLISH form, 3–5 pages.** English tokenises at roughly a
   quarter of Hebrew's cost. Also the right document to leave on the deployed
   link for a visitor with their own key (§16).
3. **Word / Google Docs export** — most likely to fire §8.15's guard for the
   first time. Highest information value, still unclaimed.
4. **An AcroForm PDF** — the one degradation check skipped (§9.8).
5. **A genuinely bilingual document** — tests the 15% gate's boundary.

### 13.5 The rule for what to do with what you find

**A new document's failure is a §8 entry before it is a code change.** Record
the numbers, then decide. Several findings turned out cheaper to document than
to fix, and several are still deliberately unfixed with reasons written down
(§8.8, §8.21, §8.24, §8.42, §8.44).

Resist adding a constant. Every constant in this codebase that isn't derived
from the document is a per-document tuning knob in disguise.

---

## 14. Next session — start here

**In order:**

1. **Look at the markers on screen (§8.45).** No code, one run. Ref emission
   swung 0/4 to 16/16, so the number of green marks may differ run to run. The
   only part of the chunking change nobody has verified visually. Look at p1l14.
2. **Run the tax-authority form through the chunked path (§8.39, §8.40).** The
   document that failed completely before. One run.
3. **Delete `asSingleChunk`.** The store no longer uses it, and a second path
   into `classifyChunk` is how two paths drift.
4. **Lower `CLASSIFY_TIMEOUT_MS`** against a measured chunk duration (§8.30).
5. **Build the one-chunk dev flag (§11).** It pays for itself in one experiment.
6. **Then pick one of §17's goals.**

**What NOT to do:**

- Don't theorise about §8.43. Measure or leave it.
- Don't change `boundaryScore` and `DEFAULT_BUDGET_CHARS` in the same edit.
- Don't tidy the prompt's structure (§8.35).
- Don't add a constant to fix a per-document surprise (§13.5).

---

## 15. Demo material

The demo on 19 August has happened. This is kept because it is also the script
for the video, the README, and the LinkedIn post.

### 15.1 Concepts to know cold

1. **Why no backend** — and what it buys (§3, §4). Easiest and strongest.
   ⚠ The storage claim differs between builds — get it right (§4).
2. **Why the model sees all the text, not a list of blanks** (§3.1). The
   headline. Three documents, three incompatible idioms, one architecture — and
   it survives being cut into five requests.
3. **How a text answer becomes a coordinate** (§7.1, §8.9, §9.4).
4. **Sizes derived, never hardcoded** (§8.7, §13.1) — why the W-9 and the tax
   form worked with zero code changes.
5. **Why the unit is a character budget and not a page** (§8.42). The best
   available example of a measurement overturning an assumption.
6. **What it deliberately does NOT do** — no prefill, no OCR, each with a
   reason (§9.4, §9.9). Knowing why you didn't build something is stronger than
   having built it.

**If asked what makes the answers good:** the two context questions. A vague
answer produces `unclear` verdicts with long descriptive values; a specific one
produces the value itself — better AND cheaper in tokens (§9.2). That is the
whole difference between this and pasting a PDF into a chat window.

**If asked about Adobe's PDF assistant:** it summarises and answers questions
about a document. This takes _your stated situation_ and returns a per-field
verdict anchored to coordinates. The untagged clause is the proof — a general
document assistant has no notion that clause nine has no checkbox, because it
never looks at the geometry at all.

### 15.2 Test context — use these exact strings

Every measurement in §8.31, §8.32, §8.42 and §8.44 was made against these words.
A different context gives different numbers.

**What is this document?**

```
Severance withdrawal form — my employer's pension provider sent it.
```

**What do you need to do?**

```
I left my job in March 2026 and started a new job in June 2026. I want to
withdraw the severance in full. My name is משה כהן, ID 039274865, born
12/03/1985, bank account at Leumi branch 800.
```

The model then returns a verdict on `התחלתי לעבוד במקום חדש` (p1l25) — a clause
with no checkbox drawn beside it — rejecting it because 3 months is not the 13
months required. It is the only verdict in the run with no `ref`, because it is
the only line with no detected field.

⚠ Replacing "started a new job in June 2026" with "haven't started a new one"
makes the clause irrelevant and the model correctly omits it. Don't.

### 15.3 Stories worth telling

- **§3.1 / §8.31 / §8.39** — the architecture's central bet, paying off on
  transcript. Discovery survived three simultaneous geometry defects on the W-9;
  on the Hebrew fixture the model returns a verdict on a clause with no checkbox
  drawn beside it; on the tax form geometry found zero boxes and every option
  still got advice. And it survived being cut into five parallel requests.
- **§8.20 and §8.41** — twice, an observation consistent with a claim turned out
  unable to test it. What caught the first was a tool built to print numbers
  rather than assert them; the second was a log that printed a filtered subset.
  An engineering-judgement story, rarer than a working feature.
- **§8.35** — a prompt rule that was being ignored started working when it was
  MOVED, not reworded.
- **§8.42 and §8.44 together** — the unit was wrong, not the size; and then a
  prompt change that seemed obviously right produced no measurable difference
  and got written down as inconclusive rather than claimed as a fix.
- **§17.1** — nearly adding a third-party PII service that would have received
  exactly the data the project promises never leaves the browser.

---

## 16. Deployment

**Live:** https://pdf-copilot.netlify.app/ (Netlify, static, free tier —
**claim the site to an account** or the deploy is tied to an anonymous session).

⚠ **THE DEPLOYED BUILD PREDATES CHUNKING.** It still classifies one page per
click.

**What a visitor without an API key sees:** extraction, the field list, badges,
the whole editor and export — everything except verdicts. The panel says the
copilot needs their own key. That is roughly 70% of the project demonstrable
with zero setup. ⚠ **§17.2 would raise that to 100%** by making the free Groq
tier a workable path.

⚠ **English documents are the safe default for a stranger with their own key** —
the W-9 fits the ceiling comfortably. Hebrew is the showcase to drive yourself.

**Build and deploy:**

```bash
npm run typecheck        # build:web does NOT run tsc
npm run build:web        # → dist-web/ , then flatten-html.mjs copies index.html up
npx serve dist-web       # test LOCALLY first — file:// will not work
```

Test in this order — the first two are the ones that break:

1. Open the Hebrew fixture; §7.2's counts must appear. Zero lines or garbage
   text = a cmap 404 (§3.3). Check the network tab, not the code.
2. Export and open in Adobe Reader — the font path is the other `assetUrl`
   dependency.
3. Paste a key and classify — the real CORS test, now across 5 requests.
4. Reload — confirms the localStorage branch.

Then drag `dist-web/` onto Netlify Drop.

⚠ **Set `COPILOT_DEV` to `false`** before deploying — `smokeReport` walks every
line of every page and the chunk report adds two lines per chunk.

---

## 17. The open goals

### 17.1 Privacy — designed, not built

**Get the threat model right first: the document usually isn't the secret.** A
blank government form is public. The sensitive data is what the user types into
the two context boxes — name, ID, date of birth, bank branch, employment
history. That is a far smaller and more tractable surface than "protect the
PDF." Filled PDFs are the exception and the minority case.

⚠ **A THIRD-PARTY REDACTION SERVICE WOULD INVERT THE PROJECT'S CENTRAL CLAIM.**
It is a second network hop that receives exactly the data §3 and §4 promise
never leaves the browser. Whatever gets built here runs client-side or it is
self-defeating. (Names checked and not found as real products: "CloakLLM",
"Odysseus AI". Real things in this space: Microsoft Presidio for PII detection,
IronCore's Cloaked AI for vector encryption.)

**Hashing and encryption are the wrong primitives.** A model cannot reason over
a hash, and encrypting a value it must reason about is the same as deleting it.
What fits is **reversible tokenisation with an in-memory map**: `039274865` →
`[ID_9DIGITS_1]` outbound, rehydrated client-side before render. The map dies on
tab close, same policy as the ask thread (§4).

This arguably improves the architecture. §3.2's cell-count argument means the
model must know the placeholder's type and length — so it returns
`[ID_9DIGITS_1]` and the client substitutes, and date formatting (DDMMYY vs
DDMMYYYY) moves client-side too. **The model returns a rendering instruction and
the client owns the value**, which removes a whole class of model error.

**The cheapest way to know what is PII is to stop guessing.** Hebrew NER is
poor and Presidio won't save you. Instead, **restructure the context form**: a
small structured "your details" block (name / ID / DOB / bank) plus one
free-text situation box. PII is then labelled by the user, tokenisation is
exact, and per §9.2 richer context is both cheaper in output and better in
quality. One change, two goals. Regex mops up the free-text box for
high-confidence patterns — the Israeli ID has a check digit, so it can be
validated rather than guessed.

**One choke point.** `sanitize()` immediately before `provider.ts` sends,
`desanitize()` on everything coming back including `ask.ts` prose and the stored
history. Mirrors §3.2's one-function-one-audit rule.

⚠ **THE TOKEN MAP MUST BE BUILT ONCE PER SESSION, NOT PER CHUNK.** If chunk 3
assigns `[NAME_1]` independently of chunk 7, the same person gets two identities
and the model's cross-references break. This is where the two goals collide.

**Stretch, probably not worth building:** WebGPU + Transformers.js for local
NER. Feasible for the detection step; not feasible for classification, which
needs Hebrew and long structured output. Worth naming as the honest limit.

### 17.2 Groq — make the free tier work, slowly

**This is a product feature, not a test harness.** BYOK today means "bring your
own *paid* key," which is a real barrier for a stranger clicking the deployed
link. A working free path is the difference between 70% and 100% of the project
being demonstrable (§16).

⚠ **Do not use Groq to test whether the pipeline is correct.**
llama-3.3-70b is a much weaker model, so a bad result says nothing about the
code. Correctness questions go to the model the product actually runs on.

**Expected shape.** Groq's 3,000-token ceiling gives a 1,500-char budget, so the
fixture becomes ~11 chunks at concurrency 1 — roughly 2,900 input tokens plus
1,500 claimed output per request against a 12,000 TPM cap, so about two requests
a minute and five or six minutes for the document. Slow. But §8.18 recorded a
Hebrew document as *impossible* on the free tier, and **chunking turning
"impossible" into "slow" is the strongest single sentence available for the
post.**

**Order:**

1. **W-9 on Groq first.** English tokenises at ~¼ Hebrew's cost, so it fits in
   few chunks and tests concurrency, retry and merging under a rate limit
   without Hebrew's token cost confusing the result. §8.23 already established
   Groq handles the ask path correctly on that document.
2. **Then the Hebrew fixture.** Expect 429s and a row of Retry buttons — honest
   behaviour, and per-chunk retry means each costs one chunk.
3. **Then 429 backoff in `provider.ts`**, which is deliberately absent today
   (§9.9). Respect `retry-after`, exponential, and drop to sequential if the
   rate is high.

### 17.3 Two-phase classification — the real cost reduction, later

Phase 1 returns `{id, ref?, fill}` only — no reason, no value, ~15 tokens a
verdict, so a whole document fits one call and badges appear in ~20 seconds.
Phase 2 requests full detail only for the `fill` and `unclear` rows, which is
20–30 of them.

Output on this document is dominated by prose reasons for ~30 skips nobody
reads. Total output would drop roughly 60%, and the user would see structure
almost immediately.

It also preserves §3.1 exactly: phase 1 still sees every line, so the untagged
clause still surfaces.

⚠ **This is a `SYSTEM_PROMPT` rewrite, and §8.35 says the prompt's structure is
load-bearing and hard-won.** Rule 1's floor was tuned for the combined output
shape and will not transfer unexamined — and §8.44 has already shown that
changing it produces results that are hard to attribute. It composes with
chunking; it does not replace it. Its own experiment, its own five runs.

---

## 18. Publishing — two separate lists

The app works end to end. What remains is packaging, and the post and the store
have almost nothing in common.

### 18.1 Before the LinkedIn post

⚠ **ONE BLOCKER: REDEPLOY.** The live site still classifies one page per click
(§16). A post whose headline is "the whole document" pointing at a link that
doesn't do it is the one mistake that costs more than it gains.

In order:

1. **Markers on screen (§8.45)** — one run, no code.
2. **The tax-authority form through the chunked path (§8.39, §8.40).** Worth
   doing *for the post specifically*: it is a document that failed completely
   before and works now, which is the concrete before/after the post needs.
3. **`COPILOT_DEV = false`**, `npm run typecheck`, `npm run build:web`, then
   §16's four-step deploy test in that order.

**Not blockers:** the logo, the README, the video. Though a post pointing at a
bare repo with no README is a weaker landing than the work deserves.

**The material is already written** — §15.3 has the stories, §15.1 the concepts.

**Suggested spine: "the unit was wrong, not the size."** Pages looked like the
obvious chunk boundary, and a single dense page broke the output ceiling on its
own with nothing smaller to fall back to (§8.40 → §8.42). Specific, a real
engineering decision, and **§8.44 belongs right next to it** — a prompt change
that seemed obviously right and produced no measurable difference, written down
as inconclusive rather than claimed as a fix. That second half is the part most
people won't post.

### 18.2 Before the Chrome Web Store

Genuinely more work, and NOT on the post's critical path. Its own session.

- **Icons at 16/32/48/128 plus an `icons` block in `manifest.config.ts`.**
  There is none now, so Chrome shows a puzzle piece. Hard requirement, not
  polish.
- **A privacy policy URL.** The extension takes an API key and sends document
  text to third parties. The listing form asks about data handling and the
  answer must be accurate — ⚠ **§4's build-dependent storage distinction
  matters here.** `chrome.storage.local` is not `localStorage`, neither is
  encrypted, and overclaiming in a store listing is worse than overclaiming in
  a demo.
- **Store copy, screenshots, a promo tile.**
- **Justify every permission.** Three `host_permissions`; reviewers ask.
- ⚠ **TEST THE EXTENSION BUILD SEPARATELY.** All the chunking work was verified
  in `--mode web`. `dist/` is a PRODUCTION build — the §8.38 trap — and Chrome
  does not apply manifest changes on hot reload.
- **Review takes days to weeks**, and rejections are usually about the privacy
  disclosure rather than the code.

### 18.3 Order

Markers → tax form → redeploy → post. Store afterwards, separately.