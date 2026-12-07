# PDF Copilot

Fill and sign any PDF in the browser — and get told, field by field, what to put
where and why, based on your own situation.

**Live:** https://pdf-copilot.netlify.app/

No backend, no database, no accounts. The document never leaves your browser.

---

## The problem

Filling in a bureaucratic form today means uploading the PDF to an AI chat,
asking what to fill in, getting prose back, then switching to a *separate* tool
to type into the PDF — working out for yourself where each described field
actually sits on the page.

PDF Copilot collapses that into one flow. The AI's answer and the place you act
on it are the same interface, and the answer is tied to real coordinates instead
of prose you have to translate.

The main test document is a severance-withdrawal form from an Israeli pension
provider: three pages, Hebrew, right-to-left, with comb fields, checkboxes and
dotted leaders. An IRS W-9 serves as the Latin/left-to-right counterpart, and a
one-page Hebrew tax form as a third, deliberately awkward one.

---

## What it does

- **Read and edit any PDF** — text boxes, tick marks, drawn signatures, and an
  export that flattens them into a real PDF. Hebrew and English both export
  correctly, including digits inside right-to-left text.
- **Explain the whole form, field by field** — a verdict per line (fill in /
  skip / unclear), with a reason, and the literal value to write where one can be
  known.
- **Show you where** — a marker on the page at the exact coordinates of each
  field you need to fill, and a highlight for any line you click in the panel.
- **Answer follow-up questions** about anything on the form, with the document's
  text already in context.

Explanations come back in English; values come back in the form's own language
and script, because that is what the receiving authority expects.

---

## The one design decision worth knowing

**The model sees the whole document text and decides what the fields are.
Geometry only answers "where exactly does a mark go".**

The obvious design is the opposite: find the blanks and checkboxes
geometrically, then ask the model about each one. That fails on real forms. The
W-9 contains no rectangles at all — its field boxes are unconnected line segments
meeting at corners. The Hebrew tax form has no drawn checkboxes either; they are
`❑` characters in the text layer, so geometry finds zero. Both are explained
correctly anyway, with no code written for either of them.

Because discovery is text-driven, a document where every detector fails still
gets every field found, explained and listed. Only mark placement degrades.

---

## Privacy

- **No backend and no database.** Everything runs client-side.
- **Bring your own API key.** It is stored in this browser only — extension
  storage in the extension build, `localStorage` on the web — and is sent only to
  the provider you chose. It is not encrypted; don't use this on a shared
  computer.
- **Your document is never uploaded.** Only the extracted *text* is sent to the
  model, and only when you use the copilot. Coordinates never leave the browser:
  one function (`projectLines`) is the sole serialisation of document data in the
  codebase, and it rebuilds each line field by field rather than spreading it, so
  a coordinate cannot start being uploaded by accident.
- **Nothing persists but the key.** Your stated situation and the whole question
  thread are in memory and gone on refresh.

Note the boundary: your *situation* — name, ID, date of birth, bank branch — is
what you type into the two context boxes, and that text does go to the model
along with the form. A blank government form is public; that is the part worth
thinking about.

---

## Running it

Requires Node 20+ and an API key from Anthropic, OpenAI or Groq.

```bash
npm install

npm run dev -- --mode web   # development
npm run typecheck           # app + DOM-free core check; build:web does NOT run it
npm run build               # Chrome extension  -> dist/       (load unpacked)
npm run build:web           # static site       -> dist-web/
```

### The command-line tool (agent skill)

The same extraction runs in Node as `docpilot`, the tool behind the agent skill.

```bash
npm run build:cli           # -> dist-skill/docpilot/  (needs Node 22.13+)
npm run test:cli            # builds, then tests the built skill

node dist-skill/docpilot/scripts/docpilot.mjs extract form.pdf > fields.json
```

The skill ships `src/cli/` and `src/core/` compiled file by file, with no bundle
and no binaries (the marketplace has to be able to review it). Its libraries are
declared in `skill/package.json`; the buyer installs them from registry.npmjs.org
with `npm ci --omit=optional --ignore-scripts`. Inside this repo they resolve
from `node_modules`. When you change a library version, update
`skill/package.json` and `skill/package-lock.json` too — the build fails if the
pinned versions differ from the installed ones.

`extract` prints every line in reading order with the fields detected on it, in
exactly the shape the web app sends to its model (`projectLines`) — no
coordinates — plus the file's sha256 so a later `fill` can refuse values written
against a different PDF. It makes no network requests; a test enforces that.

```bash
node dist-skill/docpilot/scripts/docpilot.mjs fill form.pdf values.json                 # dry run: the plan
node dist-skill/docpilot/scripts/docpilot.mjs fill form.pdf values.json --out done.pdf --approve <code>  # write it
```

`fill` takes values keyed by the refs/line ids `extract` printed, and reports
each as **exact** (on a printed checkbox, comb, dashed line or blank),
**estimated** (read from the layout: a gap after a label, a column under a
header, where a box would be), or **error** (with what to change). Without
`--out` nothing is written — the skill shows that plan to the person first. Any
error blocks the whole write; the original file is never overwritten.

```bash
node dist-skill/docpilot/scripts/docpilot.mjs preview form.pdf values.json --out pages/
```

`preview` renders the form as `fill` would write it — each value outlined, green
for exact and amber for estimated, tagged `#n` to match the report — so the
agent can look before the person approves. PNGs only, never a PDF. It is
**optional**: rendering needs `@napi-rs/canvas` (native, ~26 MB per platform, too
large to ship for every platform). Without it, `preview` exits 3 with the exact
`npm install --prefix <skill-folder> @napi-rs/canvas@<pinned>` command, and
everything else works unchanged.

```json
{ "sha256": "<from extract>",
  "values": [
    { "ref": "p1l20f0", "check": true },
    { "ref": "p1l14f1", "text": "123456782" },
    { "ref": "p1l14f2", "anchor": "שם פרטי", "text": "ישראל" },
    { "line": "p2l46", "anchor": "תאריך:", "text": "05/12/2026" } ] }
```

### Packaging the skill

```bash
npm run package:skill       # -> dist-skill/docpilot-<version>.zip: one docpilot/ folder, SKILL.md inside
```

The skill's instructions are `skill/SKILL.md` and `skill/references/`; the
marketplace page text is `skill/LISTING.md` (not packaged). Packaging validates
SKILL.md's frontmatter and links, then unzips the result elsewhere, installs the
declared libraries, and runs extract → dry run → write before calling it done.

`fill --out` needs `--approve <code>` from a dry run of the same values. That
proves the dry run happened and nothing changed since. It cannot prove a person
approved — that is the workflow SKILL.md gives the agent, and the listing says
so.

`src/core/` is shared by both hosts and compiled a second time with no DOM lib,
so a browser dependency there fails `npm run typecheck`.

Both builds come from the same source. The only environment-specific code is
`src/copilot/storage.ts`, which picks a storage backend and resolves bundled
asset URLs at runtime.

Anthropic is the model this is built and measured against. Groq is present but
its free tier is tight enough that a whole document is slow and often
rate-limited — treat it as a fallback, not a free path.

---

## How it works

```
PDF ─ pdf.js ─┬─ extract-text.ts ──── ordered lines, logical order, PDF points
              └─ extract-geometry.ts ─ checkboxes, comb cells, dashed leaders
                        │
                  detect-field.ts ─┬─ payload  → the model   (text only)
                                   └─ geometry → the client  (coordinates only)
                        │
                  chunk.ts ──────── split by character budget, run in parallel
                        │
                  classify.ts ───── a verdict per field
                        │
                  VerdictMarkers ── markers drawn at real coordinates
```

**Nothing is hardcoded per document.** Checkbox size is the mode of *this*
document's own size histogram. Comb cell width comes from repetition. The gap
that counts as a blank is one em of the adjacent text. The offset from a label to
its checkbox is calibrated from the boxes this document actually drew — and then
used to place a mark on a line where geometry found nothing at all.

Line direction, and the corruption check's on/off threshold, are likewise derived
from the document's own content.

**The whole document is classified in one action**, split into chunks sized
against the provider's output ceiling and run in parallel. Results appear as each
chunk lands; a chunk that fails shows an error and a Retry button rather than
quietly leaving a hole. Pages turned out to be the wrong unit — a single dense
page can exceed the output budget on its own, and per-page splitting has no
smaller fallback for a one-page form.

`EXPLAINER.md` has the full reasoning, including the parts that turned out wrong.

---

## Known limits

Stated rather than hidden — each has a reason.

- **Two-column pages interleave** in the field list. Marker placement is
  unaffected: coordinates come from the geometry map, not from list order.
- **Solid-rule field boxes are undetected.** The same geometry means opposite
  things on different forms — a horizontal rule is decoration on one and the field
  boundary on another.
- **Occasional truncation.** A chunk sometimes exhausts its output budget and
  returns nothing. It costs that chunk and a Retry click, not the run.
- **Scanned or image-only PDFs** are editor-only. The panel says so.
- **No autofill in the web app, deliberately.** The copilot tells you what belongs
  in each field and marks where it goes. It does not type into the form for you.
  (The agent skill does fill — only after the person approves the dry-run plan.) Those are
  different claims, and the second is not needed for the first to be useful.

---

## Built with

React · TypeScript · Vite · Tailwind · zustand · pdf.js (viewing and reading) ·
pdf-lib + fontkit + bidi-js (editing and export)