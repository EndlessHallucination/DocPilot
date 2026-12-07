---
name: docpilot
description: Fill in PDF forms on this computer — finds every field (checkboxes, rows of character boxes, write-in lines), works out with the person what goes in each, shows the plan for approval, then writes a filled, flattened PDF. Use when someone wants to fill in, complete or understand a PDF form, including Hebrew and other right-to-left forms. Requires Node.js 22.13 or newer and npm. Setup downloads its libraries from registry.npmjs.org; reading and filling forms makes no network requests.
---

# DocPilot

Reads a PDF form, places the values the person approves, and writes a new filled
PDF. The form's layout is read and the PDF is written on this computer, by
`scripts/docpilot.mjs` next to this file. Run it with Node using its full path;
below it is called `docpilot`. `docpilot --help` lists every command and flag.

## What stays on this computer

Say this accurately whenever privacy comes up, and once before you collect
personal details such as ID or bank numbers:

- **On this computer:** the PDF file itself, its page layout and positions, and
  the reading and writing of the PDF. `docpilot` makes no network requests.
- **Downloaded at setup:** the open-source libraries in `package.json`, from
  registry.npmjs.org (and, if the person agrees, one more for page images). This
  is the only network use, and it sends nothing about the form or the person.
- **Through this conversation:** the form's text, and every value the person
  gives you. These reach the AI provider running this conversation, like
  anything else said here.

## Workflow

Each step ends on its **done when**. Reach it before moving on.

1. **Set up.** Run `node --version`. If it's older than 22.13, tell the person
   DocPilot needs Node.js 22.13+ and stop. Then run `docpilot --version`.
   - Exit code 3 means the libraries aren't installed yet. stderr gives the
     `npm ci` command, which downloads them from registry.npmjs.org. Ask the
     person before running it. If they decline, tell them DocPilot can't run
     without them, and stop.
   Done when `docpilot --version` prints a version.

2. **Read the form.** Run `docpilot extract <form.pdf> --out fields.json` and read
   all of `fields.json`.
   - `readable: false` means a scanned or image-only PDF. Tell the person
     DocPilot can't fill it, and stop.
   - Pass every entry of `notes` on to the person.
   - A line without `fields` can still be a field: "mark the relevant option",
     a clause with no printed box, a blank the detector missed.
   Done when you can say what the form is for and which of its sections apply.

3. **Interview the person.** Using their situation, work out which fields apply
   to them, and ask for each value you need. Every value comes from the person
   or from documents they give you. Write values in the form's own language and
   script.
   Done when every field is settled as one of: a value, deliberately left blank
   (with the reason), or done by hand — signatures, and attachments the form asks
   for.

4. **Write `values.json`.** Read [references/values.md](references/values.md)
   first; it has the format, how to target each kind of field, and what each
   error means.
   Done when every settled value from step 3 has an entry.

5. **Dry run.** Run `docpilot fill <form.pdf> values.json`. It writes nothing.
   Fix every `"status": "error"` using its `problem`, and run again.
   Done when the report shows `"ok": true` and an `approvalCode`.

6. **Check estimated placements.** Every `"status": "estimated"` was placed by
   reading the layout, so look at it. Run
   `docpilot preview <form.pdf> values.json --out preview/` and open each image:
   green outlines are exact, amber are estimated, `#n` is `values[n]`. When a
   value sits in the wrong blank, change its `anchor` or `position` and go back
   to step 5.
   - Exit code 3 means page images need an optional package. stderr gives the
     install command, which downloads about 26 MB from npm. Ask the person
     before running it. If they decline, flag every estimated placement in the
     approval table so they check those in the finished PDF.
   Done when every estimated placement is confirmed in an image, or flagged.

7. **Get approval.** Show the person the plan as a table with one row per value:
   `#`, the field (its `lineText`), the value, and where it goes (`how`, marked
   *estimated* where it is). Ask them to approve it, and wait for their answer.
   Any change they ask for means back to step 4, and a new dry run.
   Done when the person has approved this exact plan in their own words.

8. **Write the PDF.** Only after that approval, run
   `docpilot fill <form.pdf> values.json --out <form>-filled.pdf --approve <approvalCode>`
   with the code from the approved dry run. The code covers this PDF and these
   exact values, so a changed value needs a new dry run and a new approval.
   Done when the report shows the `output` path.

9. **Hand over.** Tell the person where the filled PDF is, and what is still
   theirs to do: signatures, fields left blank and why, attachments. Ask them to
   open the PDF and read it through before sending it anywhere.

## Exit codes

`0` success · `1` failed (stderr says why; `fill` and `preview` still print their
report) · `2` wrong usage · `3` a package isn't installed: the libraries
(step 1) or the optional page-image one (step 6).
