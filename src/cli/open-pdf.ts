/**
 * cli/open-pdf.ts
 *
 * Opens a PDF with pdf.js in Node. The CLI's counterpart of viewer/pdf-setup.ts.
 *
 * ⚠ "pdfjs-dist" resolves to the LEGACY build here — scripts/build-cli.mjs
 * aliases it. The modern build assumes browser APIs Node doesn't have.
 *
 * ⚠ THE WORKER IS BUNDLED IN. pdf.js in Node runs its "worker" on the main
 * thread; handing it the module via globalThis.pdfjsWorker means the skill ships
 * one script instead of two files that have to sit side by side.
 *
 * ⚠ cmaps ARE LOAD-BEARING FOR HEBREW, exactly as in the browser (EXPLAINER
 * §8.3): a wrong assets path doesn't throw, Hebrew just extracts as nothing.
 * extract reports `readable: false` in that case — check the path first.
 */

import "./node-env";
import { join } from "node:path";
import * as pdfjs from "pdfjs-dist";
import type { PDFDocumentProxy } from "pdfjs-dist";
import * as pdfjsWorker from "pdfjs-dist/legacy/build/pdf.worker.mjs";

(globalThis as Record<string, unknown>).pdfjsWorker = pdfjsWorker;

export interface OpenedPdf {
    doc: PDFDocumentProxy;
    close: () => Promise<void>;
}

export async function openPdf(bytes: Uint8Array, assetsDir: string): Promise<OpenedPdf> {
    // pdf.js transfers (detaches) the buffer it is given; callers keep theirs.
    const task = pdfjs.getDocument({
        data: bytes.slice(),
        // Trailing separators matter: pdf.js concatenates file names onto these.
        cMapUrl: join(assetsDir, "cmaps") + "/",
        cMapPacked: true,
        standardFontDataUrl: join(assetsDir, "standard_fonts") + "/",
        wasmUrl: join(assetsDir, "wasm") + "/",
        verbosity: pdfjs.VerbosityLevel.ERRORS,
    });

    const doc = await task.promise;
    return { doc, close: () => task.destroy() };
}
