/**
 * cli/preview.ts
 *
 * `docpilot preview <form.pdf> [values.json] --out <dir> [--pages 1,3]`
 *
 * Renders pages to PNG so the agent can LOOK before a person approves:
 *   - without values: the blank form, every page.
 *   - with values: the form as `fill --out` would write it, only the pages that
 *     receive a value, each value outlined — green = exact, amber = estimated —
 *     and labelled #n to match values[n] and the dry-run report.
 *
 * Writes PNGs only. It never writes a PDF, so it can run before approval.
 *
 * ⚠ OPTIONAL. Rendering needs @napi-rs/canvas, a ~26 MB native binary per
 * platform — too big to ship for every platform inside the skill. Without it
 * this command exits 3 with the one-line install, and every other command works
 * unchanged. The install downloads from npm, so the agent must ask first.
 */

import { mkdir, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { flattenAnnotations, type Annotation, type Placement } from "../core/index";
import { nativeCanvas, type CanvasContext } from "./node-env";
import { openPdf } from "./open-pdf";
import { buildPlan } from "./fill";

/** Injected at build time from node_modules/@napi-rs/canvas — the version pdf.js was tested with. */
declare const __CANVAS_VERSION__: string;

/** Twice PDF points: an A4 page is 1190×1684 px — legible, and under the size vision models downscale to. */
const SCALE = 2;

const COLOURS = { exact: "#1a7f37", estimated: "#d97706" } as const;

export class PreviewUnavailable extends Error {}

export interface PreviewReport {
    docpilot: 1;
    file: string;
    /** False when any value errored; the images still show the ones that placed. */
    ok: boolean;
    images: { page: number; path: string; values: number[] }[];
    /** Present when values were given: the same report fill's dry run prints. */
    placements?: Placement[];
    legend?: string;
}

/** The folder holding scripts/ and assets/ — where the optional package goes. */
function skillDir(): string {
    return dirname(dirname(fileURLToPath(import.meta.url)));
}

export function installHint(): string {
    return (
        "Page images need the optional @napi-rs/canvas package (native, about 26 MB; " +
        "downloaded from the npm registry). Ask before installing it. To install it once, " +
        `run:\n  npm install --prefix "${skillDir()}" @napi-rs/canvas@${__CANVAS_VERSION__}\n` +
        "extract and fill work without it."
    );
}

export async function preview(
    pdfPath: string,
    bytes: Uint8Array,
    valuesRaw: string | undefined,
    outDir: string,
    pages: number[] | undefined,
    assetsDir: string,
): Promise<PreviewReport> {
    const canvas = nativeCanvas;
    if (!canvas) throw new PreviewUnavailable(installHint());

    // With values: render what fill would write, and remember which marks
    // belong to which value so they can be outlined.
    let renderBytes = bytes;
    let placements: Placement[] | undefined;
    const marksByValue = new Map<number, Annotation[]>();

    if (valuesRaw !== undefined) {
        const { plan, fontBytes } = await buildPlan(bytes, valuesRaw, assetsDir);
        placements = plan.placements;
        renderBytes = await flattenAnnotations(bytes, plan.annotations, fontBytes);

        for (const a of plan.annotations) {
            const index = Number(a.id.slice(1).split(".")[0]); // ids are v<index>.<n>
            marksByValue.set(index, [...(marksByValue.get(index) ?? []), a]);
        }
    }

    const pdf = await openPdf(renderBytes, assetsDir);
    try {
        const all = Array.from({ length: pdf.doc.numPages }, (_, i) => i + 1);
        const withValues = new Set([...marksByValue.values()].flat().map((a) => a.page));
        const wanted = pages ?? (valuesRaw !== undefined ? all.filter((p) => withValues.has(p)) : all);

        const bad = wanted.filter((p) => !all.includes(p));
        if (bad.length > 0) throw new Error(`No page ${bad.join(", ")} — the form has ${all.length}.`);

        await mkdir(outDir, { recursive: true });
        const images: PreviewReport["images"] = [];

        for (const pageNumber of wanted) {
            const page = await pdf.doc.getPage(pageNumber);
            const viewport = page.getViewport({ scale: SCALE });
            const surface = canvas.createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));

            // pdf.js types the canvas as the DOM's; @napi-rs/canvas implements
            // the part pdf.js uses, which is what pdf.js itself relies on in Node.
            await page.render({ canvas: surface as never, viewport }).promise;

            const ctx = surface.getContext("2d");
            const onPage: number[] = [];
            for (const [index, marks] of marksByValue) {
                const here = marks.filter((m) => m.page === pageNumber);
                if (here.length === 0) continue;
                onPage.push(index);
                const status = placements![index].status as "exact" | "estimated";
                outline(ctx, here, viewport, index, COLOURS[status], viewport.width);
            }

            const path = join(outDir, `page-${pageNumber}.png`);
            await writeFile(path, await surface.encode("png"));
            images.push({ page: pageNumber, path, values: onPage.sort((a, b) => a - b) });
            page.cleanup();
        }

        return {
            docpilot: 1,
            file: basename(pdfPath),
            ok: (placements ?? []).every((p) => p.status !== "error"),
            images,
            ...(placements
                ? {
                    placements,
                    legend: "Outlines mark placed values: green = exact, amber = estimated; #n is values[n].",
                }
                : {}),
        };
    } finally {
        await pdf.close();
    }
}

interface Viewport {
    convertToViewportPoint(x: number, y: number): number[];
}

/** A box around all of one value's marks, plus its #index tag. */
function outline(
    ctx: CanvasContext,
    marks: Annotation[],
    viewport: Viewport,
    index: number,
    colour: string,
    pageWidth: number,
): void {
    const PAD = 2; // points
    const x1 = Math.min(...marks.map((m) => m.rect.x)) - PAD;
    const y1 = Math.min(...marks.map((m) => m.rect.y)) - PAD;
    const x2 = Math.max(...marks.map((m) => m.rect.x + m.rect.width)) + PAD;
    const y2 = Math.max(...marks.map((m) => m.rect.y + m.rect.height)) + PAD;

    // PDF space is bottom-left origin; the viewport flips it. Same conversion as
    // the app's viewer/coordinates.ts.
    const [a, b] = viewport.convertToViewportPoint(x1, y1);
    const [c, d] = viewport.convertToViewportPoint(x2, y2);
    const [left, top, right, bottom] = [Math.min(a, c), Math.min(b, d), Math.max(a, c), Math.max(b, d)];

    ctx.lineWidth = 2;
    ctx.strokeStyle = colour;
    ctx.strokeRect(left, top, right - left, bottom - top);

    // The tag goes BESIDE the box, not above it: above is where the field's
    // label usually is, and the label is what the agent must read to check the
    // placement.
    //   - A tick: toward the nearer page edge. Checkboxes sit at the start of
    //     their line, so outward is margin and inward is the label.
    //   - Text: left. On an RTL form a value starts at the right, beside its
    //     label, so the left is the empty end of the blank.
    // Either way, flip sides if the page edge is in the way.
    const tag = `#${index}`;
    ctx.font = "bold 13px sans-serif";
    const w = ctx.measureText(tag).width + 6;
    const h = 16;
    const tick = marks.every((m) => m.kind === "symbol");
    const preferRight = tick && (left + right) / 2 > pageWidth / 2;
    const fitsLeft = left - w - 3 >= 0;
    const fitsRight = right + 3 + w <= pageWidth;
    const x = (preferRight ? fitsRight : !fitsLeft) ? right + 3 : left - w - 3;
    const y = top + (bottom - top - h) / 2;
    ctx.fillStyle = colour;
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = "#ffffff";
    ctx.fillText(tag, x + 3, y + h - 4);
}
