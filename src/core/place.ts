/**
 * core/place.ts
 *
 * Turns "put this value in that field" into marks on the page. The app never
 * needed this — a person positioned every text box by hand. The CLI's `fill`
 * does, so this is where "where exactly does the text go" gets decided.
 *
 * Every value gets a verdict:
 *   exact      — placed on something printed on the form: a checkbox, a comb, a
 *                dashed leader, an underscore run.
 *   estimated  — placed by reading the layout (a blank between words, the space
 *                under a column label, where a box would be). Usually right; the
 *                agent is told to check these.
 *   error      — not placed, with a reason the agent can act on (wrong kind,
 *                too long, ambiguous — and which anchors would resolve it).
 *
 * ⚠ ERRORS, NOT GUESSES. When this file can't tell where a value goes, it says
 * so and lists the choices. A value written in the wrong blank of an official
 * form is worse than one not written: nobody notices until it's been sent.
 *
 * ⚠ PURE. No I/O, no font loading: the host passes a TextMeasurer built from the
 * same font flattenAnnotations draws with.
 */

import bidiFactory from "bidi-js";
import type { Annotation, PdfRect } from "./annotations.js";
import type { Extraction } from "./extract.js";
import type { ExtractedPage, Line, Run } from "./extract-text.js";
import type { GeometryRect } from "./extract-geometry.js";
import { lineId, type DetectedField, type FieldGeometry, type PayloadLine } from "./detect-field.js";
import type { TextMeasurer } from "./flatten.js";

const bidi = bidiFactory();

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** One value to write, as the agent states it. Exactly one of text/check. */
export interface FillEntry {
    /** A field ref from extract (`p1l14f1`). */
    ref?: string;
    /** A line id from extract (`p1l14`), for a field detection didn't tag. */
    line?: string;
    text?: string;
    check?: boolean;
    /** Text of the label on that line the value belongs to. */
    anchor?: string;
    /** Relative to the anchor. Chosen from the layout when omitted. */
    position?: "after" | "below";
}

export type PlacementStatus = "exact" | "estimated" | "error";

export interface Placement {
    /** Index into the entries array. */
    index: number;
    /** The ref or line id the entry named. */
    target: string;
    status: PlacementStatus;
    /** Where it went, in words the agent can show a person. */
    how?: string;
    /** Why it wasn't placed. Present iff status is "error". */
    problem?: string;
    /** The form line, so a person approving the plan sees what it's next to. */
    lineText?: string;
}

export interface FillPlan {
    placements: Placement[];
    /** Only for entries that didn't error. */
    annotations: Annotation[];
}

// ---------------------------------------------------------------------------
// Tuning
// ---------------------------------------------------------------------------

/** Breathing room between a value and printed ink, in points. */
const PAD = 2;

/** Never shrink text below this to make it fit — it stops being legible. */
const MIN_TEXT_SIZE = 6;

/** Ceiling for text size; forms rarely set body text above this. */
const MAX_TEXT_SIZE = 11;

/** Shrink step when fitting. */
const SIZE_STEP = 0.5;

/**
 * Words in a label for its line to still read as a table header. Long runs are
 * sentences, and a sentence with a gap in it has an inline blank, not columns.
 */
const HEADER_LABEL_MAX_WORDS = 4;

/** How far below a label (in line heights) must be clear to write under it. */
const BELOW_CLEARANCE = 2;

/** Baseline of a value written under a label, in line heights below the label's. */
const BELOW_DROP = 1.5;

/**
 * An inline blank at the very end of a line has no run to stop at. Cap it, so a
 * long value doesn't run off into the margin unannounced.
 */
const TRAILING_SLOT_MAX = 200;

/** Keep marks off the page edge. */
const PAGE_MARGIN = 20;

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

export function planFill(
    extraction: Extraction,
    entries: FillEntry[],
    measure: TextMeasurer,
): FillPlan {
    const index = indexLines(extraction);
    const placements: Placement[] = [];
    const annotations: Annotation[] = [];
    const used = new Map<string, number>();

    entries.forEach((entry, i) => {
        const target = entry.ref ?? entry.line ?? "";
        const result = placeEntry(entry, index, extraction, measure);

        // Two values into one place would draw over each other. Keyed by what
        // was RESOLVED, so `line`+anchor and the equivalent ref collide too.
        if (result.status !== "error") {
            const previous = used.get(result.key);
            if (previous !== undefined) {
                placements.push({
                    index: i,
                    target,
                    status: "error",
                    problem: `Same place as value #${previous}. Each field takes one value.`,
                    lineText: result.lineText,
                });
                return;
            }
            used.set(result.key, i);
        }

        placements.push({
            index: i,
            target,
            status: result.status,
            ...(result.status === "error" ? { problem: result.problem } : { how: result.how }),
            ...(result.lineText ? { lineText: result.lineText } : {}),
        });

        if (result.status !== "error") {
            result.marks.forEach((mark, n) => annotations.push({ ...mark, id: `v${i}.${n}` }));
        }
    });

    return { placements, annotations };
}

// ---------------------------------------------------------------------------
// Resolving an entry
// ---------------------------------------------------------------------------

interface LineContext {
    id: string;
    line: Line;
    page: ExtractedPage;
    payload: PayloadLine;
    /** Bottom of the combs this line labels, if any — see belowBaseline. */
    combY?: number;
}

/** An annotation before it has an id. Distributive: Omit over the union itself
 *  would keep only the members' common keys and reject `text` and `symbol`. */
type Mark = Annotation extends infer A ? (A extends Annotation ? Omit<A, "id"> : never) : never;

type Result =
    | { status: "exact" | "estimated"; how: string; marks: Mark[]; key: string; lineText?: string }
    | { status: "error"; problem: string; lineText?: string };

function indexLines(extraction: Extraction): Map<string, LineContext> {
    const payloadById = new Map(extraction.detection.payload.map((p) => [p.id, p]));
    const index = new Map<string, LineContext>();

    for (const page of extraction.pages) {
        page.lines.forEach((line, i) => {
            const id = lineId(page.pageNumber, i);
            const payload = payloadById.get(id);
            if (!payload) return;
            const comb = payload.fields?.find((f) => f.kind === "cells");
            const combY = comb ? extraction.detection.geometry.get(comb.ref)?.markRect.y : undefined;
            index.set(id, { id, line, page, payload, ...(combY !== undefined ? { combY } : {}) });
        });
    }
    return index;
}

function placeEntry(
    entry: FillEntry,
    index: Map<string, LineContext>,
    extraction: Extraction,
    measure: TextMeasurer,
): Result {
    const geometry = extraction.detection.geometry;

    if (entry.ref) {
        const ctx = index.get(entry.ref.replace(/f\d+$/, ""));
        const field = ctx?.payload.fields?.find((f) => f.ref === entry.ref);
        const g = geometry.get(entry.ref);
        if (!ctx || !field || !g) {
            return { status: "error", problem: `No field "${entry.ref}" in this document. Use a ref from extract.` };
        }
        const lineText = ctx.payload.text;
        const r = placeOnField(entry, ctx, field, g, measure);
        return { ...r, lineText };
    }

    const ctx = entry.line ? index.get(entry.line) : undefined;
    if (!ctx) {
        return { status: "error", problem: `No line "${entry.line}" in this document. Use a line id from extract.` };
    }
    const lineText = ctx.payload.text;

    if (entry.check) {
        return { ...checkLine(ctx, geometry), lineText };
    }
    return { ...placeTextOnLine(entry, ctx, measure, `line ${ctx.id}`), lineText };
}

function placeOnField(
    entry: FillEntry,
    ctx: LineContext,
    field: DetectedField,
    g: FieldGeometry,
    measure: TextMeasurer,
): Result {
    if (field.kind === "checkbox") {
        if (!entry.check) {
            return { status: "error", problem: `${field.ref} is a checkbox. Use "check": true, not text.` };
        }
        return {
            status: "exact",
            how: "tick in the printed box",
            marks: [{ kind: "symbol", page: g.page, symbol: "check", rect: rect(g.markRect) }],
            key: field.ref,
        };
    }

    if (entry.check) {
        return {
            status: "error",
            problem: `${field.ref} is a ${field.kind === "cells" ? "row of character cells" : "blank to write on"}. Give "text", not "check".`,
        };
    }

    if (field.kind === "cells") return placeCells(entry.text!, field, g, measure);

    // writeIn: drawn or typed blanks are exact; a gap between words is a guess
    // about which blank, so it goes through the same reading as a bare line.
    if (g.source === "leader" || g.source === "literal") {
        const size = textSize(ctx.line);
        // A leader is a rule: the text sits ON it. A literal blank is a run of
        // underscores whose rect starts at its baseline.
        const baseline = g.markRect.y + (g.source === "leader" ? 1 : 0);
        const slot = { left: g.markRect.x + PAD, right: g.markRect.x + g.markRect.width - PAD };
        return fitAndPlace(entry.text!, slot, baseline, size, g.dir, g.page, measure, {
            status: "exact",
            how: g.source === "leader" ? "on the printed line" : "over the printed blank",
            key: field.ref,
        });
    }

    return placeTextOnLine(entry, ctx, measure, field.ref);
}

// ---------------------------------------------------------------------------
// Checkboxes
// ---------------------------------------------------------------------------

function checkLine(ctx: LineContext, geometry: Map<string, FieldGeometry>): Result {
    const boxes = (ctx.payload.fields ?? []).filter((f) => f.kind === "checkbox");

    if (boxes.length === 1) {
        const g = geometry.get(boxes[0].ref)!;
        return {
            status: "exact",
            how: "tick in the printed box",
            marks: [{ kind: "symbol", page: g.page, symbol: "check", rect: rect(g.markRect) }],
            key: boxes[0].ref,
        };
    }
    if (boxes.length > 1) {
        return {
            status: "error",
            problem: `Line ${ctx.id} has ${boxes.length} checkboxes; name one by ref: ` +
                boxes.map((b) => `${b.ref}${b.label ? ` ("${b.label}")` : ""}`).join(", "),
        };
    }

    // No printed box. detect-field keeps a calibrated spot for every line — where
    // a box sits on this form's other lines. EXPLAINER §4.3.
    const g = geometry.get(ctx.id)!;
    return {
        status: "estimated",
        how: "tick beside the line (no box is printed there)",
        marks: [{ kind: "symbol", page: g.page, symbol: "check", rect: rect(g.markRect) }],
        key: ctx.id,
    };
}

// ---------------------------------------------------------------------------
// Combs
// ---------------------------------------------------------------------------

/**
 * One character per cell.
 *
 * ⚠ VISUAL ORDER FIRST, THEN LEFT TO RIGHT. Cells are indexed geometrically,
 * left to right (detect-field.ts cellRects). Filling them "from the right on an
 * RTL form" is right for Hebrew letters and WRONG for digits, which run left to
 * right inside Hebrew text — an ID filled that way comes out mirrored and looks
 * entirely plausible. The bidi algorithm, run with the line's direction as the
 * paragraph direction, gives the order the characters appear on the page;
 * placing that left to right is correct for both. EXPLAINER §9.5.
 *
 * A shorter value is aligned to where reading starts (right on an RTL line) —
 * how a person fills a name into a row of boxes.
 */
function placeCells(
    text: string,
    field: DetectedField,
    g: FieldGeometry,
    measure: TextMeasurer,
): Result {
    const cells = g.cells ?? [];
    const visual = [...visualOrder(text, g.dir)];

    if (visual.length > cells.length) {
        return {
            status: "error",
            problem: `${field.ref} has ${cells.length} cells but the value has ${visual.length} characters.` +
                (cells.length === 6 || cells.length === 8
                    ? ` A ${cells.length}-cell date is ${cells.length === 6 ? "DDMMYY" : "DDMMYYYY"}, without separators.`
                    : ""),
        };
    }

    const start = g.dir === "rtl" ? cells.length - visual.length : 0;
    const comb = g.markRect;
    const marks: Mark[] = [];

    visual.forEach((char, i) => {
        if (char.trim() === "") return;
        const cell = cells[start + i];
        const size = clamp(Math.min(cell.width * 0.7, MAX_TEXT_SIZE), 7, MAX_TEXT_SIZE);
        // Cap height ≈ 0.7em. Centre it in the cell when the cell is tall enough
        // (boxes); otherwise sit just above the bottom (tick-mark combs).
        const baseline = comb.y + Math.max(1, (comb.height - size * 0.7) / 2);
        const width = measure.width(char, size);
        marks.push(textMark(char, cell.x + (cell.width - width) / 2, baseline, width, size, g.page, measure));
    });

    const filled = visual.length === cells.length ? `${cells.length} cells` : `${visual.length} of ${cells.length} cells`;
    return { status: "exact", how: `one character per cell (${filled})`, marks, key: field.ref };
}

/** The order characters appear on the page, left to right. */
function visualOrder(text: string, dir: "ltr" | "rtl"): string {
    return bidi.getReorderedString(text, bidi.getEmbeddingLevels(text, dir));
}

// ---------------------------------------------------------------------------
// Text by reading the line: inline blanks and column headers
// ---------------------------------------------------------------------------

interface Labels {
    /** Non-empty runs, in READING order. */
    runs: Run[];
    /** Runs that label a comb — their value goes in the cells, not here. */
    combLabels: Set<Run>;
}

function placeTextOnLine(
    entry: FillEntry,
    ctx: LineContext,
    measure: TextMeasurer,
    target: string,
): Result {
    const { line, page } = ctx;
    const labels = readLabels(ctx);
    const free = labels.runs.filter((r) => !labels.combLabels.has(r));
    const header = isHeaderRow(ctx, labels);

    let anchor: Run;
    let position = entry.position;

    if (entry.anchor !== undefined) {
        const found = findAnchor(labels.runs, entry.anchor);
        if (found.length === 0) {
            return {
                status: "error",
                problem: `"${entry.anchor}" isn't a label on ${target}. Labels there: ${quoteList(free)}.`,
            };
        }
        if (found.length > 1) {
            return { status: "error", problem: `"${entry.anchor}" matches ${found.length} labels on ${target}; quote more of it.` };
        }
        anchor = found[0];
        if (labels.combLabels.has(anchor)) {
            const comb = combFieldFor(ctx, anchor);
            return {
                status: "error",
                problem: `"${anchor.text.trim()}" labels a row of cells — use ref ${comb ?? "of its cells field"} instead.`,
            };
        }
    } else if (header) {
        if (free.length !== 1) {
            return {
                status: "error",
                problem: `${target} is a row of column labels. Say which one with "anchor": ${quoteList(free)}.`,
            };
        }
        anchor = free[0];
        position ??= "below";
    } else {
        const gaps = inlineGaps(line, labels.runs);
        if (gaps.length !== 1) {
            return {
                status: "error",
                problem: gaps.length === 0
                    ? `No blank found on ${target}. Give "anchor" (a label on it) and "position".`
                    : `${target} has ${gaps.length} blanks. Say which with "anchor" — the label before it: ${quoteList(gaps)}.`,
            };
        }
        anchor = gaps[0];
        position ??= "after";
    }

    position ??= choosePosition(ctx, labels, anchor, header);

    const size = textSize(line);
    const slot =
        position === "after"
            ? afterSlot(line, page, labels.runs, anchor)
            : belowSlot(line, page, labels.runs, anchor);
    const baseline = position === "after" ? line.y : belowBaseline(ctx);
    const label = anchor.text.trim();

    return fitAndPlace(entry.text!, slot, baseline, size, line.dir, page.pageNumber, measure, {
        status: "estimated",
        how: position === "after" ? `after "${label}"` : `under "${label}"`,
        key: `${ctx.id}|${position}|${label}`,
    });
}

function readLabels(ctx: LineContext): Labels {
    const runs = ctx.line.runs
        .filter((r) => r.text.trim() !== "")
        .sort((a, b) => (ctx.line.dir === "rtl" ? b.x - a.x : a.x - b.x));

    const combTexts = new Set(
        (ctx.payload.fields ?? []).filter((f) => f.kind === "cells" && f.label).map((f) => f.label!),
    );
    return { runs, combLabels: new Set(runs.filter((r) => combTexts.has(r.text.trim()))) };
}

/** Exact match first; containment only when nothing matches exactly. */
function findAnchor(runs: Run[], anchor: string): Run[] {
    const want = anchor.trim();
    const exact = runs.filter((r) => r.text.trim() === want);
    return exact.length > 0 ? exact : runs.filter((r) => r.text.includes(want));
}

function combFieldFor(ctx: LineContext, run: Run): string | undefined {
    return ctx.payload.fields?.find((f) => f.kind === "cells" && f.label === run.text.trim())?.ref;
}

/**
 * Column labels with their values beneath — "שם הבנק   מס' סניף   מס' חשבון" —
 * as opposed to a sentence with a blank in it.
 *
 * A line that labels a comb is a header by construction: the comb sits under
 * one of its labels, so the others head columns too. Otherwise: several short
 * labels, none ending in a colon (a colon introduces an INLINE blank —
 * "תאריך: ____"), each with clear space beneath it.
 */
function isHeaderRow(ctx: LineContext, labels: Labels): boolean {
    if (labels.combLabels.size > 0) return true;
    if (labels.runs.length < 2) return false;

    return labels.runs.every(
        (r) =>
            wordCount(r.text) <= HEADER_LABEL_MAX_WORDS &&
            !/[:׃]\s*$/.test(r.text) &&
            clearBelow(ctx.page, ctx.line, r),
    );
}

/**
 * When the agent gave an anchor but no position. Header rows write below;
 * otherwise after, unless there's no inline room and there is room below.
 */
function choosePosition(ctx: LineContext, labels: Labels, anchor: Run, header: boolean): "after" | "below" {
    if (header) return "below";
    const hasGapAfter = inlineGaps(ctx.line, labels.runs).includes(anchor);
    if (hasGapAfter) return "after";
    return clearBelow(ctx.page, ctx.line, anchor) ? "below" : "after";
}

/** Runs (reading order) that are followed by a blank wider than one em. */
function inlineGaps(line: Line, runs: Run[]): Run[] {
    const out: Run[] = [];
    for (let i = 0; i < runs.length - 1; i++) {
        const [a, b] = [runs[i], runs[i + 1]];
        const gap = line.dir === "rtl" ? a.x - (b.x + b.width) : b.x - (a.x + a.width);
        if (gap > Math.max(a.height, b.height)) out.push(a);
    }
    return out;
}

/** No text on the next line or two beneath this run's horizontal extent. */
function clearBelow(page: ExtractedPage, line: Line, run: Run): boolean {
    const h = lineHeight(line);
    const [left, right] = [run.x, run.x + run.width];

    return !page.lines.some(
        (other) =>
            other !== line &&
            other.y < line.y - h * 0.3 &&
            other.y >= line.y - h * BELOW_CLEARANCE &&
            other.runs.some((r) => r.text.trim() !== "" && r.x < right && r.x + r.width > left),
    );
}

interface Slot {
    left: number;
    right: number;
}

/** From the anchor to the next label in reading order. */
function afterSlot(line: Line, page: ExtractedPage, runs: Run[], anchor: Run): Slot {
    const next = runs[runs.indexOf(anchor) + 1];

    if (line.dir === "rtl") {
        const right = anchor.x - PAD;
        const left = next ? next.x + next.width + PAD : Math.max(PAGE_MARGIN, right - TRAILING_SLOT_MAX);
        return { left, right };
    }
    const left = anchor.x + anchor.width + PAD;
    const right = next ? next.x - PAD : Math.min(page.width - PAGE_MARGIN, left + TRAILING_SLOT_MAX);
    return { left, right };
}

/** Under the anchor, from its reading-start edge to the next column's label. */
function belowSlot(line: Line, page: ExtractedPage, runs: Run[], anchor: Run): Slot {
    const next = runs[runs.indexOf(anchor) + 1];

    if (line.dir === "rtl") {
        const right = anchor.x + anchor.width;
        const left = next ? next.x + next.width + PAD : PAGE_MARGIN;
        return { left, right };
    }
    const left = anchor.x;
    const right = next ? next.x - PAD : page.width - PAGE_MARGIN;
    return { left, right };
}

/**
 * Under a header row that labels combs, write on the combs' baseline so a row of
 * values lines up; otherwise one and a half lines down.
 */
function belowBaseline(ctx: LineContext): number {
    // Combs under one header row share a bottom edge; sit a point above it, the
    // same baseline placeCells uses on a tick-mark comb.
    if (ctx.combY !== undefined) return ctx.combY + 1;
    return ctx.line.y - lineHeight(ctx.line) * BELOW_DROP;
}

// ---------------------------------------------------------------------------
// Fitting text
// ---------------------------------------------------------------------------

function fitAndPlace(
    text: string,
    slot: Slot,
    baseline: number,
    size: number,
    dir: "ltr" | "rtl",
    page: number,
    measure: TextMeasurer,
    ok: { status: "exact" | "estimated"; how: string; key: string },
): Result {
    if (/[\r\n]/.test(text)) {
        return { status: "error", problem: "Values are written on one line; remove the line break." };
    }
    if (text.trim() === "") {
        return { status: "error", problem: "Empty value. Leave the field out instead." };
    }

    const room = slot.right - slot.left;
    let fitted = size;
    while (measure.width(text, fitted) > room && fitted - SIZE_STEP >= MIN_TEXT_SIZE) fitted -= SIZE_STEP;

    const width = measure.width(text, fitted);
    if (width > room) {
        const perChar = width / [...text].length;
        return {
            status: "error",
            problem: `Too long for the space (about ${Math.max(1, Math.floor(room / perChar))} characters fit). Abbreviate it.`,
        };
    }

    // Aligned to where reading starts — beside the label — not to the value's
    // own script: digits on a Hebrew form still start at the right.
    const x = dir === "rtl" ? slot.right - width : slot.left;
    const how = fitted < size ? `${ok.how}, shrunk to ${fitted}pt to fit` : ok.how;

    return { ...ok, how, marks: [textMark(text, x, baseline, width, fitted, page, measure)] };
}

/**
 * A text annotation whose rect is exactly the text, positioned so
 * flattenAnnotations' baseline (rect top minus ascent) lands on `baseline`.
 * A tight rect also makes its own LTR/RTL alignment a no-op — x is decided here.
 */
function textMark(
    text: string,
    x: number,
    baseline: number,
    width: number,
    size: number,
    page: number,
    measure: TextMeasurer,
): Mark {
    const descent = size * 0.25;
    return {
        kind: "text",
        page,
        text,
        fontSize: size,
        rect: { x, y: baseline - descent, width, height: measure.ascent(size) + descent },
    };
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function textSize(line: Line): number {
    return clamp(lineHeight(line) * 0.9, 7, MAX_TEXT_SIZE - 1);
}

/** Tallest real run; zero-height whitespace items don't count. */
function lineHeight(line: Line): number {
    return Math.max(...line.runs.map((r) => r.height).filter((h) => h > 0), 9);
}

function rect(r: GeometryRect): PdfRect {
    return { x: r.x, y: r.y, width: r.width, height: r.height };
}

function clamp(n: number, lo: number, hi: number): number {
    return Math.min(hi, Math.max(lo, n));
}

function wordCount(text: string): number {
    return text.trim().split(/\s+/).length;
}

function quoteList(runs: Run[]): string {
    return runs.map((r) => `"${r.text.trim()}"`).join(", ");
}
