/**
 * cli/extract.ts
 *
 * `docpilot extract <form.pdf>` — everything an agent needs to decide what goes
 * in each field, and nothing it doesn't.
 *
 * ⚠ NO COORDINATES IN THE OUTPUT. The lines come from projectLines, the same
 * privacy boundary the web app uploads through (core/project.ts). The agent
 * answers by id/ref; `fill` re-runs extraction on the same bytes to turn refs
 * back into positions. That is also why `sha256` is here: fill refuses values
 * that were written against a different file, where the same ref would name a
 * different box.
 */

import { createHash } from "node:crypto";
import { basename } from "node:path";
import { extractDocument, projectLines, type AffordanceKind } from "../core/index";
import { openPdf } from "./open-pdf";

/** Bump when the output shape changes incompatibly. SKILL.md documents v1. */
export const EXTRACT_FORMAT = 1;

type ProjectedLine = ReturnType<typeof projectLines>[number];

export interface ExtractOutput {
    docpilot: typeof EXTRACT_FORMAT;
    file: string;
    sha256: string;
    pages: number;
    /** False for a scan / image-only PDF: there is nothing to read or fill. */
    readable: boolean;
    summary: {
        lines: number;
        linesWithFields: number;
        fields: Record<AffordanceKind, number>;
        unreliableLines: number;
    };
    /** Plain-English caveats for the agent to pass on. Empty when all is well. */
    notes: string[];
    lines: ProjectedLine[];
}

export function sha256(bytes: Uint8Array): string {
    return createHash("sha256").update(bytes).digest("hex");
}

export async function extract(
    bytes: Uint8Array,
    fileName: string,
    assetsDir: string,
): Promise<ExtractOutput> {
    const pdf = await openPdf(bytes, assetsDir);
    try {
        const extraction = await extractDocument(pdf.doc);
        const lines = projectLines(extraction.detection.payload);

        const fields: Record<AffordanceKind, number> = { checkbox: 0, cells: 0, writeIn: 0 };
        for (const line of lines) for (const f of line.fields ?? []) fields[f.kind]++;
        const unreliableLines = lines.filter((l) => l.unreliableText).length;

        const notes: string[] = [];
        if (!extraction.readable) {
            notes.push(
                "No readable text layer — this looks like a scanned or image-only PDF. " +
                "docpilot cannot find or fill fields on it.",
            );
        }
        if (extraction.readable && !extraction.geometryOk) {
            notes.push(
                "The form's drawn boxes could not be read. Every field is still listed, " +
                "but fill will place marks by estimate — check the result carefully.",
            );
        }
        if (unreliableLines > 0) {
            notes.push(
                `${unreliableLines} line(s) are marked unreliableText: some characters may ` +
                "have been read incorrectly. Don't rely on their exact wording.",
            );
        }

        return {
            docpilot: EXTRACT_FORMAT,
            file: basename(fileName),
            sha256: sha256(bytes),
            pages: pdf.doc.numPages,
            readable: extraction.readable,
            summary: {
                lines: lines.length,
                linesWithFields: lines.filter((l) => l.fields).length,
                fields,
                unreliableLines,
            },
            notes,
            lines,
        };
    } finally {
        await pdf.close();
    }
}

/**
 * Pretty at the top level, one line per form line. Fully pretty-printed JSON
 * roughly triples the size an agent has to read, for no gain in clarity.
 */
export function formatExtract(output: ExtractOutput): string {
    const { lines, ...head } = output;
    const top = JSON.stringify(head, null, 2).replace(/\n}$/, "");
    const body = lines.map((l) => "    " + JSON.stringify(l)).join(",\n");
    return `${top},\n  "lines": [\n${body}\n  ]\n}\n`;
}
