/**
 * cli/fill.ts
 *
 * `docpilot fill <form.pdf> <values.json> [--out filled.pdf --approve <code>]`
 *
 * Without --out it is a DRY RUN: it prints where every value would go, writes
 * nothing, and ends with an approvalCode. That plan is what the agent shows the
 * person; once they approve, it runs again with --out and that code.
 *
 * ⚠ WHAT THE CODE DOES AND DOESN'T PROVE. It is a hash of this PDF plus these
 * exact values, so a write with it proves a dry run of THESE values happened and
 * nothing changed since. It cannot prove a person said yes — an agent could run
 * both steps itself. Approval is the skill's workflow (SKILL.md), and the code is
 * the mechanism that keeps the approved plan and the written file identical.
 * Describe it that way; never as a guarantee of consent.
 *
 * ⚠ ALL OR NOTHING. If any value errors, no PDF is written, even with --out. A
 * half-filled official form that looks finished is the failure to avoid.
 *
 * values.json:
 *   {
 *     "sha256": "<from extract>",
 *     "values": [
 *       { "ref": "p1l20f0", "check": true },
 *       { "ref": "p1l14f1", "text": "123456782" },
 *       { "ref": "p1l14f2", "anchor": "שם פרטי", "text": "ישראל" },
 *       { "line": "p2l46", "anchor": "תאריך:", "text": "05/12/2026" }
 *     ]
 *   }
 *
 * "note" is also accepted on an entry and ignored — room for the agent to record
 * why it chose a value, so the file doubles as the record of what was approved.
 * Any other unknown key is an error: a typo like "chek" must not pass silently.
 */

import { readFile, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import {
    createTextMeasurer,
    extractDocument,
    flattenAnnotations,
    planFill,
    FLATTEN_FONT_PATH,
    type FillEntry,
    type FillPlan,
    type Placement,
} from "../core/index";
import { createHash } from "node:crypto";
import { openPdf } from "./open-pdf";
import { sha256 } from "./extract";

export class ValuesError extends Error {}

export interface FillReport {
    docpilot: 1;
    file: string;
    /** True when nothing was written: no --out, or an error blocked it. */
    dryRun: boolean;
    /** Path written, or null. */
    output: string | null;
    ok: boolean;
    summary: { exact: number; estimated: number; errors: number };
    /** Present when ok: pass to --approve to write exactly this plan. */
    approvalCode?: string;
    placements: Placement[];
}

/**
 * 8 hex characters over the PDF's sha256 and the PARSED values — so "note" and
 * whitespace don't change it, while any change to a value, ref or anchor does.
 */
export function approvalCode(pdfSha: string, entries: FillEntry[]): string {
    return createHash("sha256").update(pdfSha).update(JSON.stringify(entries)).digest("hex").slice(0, 8);
}

// ---------------------------------------------------------------------------
// values.json
// ---------------------------------------------------------------------------

const ENTRY_KEYS = new Set(["ref", "line", "text", "check", "anchor", "position", "note"]);

/**
 * Parse and validate values.json. Errors name the entry and the key, because the
 * reader is an agent that will fix the file and retry.
 */
export function parseValues(raw: string, expectedSha: string): FillEntry[] {
    let doc: unknown;
    try {
        doc = JSON.parse(raw);
    } catch (error) {
        throw new ValuesError(`values file is not valid JSON: ${(error as Error).message}`);
    }
    if (!isObject(doc) || !Array.isArray(doc.values)) {
        throw new ValuesError(`values file must be an object with a "values" array.`);
    }
    if (typeof doc.sha256 !== "string") {
        throw new ValuesError(`values file needs "sha256" — copy it from extract's output.`);
    }
    if (doc.sha256 !== expectedSha) {
        throw new ValuesError(
            "These values were written for a different file (sha256 mismatch). " +
            "Run extract on this PDF again and use its refs — on another file, the same ref is another box.",
        );
    }

    return doc.values.map((v: unknown, i: number): FillEntry => {
        const at = `values[${i}]`;
        if (!isObject(v)) throw new ValuesError(`${at} must be an object.`);

        for (const key of Object.keys(v)) {
            if (!ENTRY_KEYS.has(key)) throw new ValuesError(`${at} has unknown key "${key}".`);
        }
        const hasRef = typeof v.ref === "string";
        const hasLine = typeof v.line === "string";
        if (hasRef === hasLine) throw new ValuesError(`${at} needs exactly one of "ref" or "line".`);

        const hasText = v.text !== undefined;
        const hasCheck = v.check !== undefined;
        if (hasText === hasCheck) throw new ValuesError(`${at} needs exactly one of "text" or "check".`);
        if (hasText && typeof v.text !== "string") throw new ValuesError(`${at}.text must be a string.`);
        if (hasCheck && v.check !== true) {
            throw new ValuesError(`${at}.check must be true — leave unticked boxes out of the file.`);
        }
        if (v.anchor !== undefined && typeof v.anchor !== "string") {
            throw new ValuesError(`${at}.anchor must be a string.`);
        }
        if (v.position !== undefined && v.position !== "after" && v.position !== "below") {
            throw new ValuesError(`${at}.position must be "after" or "below".`);
        }

        return {
            ...(hasRef ? { ref: v.ref as string } : { line: v.line as string }),
            ...(hasText ? { text: v.text as string } : { check: true }),
            ...(typeof v.anchor === "string" ? { anchor: v.anchor } : {}),
            ...(v.position ? { position: v.position as "after" | "below" } : {}),
        };
    });
}

function isObject(v: unknown): v is Record<string, unknown> {
    return typeof v === "object" && v !== null && !Array.isArray(v);
}

// ---------------------------------------------------------------------------
// The command
// ---------------------------------------------------------------------------

/**
 * values.json → placements. Shared by fill and preview, so what preview shows is
 * by construction what fill would write.
 */
export async function buildPlan(
    bytes: Uint8Array,
    valuesRaw: string,
    assetsDir: string,
): Promise<{ plan: FillPlan; fontBytes: Uint8Array; code: string }> {
    const pdfSha = sha256(bytes);
    const entries = parseValues(valuesRaw, pdfSha);
    const code = approvalCode(pdfSha, entries);
    const fontBytes = new Uint8Array(await readFile(join(assetsDir, FLATTEN_FONT_PATH)));

    const pdf = await openPdf(bytes, assetsDir);
    try {
        const extraction = await extractDocument(pdf.doc);
        return { plan: planFill(extraction, entries, await createTextMeasurer(fontBytes)), fontBytes, code };
    } finally {
        await pdf.close();
    }
}

export async function fill(
    pdfPath: string,
    bytes: Uint8Array,
    valuesRaw: string,
    out: string | undefined,
    approve: string | undefined,
    assetsDir: string,
): Promise<FillReport> {
    if (out && resolve(out) === resolve(pdfPath)) {
        throw new ValuesError("--out must be a new file; docpilot never overwrites the original form.");
    }

    const { plan, fontBytes, code } = await buildPlan(bytes, valuesRaw, assetsDir);
    const ok = plan.placements.every((p) => p.status !== "error");

    // Only a clean plan has a code to match. With errors nothing is written
    // anyway, and the report saying which value failed is the useful answer.
    if (out && ok && approve !== code) {
        throw new ValuesError(
            "--approve doesn't match these values: they changed since the dry run, or the code is " +
            "from another run. Run the dry run again and get the new plan approved.",
        );
    }

    const count = (s: Placement["status"]) => plan.placements.filter((p) => p.status === s).length;
    const summary = { exact: count("exact"), estimated: count("estimated"), errors: count("error") };

    let output: string | null = null;
    if (out && ok) {
        await writeFile(out, await flattenAnnotations(bytes, plan.annotations, fontBytes));
        output = out;
    }

    return {
        docpilot: 1,
        file: basename(pdfPath),
        dryRun: output === null,
        output,
        ok,
        summary,
        ...(ok ? { approvalCode: code } : {}),
        placements: plan.placements,
    };
}

/** Same shape as extract's output: pretty header, one line per placement. */
export function formatFill(report: FillReport): string {
    const { placements, ...head } = report;
    const top = JSON.stringify(head, null, 2).replace(/\n}$/, "");
    const body = placements.map((p) => "    " + JSON.stringify(p)).join(",\n");
    return `${top},\n  "placements": [\n${body}\n  ]\n}\n`;
}
