/**
 * copilot/run-extraction.ts
 *
 * The web app's wrapper around core/extract.ts. The stages themselves live in
 * core so the CLI runs the identical pipeline; this file owns what is specific to
 * the browser: the call-site rule, the failure policy and the dev diagnostics.
 *
 * ⚠⚠ WHERE THIS MUST BE CALLED: inside App.openFile, AFTER `await loadPdf(...)`
 * resolves and BEFORE `setPdf(...)`. Not in an effect, not in PdfPage, not on
 * demand. doc.getPage(n) returns a CACHED proxy; PdfPage calls cleanup() on it,
 * which frees parsed font data, and PdfTextLayer streams from the same object.
 * That window is the one moment nothing else holds a page proxy, so running there
 * needs no locks and no shared state. EXPLAINER §7.4.
 *
 * ⚠ FAILURE POLICY: NEVER THROW. Returning null means the copilot panel says it
 * can't read this document; it does NOT mean the file failed to open. "Editor
 * works, copilot doesn't" already falls out of the architecture — this file's job
 * is not to break that.
 */

import type { PDFDocumentProxy } from "pdfjs-dist";
import { extractDocument, type Extraction } from "../core/extract";
import { smokeReport } from "./smoke";
import { COPILOT_DEV } from "./dev";
import { chunkPayload } from "./chunk";

export type { Extraction };

export async function runExtraction(
    doc: PDFDocumentProxy,
): Promise<Extraction | null> {
    try {
        const result = await extractDocument(doc);

        // ⚠ COPILOT_DEV, not import.meta.env.DEV — Vite strips the latter at compile
        // time, so in a built extension this call would simply not exist, which is
        // indistinguishable from smokeReport being broken. EXPLAINER §8.3.
        if (COPILOT_DEV) {
            smokeReport(result);
            chunkPayload(result.detection.payload, result.detection.geometry);
        }

        return result;
    } catch (error) {
        // Deliberately swallowed. A copilot that can't read the document is a
        // degraded feature; a viewer that won't open it is a broken product.
        console.warn("[copilot] extraction failed; editor unaffected:", error);
        return null;
    }
}
