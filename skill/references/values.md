# values.json

What `docpilot fill` and `docpilot preview` read: the values to place, keyed by
the ids `extract` printed.

```json
{
  "sha256": "<copy from fields.json>",
  "values": [
    { "ref": "p1l20f0", "check": true },
    { "ref": "p1l14f1", "text": "123456782" },
    { "ref": "p1l14f2", "anchor": "שם פרטי", "text": "ישראל" },
    { "line": "p2l46", "anchor": "תאריך:", "text": "05/12/2026",
      "note": "today's date, as the person asked" }
  ]
}
```

`sha256` ties the values to this exact PDF; on another file the same ref is
another box, so `fill` refuses values written for a different file.

## Each entry

| Key | |
|---|---|
| `ref` *or* `line` | Exactly one. `ref` is a field (`p1l14f1`); `line` is a line id (`p1l7`) for a field `extract` didn't tag. |
| `text` *or* `check` | Exactly one. `check` is always `true`; leave boxes that stay unticked out of the file. |
| `anchor` | Text of the label the value belongs to, copied from that line's `text` in `fields.json`. |
| `position` | `"after"` the anchor (an inline blank) or `"below"` it (a column under a header). Usually chosen for you. |
| `note` | Optional, ignored by docpilot: why you chose this value. |

## Targeting each kind of field

- **`checkbox`** → `{ "ref": …, "check": true }`. A line whose option has no
  printed box: `{ "line": …, "check": true }` ticks where a box would be.
- **`cells`** (a row of character boxes) → `text` of at most `count` characters,
  one per box. Dates without separators: 6 cells is `DDMMYY`, 8 is `DDMMYYYY`.
  Digits stay in reading order on right-to-left forms; docpilot lays them out.
- **`writeIn`** → `text`. When the line has one obvious blank, the ref alone is
  enough. When it has several labels, add `anchor`:
  - a **header row** ("שם משפחה   שם פרטי", "Bank   Branch   Account"): one entry
    per column, each anchored to its column's label; the value goes below.
  - an **inline blank** ("Date: ____  Signature: ____"): anchor the label just
    before the blank; the value goes after it.
- **A line with no field** that still needs a value → `line` + `anchor`, and
  `position` if the layout leaves it ambiguous.

## Placements and errors

`exact` sits on something printed on the form. `estimated` was placed by
reading the layout; check it with `preview`. Every error says what to change —
in its placement's `problem`, or on stderr for problems with the file as a whole:

| Message | Change |
|---|---|
| "… is a row of column labels. Say which one with anchor" | Add `anchor`: one of the labels it lists. |
| "… has N blanks. Say which with anchor" | Add `anchor`: the label before the blank you mean. |
| "No blank found on …" | Add `anchor` and `position`: the label the value goes after or below. |
| "… isn't a label on …" | Copy the anchor from the line's `text` exactly; the error lists the labels. |
| "… labels a row of cells — use ref …" | Target that `cells` ref instead. |
| "… has N cells but the value has M characters" | Shorten to fit the cells, and drop separators. |
| "Too long for the space (about N characters fit)" | Abbreviate, keeping the meaning. |
| "… is a checkbox" / "Give text, not check" | Swap `text` and `check` to match the field's kind. |
| "Same place as value #n" | Keep one value per field. |
| "No field … / No line …" | Use an id from this file's `fields.json`. |
| stderr: "different file (sha256 mismatch)" | Run `extract` on this PDF and use its ids and `sha256`. |
| stderr: "values[i] …" | Fix that entry's keys as the message says. |
