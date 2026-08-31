/**
 * copilot/chunk.ts
 *
 * Splits a document's payload into requests that fit the provider's OUTPUT
 * ceiling.
 *
 * ⚠ THE CONSTRAINT IS OUTPUT, NOT INPUT. A whole Hebrew document is ~7,700
 * input tokens against a 200k window — the input has never been the problem.
 * But Hebrew output costs ~1 token per character, and 124 verdicts with prose
 * reasons do not fit in 8,000 tokens however long you wait. Chunking is also
 * the only way to make the wall clock shorter: output tokens are generated
 * serially at a fixed rate, so the only lever is generating fewer of them, or
 * generating them in parallel.
 *
 * ⚠ PAGES ARE THE WRONG UNIT. A one-page form of 61 dense Hebrew lines exceeds
 * the ceiling on its own, and per-page chunking has no smaller fallback for it.
 * Character budget has one.
 *
 * ⚠ CHUNKS OWN A DISJOINT SET OF LINE IDS. Everything else a chunk sees is
 * context it must not answer for. That single rule removes the merge question
 * entirely — two chunks can never return a verdict for the same line, so there
 * is no dedup rule to get wrong and no last-write-wins ambiguity in the store.
 */

import { projectLines } from "./classify";
import type { FieldGeometry, PayloadLine } from "./detect-field";
import { COPILOT_DEV } from "./dev";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface Chunk {
    /** 0-based. Only for progress reporting — nothing depends on the order. */
    index: number;

    /**
     * The lines this chunk is responsible for. parseResponse validates returned
     * ids against THESE, so a verdict for a context line is dropped the same way
     * an invented id is.
     */
    owned: PayloadLine[];

    /**
     * Lines immediately before / after the owned block, sent as context only.
     *
     * ⚠ Sent in a SEPARATE, labelled section of the message. Mixed in with the
     * owned lines the model answers for them too, and every such verdict is
     * output tokens spent on a row that gets discarded — the exact cost this
     * file exists to control.
     */
    before: PayloadLine[];
    after: PayloadLine[];

    /** Pages the OWNED lines fall on, ascending. For "reading page 2 of 3". */
    pages: number[];

    /**
     * Serialised size of the OWNED lines — the figure the budget governs, and
     * the one that predicts how long the reply will be.
     */
    ownedChars: number;

    /**
     * Serialised size of everything sent, context included.
     *
     * ⚠ ALWAYS LARGER THAN ownedChars AND NOT COMPARABLE TO THE BUDGET. Both are
     * carried, and the report prints both, because printing only this one beside
     * the budget makes every chunk look over its limit when none of them is.
     */
    sentChars: number;
}

export interface ChunkOptions {
    /**
     * Target serialised size of a chunk's OWNED lines, in characters.
     *
     * ⚠ A property of the PROVIDER'S CEILING, not of the document — which is why
     * it is allowed to be a number here at all. Everything derived from the
     * document (checkbox size, comb width, gap threshold, mark offset) is learnt
     * from the document's own repetition; this is not that. Callers should scale
     * it with PROVIDER_CONFIG[provider].maxTokens rather than hardcoding it.
     */
    budgetChars?: number;

    /** Context lines carried either side of a chunk. */
    overlapLines?: number;
}

// ---------------------------------------------------------------------------
// Tuning
// ---------------------------------------------------------------------------

/**
 * MEASURED, NOT GUESSED. Page 1 of the Hebrew fixture serialises to ~8,000
 * characters and classifies cleanly at 19–21 verdicts inside the 8,000-token
 * ceiling, so 8,000 chars is a size known to fit. This sits at half of it.
 *
 * ⚠ 2,500 was tried first and was too tight, and the failure was structural
 * rather than marginal: the fixture's eligibility clauses run ~240 serialised
 * characters each, so nine of them is ~2,200 — the section could only survive
 * intact if a chunk happened to begin on its first clause. A cut through the
 * middle of it was close to forced, and that section is exactly the one whose
 * internal contrast the model has to see to return a verdict on the clause with
 * no checkbox drawn beside it.
 *
 * ⚠ Raise this only against a measurement. The failure above it is a truncated
 * reply, which arrives as unparseable JSON rather than as a warning.
 */
const DEFAULT_BUDGET_CHARS = 4000;

const DEFAULT_OVERLAP_LINES = 2;

/**
 * Cut points are chosen from the last fifth of the budget rather than at the
 * exact limit, so there is somewhere to move the boundary TO. A wider window
 * finds better boundaries and wastes more of the budget.
 */
const BOUNDARY_WINDOW = 0.8;

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/**
 * Partition `payload` into chunks whose owned lines are disjoint and in order.
 *
 * Pure and synchronous on purpose — this can be validated against a real
 * document, boundaries and all, without an API key and without spending a
 * token. Build the tool that prints numbers before the feature that needs them.
 *
 * `geometry` is used ONLY to choose where to cut. It never reaches the model:
 * the boundary is an index into `payload`, and projectLines is still the one
 * serialisation of document data in the codebase.
 */
export function chunkPayload(
    payload: PayloadLine[],
    geometry: Map<string, FieldGeometry>,
    options: ChunkOptions = {},
): Chunk[] {
    const budget = options.budgetChars ?? DEFAULT_BUDGET_CHARS;
    const overlap = options.overlapLines ?? DEFAULT_OVERLAP_LINES;

    if (payload.length === 0) return [];

    // Measured once per line, not per candidate boundary — the naive version
    // re-serialises a growing slice and is quadratic on exactly the documents
    // that need chunking.
    const costs = payload.map(lineCost);

    const bounds: Array<[number, number]> = [];
    let start = 0;

    while (start < payload.length) {
        const end = findCut(payload, costs, start, budget, geometry);
        bounds.push([start, end]);
        start = end;
    }

    const chunks = bounds.map(([from, to], index) => {
        const owned = payload.slice(from, to);
        const before = payload.slice(Math.max(0, from - overlap), from);
        const after = payload.slice(to, Math.min(payload.length, to + overlap));

        // Summed from the same per-line costs the partition used, so the report
        // cannot disagree with the decisions it describes.
        const ownedChars = sumCosts(costs, from, to);

        return {
            index,
            owned,
            before,
            after,
            pages: [...new Set(owned.map((l) => l.page))].sort((a, b) => a - b),
            ownedChars,
            sentChars:
                ownedChars +
                sumCosts(costs, Math.max(0, from - overlap), from) +
                sumCosts(costs, to, Math.min(payload.length, to + overlap)),
        };
    });

    if (COPILOT_DEV) reportChunks(chunks, payload, budget, geometry);

    return chunks;
}

/**
 * Wrap a payload as one chunk owning all of it, with no context lines.
 *
 * ⚠ TRANSITIONAL. Reproduces the pre-chunking behaviour exactly, ceiling
 * included, so the store compiles while the concurrent runner is written.
 * Delete it once the runner lands — a second path into classifyChunk is how the
 * two drift apart.
 */
export function asSingleChunk(payload: PayloadLine[]): Chunk {
    const chars = payload.reduce((n, line) => n + lineCost(line), 0);

    return {
        index: 0,
        owned: payload,
        before: [],
        after: [],
        pages: [...new Set(payload.map((l) => l.page))].sort((a, b) => a - b),
        ownedChars: chars,
        sentChars: chars,
    };
}

// ---------------------------------------------------------------------------
// Boundaries
// ---------------------------------------------------------------------------

/**
 * Where the chunk starting at `start` should end, exclusive.
 *
 * Always returns at least start + 1, so the loop above cannot spin.
 */
function findCut(
    payload: PayloadLine[],
    costs: number[],
    start: number,
    budget: number,
    geometry: Map<string, FieldGeometry>,
): number {
    let total = 0;
    let overflow = payload.length;

    // ⚠ payload.length doubles as "not set yet" and as a legitimate value. Safe
    // only because windowStart can reach it on the final iteration alone. If a
    // third meaning is ever needed, switch to -1 rather than adding a case here.
    let windowStart = payload.length;

    for (let i = start; i < payload.length; i++) {
        total += costs[i];

        if (total > budget) {
            overflow = i;
            break;
        }

        // Cutting AFTER line i becomes a candidate once the chunk is big enough
        // to be worth ending.
        if (windowStart === payload.length && total >= budget * BOUNDARY_WINDOW) {
            windowStart = i + 1;
        }
    }

    // Everything from here fits — one last chunk.
    if (overflow === payload.length) return payload.length;

    // ⚠ A SINGLE LINE OVER BUDGET. Lines cannot be split, so this chunk is that
    // line alone and it will probably truncate. On a healthy document it never
    // happens; it is the signature of line splitting having failed upstream —
    // if hasEOL is absent the payload is one enormous line per page, and
    // chunking cannot rescue that. Check lineSource before this function.
    if (overflow === start) {
        if (COPILOT_DEV) {
            console.warn(
                `[copilot] line ${payload[start].id} serialises to ${costs[start]} ` +
                `chars, over the ${budget}-char budget on its own. Check ` +
                `lineSource — this is what a failed line split looks like here.`,
            );
        }

        return start + 1;
    }

    // ⚠ INITIALISED TO THE ANSWER, not to a placeholder. A single line can carry
    // `total` from under the window straight past the budget, leaving
    // windowStart unset and the loop below with an empty range — and cutting at
    // `overflow` is then correct. Initialise this to anything else and that case
    // breaks silently rather than loudly.
    let best = overflow;
    let bestScore = -1;

    for (let cut = Math.max(windowStart, start + 1); cut <= overflow; cut++) {
        const score = boundaryScore(payload[cut - 1], payload[cut], geometry);

        // ⚠ >=, NOT >. Gaps clamp at zero, so on evenly-spaced body text every
        // candidate ties — and strict > keeps the FIRST, which is the start of
        // the window. That caps every chunk at BOUNDARY_WINDOW of the budget on
        // exactly the documents with no section breaks to find. Preferring the
        // latest on a tie packs chunks full and never costs a real gap, because
        // a real gap still wins outright.
        if (score >= bestScore) {
            bestScore = score;
            best = cut;
        }
    }

    return best;
}

/**
 * How good a cut between these two lines is. Higher is better.
 *
 * A wide vertical gap is a section break, and a section break is where the
 * model loses the least by not seeing what follows.
 *
 * ⚠ THIS IS THE MITIGATION FOR THE ONE REGRESSION CHUNKING CAN CAUSE. A clause
 * with no checkbox drawn beside it only reads as a field because the model sees
 * eight neighbouring clauses that DO have boxes. Cut through the middle of that
 * section and the asymmetry is invisible. Gap-preferring boundaries make it
 * unlikely; only running the document proves it.
 *
 * Scale-free by construction — it compares gaps within one page against each
 * other and never against a threshold, so nothing here is a tuning knob.
 */
function boundaryScore(
    prev: PayloadLine,
    next: PayloadLine,
    geometry: Map<string, FieldGeometry>,
): number {
    // A page break is the best boundary available and needs no measurement.
    if (prev.page !== next.page) return Infinity;

    const above = geometry.get(prev.id)?.lineRect;
    const below = geometry.get(next.id)?.lineRect;

    // Every line has a per-line entry, so this is unreachable — kept because the
    // alternative to a defined fallback is NaN propagating into a comparison,
    // which silently makes every boundary equally good.
    if (!above || !below) return 0;

    // PDF y grows upward and lines are in reading order, so `above` is higher.
    // lineRect.y is the BOTTOM edge; the gap is to the top of the line below.
    return Math.max(above.y - (below.y + below.height), 0);
}

// ---------------------------------------------------------------------------
// Measurement
// ---------------------------------------------------------------------------

/**
 * What one line costs in the serialisation that is actually sent.
 *
 * ⚠ Goes through projectLines rather than measuring PayloadLine directly, so a
 * property added to the payload but deliberately NOT uploaded cannot inflate
 * the estimate. Same reason projectLines is rebuilt field by field.
 *
 * Slightly over-counts: each line is measured as a single-element array, so the
 * enclosing brackets are counted once per line rather than once per chunk. Over
 * is the safe direction, and the error is about one character a line.
 */
function lineCost(line: PayloadLine): number {
    return JSON.stringify(projectLines([line])).length;
}

/** Sum of pre-computed line costs over [from, to). */
function sumCosts(costs: number[], from: number, to: number): number {
    let total = 0;
    for (let i = from; i < to; i++) total += costs[i];

    return total;
}

// ---------------------------------------------------------------------------
// Diagnostics
// ---------------------------------------------------------------------------

/**
 * Prints the partition, and for each seam the line it cut after and the gap
 * that boundary scored.
 *
 * ⚠ It does NOT print the best gap available in that window — knowing whether a
 * 4pt cut passed over an 18pt one needs the search's own range, which this
 * function does not have. Said plainly rather than implied: a diagnostic whose
 * description is wider than its output is how a false conclusion survives a
 * debugging session.
 */
function reportChunks(
    chunks: Chunk[],
    payload: PayloadLine[],
    budget: number,
    geometry: Map<string, FieldGeometry>,
): void {
    const total = payload.reduce((n, line) => n + lineCost(line), 0);

    console.log(
        `[copilot] ${payload.length} lines · ${total} chars · budget ${budget} ` +
        `→ ${chunks.length} chunks`,
    );

    for (const chunk of chunks) {
        const first = chunk.owned[0];
        const last = chunk.owned[chunk.owned.length - 1];

        // ⚠ BOTH FIGURES, LABELLED. sentChars exceeds the budget by design, and
        // printing it alone beside the budget makes every chunk read as over its
        // limit when none of them is.
        console.log(
            `[copilot]   chunk ${chunk.index}: ${chunk.owned.length} lines ` +
            `(${first.id}–${last.id}) · page ${chunk.pages.join(",")} · ` +
            `${chunk.ownedChars} owned / ${chunk.sentChars} sent · ` +
            `+${chunk.before.length}/${chunk.after.length} context`,
        );

        // The line the boundary landed after, and the gap it scored — this is
        // the number to look at when a verdict goes missing near a seam.
        if (chunk.after.length > 0) {
            const gap = boundaryScore(last, chunk.after[0], geometry);

            console.log(
                `[copilot]     cut after "${last.text.trim().slice(0, 40)}" ` +
                `· gap ${gap === Infinity ? "page break" : `${gap.toFixed(1)}pt`}`,
            );
        }
    }
}