# PDF Copilot — how it works, and why

The single reference for this project. It explains the shape of the code, the
decisions behind it, and the findings that cost real time to learn.

Code comments point here by section number (`EXPLAINER §4.1`), so **the
numbering is stable — add sections, don't renumber.**

Read §1 and §2 for the shape of the whole thing. §9 is the short version for
anyone who has to explain it out loud. §10 is where it stops and why. §11 is
what to do if you come back to it after a long gap.

---

## 1. The one-sentence version

**A PDF is a bag of positioned glyphs and vector strokes. It contains no
sentences, no lines, no fields and no forms — those are things a human infers
from ink. This program reconstructs enough of that inference to hand the model
text it can reason about, and to hand the user a coordinate they can act on.**

Everything else follows from that. The model is good at "which of these clauses
applies to someone who left their job in March"; it is useless at "x: 544.3".
The code is the reverse. The work splits along that line, and all the
interesting engineering is in the seam.

### 1.1 The product claim, precisely

The AI's answer and the place you act on it are **the same interface**.

That is the whole difference from pasting a PDF into a chat window. A chat gives
you prose you then have to map onto the page yourself; this gives you a verdict
attached to a rectangle.

Note what the claim does *not* include: typing for you. See §9.5.

---

## 2. The pipeline, end to end

```
   a PDF file
       │
       ├─ pdf.js ──────────────────────────────────────────────┐
       │                                                        │
   extract-text.ts            extract-geometry.ts               │  render
   ordered lines,             checkboxes, comb cells,           │  to canvas
   logical order,             dashed leaders                    │
   PDF points                 (document-level)                  │
       │                              │                         │
       └──────────┬───────────────────┘                         │
                  │                                             │
            detect-field.ts                                     │
       joins them, produces TWO things:                         │
                  │                                             │
        ┌─────────┴──────────┐                                  │
        │                    │                                  │
   PAYLOAD              GEOMETRY MAP                            │
   text + tags          coordinates only                        │
   no coordinates       never leaves the browser                │
        │                    │                                  │
   chunk.ts                  │                                  │
   classify.ts               │                                  │
   provider.ts               │                                  │
        │                    │                                  │
   verdicts keyed by ref     │                                  │
        │                    │                                  │
        └─────────┬──────────┘                                  │
                  │                                             │
          VerdictMarkers.tsx ◄──── coordinates.ts ──────────────┘
          markers + focus band     (the only points↔pixels
                                    conversion in the codebase)
```

Two things to notice.

**The split at `detect-field.ts` is the privacy boundary.** One branch is
uploadable and carries no coordinates by construction; the other never leaves
the browser. §5.1.

**The two branches rejoin at a rectangle.** The model answers about a *line*;
the geometry map knows where that line's fields *are*. Reuniting them is what
makes a marker possible, and it is the whole reason local extraction exists — if
the PDF were just uploaded and prose came back, there would be nothing to attach
the answer to.

### 2.1 The files

| File | Role |
| --- | --- |
| `core/extract-text.ts` | page → ordered lines, logical order, PDF points, readability flags |
| `core/extract-geometry.ts` | operator list → checkboxes, combs, dashed leaders. Document-level. Never throws. |
| `core/detect-field.ts` | joins the two; emits the model payload (no coordinates) and the client map (coordinates only) |
| `core/extract.ts` | orchestrates the three in order. Throws — failure policy is the host's |
| `core/flatten.ts` | annotations → flattened PDF: bidi, the fontkit patch, symbol paths. Font bytes passed in |
| `core/annotations.ts` | the annotation data model, PDF points. Pure data |
| `run-extraction.ts` | the web app's wrapper: call-site rule, never-throw policy, calls `smokeReport` |
| `chunk.ts` | partitions the payload by character budget. Pure, synchronous. §5.4 |
| `classify.ts` | prompt, `classifyChunk`, JSON parsing, id/ref validation |
| `core/project.ts` | `projectLines` — the privacy boundary; the only serialisation of document data |
| `ask.ts` | follow-up questions: prompt, history flattening, prose out. §5.6 |
| `provider.ts` | the one place that talks to a provider. Config, request shapes, timeout, errors |
| `copilotStore.ts` | provider, key, context answers, the chunk runner, classifications, ask thread |
| `storage.ts` | the only environment-specific file. Storage backend + `assetUrl`. §8.3 |
| `dev.ts` | `COPILOT_DEV` — §11.2 |
| `smoke.ts` | generic extraction report for any document. No assertions. §11.3 |
| `verify.ts` | dev-only; asserts the fixture's numbers. §11.3 |
| `ContextForm.tsx` | provider dropdown, masked key field, two free-text questions |
| `CopilotPanel.tsx` | field list, verdicts, counts strip, chunk progress and retry, `AskBox` |
| `viewer/GeometryOverlay.tsx` | dev-only. Every rect in the geometry map, coloured by source. `g` cycles. |
| `viewer/VerdictMarkers.tsx` | green markers on `fill` verdicts + the amber focus band. Read-only. §6.2 |

⚠ **The file is `detect-field.ts`, singular.** Don't grep for the plural.

⚠ **`src/core/` is host-agnostic** — shared by the web app/extension and the
Node CLI behind the agent skill. No DOM, no `fetch`, no storage, no imports from
`copilot/`, `viewer/`, `editor/` or `state/`; hosts pass bytes and pdf.js proxies
in. `npm run typecheck` enforces it by compiling `core/` a second time with no DOM
lib (`tsconfig.core.json`). The public surface is `core/index.ts`.

⚠ **`projectLines` lives in `core/project.ts`** — the one serialisation of
document data for any model, shared by `classify.ts`, `ask.ts`, `chunk.ts` and
the CLI's `extract`. (It used to live in `classify.ts`, which made `chunk.ts` ↔
`classify.ts` a near-cycle; that hazard is gone.)

---

## 3. Reading a PDF (`extract-text.ts`)

### 3.1 There are no lines in a PDF

A PDF's content stream is a sequence of "draw these glyphs at this transform".
Nothing marks where one line ends and the next begins.

**pdf.js emits an invisible zero-width item with `str === ""` and `hasEOL: true`
at the end of each line.** Those items *are* the line breaks — 50, 47 and 23 of
them across the fixture's three pages. Filter them out before grouping and you
have thrown away the line structure and must rebuild it from y-coordinates.

**Why the y-coordinate route is worse, measured rather than assumed:**

- Superscripts sit about 3pt off the baseline. Any tolerance tight enough to
  keep adjacent table cells apart will split a superscript onto its own line.
  The content stream keeps them together correctly.
- On page 2 a rotated margin word shares a baseline with an unrelated heading.
  Geometry cannot separate two things that happen to sit at the same y. The
  stream can.

So: split on `hasEOL`, and there is no tolerance constant anywhere in the
primary path.

⚠ **Two different empty-ish strings, and the distinction is load-bearing.**
`str === ""` is a delimiter — drop it. `str === " "` is *real whitespace printed
on the page* and must survive, because a whitespace run followed by a large
positional jump is the only signal for a write-in field on some forms. Widening
the filter to `!str.trim()` looks tidier and silently deletes that signal.

**Rotated text is separable from the transform matrix.** Normal text has
`[9,0,0,9,x,y]`; the printer's vertical ID stamp has `[0,8.29,-8.29,0,x,y]`. So
`transform[1]` or `transform[2]` being non-zero is the whole test. Currently
those items are dropped — a decision about these documents, since a rotated
*field* would matter.

### 3.2 The line-splitting guard, and why it took three attempts

A PDF from Word, LaTeX or a scanner may emit **no `hasEOL` at all**. Then line
splitting returns one line per page, the payload becomes a few enormous strings,
and *nothing looks broken* — no error, no warning, plausible output. That is the
worst failure mode available, so it needs a detector.

Three versions, and the two failures are more instructive than the fix:

1. **Items-per-line ratio.** Wrong, and do not restore it. It false-positived on
   ordinary documents, because items-per-line measures how aggressively the
   *producer* merged glyph runs — not whether line splitting worked.
2. **The right measurement with `some()`.** One odd group failed a whole page.
3. **Current:** a line is text sharing a baseline, so measure exactly that — a
   group's vertical spread against its own tallest glyph. Fall back to
   y-clustering only when more than 25% of a page's groups exceed 3×.

**The lesson:** version 1 measured something *correlated* with what it cared
about. Version 3 measures the thing itself. When a heuristic false-positives,
ask what it is actually measuring.

⚠ **This guard has never fired on a real document**, only on a forced threshold.
Forcing it on the fixture yields 50 / 48 / 24 against the correct 52 / 48 / 24,
and both merges glue a sidebar advert onto a body line — which extends that
line's `maxX` across the advert, so **a mark for it can land hundreds of points
off**. If marks look wildly misplaced on a non-InDesign PDF, look here first.

Two independent detectors watch for it: `smoke.ts` warns if `lineSource` ever
reads `"clustered"`, and `chunk.ts` warns if a single line serialises to more
than the whole character budget — which is what a failed split looks like from
there. This remains the highest-risk unknown in the codebase.

### 3.3 Reading order, at two scales

**Within a line**, pdf.js emits runs in x-ascending order — backwards for
Hebrew. A table header arrives as `[birth date] [ID no.] [first name] [family
name]` and reads in reverse. Every line is re-sorted by its own direction.

**Across a page**, the content stream is not in reading order either. pdf.js
emits items in the order the producer wrote them, and InDesign writes one text
frame at a time. Measured on the fixture: page 1 gives section א, then ג, then ב.

Fix: **sort each page's lines by y descending.** A stable sort, so lines sharing
a baseline keep stream order for free. Correct on all three test documents.

⚠ **Frame grouping was tried and fails.** Grouping consecutive lines while y
descends, then sorting the groups, produces 6 groups on page 1 and 4 on page 2,
none aligned to the real sections. Don't re-attempt.

⚠ **Known limit: two-column pages interleave.** On the W-9 the right column's
lines splice between the left column's from line 0 — even the masthead arrives
shuffled, and the form number is three runs joined in the wrong order. This is
deliberately unfixed: a real fix means clustering lines into column bands, which
needs a rule for *when a page is two-column*, and getting that wrong scrambles a
single-column form — the common case. `page.getStructTree()` is the correct
answer for tagged PDFs.

Blast radius, measured rather than assumed: placement unaffected (coordinates
come from the geometry map, never from list position), panel readability
degraded, model context degraded and survivable — the model classified the
interleaved page correctly.

⚠ One consequence under chunking: `boundaryScore` (§5.4) assumes consecutive
payload lines are vertically adjacent. On an interleaved page they are not, so
the gaps it measures there are meaningless and the cut points are effectively
arbitrary. Not a regression — worth knowing before reading a W-9 boundary report
and concluding the search is broken.

⚠ **Line ids shift.** Ids are array positions (`p1l15`), so they change on every
re-extraction. Payload and geometry are built from the same array in one pass so
nothing breaks internally — but ids written down in an old session are stale,
classifications must never be cached across a re-extraction, and `App` clears
`focusedLineId` in `openFile` for the same reason. The chunk runner's run token
(§5.4) exists for this too.

### 3.4 Deciding a line's direction — and why there are two different rules

`extract-text.ts` decides direction by **"does this line contain any strong RTL
character"**. `core/flatten.ts` decides it by **"is the first strong character
RTL"**. The second is the textbook rule. They differ on purpose.

The textbook rule requires the string to already be in logical order. But
logical order is exactly what `extract-text.ts` is trying to produce. Circular.
So it uses presence instead. Export escapes the circle legitimately, because by
then the string *is* in logical order.

**Don't "unify" them.** They answer different questions at different stages.

Digits and punctuation count as neither direction in both rules — lines
routinely start with a lone space, a stray `.`, or the digits of a date, and
pdf.js reports `dir: "ltr"` for all of them. None is evidence.

### 3.5 Text corruption, and why it can only be disclosed

Some PDFs have a partially-populated `ToUnicode` table, so *some glyphs* extract
as the wrong character. On the fixture every Hebrew character is correct and
five Latin words are broken.

- **It is per-glyph, not per-font.** The same font gives `HSBC` correctly and
  `Qo` (truly `QR`) wrongly, on the same page.
- **The offset isn't consistent in sign** — `p→S` is −29, `R→o` is +29. No
  repair is possible. Only disclosure.
- **It must be reported as character ranges, not a per-run boolean.** pdf.js v6
  merges adjacent runs, so corrupted Latin sits *inside* otherwise-perfect
  Hebrew items. A boolean would either condemn forty good words to flag two bad
  ones, or clear the bad ones because the run is mostly fine.

**The detection rule:** an uppercase letter immediately after a lowercase one,
inside a single alphabetic word. Flags `httSs`, `harHl`, `uQsubscribH`. Passes
`HSBC`, `www`, `co`, `il`.

⚠ **The tokenizer must be `/[A-Za-z]+/g`, not `\b`-anchored.** The corrupted
text is `il.co.iQs-harHl@1uQsubscribH`, and a `\b` boundary can't start at `u`
because a digit precedes it. The `\b` version silently finds 4 of the 5 words.

⚠ **The rule cannot survive an English document.** It flagged `SaaS`,
`JavaScript`, `macOS`, `iPhone` — 22 false positives. So it is **gated on the
Latin share of the document's letters**: suppressed above 15%. Fixture 1.6%,
W-9 100%, tax form 0%. Nothing has ever landed near the boundary, so a genuinely
bilingual form is untested.

Note where the gate lives: `extract-text.ts` computes the ranges unconditionally
and reports letter counts; `detect-field.ts` decides whether to surface them.
**Extraction reports evidence; the layer above draws the conclusion.** That
separation is why the gate could be added later without touching the detector.

### 3.6 Text runs are fragmented, and not uniformly

pdf.js v6 merges adjacent runs — page 1 of the fixture yields 138 items where v4
yielded 204. But merging is **not uniform**: W-9 line 3b extracts as 19 runs,
because each dot of a dotted leader is its own item. Do not assume a line is one
run, and do not assume a visually contiguous string is one run.

---

## 4. Finding what can be filled in (`extract-geometry.ts`, `detect-field.ts`)

### 4.1 ⚠ Geometry ENRICHES. It never GATES. This is the central bet.

The obvious design — and the one originally planned — is: find the blanks and
checkboxes geometrically, then ask the model about each one. **That design is
wrong, and two documents disprove it outright.**

- **The W-9 draws no rectangles at all.** Every shape is one moveTo and one
  lineTo with either zero width or zero height; the box around "1 Name of
  entity/individual" exists only visually, as four unconnected segments meeting
  at corners. That line has no detectable affordance of any kind — and the model
  returns "fill in" for it. On the same page the reading order is scrambled by
  column interleaving, five checkboxes collapse onto one line, and the masthead
  is mistagged, and the copilot still returns correct, specific advice for every
  real field.
- **The tax form has no drawn checkboxes either.** They are `❑` characters in
  the text layer. Geometry finds **zero boxes**, and every option still gets a
  verdict — including a two-column income table where the applicant's column and
  the spouse's were correctly kept apart.

And no geometric rule can ever handle a heading that says *"mark the relevant
options below"*, which creates fields that exist only in language.

**So the model sees the whole document text and decides what the fields are.
Geometry answers only "where exactly does a mark go, and how much room is
there."**

You can watch this happen on the fixture: some lines carry no detected field at
all, and the model still returns verdicts for them, reasoning from the
surrounding text. Those verdicts are recognisable in the logs because they come
back with no `ref` — there is no field for a ref to name.

The consequence to protect: **if every detector in `extract-geometry.ts`
returned nothing, the copilot would still work.** Every field found, explained
and listed; only placement degrades. That property is why the riskiest,
most-private-API code in the project is safe to have.

**Corollary — absence is never asserted.** A line carries a tag or carries
nothing, and nothing means *unknown*, not "no checkbox here". If geometry broke
wholesale, every line would be untagged and the model would reason from the text
alone. Telling it "no checkbox on this line" when the detector merely failed
would have it confidently instruct the user to write on a line that has a box.
This is rule 2 of the system prompt.

### 4.2 Sizes are derived by repetition, never hardcoded

**A form repeats its furniture; nothing else on the page does.** That single
observation replaces every tuning constant that would otherwise be needed.

- **Checkbox size** = the mode of this document's own histogram of square-ish,
  low-complexity shapes, requiring at least 3 occurrences. Fixture: 8.0pt, 20
  times, runner-up 5. W-9: 8.0pt, 8 times. Tax form: nothing qualifies, and
  `null` is the correct answer there.
- **Comb cell width** = runs of ≥3 consecutive *equal* gaps between thin
  vertical ticks sharing a y-band. On a rejected run, advance by **one** tick —
  two combs side by side share a divider.
- **Gap threshold** for a write-in = one em of the adjacent text, so it scales
  with type size.
- **Mark offset** = calibrated from the boxes this document actually drew (§4.3).
- **Dashed leaders** are parameter-free. Known limit: solid underlines get
  nothing, and on the W-9 those same solid rules *are* the field boundaries.

Two details that look like fussiness and aren't:

**Squareness and gap tolerance must be proportional, not absolute.** The ID
field's first comb cell is genuinely 0.49pt narrower than its neighbours (15.31
vs 15.80). A flat 0.4pt tolerance reports 8 cells for a 9-digit ID — which would
produce an 8-digit ID number on someone's tax form.

**Pooling is document-level, not per page.** Page 2 of the fixture has exactly
one checkbox, so in isolation there is no mode to find. Pooled with pages 1 and
3 it classifies correctly. Doc-level pooling plus the ≥3 rule is also what
excludes ~20 tiny vector shapes on that page (pen glyphs, 0.57–2.37pt) which
pass a naive squareness test; without it, page 2 reports 21 checkboxes. An
absolute size floor around 3pt would be a cheap second guard.

**Blank detection uses three signals, not one.** Literal runs of underscores,
dots or dashes (`_(?:\s?_){2,}`, `\.(?:\s?\.){4,}`, `-(?:\s?-){3,}`, with
thresholds set by what they must *not* match: `...`, `1.1.2008`, `co-op`); a
whitespace run followed by a wide positional jump; and dashed vector leaders.
Different documents use different ones — see §4.6.

⚠ **One accepted false positive:** the fixture's unsubscribe line has a 51.7pt
gap and gets a write-in tag. Real blanks measure 74–261pt, so separating them
would need a hardcoded number. Tags enrich and never gate, so the model reads
the line and correctly calls it prose. **Do not "fix" this with a constant.**

**Why this matters beyond correctness:** it is why the W-9 and the tax form both
worked on the first attempt with zero code changes. Every constant that isn't
derived from the document is a per-document tuning knob in disguise.

### 4.3 The calibrated mark offset

Checkboxes sit a stable distance from the text they label: median 2.75 / 2.44 /
2.75 across the fixture's pages, 5.60 on the W-9.

So: **learn that distance from the boxes that exist, then apply it to a line
where no box was detected.** A line the geometry never tagged still gets its
mark placed where a box would have been — because the document itself said where
that is.

⚠ It measures to each box's **own label run**, not to the line's edge. This had
to change when checkbox matching became run-keyed (§4.4): `line.minX` is the
leftmost point of the *whole* line, so on a row carrying five options, boxes two
through five would each report a wildly negative offset and drag the median.
While only one box per line survived, the two measurements were identical — a
silent dependency between two apparently unrelated pieces of code.

⚠ **`markOffset: 3.00pt` means nothing was calibrated** — that value is
`FALLBACK_MARK_OFFSET`. Seen on the tax form (no drawn boxes) and on a scan.
`smoke.ts` labels it "(calibrated)" either way, which is mildly misleading.

### 4.4 ⚠ A line can carry several fields — the bug with four heads

The fixture's table puts four column labels on **one extracted line**, with a
6-cell comb and a 9-cell comb beneath it. The W-9's line 3a is one line carrying
**five checkboxes**.

**Affordances belong to runs, not lines.** Any map keyed by line id will
silently keep one and drop the rest — and "silently" is the operative word,
because a form with one field per line looks perfectly fine.

This exact bug appeared **four times, in four places**, each time surviving
review:

1. **Combs.** Keying by line dropped the ID number field entirely.
2. **Checkboxes.** `matchCheckboxes` kept one box per line, losing four of five
   options on the W-9 — measured as `checkbox: 4` against 8 boxes detected
   document-wide. Fixed by returning `Map<Line, CheckboxMatch[]>` and appending.
   Page 1 fields went 14 → 18 and the geometry map 243 → 247.
3. **The store.** `classifications` was keyed by line id, so three verdicts on
   one row collapsed to one — true for as long as classifications had existed.
   Fixed by keying on `ref ?? id`.
4. **React keys.** `key={verdict.id}` collided for three verdicts on one line.
   Same fix.

**The rule: when a line can carry several of something, check every map keyed by
line id.** One remains deliberately unfixed — `hasWideGap` emits one write-in
per line however many gaps it finds — because the checkbox fields on that line
already carry the placement, so the extra tag is redundant rather than wrong. It
shows up as a stray "write-in" badge next to two comb badges. Cosmetic.

Each field gets a **ref**: `"p1l17f0"`, a line index plus a field index. That
ref is what lets the model say *which* of five identical checkboxes it means.

### 4.5 Matching shapes to lines

**Checkboxes need a horizontal tiebreak, not just nearest-baseline.** A real
case: the box beside one field is 2.4pt from that line's baseline and 2.3pt from
a sidebar advert's. The advert wins on distance and steals the checkbox. So
among lines within the vertical band, pick the one whose **text edge** is
nearest — the advert's edge is 352pt away.

On an RTL line the relevant edge is the **right** one. Using the wrong edge puts
every mark on the far side of the page, which looks like a coordinate bug and
isn't.

**A box's label is the nearest run on the side the text runs toward** — LTR look
right, RTL look left. Getting this backwards labels every box with its
*neighbour's* text, which reads perfectly plausibly on a row of similar options.
That is the class of bug this codebase most has to fear: silently wrong, and
convincing. (Verified in both scripts, including a Hebrew row carrying
`אין הכנסות ☐ / יש הכנסות ☐` twice.)

**A comb's label is NOT the nearest line above it.** One section of the fixture
lays each row out as three lines — labels, signature text, tick marks — so the
nearest line above a comb is the signature text, in a different column,
horizontally disjoint. The rule that works on both layouts: **walk upward and
take the first line containing a run that horizontally overlaps the comb.**
Nearest-above gets page 2 wrong three times out of three.

And `overlappingRun` returns the *run*, not a boolean — because both combs on
the table row match the same line, and only the individual run distinguishes
"birth date" from "ID number".

⚠ **RTL cell order is a live hazard if prefill ever returns.** `cellRects`
indexes cells left to right, geometrically. On a Hebrew form the first character
of an ID belongs in the **rightmost** cell, so a 9-digit ID fills index 8 down to
0. Nothing writes into cells programmatically today (§9.5), so it costs nothing —
but it would be the first thing to get right.

### 4.6 Three form idioms, and assume a fourth

|             | Hebrew fixture            | W-9                      | Tax form            |
| ----------- | ------------------------- | ------------------------ | ------------------- |
| Checkboxes  | drawn rects (20)          | drawn rects (8)          | `❑` in the text     |
| Field boxes | none                      | four unconnected strokes | table rules         |
| Blanks      | whitespace + 48–105pt gap | region bounded by rules  | literal underscores |
| Detected by | wide gap, leaders         | gap                      | literal, gap        |

Note the row that matters most: **the same geometry means opposite things on
different documents.** A solid horizontal rule is decoration on one form and the
field boundary on another. Distinguishing table furniture from a field boundary
probably needs the model, not more geometry — which is why the rule-bounded-box
detector was never built.

### 4.7 ⚠ `extract-geometry.ts` reads a private API

`getOperatorList()` is public; the *shape* of what it returns is not, and it
changed substantially between pdf.js v4 and v6:

- v4 emitted separate `stroke`/`fill` ops. **v6 emits none** — the paint
  operation moved into `constructPath`'s first argument.
- v4 had a `rectangle` opcode carrying `[x,y,w,h]`. v6 emits rectangles as
  moveTo + 3×lineTo + close, in a flat coordinate array.

**Both changes yield zero results rather than an error.** That is why
`extractDocumentGeometry` never throws, and why §4.1's property matters so much:
if a pdf.js upgrade turns every geometry count to zero, the copilot still works
and this one file is the whole cause — safe to delete while fixing.

v6 `constructPath` args: `[0]` the paint op, `[1][0]` a Float32Array of
interleaved `[cmd, x, y, …]` (curves carry six coords, close none), `[2]` a
precomputed bbox in path space. Path opcodes inside the array are **local**
(`0`=moveTo, `1`=lineTo, `2`=curveTo, `4`=close), *not* the `OPS` constants. An
unknown opcode must bail rather than step by a default stride — otherwise the
walk desynchronises and returns plausible-but-wrong numbers, silently.

---

## 5. Asking the model (`chunk.ts`, `classify.ts`, `provider.ts`, `ask.ts`)

### 5.1 The privacy boundary is one function

`projectLines` in `core/project.ts` is the **only** serialisation of document data in
the codebase. `ask.ts` imports it rather than writing its own, and `chunk.ts`
measures line sizes *through* it rather than off `PayloadLine` directly — so a
property that is held but never uploaded cannot inflate the estimate. One
function, one audit. **Do not write a second one.**

It rebuilds each line **field by field** rather than spreading it:

```ts
// NOT { ...line } — a coordinate added to PayloadLine later would upload
// itself, silently and forever.
{ id, page, text, fields: [{ ref, kind, count?, label? }], unreliableText? }
```

**What crosses, and why each one earns it:**

- **Text** — obviously.
- **Cell counts.** They change the answer: nine cells produce nine digits; a
  six-cell date wants DDMMYY where an eight-cell one wants DDMMYYYY. The model
  cannot know this and the text layer doesn't contain it. Confirmed live:
  `120385` into six cells, `039274865` into nine.
- **Refs.** A line index and a field index. No coordinate, and nothing derived
  from one — the payload already states a field was detected on that line, and
  the ref only numbers them.

**What never crosses: coordinates.** Not `markRect`, not `cells`, not
`lineRect`, not `fromDrawnShape`, not the mark source, not `dir`. All of those
live on `FieldGeometry`, which is client-side by construction.

⚠ **Chunk boundaries are chosen *using* geometry, and geometry still does not
go.** `chunkPayload` reads `lineRect.y` to prefer section breaks, but what it
produces is an **index into the payload**. Nothing derived from a coordinate
reaches the model.

### 5.2 The prompt — and the most useful thing learned all project

Two problems appeared together and looked like one: **the language rule leaked**
(Hebrew reasons on Hebrew-dense rows, intermittently), and **classification
under-returned** (9 verdicts on a form with ~12 real fields, with an address line
answered and the city/ZIP line beneath it silently omitted).

The obvious theory was token capacity — Hebrew costs roughly 4× per character,
so the budget must be exhausted. **That was wrong**, and the measurement that
killed it was one log line: `stop_reason` was never `max_tokens`, and a failing
run was 2,700 characters against an 8,000-token ceiling. The model was *choosing*
to stop. Two separate problems that happened to co-occur.

The fix was five changes to the system prompt, and one of them is the finding:

1. **The language rule moved out of the numbered list**, to *after* the JSON
   schema, under its own `CRITICAL` heading. Same words, different position.
2. `reason` hardcoded to English rather than "the language the person used" —
   removing an inference step the model was getting wrong.
3. Rule 1 given a **numeric floor** — see the caveat below.
4. Reasons capped at **25 words**, one sentence — attacks omission from the
   other side, and drifts less than a paragraph does.
5. Never leave the value empty on a `fill`.

**⚠ The lesson: the same requirement, stated as rule 4 of 8, drifted on 2 of 5
rows. Stated after the schema under its own heading, it has held on every run
since. When a prompt rule is being ignored, try MOVING it before rewriting it.**
Don't tidy the prompt's structure.

Corollary, learned the hard way: **one pass proves nothing about a prompt rule.**
English and Hebrew alternated across identical builds.

⚠ **Rule 1's floor is not the mechanism it was assumed to be.** It originally
read "a page typically has 15–25 lines worth answering; if fewer than 10, go
back". Once the unit stopped being a page that was straightforwardly wrong, so
it became "roughly a third to a half of the lines you were given". Result: the
first chunk returned exactly 10 verdicts in all four runs after the change, and
9 / 10 / 10 / 10 before it. **The floor moved; the behaviour did not** — the
model lands on whatever floor it is given rather than treating it as a minimum
to exceed. It did fire once on the smallest chunk, lifting 3 verdicts to 7.
Recorded as an inconclusive experiment rather than a fix, because a comment
claiming it worked would be worse than no comment.

**Two languages, on purpose.** The *explanation* is English because the user
needs to understand it. The *value* is in the form's language and script,
because a name written in English on a Hebrew form gets the submission rejected.
Hebrew terms are preserved inline where the term *is* the concept (`פיצויים`,
`קצבה מוכרת`) rather than translated. This failure is invisible to an audience
who can't read Hebrew, which is exactly why it needed an explicit rule and
repeated verification.

⚠ **The language rule still leaks occasionally, in the opposite direction.** One
run in eight returned English `value_or_instruction` values on a Hebrew form;
another returned `"n/a"` on five rows. Reasons stayed English correctly
throughout, so the CRITICAL block is half-working — it holds the `reason` side
and not the value side. Unaddressed. When it is addressed, try moving before
rewriting.

### 5.3 Validation: drop the bad, keep the good

`parseResponse` distinguishes two severities:

- **A hallucinated line id → drop the row.** It has no geometry entry, so a
  marker for it has nowhere to go.
- **An invalid ref → strip the ref, keep the row.** The verdict and its reason
  are the valuable part and are usually right even when the identifier isn't. A
  stripped ref degrades to the behaviour from before refs existed.

⚠ **Refs are validated against that line's own refs, not a global set.**
`p1l7f0` returned against line `p1l3` is a perfectly real ref and a completely
wrong answer — a global check waves it through and the mark lands on another
line.

⚠ **The JSON parse needs its own try/catch**, because `callProvider` has already
returned successfully by then. Without it, a malformed reply becomes an unhandled
rejection and the panel spins forever. Markdown fences are stripped first.

⚠ **Ref emission is high-variance.** Measured across runs on the same build and
document, unchunked: 19/20, 16/20, 5/21. Per chunk under chunking it swings
harder — one chunk gave 0/9, 0/8, 8/8, 0/11 across four runs. It moves with the
context, not the code, so **any behaviour that depends on refs being present must
degrade gracefully.** In particular the number of green markers on the page can
differ run to run on the same document (§6.2 rule 3).

⚠ **`dropped N of M classifications` is expected to fire at a low rate** — a
verdict for a context line lands there (§5.4). A jump is the signal that the
"context only" instruction has stopped working; a count near the number of
context lines means it is being ignored entirely.

### 5.4 ⚠ The output ceiling, and why pages were the wrong unit

**The constraint is output, not input.** A whole Hebrew document is about 7,700
input tokens against a 200k window — the input was never the problem. But Hebrew
output costs roughly one token per character, and 124 verdicts with prose reasons
do not fit in 8,000 output tokens however long you wait. A 180-second run
completes generation and is still truncated.

The first workaround was "classify the current page only". **Pages are an
accident of the document, not a unit of anything.** A one-page form of 61 dense
Hebrew lines exceeded the ceiling *twice*, in two different ways: a sparse
context truncated mid-JSON at 3,315 characters, and a full context returned
**zero characters** with `stop_reason: max_tokens`. Per-page chunking has no
smaller fallback for a one-page form.

⚠ Recorded as a wrong turn: the prediction that a fuller context would shorten
the values and fit was wrong. Same mistake as the capacity theory above —
reasoning about token budgets instead of measuring them.

**The fix: chunk by character budget.** `chunkPayload(payload, geometry, {
budgetChars })` partitions the payload into chunks whose owned lines are
disjoint. The store runs them with a concurrency cap, merges verdicts as each
lands, and tracks per-chunk state so one failure costs one chunk. Result on the
fixture: 5 chunks, **40–42 verdicts across three pages** against 20 for a single
page unchunked. Chunks land out of order; partial results render as each arrives.

⚠ **Embeddings and retrieval do not apply here.** The input already fits, so
there is nothing to retrieve, and selecting a "relevant" subset would re-create
the gated design §4.1 disproves. The ceiling is on the output, whose length
scales with the number of fields. No retrieval scheme shrinks that.

**Chunks own a disjoint set of line ids.** Each is also *sent* two lines either
side as context, in a separately labelled section, and told not to answer for
them. `parseResponse` builds its id set from the chunk's **owned** lines only, so
a verdict for a context line is dropped by the same mechanism that drops an
invented id. **Two chunks can therefore never return a verdict for the same
line** — which means merging into the store is a spread with no conflict rule,
no dedup, and no last-write-wins ambiguity to get wrong. Widening
`parseResponse`'s input to everything that was sent puts the merge problem
straight back.

⚠ **Context lines go in their own labelled section, never mixed in.** Mixed in,
the model answers for them too, and every such verdict is output tokens spent on
a row that gets discarded — the exact cost chunking exists to control.

⚠ **Chunks carry no preamble of their own.** The user's two context answers are
already in every request, and "Severance withdrawal form — my employer's pension
provider sent it" does that job better than the first few lines of page one,
which on a two-column form is a scrambled masthead.

**Where to cut.** Not at exactly the budget: within the last fifth of it, take
the boundary with the largest vertical gap between consecutive lines, because a
wide gap is a section break and a section break is where the model loses least by
not seeing what follows. Page changes score `Infinity`. Scale-free by
construction — it compares gaps within one page against each other and never
against a threshold, so it is not a tuning knob.

⚠ **The budget is 4000, and 2500 was tried first and failed structurally.** The
fixture's eligibility clauses run ~240 serialised characters each, so nine of
them is ~2,200 — at 2,500 that section could survive intact only if a chunk began
exactly on its first clause, so a cut through it was close to forced. At 4,000
the whole section sits in one chunk with four lines of margin. **4000 is derived
from a measurement, not picked:** page 1 serialises to ~8,000 characters and
classified inside the 8,000-token ceiling, so 8,000 chars is a size known to fit,
and this is half of it. Raise it only against another measurement — the failure
above it is a truncated reply, which arrives as unparseable JSON rather than as a
warning.

⚠ **`>=`, not `>`, in the boundary tie-break.** Gaps clamp at zero, so on
evenly-spaced body text every candidate ties, and strict `>` keeps the *first* —
which is the start of the window. That silently caps every chunk at 80% of the
budget on exactly the documents with no section breaks to find. Preferring the
latest on a tie packs chunks full and never costs a real gap, because a real gap
still wins outright.

⚠ **The boundary search cannot see a gap outside its window.** One chunk crossed
a page break — the best boundary available, scoring `Infinity` — and then cut
mid-page at 1.2pt, because the break fell earlier than the 80% window and was
never a candidate. Fixes are widening the window or taking any page break on
sight. Neither has been tried, and they should not be tried in the same edit as a
budget change.

⚠ **A run token guards stale results.** Line ids are array positions (§3.3), so a
chunk landing after another document was opened would write verdicts keyed to ids
that now mean other lines — silently, and looking plausible on screen. Module
scope rather than store state, so it can be read synchronously inside an await
chain; checked after every await; bumped by `resetResults`.

⚠ **A shared cursor, not batched `Promise.all`.** Batching idles the whole pool
waiting for the slowest member of each batch, and chunk durations vary by more
than a factor of two.

**Per-provider derivation.** Budget is `maxTokens × 0.5`; concurrency is 4 on
Anthropic and OpenAI. `maxTokensFor(chunk)` asks for `max(1500, ownedChars × 2)`
rather than a flat ceiling, clamped *down* by `provider.ts` and never up.

**Cost:** roughly 2–2.5× the old run for 3× the coverage. Input roughly doubles
because each chunk carries the full system prompt and the context answers; output
per verdict is unchanged. The real cost is iteration — an experiment is 5 requests
per run and a prompt question needs five runs, so 25 requests. A dev flag that ran
only the first chunk would cut most experiments to 5.

**One verdict changed under chunking, consistently.** A line that was `skip`
unchunked is `fill` in every chunked run, because its chunk ends before the
full-severance option that made it redundant. Plausible from less context,
consistent, and a genuine consequence of the boundary rather than noise.

⚠ **The truncation failure did not disappear — it got smaller and recoverable.**
A chunk of 3,525 characters that normally returns ~1,800 characters of verdicts
burned its entire 8,000-token budget and emitted 54:

```
stop_reason: max_tokens · max_tokens sent: 8000 · output tokens used: 8000
raw response: 54 chars
{"fields":[
  {"id":"p1l12","fill":"unclear","
```

Measured rate across all runs to date: more often than once in four, and **always
the first chunk** — which is also the only chunk sent with no preceding context
lines. That is an observation, not a theory. What chunking gives you is that it
costs one chunk and a Retry click instead of the run, and retry has recovered it
every time but one. **Do not theorise about this.** Two recorded wrong turns came
from reasoning about token budgets instead of measuring them. Shrinking the budget
is not obviously the fix: the chunk is small and its output is small every other
time, so whatever consumed 8,000 tokens was not the verdict list.

### 5.5 A counterintuitive result: vague context costs MORE

With a vague situation, the model returns `unclear` for most fields and writes a
long descriptive label into each value — "ID number", "family name, first name,
marital status". With real data it writes the value itself: `039274865`,
`120385`, `כהן משה`.

**So a specific context is both cheaper in output tokens and more useful.** That
inverts the usual intuition about context length, and it's the sharpest answer to
"what makes this better than pasting the PDF into a chat" — the two context
questions aren't a nicety, they're the mechanism. It is also why the dense
one-page form failed hardest on a sparse context.

(Stated honestly: the mechanism is measured; the conclusion that a fuller context
always fits is not — the one direct test failed for a different reason.)

**Switching provider clears the key**, because only one `{ provider, apiKey }`
pair is stored and an Anthropic key sent to OpenAI produces an auth error that
reads like a broken integration.

### 5.6 The question box, and why it is independent

`ask.ts` answers free text about the form, with the document already in context.
Markers answer "what goes in this field"; this answers "what does מס שבירה mean"
and "I have a loan against the account — does that change which box I tick".
Those questions have no coordinate to attach to, and they are the ones that
actually stop someone filling a form.

⚠ **It reads no `status`, no `error`, no `classifications`.** That independence
is deliberate and has earned its keep three times: it answered correctly about a
line classification had silently omitted, and it works on a document
classification cannot finish at all. **Do not gate it behind a successful
classification.**

Design decisions, tested rather than assumed (on the weakest available model, so
these are a floor): history flattening works — "and the one right after it, does
that apply to me?" resolved with no restatement, so don't add a `messages` array
until something fails. The hardcoded English rule works — a Hebrew question
against an English document returned English. Both refusal rules held — "what's
the deadline?" returned "not specified in the provided form", and a question
about a different form declined and named it.

Smaller invariants: 45s timeout, not 180, because a user watching a box will
reload and a reload loses the extraction *and* every annotation. 1,200 output
tokens; history is the last 3 exchanges with answers truncated to 500 chars. The
thread never holds a half-turn — the in-flight question lives in
`pendingQuestion`, because the thread is resent as history and a turn with an
empty answer would upload `A:` followed by nothing. `ask()` returns a boolean so
the panel clears its textarea only on success — clearing on failure deletes what
the user typed at the moment they want to retry. And it is **not a `<form>`**: a
real form on an extension page submits and navigates, unmounting the viewer.

⚠ `ask.ts` still receives the whole payload, unchunked. It always has and has
never failed, because its output is 1,200 tokens of prose rather than a verdict
per line — the input was never the constraint. Worth knowing; not worth changing.

---

## 6. Putting the answer back on the page

### 6.1 Two coordinate systems, one conversion

**Everything stored is in PDF points**, origin bottom-left, y growing upward.
**Everything rendered is in CSS pixels**, origin top-left, y growing downward.

`viewer/coordinates.ts` is the **only** place the two meet. Every overlay calls
`pdfRectToCss` and does no arithmetic of its own — a caption that did its own
conversion could drift from the box it describes at some zoom levels only, which
is the worst kind of bug to find.

⚠ **There are two viewports from the same page, one line apart in
`PdfPage.tsx`:** the canvas backing store at `scale × devicePixelRatio` so it's
sharp on retina, and everything in the DOM at plain `scale`. Mixing them gives
every overlay a double offset.

pdf.js emits text-layer spans with percentage positions plus `--font-height` and
`--scale-x` custom properties, and relies on `pdfjs-dist/web/pdf_viewer.css`.
Hand-writing that CSS produces spans that are right at exactly one zoom level.
Import the real stylesheet.

### 6.2 Which rect does a verdict point at?

A verdict names a *line*; a line can have six fields. `resolveRect` decides, and
the third rule is the interesting one:

1. **A ref wins.** It was validated against that line's own refs.
2. Otherwise, the **highest-priority source present**: checkbox → comb → literal
   → leader → gap → calibrated. Measured ink before calculated position.
3. **Unless that is ambiguous** — several rects of the winning source and no ref
   to choose between them. **Then draw nothing.**

Rule 3 is a real answer, not a failure. A mark on the wrong one of five identical
checkboxes is invisible to the user and wrong on their form; an absent mark is
merely unhelpful, and the panel row still carries the advice. Because ref
emission varies run to run (§5.3), this path fires or doesn't depending on the
run — so the same document can show a different number of green marks.

**Only `fill` verdicts draw a marker.** On a bureaucratic form most lines are
skips, and drawing them buries the two or three things the user must actually do
under a page of grey boxes.

### 6.3 The focus band — a gap the design created

Because only `fill` draws, and because rule 3 sometimes draws nothing, there were
lines the copilot had a real answer for that had **no mark on the page at all**:
every skip, every unclear, every ambiguous fill. For those the panel said "this
line" and left the user to find it — which is §1.1's problem surviving in
miniature.

So clicking a panel row paints an amber wash over that line, read from
`FieldGeometry.lineRect`.

- **It exists for every line**, because `detect-field` guarantees a per-line
  calibrated fallback entry for every line — including lines no detector tagged.
- **`lineRect` grows upward from the baseline.** `line.y` is the *baseline*, not
  the top; drawing from y downward puts the highlight under the text.
- **Amber, not green.** Green means "the copilot says act here". Reusing it for
  "you clicked a row" would make a skip look like an action.
- Rendered *before* the markers, so a marker on the same line draws over it.
- `focusedLineId` is cleared in `openFile` — line ids don't survive a
  re-extraction (§3.3).

### 6.4 Captions, and how direction gets to the marker

A caption is positioned in CSS pixels from the rect's already-converted position,
and three things keep it on the page: it anchors on the side the text comes from,
its max width is clamped to the room actually remaining (nowrap + ellipsis), and
it flips below the rect when there's no room above. The parent clips, so nothing
can escape the page.

⚠ **Direction comes from `entry.dir`, copied off the line in `detect-field.ts` —
not derived from the coordinate.** `markRect.x > pageWidth / 2` was the obvious
cheap proxy and it is wrong on exactly the row that matters: the 9-cell ID comb
spans a wide band, so its left-hand cells sit on the other side of the midpoint
from the rest of the same comb, and would anchor the opposite way.

⚠ **The caption must not depend on the model.** The prompt rule "never leave the
value empty on a fill" does not hold consistently — one run returns labels
everywhere, the next returns empty strings, same prompt and context. So the
caption branches on field kind: for a **checkbox** the field's own label wins
(the action is a tick; the content is worthless), for **cells or a write-in** the
model's value wins (`039274865` is the entire point). Each falls back to the
other.

### 6.5 Layer order and pointer events

Bottom to top in `PdfPage`: canvas → text layer → geometry overlay → verdict
markers → **annotation layer, which must stay last**.

The reason is a chain worth following. `AnnotationLayer` is *transparent to the
mouse* in select mode, so the text layer keeps its native selection. Because it
is transparent, deselect-on-background-click can't be a click handler on the
layer — it has to be a **document-level** listener that identifies background by
exclusion: anything not inside `[data-annotation-id]` or `[data-editor-chrome]`.

Which means: **every panel, form and input in the app needs
`data-editor-chrome`**, or clicking it — or typing in it — deselects whatever
annotation the user is holding. It reads as a random, intermittent bug. The
copilot panel carries it on its `Shell`, which covers the context form (both
collapsed and expanded), the question box and the per-chunk Retry buttons; every
early-return branch renders through `Shell` for the same reason.

And it means the two read-only overlays are `pointerEvents: "none"` throughout,
which is why they need no such attribute. **If anything in them ever becomes
clickable, it does.**

**One more, non-obvious:** at the layer level everything binds `click`, never
`pointerdown`. Pointerdown fires *before* an open textarea's blur, so the new
box's `editingId` gets cleared by the old box's blur. Individual annotations
still use pointerdown for drag.

⚠ **One thing never settled:** if `AnnotationLayer` binds Delete/Backspace at
document level rather than on the layer element, typing in the question box or
the key field will delete the selected annotation. The context form has had this
exposure all along and nothing has been reported, so it may already be fine. The
fix if it bites is a target check in the layer's handler, **not**
`stopPropagation` on each input — that masks it for one field and leaves the next
one broken.

### 6.6 The panel

Page-at-a-time viewing means there is no continuous scroll, so the panel *is* the
way a user learns a field exists on a page they haven't opened. Clicking a row
sets the page number and highlights the line.

Density rules: unanswered rows clamp to one line, answered rows to two, each
verdict is two lines (badge + field label + value, then the reason). A left rail
coloured by the strongest verdict on the line is the only structural device. A
counts strip (`5 to fill in · 1 unclear · 14 to skip`) replaces the tagged/lines
count once results exist, and counts **fields, not lines**.

**A failed chunk must stay visible** with its own error and Retry button. Silent
omission reads as "nothing to do here", which is worse than an over-eager verdict
because an over-eager verdict is at least dismissible.

⚠ **The loading copy should not quote a line count.** "124 lines" is correct, but
a "line" here is a shared baseline, not a visual row — one line can carry three
fields, and rotated margin items and EOL markers are dropped before counting. The
number is precise in a way the interface cannot explain. Name pages, or name
parts.

⚠ **The filter predicate is `l.fields || byLine.has(l.id)`** — tagged *or*
answered. Filtering on `fields` alone hides rows that no detector tagged but the
model answered anyway, which are among the most interesting rows on the page.
Don't simplify it. Its default is derived, not stored:
`taggedOnlyOverride ?? taggedCount > 0`.

⚠ **Panel layout:** the panel is a *sibling* of the scrolling `<section>`, inside
a `flex flex-1 overflow-hidden` wrapper. It used to be a flex child of the scroll
area, where the line stretched to the tallest item (the canvas) — so the panel's
height was driven by the document's, squeezing the list at 120% zoom and pushing
the ask box off-screen past ~150%. Don't move it back.

---

## 7. The editor and the export

### 7.1 ⚠ The most dangerous bug in the project

`fontkit` — which pdf-lib delegates glyph layout to — reverses RTL strings
**naively**: the whole string, not the bidi algorithm. Pure Hebrew therefore
comes out right *by accident*. But `רחוב הרצל 45` exports as `54`, and an account
number exports backwards.

This is the worst kind of failure: correct-looking on the common case, silently
wrong on the case that costs money. And the copilot hands the user `039274865` to
type.

**The fix needs both halves:** `bidi-js`'s `getReorderedString()` to produce
correct logical→visual order, *then* force fontkit to `"ltr"` so it doesn't
reverse the already-correct output again.

⚠ **The `ltrFontkit` patch looks like cruft and isn't.** The published
`@pdf-lib/fontkit` types declare `layout(str, features?)` while the real function
takes five arguments, so the patch needs two casts. **Keep the DO NOT REMOVE
comment** — it is the only thing standing between that patch and a tidy-up.

**Test it in Adobe Reader, not Chrome.** Chrome is forgiving, and pure Hebrew
proves nothing. Export Hebrew *with digits inside it* and check they read
left-to-right in order. Verified there on the web build.

**RTL alignment mirrors the same problem.** `drawText` runs left-to-right from
`x`; the editor right-aligns RTL text via `dir="auto"`, and export measures with
`font.widthOfTextAtSize` and starts from `rect.x + rect.width - width`. **The
direction test must run on the logical string, not the reordered one.**
Consequence: box width affects where text lands, so if placement looks off, check
box width before suspecting the alignment code.

### 7.2 pdf-lib anchors every primitive differently

- `drawText` — `y` is the **baseline**. For a multi-line box the first line's
  baseline sits near the top: `rect.y + rect.height - ascent`, then subtract a
  line height per line. Ascent is `font.heightAtSize(size, { descender: false })`.
- `drawSvgPath` — anchors **top-left**, and SVG y grows *downward*, so pass
  `rect.y + rect.height` and let pdf-lib handle the flip. Passing `rect.y` draws
  it a full box-height too low.
- `drawImage` — anchors **bottom-left**, the same convention as our stored rect.
  No adjustment.

Symbol paths are authored in a 0–100 viewBox in both the viewer component and the
export, duplicated because the viewer imports React and `editor/` must not.

### 7.3 The text box grows, it never wraps

A browser soft-wrap inserts no `\n`. Export splits on `\n`. So a visually wrapped
box exports as one long line running off the page. Fixed by making the box grow
instead: `white-space: pre` plus `wrap="off"`, both dimensions measured from
content.

**That is why there is no resize handle on the text box** — a manual width would
be overwritten on the next edit and reintroduce the bug. Signatures have a
proportional handle; symbols have none.

Three React/DOM traps live in that measurement, all producing the same symptom (a
committed box showing only its first line), each masking the next: measure both
axes before writing either; read from a ref in `handleBlur`, because blur fires
after the layout effect ran with `isEditing` false; and never clear inline styles
when leaving edit mode, because React wrote height and width from the style prop
in the same commit and clearing them afterwards wipes what React believes it
applied. Also: the wrapper needs an explicit height, and `rows={1}` on the
textarea, since the default of 2 fights the measurement.

### 7.4 Ownership, and one race that was avoided rather than solved

`doc.getPage(n)` returns a **cached** proxy — every caller gets the same object.
`PdfPage` calls `page.cleanup()` on it after canvas render resolves, which frees
parsed font data. The text layer streams from the same proxy. Extraction would
have been a third consumer.

**Rather than coordinate three consumers, extraction was moved to the one moment
when nothing else holds a page proxy:** inside `App.openFile`, after `loadPdf()`
resolves and *before* `setPdf()` — so before `PdfPage` has mounted. It costs no
locks, no shared state, no new coordination. Verified harmless on a 50+ page PDF.

That is the general principle: wanting to coordinate render lifecycle through
shared state is a signal something else is wrong. `page.cleanup()` lives in
`PdfPage` only.

⚠ In `PdfPage` it currently runs *before* the post-await `cancelled` check, while
the text layer may still be streaming from the same cached proxy. Never observed
failing; if rapid page-flipping ever produces duplicate text spans or a font
error, look here.

Related: the **cancellation pattern** for any long-running pdf.js operation is
(1) `cancel()`, which is a request not an instant stop, (2)
`await …promise.catch(() => {})` to wait for real teardown, (3) null the refs —
plus a `cancelled` boolean flipped in effect cleanup and checked after *every*
`await`. Skipping step 2 gives "Cannot use the same canvas during multiple
render() operations" and duplicate stacked text spans.

### 7.5 Invariants in the editor

- **Geometry is PDF points**, y = bottom edge, origin bottom-left. Screen pixels
  never enter the store.
- **Text is stored in logical order**, exactly as typed. Visual reordering
  happens once, in the export path.
- **Annotations are a flat array**; array order is z-order. The export path must
  iterate in the same order — don't sort.
- **Selection is two fields.** `selectedId` = has handles, Delete removes it.
  `editingId` = caret inside, Delete types a character. Collapsing them makes
  Backspace delete the box you're typing in.
- **`state/` stays free of DOM and React imports** so the background worker can
  import it. `copilot/` is not bound by this. `core/` is bound by something
  stricter — see §2.1.

Known drift, deliberately deferred: annotation components live in `viewer/`, not
`editor/`. (The old `editor/export.ts` → `copilot/storage.ts` crossing is now
confined to the thin browser wrapper; the drawing itself moved to
`core/flatten.ts`, which takes font bytes and does no I/O.) Also open and cosmetic: the editor renders
`sans-serif` while the export renders Noto Sans Hebrew, so the on-screen width is
a slight lie. Fix would be an `@font-face` at the TTF via `assetUrl()`.

---

## 8. Storage, privacy, and two builds

### 8.1 What persists, and what deliberately doesn't

**Exactly one thing persists: `{ provider, apiKey }`.** Everything else — the two
context answers, the entire question thread, and the chunk list, which holds
document text — is in memory and gone on refresh or tab close.

That is not an oversight. The thread is a transcript of someone's questions about
their own severance withdrawal; it is the most sensitive thing the app touches.

⚠ **The invariant that keeps it true is a function signature.** `persist()` takes
a `StoredCredentials`, not a partial state. Widen it to accept arbitrary state and
the privacy claim breaks with nothing to flag it.

**The API key is never logged, anywhere, including error paths.** Several
diagnostic logs exist; none touches it. Keep it that way. Git history has been
checked for leaked keys and is clean.

### 8.2 ⚠ The storage claim differs between builds — get this right out loud

- **Extension:** `chrome.storage.local`. Sandboxed by Chrome from other
  extensions and from web pages, not synced.
- **Web:** `localStorage`. Scoped to the origin, and readable by any script
  running on it.
- **Neither is encrypted.**

`STORAGE_DESCRIPTION` in `copilot/storage.ts` picks the right sentence per build
so the UI cannot overclaim. **Rehearse the web version** — that's the link people
click. Claiming Chrome's sandbox guarantee on a website is exactly the kind of
overclaim that unravels in a Q&A. The UI also says: don't use this on a shared
computer.

The extension declares three `host_permissions`, one per provider API. On the web
that is replaced by the `anthropic-dangerous-direct-browser-access` header,
verified working from the deployed origin.

### 8.3 One source, two builds

```
npm run dev -- --mode web   → localhost; entry is /src/viewer/index.html
npm run build               → dist/      Chrome extension (crx plugin + manifest)
npm run build:web           → dist-web/  static site, then flatten-html.mjs
npm run typecheck           → tsc --noEmit
```

The **only** environment-specific file is `copilot/storage.ts`, which branches at
runtime on `chrome.runtime?.id` and provides `readStored` / `writeStored` /
`removeStored` / `assetUrl` / `STORAGE_DESCRIPTION` / `IS_EXTENSION`. There is no
forked code and no second entry point. `vite.config.ts` branches on `--mode web`
and drops only the crx plugin.

⚠ **`build:web` does not run `tsc`** — only `build` does. Run `typecheck`
explicitly before deploying.

⚠ **In dev there is no flatten step.** Vite writes the entry HTML mirroring its
source path, so `/` is a 404 and the page lives at `/src/viewer/index.html`. Plain
`npm run dev` also keeps the crx plugin loaded — use `--mode web` for a clean page
with the `localStorage` branch.

⚠ **`assetUrl` is load-bearing for Hebrew.** pdf.js cmaps decode CID fonts, and a
wrong path there doesn't throw — Hebrew simply extracts as garbage or not at all,
indistinguishable from an extraction bug. `editor/export.ts` uses it too, to fetch the
export font. **If the line counts go to zero after a build change, check the
network tab before the code.**

Worth noting what the extension shell actually buys: no content script, nothing
intercepts PDFs on the web, and `host_permissions` exists only to reach three API
endpoints — which the CORS header replaces on the web. So the extension buys
exactly one thing today: `chrome.storage.local` instead of `localStorage`.

### 8.4 Providers

Model names live in **one place**, `PROVIDER_CONFIG` in `provider.ts`. These
names move, and a stale one produces a 404 whose body does not name the model —
so it reads like a broken endpoint rather than a retired model. This is the one
recurring maintenance task (§11.1).

- **Anthropic** requires `anthropic-dangerous-direct-browser-access: true` for
  browser calls. Without it, CORS rejection looks like a network failure.
- **Groq is OpenAI-compatible** — same request body, same response shape, so
  there is no third branch. It is present in the dropdown but **not advertised
  as a free path**: see §10.
- **`fetch` rejects with `TypeError` for both network failure and CORS.** In the
  extension that usually means a missing `host_permissions` entry, and Chrome
  does not apply manifest permission changes on hot reload.
- ⚠ **`stop_reason` / `finish_reason` are logged with `max_tokens sent` and
  `output tokens used` alongside.** Keep all three. `stop_reason` alone says the
  ceiling was hit; it does not say *where* the ceiling was, and that addition
  identified §5.4's truncation in one run instead of three competing theories.
- **No retries, on purpose.** Every failure is either permanent within a few
  seconds or something the user should be told about rather than have silently
  doubled — a retried classification on a free tier turns one 429 into two.
  Per-chunk retry is the user's decision, one click, one chunk.
- The 429 message includes 400 characters of the provider's own body, because
  that is the only place the real limit appears and 200 characters cut it off
  mid-sentence.

---

## 9. The decisions worth defending

Six things, in the order they're most likely to be asked about.

### 9.1 Why no backend

Nothing to authenticate to, nothing to breach, nothing to pay for. The document
never leaves the browser; only its extracted *text* goes anywhere, only to the
provider the user chose, only when they use the copilot, and only with their own
key. §8.

The honest limits stated alongside: the key is unencrypted in browser storage,
and on the web it's origin-scoped rather than sandboxed. §8.2.

### 9.2 Why the model sees all the text, not a list of blanks

**This is the headline.** §4.1. Three documents, three incompatible form idioms,
one architecture, zero code changes between them.

The strongest single piece of evidence is the tax form: geometry found **zero
boxes** — its checkboxes are text characters — and every option still got a
verdict, with the applicant's column and the spouse's correctly kept apart. The
W-9 is the second: no rectangles anywhere on the page, and the model still
returned "fill in" for a line with no detectable affordance of any kind.

A design that looks for boxes first never asks the question.

### 9.3 How a text answer becomes a coordinate

§2, §4.3, §6.2. The model answers about a line; the geometry map knows where that
line's fields are; `coordinates.ts` converts once. And when a line offers five
identical rects and the model didn't say which, the honest answer is to draw
nothing.

### 9.4 Nothing is hardcoded per document

§4.2. Checkbox size is the mode of *this* document's histogram. Comb width comes
from repetition. The gap that counts as a blank is one em of adjacent text. The
offset from label to box is calibrated from the boxes this form drew — and then
used to place a mark on a line where geometry found nothing.

That's why two documents nobody designed for worked on the first attempt.

### 9.5 What it deliberately does NOT do

**No autofill.** The copilot tells you what belongs in each field and marks where
it goes; it does not type into the form. Those are different claims, and the
second isn't needed for the first to be useful. It is also the more honest answer
about what an AI should be trusted to do with someone's tax form. **Say that
rather than apologising for it.**

Two hazards die with that decision, which is a fair way to defend it: the "text
box mounts with content already in it" path (three documented React traps, never
executed), and the mirrored-ID risk in §4.5.

**The agent skill is the exception, and it fills only after approval.** The CLI's
`docpilot fill` (`core/place.ts`) does write values — but without `--out` it is a
dry run that reports where each value would go, the skill shows that plan to the
person, and only an approved plan is written. Any value it can't place blocks the
whole write. So the mirrored-ID risk is now live in the CLI, and is handled there
rather than avoided: a comb is filled in *visual* order (bidi with the line's
direction), left to right — which keeps digits in reading order on a Hebrew form,
where "fill from the rightmost cell" would mirror them. `scripts/fill.test.mjs`
reads the written PDF back to pin this.

**No OCR.** A scan is editor-only, and the panel says so. Verified: extraction
returns `readable: false`, the smoke report handles a zero-line document without
a special case, `chunkPayload` returns `[]` on an empty payload without one
either, and the editor half — text, signature, export — works fine on a
photo-of-a-form PDF.

**No free tier.** §10.

### 9.6 Two lessons about verification, which are the best stories

**A claim marked ✅ turned out to be false.** A detector was recorded as working
because two observations were consistent with it — dots visible in the extracted
text, and a badge on the row. Neither could *test* it: the badge came from a
different detector that emits the same tag. What caught it was a tool built to
print numbers rather than assert them — a mark-source histogram — on its first
run. The fix was to add provenance to the tag, so a tag can name the detector
that produced it.

**And then almost the same mistake again.** A diagnostic logged a header saying
"20 verdicts" followed by an array of 19, because it printed a *filtered* subset
while reporting an *unfiltered* count. The missing entry was always the ref-less
one — which is the most interesting verdict on the document. It read as targeted
silent data loss for three debugging rounds, and two wrong theories were built on
it before the log itself was suspected.

**The rules that came out of it:**

- A tag with no provenance cannot confirm the detector that produced it.
- A diagnostic that prints a filtered view must not report an unfiltered count.
- Build the tool that prints numbers *before* the feature that needs them.
- One pass proves nothing about a prompt rule. Five runs.
- When a prompt rule is ignored, try moving it before rewriting it.
- A change that produces no measurable difference is an inconclusive result, and
  gets written down as one.
- Check the bundle hash before believing a result.
- Verify against a real document rather than reasoning about it. Nearly every
  finding here contradicted a confident prior assumption.

---

## 10. Where it stops, and why

Every one of these is deliberate, with the reason attached — which is a stronger
position than not knowing.

| Limit | Why it's acceptable | The fix, if it mattered |
| --- | --- | --- |
| Boundary search can't see a gap outside its window | Costs a mid-page cut where a page break was available; placement unaffected | Widen the window, or take any page break on sight (§5.4) |
| First chunk occasionally burns its budget and returns nothing | Costs one chunk and a Retry click; retry recovers it | Unknown — measure, don't theorise (§5.4) |
| Two-column pages interleave in the list | Placement unaffected; the model classified an interleaved page correctly | Column-band clustering, or `getStructTree()` on tagged PDFs |
| Solid-rule field boxes undetected | Placement only; the same geometry means opposite things on different forms | Probably needs the model, not more geometry |
| Literal-blank detector matches per run | A dotted leader is one run per dot, so it can't match there — but the gap detector finds the same blanks | Match against the joined line text, map offsets back to runs |
| `hasWideGap` isn't run-keyed | Redundant where it matters; the checkbox fields already carry placement | Mirror the checkbox fix |
| A form with fewer than 3 checkboxes gets no size | `null` is the correct answer; marks fall back to calibration | Nothing — this is right |
| Scans are editor-only | Honest, and stated in the UI | OCR, explicitly cut |
| No autofill | §9.5 | Not a bug |
| Value language leaks about once in eight runs | Reasons stay English correctly; values are the half that drifts | Move the rule again before rewriting it (§5.2) |

**No free-tier path — attempted and abandoned.** The idea was to make Groq's free
tier usable so a stranger could click the deployed link without a paid key. Three
things killed it, in order: the model in `PROVIDER_CONFIG` had been deprecated and
returned a 404 whose body didn't say so; the replacement's free tier measured
**8,000 tokens per minute**, not the 12,000 recorded earlier for a different
model, so a request claiming 3,000 output plus its input fits under twice a
minute; and pacing it properly needs the rate-limit headers, which are not
CORS-exposed and therefore unreadable from a browser. Groq stays in the dropdown
for anyone who wants it. It is not offered as the free path, and it should not be
used to test whether the pipeline is correct — a weaker model returning a worse
answer says nothing about the code.

**And one genuine unknown:** the line-splitting guard (§3.2) has never fired on a
real document. If it ever does, text degrades slightly and *placement degrades
badly*. That is the thing most worth finding a document for. A Word or Google Docs
export is the most likely candidate.

**Other things thinly exercised:** the 15% Latin gate has seen 1.6% / 100% / 0%
and nothing near the boundary, so a genuinely bilingual form is untested. Chunk
boundaries have been validated on one document. An AcroForm PDF has never been
opened — true AcroForms render as interactive fields via pdf.js's own annotation
layer, which this app has never rendered underneath its overlays, so "it degrades
rather than crashes" is an assumption.

---

## 11. Coming back to it later

### 11.1 The one recurring task: model names

`PROVIDER_CONFIG` in `provider.ts` is the only place model names live. Providers
retire models on their own schedule, and the failure is a 404 that reads like a
broken endpoint. **Check the model string before the URL.** This has already
happened once.

### 11.2 The dev flag, and the trap it exists for

⚠⚠ **Every `import.meta.env.DEV` guard is dead in a production build.** Vite
strips those blocks at compile time — they are not false, they are *gone*. An
unpacked extension loaded from `dist/` is a production build. This cost real time
on four separate occasions.

So `copilot/dev.ts` exports `COPILOT_DEV`, a real runtime constant, used by
`run-extraction.ts`, `classify.ts`, `chunk.ts` and `copilotStore.ts`.
**Set it to `false` before deploying** — the smoke report walks every line of
every page and the chunk report adds two lines per chunk.

Logs worth keeping when it's on: the smoke report; the chunk partition report;
`chunk N: X verdicts, Y with a ref`; `raw response: N chars` and the raw body;
and the `stop_reason` / `finish_reason` warning with its two token numbers. None
touches the API key.

⚠ `chunkPayload` is called inside `runExtraction`'s try/catch. If it ever throws,
extraction returns `null` and the panel says it couldn't read the document — a
dev-only diagnostic presenting as an unreadable PDF. The smoke report has the same
exposure and has been fine. Wrap separately if it ever bites.

⚠ **A stale bundle looks exactly like broken code.** Check the bundle hash in the
console before believing a result.

### 11.3 The two diagnostic tools

**`smoke.ts` works on any document.** No assertions, no expected values, no
baseline. It prints a per-page table (lines, tagged, fields, unreliable,
`lineSource`, Latin %, raw shape counts), a mark-source histogram split into real
detections and per-line fallbacks, document facts (checkbox mode, mark offset,
gate side, `geometryOk`, `readable`), the first and last three lines per page, and
a warnings block that only appears when something is off.

How to read it: `lines: 1` means line splitting failed. `tagged: 0` on a real form
means a fourth form idiom. `lineSource: "clustered"` means §3.2 fired for the
first time ever. `checkbox: N` well under the box count means matching is dropping
them. `markOffset: 3.00pt` means nothing was calibrated.

**The chunk partition report** prints alongside it. Every gap `0.0pt` means the
tie-break is losing and chunks are capped at 80% of budget. A "line over budget on
its own" warning means line splitting failed upstream. A cut inside a list of
similar clauses means the budget is too tight for that section.

**`verify.ts` asserts the Hebrew fixture's specific numbers** — lines per page,
checkbox counts, comb cells and labels, flagged Latin words, tagged lines, mark
offset. It is dev-only and meant to be filename-gated to the fixture.

⚠ **The gate does not currently work.** It fired on a six-page W-9 and printed
"6 rows FAILED — stop and find out why", which is a diagnostic asserting one
document's numbers against a different document. That is the §9.6 failure shape
again. Fix the gate, or delete the file — a red alarm that means nothing trains
you to ignore alarms.

### 11.4 Deploying

```bash
# COPILOT_DEV = false first
npm run typecheck        # build:web does NOT run tsc
npm run build:web        # → dist-web/, then flatten-html.mjs copies index.html up
npx serve dist-web       # test LOCALLY first — file:// will not work
```

Test in this order — the first two are the ones that break, and both are
`assetUrl`:

1. Open the Hebrew fixture; the expected line counts must appear. Zero lines or
   garbage text is a cmap 404. **Check the network tab, not the code.**
2. Export and open in Adobe Reader — the font path is the other `assetUrl`
   dependency.
3. Paste a key and classify — the real CORS test, across five parallel requests.
4. Reload — confirms the `localStorage` branch.

Then drag `dist-web/` onto Netlify Drop, and **claim the site to an account** or
the deploy is tied to an anonymous session. Re-run those four on the live URL; the
CORS check only means something from the deployed origin.

**What a visitor without a key sees:** extraction, the field list, badges, the
whole editor and export — everything except verdicts. The panel says the copilot
needs their own key.

### 11.5 If you want to publish it to the Chrome Web Store

Genuinely more work than the web deploy, and its own session.

- **Icons at 16/32/48/128 plus an `icons` block in `manifest.config.ts`.** There
  is none now, so Chrome shows a puzzle piece. A hard requirement, not polish.
- **A privacy policy URL.** The extension takes an API key and sends document text
  to third parties. The listing form asks about data handling and the answer must
  be accurate — ⚠ §8.2's build-dependent distinction matters here.
  `chrome.storage.local` is not `localStorage`, neither is encrypted, and
  overclaiming in a store listing is worse than overclaiming in a demo.
- **Store copy, screenshots, a promo tile.**
- **Justify every permission.** Three `host_permissions`; reviewers ask.
- ⚠ **Test the extension build separately.** All the chunking work was verified in
  `--mode web`, and `dist/` is a production build — the §11.2 trap. Chrome does
  not apply manifest changes on hot reload.
- **Review takes days to weeks**, and rejections are usually about the privacy
  disclosure rather than the code.

### 11.6 Working conventions

- Explain a file and its non-obvious parts before changing it.
- **One file at a time.** A full-file rewrite where a three-line patch would do
  costs a retest and hides what changed.
- Comments earn their place by recording *why*, especially where the code looks
  wrong and isn't.
- Reuse the cancellation pattern (§7.4) for every long-running pdf.js operation.
- **Tag the build before a mechanical refactor.** The worst case becomes one
  checkout.
- **Land a shape change behind a shim first**, then delete the shim — a second
  path into the same function is how two paths drift.
- **A new document's failure is a written-down finding before it is a code
  change.** Several things here turned out cheaper to document than to fix.
- **Resist adding a constant.** Every constant that isn't derived from the
  document is a per-document tuning knob in disguise. The one legitimate
  exception is the chunk budget, which is a property of the *provider's* output
  ceiling rather than of the document — which is why callers scale it from
  `PROVIDER_CONFIG[provider].maxTokens` rather than hardcoding it.
- **Test on whatever PDF is lying around.** Session after session, the
  non-fixture document produced the most important finding.

### 11.7 Test context — use these exact strings

Every measurement quoted in this document was made against these words. A
different context gives different numbers.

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

With this context the model returns Hebrew values into the right cell counts —
`כהן משה` with the family name first to match the column order, `039274865` into
a 9-cell comb, `120385` as DDMMYY into a 6-cell comb — with every reason in
English. It also returns a verdict on a clause that carries no detected field,
rejecting it on the arithmetic: a new job three months after leaving, not the
thirteen the clause requires. That verdict is the only one in the run with no
`ref`.

⚠ Replacing "started a new job in June 2026" with "haven't started a new one"
makes that clause irrelevant and the model correctly omits it.