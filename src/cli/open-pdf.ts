/**
 * cli/open-pdf.ts
 *
 * Opens a PDF with pdf.js in Node. The CLI's counterpart of viewer/pdf-setup.ts.
 *
 * ⚠ "pdfjs-dist" means the LEGACY build here — scripts/build-cli.mjs rewrites
 * the import in the compiled files. The modern build assumes browser APIs Node
 * doesn't have.
 *
 * pdf.js in Node runs its "worker" on the main thread; handing it the module via
 * globalThis.pdfjsWorker says exactly which file that is.
 *
 * ⚠ NO WEBASSEMBLY. useWasm: false makes pdf.js decode JPX/JBIG2/fax images with
 * the plain-JavaScript decoders it ships beside the .wasm files; the marketplace
 * does not accept compiled code it can't review.
 *
 * ⚠ cmaps ARE LOAD-BEARING FOR HEBREW, exactly as in the browser (EXPLAINER
 * §8.3): a wrong assets path doesn't throw, Hebrew just extracts as nothing.
 * extract reports `readable: false` in that case — check the path first.
 */

import "./node-env.js";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import * as pdfjs from "pdfjs-dist";
import type { PDFDocumentProxy } from "pdfjs-dist";
import * as pdfjsWorker from "pdfjs-dist/legacy/build/pdf.worker.mjs";
import { PDFJS_DIR } from "./paths.js";

(globalThis as Record<string, unknown>).pdfjsWorker = pdfjsWorker;

export interface OpenedPdf {
    doc: PDFDocumentProxy;
    close: () => Promise<void>;
}

export async function openPdf(bytes: Uint8Array): Promise<OpenedPdf> {
    // pdf.js transfers (detaches) the buffer it is given; callers keep theirs.
    const task = pdfjs.getDocument({
        data: bytes.slice(),
        // Trailing separators matter: pdf.js concatenates file names onto these.
        cMapUrl: join(PDFJS_DIR, "cmaps") + "/",
        cMapPacked: true,
        standardFontDataUrl: join(PDFJS_DIR, "standard_fonts") + "/",
        useWasm: false,
        // A file: URL, not a path: pdf.js import()s the decoders from here, and
        // import() rejects a bare Windows path.
        wasmUrl: pathToFileURL(join(PDFJS_DIR, "wasm")).href + "/",
        verbosity: pdfjs.VerbosityLevel.ERRORS,
    });

    const doc = await task.promise;
    return { doc, close: () => task.destroy() };
}
