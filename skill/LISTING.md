# DocPilot: fill in PDF forms, field by field

*Marketplace listing text, ready to paste. It is not part of the skill zip.*

---

**Your AI assistant reads the form, works out with you what goes in each box,
shows you the plan, and only after you approve it writes a filled PDF.**

Hand your assistant a PDF form (a pension withdrawal, a tax form, a bank
mandate) and DocPilot finds every field on it: tick boxes, rows of character
boxes, write-in lines, and blanks with no box printed at all. Your assistant
asks you what applies and what to write, then places each value where it
belongs and gives you a new, flattened PDF ready to print or send.

### What it does

- **Finds the fields the form actually has.** It reads checkboxes, ID and date
  boxes, dashed write-in lines, and column headers with space underneath, from
  the PDF's own layout. Nothing is set up by hand for each form.
- **Shows you the plan first.** Before anything is written, you see every
  value and where it will go. Placements on something printed on the form are
  marked *exact*. Placements worked out from the layout are marked *estimated*,
  so you know which to check.
- **Writes exactly what you approved.** The write step takes a code from the
  plan you saw. If a value changes, a new plan is needed first.
- **Handles Hebrew and other right-to-left forms properly.** Mixed Hebrew,
  English and numbers come out in the right order, and ID numbers go into
  character boxes left to right, as they should.
- **Writes only to a new file.** Your original PDF is never changed. If any
  value can't be placed, nothing is written and your assistant is told why.

### How your information is handled

- **Stays on your computer:** the PDF file, its page layout, and the reading and
  writing of the PDF. DocPilot's program makes no network requests.
- **Goes through your AI conversation:** the form's text and the values you give
  your assistant (for example your name, ID or bank details). These reach your
  AI provider, like anything else you type into the conversation.

### Approval

DocPilot's workflow tells your assistant to show you the full plan, wait for
your approval, and only then write the PDF. The approval code makes sure the
file written matches the plan you were shown. As with any AI tool, read the
filled PDF before you send it anywhere.

### Requirements

- **Node.js 22.13 or newer** on your computer.
- *Optional:* page previews, so your assistant can visually check estimated
  placements, need one extra package (about 26 MB). Your assistant will ask
  before installing it. Everything else works without it.

### Good to know

- **Scanned or photographed forms** (no text layer) can't be filled. DocPilot
  says so instead of guessing.
- **Signatures stay yours.** DocPilot leaves signature lines for you to sign.
- **Some blanks are estimated:** a gap after a label, a column under a header.
  They are marked as estimated and shown to you before anything is written.
- **Only text and ticks are written**, in a standard font. DocPilot doesn't
  change the form's own content.
