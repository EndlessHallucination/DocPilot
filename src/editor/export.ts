/**
 * editor/export.ts
 *
 * The browser side of export: fetch the font, hand off to core/flatten.ts, and
 * trigger the download. All drawing — bidi, the fontkit patch, symbol paths —
 * lives in core so the CLI's fill produces byte-for-byte the same marks.
 */

import { flattenAnnotations, FLATTEN_FONT_PATH } from "../core/flatten";
import type { Annotation } from "../core/annotations";
import { assetUrl } from "../copilot/storage";

async function loadFontBytes(): Promise<ArrayBuffer> {
    const url = assetUrl(FLATTEN_FONT_PATH);
    const response = await fetch(url);
    if (!response.ok) {
        throw new Error(`Failed to load export font (${response.status})`);
    }
    return response.arrayBuffer();
}

export async function exportPdf(
    originalBytes: Uint8Array,
    annotations: Annotation[],
): Promise<Uint8Array> {
    return flattenAnnotations(originalBytes, annotations, await loadFontBytes());
}

export function downloadPdf(bytes: Uint8Array, filename: string) {
    const blob = new Blob([bytes.buffer as ArrayBuffer], {
        type: "application/pdf",
    });
    const url = URL.createObjectURL(blob);

    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();

    // Without this the blob is held for the lifetime of the tab.
    URL.revokeObjectURL(url);
}
