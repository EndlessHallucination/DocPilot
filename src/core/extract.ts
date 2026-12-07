/**
 * core/extract.ts
 *
 * Runs the three extraction stages once per document and hands back one object.
 * Host-agnostic: the caller opens the document with whatever pdf.js build suits
 * it (the bundled worker in the browser, the legacy build in Node) and passes
 * the proxy in.
 *
 * ⚠ THROWS. Failure policy belongs to the host: the web app swallows and shows
 * "can't read this document" (copilot/run-extraction.ts), the CLI exits non-zero.
 * Don't add a catch here — it would make the CLI report success on a document it
 * never read.
 *
 * ⚠ Page-proxy ownership in the web app is subtle (cleanup() races with
 * PdfPage). See the call-site rules in copilot/run-extraction.ts — they apply to
 * whoever calls this from the browser. EXPLAINER §7.4.
 */

import type { PDFDocumentProxy } from "pdfjs-dist";
import { extractPageText, type ExtractedPage } from "./extract-text.js";
import { extractDocumentGeometry, type DocumentGeometry } from "./extract-geometry.js";
import { detectFields, type DetectionResult } from "./detect-field.js";

export interface Extraction {
    pages: ExtractedPage[];
    geometry: DocumentGeometry;
    detection: DetectionResult;
    /**
     * False when geometry extraction failed wholesale — most likely a pdf.js
     * upgrade changing the operator-list shape. Fields are still all found; only
     * mark placement degrades to the calibrated fallback. EXPLAINER §4.7.
     */
    geometryOk: boolean;
    /**
     * False when no page produced any text: a scan or image-only PDF. The host
     * must SAY this rather than render an empty list, or it reads as a bug rather
     * than a property of the file.
     */
    readable: boolean;
}

export async function extractDocument(doc: PDFDocumentProxy): Promise<Extraction> {
    // Geometry first, and it owns its own page loop — it needs every page before
    // it can derive the checkbox size, so there is nothing to gain from
    // interleaving. It never throws on its own; getPage() can.
    const geometry = await extractDocumentGeometry(doc);

    // ⚠ Sequential, not Promise.all. Parallel getPage/getTextContent across
    // every page is contention for no gain — pdf.js parses on one worker
    // regardless — and on a long document it spikes memory.
    const pages: ExtractedPage[] = [];
    for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber++) {
        pages.push(await extractPageText(await doc.getPage(pageNumber), pageNumber));
    }

    // ⚠ No page.cleanup() here, on purpose. In the web app ownership stays with
    // PdfPage; a CLI destroys the whole document when it's done.

    return {
        pages,
        geometry,
        detection: detectFields(pages, geometry),
        geometryOk: geometry.ok,
        readable: pages.some((p) => p.quality === "ok"),
    };
}
